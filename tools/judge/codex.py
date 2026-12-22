"""Adapter around the Codex CLI: the only place the judge builds a Codex command line or its environment.

Codex runs under the `judge` permission profile (spec 2026-10-26 §5): it reads only the snapshot, never a
secret-like name, writes nothing, and its commands see only core environment variables. The Codex
process itself gets an environment allowlist, so keys loaded from the project's .env never reach it.

Failures are classified in our own words. Codex's stderr is never read into messages, so provider
error text (which may echo tokens or request details) cannot leak into logs or the spec.
"""
import json
import math
import os
import shutil
import signal
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal, Mapping

from .guard import SECRET_GLOBS
from .models import FailureCategory, JudgeError, JudgeFailure
from .prompts import PROMPT_VERSION

DEFAULT_TIMEOUT_S = 300.0
DEFAULT_PROMPT_MAX_BYTES = 600_000  # ~150k tokens of code, ~200k of Chinese; Codex allows ~258k (R-3)
VERSION_TIMEOUT_S = 10.0
GLOB_SCAN_MAX_DEPTH = 16  # Linux expands `**` deny globs at sandbox start; the repo's deepest path has 4 parts
ALLOWED_ENV = ("PATH", "HOME", "CODEX_HOME", "LANG", "LC_ALL", "TMPDIR",
               "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy")


def _config_error(message: str) -> JudgeError:
    return JudgeError(JudgeFailure(category="resource", retryable=False, stage="config", message=message))


def _package_dir(binary: str) -> Path | None:
    """Codex's install directory (bwrap must be able to read it to exec Codex's helper); None if not installed.

    The npm layout (<pkg>/bin/codex.js next to <pkg>/package.json named @openai/codex) grants the package. Any
    other layout grants only the binary's own directory: the grandparent of e.g. ~/.cargo/bin/codex is
    ~/.cargo, which holds credentials. A missing Codex is reported when a command needs it, so it escalates.
    """
    found = shutil.which(binary)
    if not found:
        return None
    real = Path(os.path.realpath(found))
    try:
        name = json.loads((real.parent.parent / "package.json").read_text(encoding="utf-8")).get("name")
    except (OSError, ValueError, AttributeError):
        name = None
    return real.parent.parent if name == "@openai/codex" else real.parent


@dataclass(frozen=True)
class CodexSettings:
    binary: str
    timeout: float
    model: str | None
    package_dir: Path | None
    prompt_max_bytes: int
    # "off": Codex runs in a throwaway HOME, so user-level skills (~/.agents/skills) never reach the judge's
    # context (spec 2026-12-03 §6: they load even with --ignore-user-config). "inherit": the real HOME.
    skills: Literal["off", "inherit"] = "off"

    @classmethod
    def from_env(cls) -> "CodexSettings":
        raw = os.environ.get("JUDGE_TIMEOUT", str(DEFAULT_TIMEOUT_S))
        try:
            timeout = float(raw)
        except ValueError:
            timeout = 0.0
        if not math.isfinite(timeout) or timeout <= 0:
            raise _config_error("JUDGE_TIMEOUT must be a positive number")
        raw_budget = os.environ.get("JUDGE_PROMPT_MAX_BYTES", str(DEFAULT_PROMPT_MAX_BYTES))
        if not raw_budget.isdigit() or int(raw_budget) <= 0:
            raise _config_error("JUDGE_PROMPT_MAX_BYTES must be a positive integer")
        skills = os.environ.get("JUDGE_SKILLS", "off")
        if skills not in ("off", "inherit"):
            raise _config_error("JUDGE_SKILLS must be 'off' or 'inherit'")
        binary = os.environ.get("JUDGE_CODEX", "codex")
        return cls(
            binary=binary,
            timeout=timeout,
            model=os.environ.get("JUDGE_MODEL") or None,
            package_dir=_package_dir(binary),
            prompt_max_bytes=int(raw_budget),
            skills=skills,
        )


def codex_env(environ: Mapping[str, str]) -> dict[str, str]:
    """The only variables the Codex process inherits."""
    return {key: environ[key] for key in ALLOWED_ENV if key in environ}


def codex_process_env(environ: Mapping[str, str], settings: CodexSettings, home: Path) -> dict[str, str]:
    """codex_env, plus, with skills off, HOME moved to `home` and CODEX_HOME pinned to the real one.

    CODEX_HOME defaults to ~/.codex, so without pinning it Codex would look for its login in the empty `home`.
    """
    env = codex_env(environ)
    if settings.skills == "off":
        real_home = environ.get("HOME") or str(Path.home())
        env["CODEX_HOME"] = environ.get("CODEX_HOME") or str(Path(real_home) / ".codex")
        env["HOME"] = str(home)
    return env


def profile_flags(settings: CodexSettings) -> list[str]:
    """The `judge` permission profile, shared by `codex exec` and the preflight's `codex sandbox`.

    Never combined with `--sandbox`. Strings go through json.dumps, which yields valid TOML basic strings.
    """
    if settings.package_dir is None:  # never fall back to a profile without Codex's own directory
        raise _fail("resource", False, "config", "codex is not installed")
    home = Path.home().resolve()
    if settings.package_dir == Path("/") or home == settings.package_dir or home.is_relative_to(settings.package_dir):
        # e.g. a wrapper at ~/bin/codex: granting read on its "package" would expose the whole home directory
        raise _fail("security", False, "config", f"codex package directory {settings.package_dir} is too wide to grant read access to")
    q = json.dumps
    workspace = ", ".join([f'{q(".")}={q("read")}', *(f'{q("**/" + glob)}={q("deny")}' for glob in SECRET_GLOBS)])
    filesystem = (f"{{glob_scan_max_depth={GLOB_SCAN_MAX_DEPTH}, {q(':minimal')}={q('read')}, "
                  f"{q(str(settings.package_dir))}={q('read')}, {q(':workspace_roots')}={{{workspace}}}}}")
    return ["-c", 'default_permissions="judge"', "-c", f"permissions.judge.filesystem={filesystem}",
            "-c", 'shell_environment_policy.inherit="core"', "-c", "features.memories=false"]


def build_command(settings: CodexSettings, *, cwd: Path, schema_path: Path, output_path: Path, search: bool) -> list[str]:
    # Flags verified against codex-cli 0.164.0. `--search` is a top-level flag, so it precedes `exec`.
    # The snapshot is a plain directory, not a git repo, hence --skip-git-repo-check. The user's Codex config
    # (MCP servers, rules) is ignored, and AGENTS.md auto-loading is off: the prompt carries the base's copy.
    command = [settings.binary, *(["--search"] if search else []), "exec", "--ephemeral", "--skip-git-repo-check",
               "--ignore-user-config", "--ignore-rules", *profile_flags(settings), "-c", "project_doc_max_bytes=0",
               "--cd", str(cwd), "--output-schema", str(schema_path), "-o", str(output_path)]
    if settings.model:
        command += ["--model", settings.model]
    return command + ["-"]  # the prompt arrives on stdin


def sandbox_command(settings: CodexSettings, cwd: Path, script: str) -> list[str]:
    """Run `script` under the same profile as `codex exec`, without a model (the preflight probes)."""
    return [settings.binary, "sandbox", "-P", "judge", "-C", str(cwd), *profile_flags(settings), "--", "bash", "-c", script]


def run_sandbox(settings: CodexSettings, cwd: Path, script: str, extra_env: Mapping[str, str],
                timeout: float, stage: str) -> tuple[int, str]:
    """Run `script` under the judge profile without a model; return (exit status, stdout).

    Stdout is the script's own output, never provider text; stderr is discarded like for `codex exec`.
    """
    command = sandbox_command(settings, cwd, script)
    try:
        process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                   text=True, start_new_session=True, env={**codex_env(os.environ), **extra_env})
    except FileNotFoundError:
        raise _fail("resource", False, stage, "codex is not installed") from None
    try:
        stdout, _ = process.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        _kill_group(process)
        raise _fail("resource", False, stage, f"codex sandbox timed out after {timeout:g} s") from None
    return process.returncode, stdout


def codex_version(settings: CodexSettings) -> str:
    """`codex --version`, for run metadata; never fails a run."""
    try:
        result = subprocess.run([settings.binary, "--version"], capture_output=True, text=True,
                                timeout=VERSION_TIMEOUT_S, env=codex_env(os.environ))
    except (OSError, subprocess.TimeoutExpired):
        return "unknown"
    return result.stdout.strip() if result.returncode == 0 and result.stdout.strip() else "unknown"


def run_metadata(settings: CodexSettings, snapshot_sha256: str, base_commit: str) -> dict[str, str]:
    """What a run needs on record to be compared with another one later (spec 2026-10-26 §4, R06)."""
    return {"codex_version": codex_version(settings), "model": settings.model or "default",
            "snapshot_sha256": snapshot_sha256, "base": base_commit, "prompt_version": PROMPT_VERSION,
            "skills": settings.skills}


# What a run's log line records, in this order (spec 2026-10-26 §3); stdout JSON holds the full detail.
LOG_KEYS = ("sandbox", "prompt_sha256", "prompt_bytes", "dropped", "codex_version", "model", "snapshot_sha256",
            "base", "rules_commit", "prompt_version")


def log_fields(known: Mapping[str, Any]) -> str:
    """`key=value` pairs for a log line: unknown values are '-', and whitespace inside a value becomes '_', so
    neither a version string with spaces nor a newline in an env value can break or forge a log line."""
    return " ".join(f"{key}={'_'.join(str(known[key]).split()) if key in known else '-'}" for key in LOG_KEYS)


def _fail(category: FailureCategory, retryable: bool, stage: str, message: str) -> JudgeError:
    return JudgeError(JudgeFailure(category=category, retryable=retryable, stage=stage, message=message))


def _kill_group(process: subprocess.Popen) -> None:
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except ProcessLookupError:  # the group exited between the timeout and the kill
        pass
    process.wait()


def _run_bounded(command: list[str], prompt: str, timeout: float, stage: str, capture: bool = False,
                 env: Mapping[str, str] | None = None) -> tuple[int, str]:
    """Run in its own process group so a timeout kills Codex and everything it started (it is a Node wrapper).

    Stdout is kept only when asked for (the `--json` event stream); stderr never is.
    """
    try:
        process = subprocess.Popen(
            command, stdin=subprocess.PIPE, stdout=subprocess.PIPE if capture else subprocess.DEVNULL,
            stderr=subprocess.DEVNULL, text=True, start_new_session=True,
            env=codex_env(os.environ) if env is None else dict(env),
        )
    except FileNotFoundError:
        raise _fail("resource", False, stage, "codex is not installed") from None
    try:
        stdout, _ = process.communicate(prompt, timeout=timeout)
    except subprocess.TimeoutExpired:
        _kill_group(process)
        raise _fail("network", True, stage, f"codex timed out after {timeout:g} s") from None
    except BaseException:  # Ctrl-C: Codex is in its own session and never sees the terminal's SIGINT
        _kill_group(process)
        raise
    return process.returncode, stdout or ""


def _exec_once(prompt: str, schema: dict[str, Any], *, cwd: Path, search: bool, settings: CodexSettings, stage: str,
               events: bool, environ: Mapping[str, str] | None = None) -> tuple[str, str]:
    with tempfile.TemporaryDirectory(prefix="judge-io-") as io_dir, \
            tempfile.TemporaryDirectory(prefix="judge-home-") as home:
        env = codex_process_env(os.environ if environ is None else environ, settings, Path(home))
        schema_path = Path(io_dir) / "schema.json"
        output_path = Path(io_dir) / "output.json"
        schema_path.write_text(json.dumps(schema), encoding="utf-8")
        command = build_command(settings, cwd=cwd, schema_path=schema_path, output_path=output_path, search=search)
        if events:
            command.insert(command.index("exec") + 1, "--json")
        returncode, stdout = _run_bounded(command, prompt, settings.timeout, stage, capture=events, env=env)
        if returncode != 0:
            raise _fail("model", True, stage, f"codex exited with status {returncode}")
        output = output_path.read_text(encoding="utf-8") if output_path.exists() else ""
        if not output.strip():
            raise _fail("model", True, stage, "codex wrote no output")
        return output, stdout


def run_codex(prompt: str, schema: dict[str, Any], *, cwd: Path, search: bool, settings: CodexSettings, stage: str) -> str:
    """Run Codex once and return its final message (the JSON it wrote to the output file)."""
    return _exec_once(prompt, schema, cwd=cwd, search=search, settings=settings, stage=stage, events=False)[0]


def run_codex_with_events(prompt: str, schema: dict[str, Any], *, cwd: Path, settings: CodexSettings,
                          stage: str, environ: Mapping[str, str] | None = None) -> tuple[str, list[dict[str, Any]]]:
    """Like run_codex, plus the `--json` event stream: what Codex actually ran, not what it says it ran.

    `environ` replaces os.environ as the source of the variables Codex inherits (doctor's skill probe).
    """
    output, stdout = _exec_once(prompt, schema, cwd=cwd, search=False, settings=settings, stage=stage, events=True,
                                environ=environ)
    events = []
    for line in stdout.splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if isinstance(event, dict):
            events.append(event)
    return output, events
