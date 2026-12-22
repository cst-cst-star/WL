"""`check`: the cheap deterministic gate a Stop hook runs at the end of every Claude turn.

Lint, then tests; then, if frontend/ changed since its own last pass, the frontend's typecheck, lint and
vitest (~90 s, so they are scoped to their directory: a Python-only turn or commit does not pay for them). A failure blocks the turn so Claude keeps fixing, at most MAX_BLOCKS times in a row;
after that the turn may end with a message that a human is needed. An unchanged tree that already
passed is not re-run, in any session: the pass is a property of the tree, so a fresh session (or one after
/clear) that only answers questions costs a fingerprint, not a test run. No model is involved.
"""
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path
from typing import Any, Callable

from .git import fingerprint_diff, git_dir, head_sha, listed_files, tree_id, untracked_files
from .models import JudgeError

MAX_BLOCKS = 3
TAIL_LINES = 40
# A block must never push Claude to resolve a question that belongs to the user (judge exit 3 or a human-mode stage).
STOP_FOR_USER = ("If you are waiting for the user (a judge exit 3 or a human-mode question), say so and end the turn: "
                 "do not resolve the question yourself to make the checks pass.")
COMMAND_TIMEOUT_S = 300
FRONTEND = "frontend"
FRONTEND_SCRIPTS = ("typecheck", "lint", "test")
NO_FRONTEND_TOOLCHAIN = ("judge check: frontend/ changed but was not checked: its toolchain is not installed "
                         "(run `npm --prefix frontend ci`)")

Runner = Callable[[list[str], Path], tuple[int, str]]


def run_command(command: list[str], cwd: Path) -> tuple[int, str]:
    try:
        result = subprocess.run(command, cwd=cwd, capture_output=True, text=True, timeout=COMMAND_TIMEOUT_S, check=False)
    except subprocess.TimeoutExpired:
        return 124, f"timed out after {COMMAND_TIMEOUT_S} s"
    except OSError as error:  # e.g. npm not on PATH: a failed check, not a crashed hook
        return 127, f"{command[0]} could not start ({type(error).__name__})"
    return result.returncode, result.stdout + result.stderr


def fingerprint(repo: Path) -> str:
    """Identifies the exact working tree: HEAD, staged and unstaged changes (full blob ids), and the bytes of
    untracked files. Ignored files (.venv, outputs/) are not covered: changing them does not re-run checks."""
    digest = hashlib.sha256()
    digest.update(head_sha(repo).encode())
    digest.update(fingerprint_diff(repo).encode())
    for path in untracked_files(repo):
        source = repo / path
        if source.is_file() and not source.is_symlink():
            digest.update(path.encode("utf-8", errors="surrogateescape") + b"\0" + source.read_bytes())
    return digest.hexdigest()


def frontend_fingerprint(repo: Path) -> str:
    """Identifies frontend/ alone: its tree in HEAD (not the commit, so Python-only commits leave it unchanged),
    its staged and unstaged changes, and its untracked files."""
    digest = hashlib.sha256()
    digest.update(tree_id(repo, FRONTEND).encode())
    digest.update(fingerprint_diff(repo, FRONTEND).encode())
    for path in untracked_files(repo):
        source = repo / path
        if path.startswith(f"{FRONTEND}/") and source.is_file() and not source.is_symlink():
            digest.update(path.encode("utf-8", errors="surrogateescape") + b"\0" + source.read_bytes())
    return digest.hexdigest()


def _commands(repo: Path) -> list[tuple[str, list[str]]]:
    """Lint every Python file git lists, so a new source directory is covered without configuration."""
    python_files = sorted(path for path in listed_files(repo) if path.endswith(".py") and (repo / path).is_file())
    # Without file arguments pyflakes would read stdin and hang, so an empty list means no lint command.
    lint = [("pyflakes", [sys.executable, "-m", "pyflakes", *python_files])] if python_files else []
    return [*lint, ("pytest", [sys.executable, "-m", "pytest", "-q"])]


def _frontend_commands() -> list[tuple[str, list[str]]]:
    return [(f"frontend {script}", ["npm", "--prefix", FRONTEND, "run", script]) for script in FRONTEND_SCRIPTS]


def _state_path(repo: Path, session_id: str) -> Path:
    """Per-session block count: one session's failures must not use up another session's cap."""
    safe = re.sub(r"[^A-Za-z0-9_-]", "_", session_id) or "default"
    return git_dir(repo) / "judge" / f"check-{safe}.json"


def _passed_path(repo: Path) -> Path:
    """The last passing fingerprint, shared by all sessions of this repo."""
    return git_dir(repo) / "judge" / "check-passed.json"


def _frontend_passed_path(repo: Path) -> Path:
    return git_dir(repo) / "judge" / "check-passed-frontend.json"


def _load(path: Path) -> dict[str, Any]:
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return {}


def check(repo: Path, hook_input: dict[str, Any], runner: Runner = run_command) -> dict[str, Any] | None:
    """Returns the JSON object the hook prints, or None for a silent pass."""
    try:
        state_path = _state_path(repo, str(hook_input.get("session_id") or "default"))
        # (where its pass is stored, the fingerprint it covers, its commands, why it cannot run or None)
        gates = [(_passed_path(repo), fingerprint(repo), _commands(repo), None)]
        if (repo / FRONTEND / "package.json").is_file():
            missing = None if (repo / FRONTEND / "node_modules").is_dir() else NO_FRONTEND_TOOLCHAIN
            gates.append((_frontend_passed_path(repo), frontend_fingerprint(repo), _frontend_commands(), missing))
    except JudgeError as error:
        # An infrastructure problem must not trap the session in a block loop; say so and let the turn end.
        return {"systemMessage": f"judge check could not run: {error.failure.message}"}

    for passed_path, current, commands, missing in gates:
        passed = _load(passed_path)
        if isinstance(passed, dict) and passed.get("hash") == current:
            continue
        if missing:
            return {"systemMessage": missing}  # visible, not a pass: the next turn says it again
        for label, command in commands:
            code, output = runner(command, repo)
            if code != 0:
                return _failed(state_path, label, output)
        _save(passed_path, {"hash": current})

    _save(state_path, {"blocks": 0})
    return None


def _failed(state_path: Path, label: str, output: str) -> dict[str, Any]:
    tail = "\n".join(output.splitlines()[-TAIL_LINES:])
    blocks = _blocks(_load(state_path))
    if blocks >= MAX_BLOCKS:
        return {"systemMessage": f"judge check: {label} still failing after {MAX_BLOCKS} blocks, a human is needed"}
    _save(state_path, {"blocks": blocks + 1})
    return {"decision": "block", "reason": f"{label} failed:\n{tail}\n\n{STOP_FOR_USER}"}


def _blocks(state: Any) -> int:
    try:
        return int(state.get("blocks", 0))
    except (AttributeError, TypeError, ValueError):
        return 0


def _save(path: Path, state: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(state))
