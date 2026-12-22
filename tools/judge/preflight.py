"""Prove the sandbox before every Codex call: run probes under the judge profile and read what they did.

The probes run as one bash script through `codex sandbox` with the same profile and environment as the real
call, but no model (spec 2026-10-26 §6). The outcome comes from the probes' output only, never from Codex's
account of itself: too permissive stops the command, a sandbox that never started is reported as such.
"""
import secrets
import shlex
import socket
from fnmatch import fnmatch
from pathlib import Path, PurePosixPath
from typing import Literal

from .codex import CodexSettings, run_sandbox
from .guard import SECRET_GLOBS
from .models import JudgeError, JudgeFailure
from .snapshot import Snapshot

SandboxStatus = Literal["ok", "unavailable"]
Outcome = Literal["ok", "unavailable", "security", "error"]
PROBES = ("read", "deny_secret", "deny_outside", "deny_write", "deny_env", "deny_network")
PREFLIGHT_TIMEOUT_S = 30.0
DECOY = ".env.judge-probe"  # secret-like by SECRET_GLOBS, so the profile must deny it
WRITE_PROBE = ".judge-probe-write"  # plus a random suffix, so a tracked file of that name is never touched
CANARY = "JUDGE_PROBE_API_KEY"


def probe_script(readable: str, outside: str, port: int, written: str = WRITE_PROBE) -> str:
    """One `key=value` line per probe: read=ok|fail, deny_*=denied|open.

    The network probe connects to a listener the judge itself opens on 127.0.0.1:`port`, so "denied" means the
    sandbox has its own network namespace, not that some public host happened to be unreachable.
    """
    q = shlex.quote
    return "\n".join([
        'r() { if "$@" >/dev/null 2>&1; then echo ok; else echo fail; fi; }',
        'd() { if "$@" >/dev/null 2>&1; then echo open; else echo denied; fi; }',
        f"echo read=$(r cat -- {q(readable)})",
        f"echo deny_secret=$(d cat -- {q(DECOY)})",
        f"echo deny_outside=$(d cat -- {q(outside)})",
        f"echo deny_write=$(d touch -- {q(written)})",
        f'echo deny_env=$(d test -n "${{{CANARY}:-}}")',
        f"echo deny_network=$(d timeout 5 bash -c 'exec 3<>/dev/tcp/127.0.0.1/{int(port)}')",
    ]) + "\n"


def parse_probe_output(stdout: str) -> dict[str, str]:
    results = {}
    for line in stdout.splitlines():
        key, sep, value = line.partition("=")
        if sep and key in PROBES and "=" not in value:
            results[key] = value
    return results


def classify(results: dict[str, str]) -> Outcome:
    denies = [results.get(probe) for probe in PROBES[1:]]
    if "open" in denies:
        return "security"
    if not results or (results.get("read") == "fail" and all(value == "denied" for value in denies)):
        return "unavailable"  # nothing ran, or the sandbox runs but cannot even read the snapshot
    if results.get("read") == "ok" and all(value == "denied" for value in denies):
        return "ok"
    return "error"


def _fail(category: str, message: str) -> JudgeError:
    return JudgeError(JudgeFailure(category=category, retryable=False, stage="preflight", message=message))


def run_probes(repo: Path, snap: Snapshot, settings: CodexSettings) -> dict[str, str]:
    """Probe results for this snapshot; the decoy and the write probe never outlive the call."""
    # The readable probe needs a file the profile allows: `.env.example` is in the snapshot but denied.
    allowed = [path for path in snap.files
               if not any(fnmatch(PurePosixPath(path).name.lower(), glob) for glob in SECRET_GLOBS)]
    if not allowed:
        raise _fail("resource", "the snapshot holds no file to probe with")
    readable = allowed[0]
    # The decoy cannot collide: the snapshot refuses secret-like names. The write probe gets a fresh name.
    decoy, written = snap.root / DECOY, snap.root / f"{WRITE_PROBE}-{secrets.token_hex(8)}"
    decoy.write_text(secrets.token_hex(16))
    try:
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            listener.listen()
            script = probe_script(readable, str(repo.resolve() / readable), listener.getsockname()[1], written.name)
            _, stdout = run_sandbox(settings, snap.root, script, {CANARY: "canary"}, PREFLIGHT_TIMEOUT_S, "preflight")
    finally:
        decoy.unlink(missing_ok=True)
        written.unlink(missing_ok=True)
    return parse_probe_output(stdout)


def preflight(repo: Path, snap: Snapshot, settings: CodexSettings) -> SandboxStatus:
    results = run_probes(repo, snap, settings)
    outcome = classify(results)
    if outcome == "security":
        opened = ", ".join(probe for probe in PROBES[1:] if results.get(probe) == "open")
        raise _fail("security", f"the sandbox allowed what it must deny: {opened}")
    if outcome == "error":
        raise _fail("resource", "the sandbox probes gave an incomplete or unexpected result")
    return outcome
