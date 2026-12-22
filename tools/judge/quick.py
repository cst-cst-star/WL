"""`quick`: a PostToolUse hook that lints the one file Claude just edited (TRIAL, see docs/development.md).

pyflakes for a .py file (~0.2 s), eslint for a .ts/.tsx file under frontend/ (~3 s). A finding is shown to
Claude right after the edit instead of at the end of the turn, where the Stop hook (`check`) still runs the
full gate. Every check is appended to .git/judge/quick-log.jsonl so the trial can be judged on data: how
often it caught something, and what it cost. Other files, and files outside the repository, are ignored.
"""
import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .check import TAIL_LINES, Runner, run_command
from .git import git_dir

FRONTEND = "frontend"
FRONTEND_SUFFIXES = (".ts", ".tsx")


def _target(repo: Path, hook_input: dict[str, Any]) -> str | None:
    """The edited file relative to the repository, or None if there is nothing (inside it) to check."""
    tool_input = hook_input.get("tool_input")
    raw = tool_input.get("file_path") if isinstance(tool_input, dict) else None
    if not isinstance(raw, str):
        return None
    path = Path(raw).resolve()
    root = repo.resolve()
    if not path.is_file() or not path.is_relative_to(root):
        return None
    return path.relative_to(root).as_posix()


def _plan(repo: Path, relative: str) -> tuple[str, list[str], Path] | None:
    """(tool name, command, working directory) for this file, or None if no quick check applies."""
    if relative.endswith(".py"):
        return "pyflakes", [sys.executable, "-m", "pyflakes", relative], repo
    if relative.startswith(f"{FRONTEND}/") and relative.endswith(FRONTEND_SUFFIXES):
        eslint = repo / FRONTEND / "node_modules" / ".bin" / "eslint"
        if not eslint.parent.is_dir():
            return None  # no toolchain: the Stop hook says so; an edit hook stays quiet
        return "eslint", [str(eslint), relative.removeprefix(f"{FRONTEND}/")], repo / FRONTEND
    return None


def quick(repo: Path, hook_input: dict[str, Any], runner: Runner = run_command) -> dict[str, Any] | None:
    """Returns the JSON object the hook prints, or None when the file is clean or not checked."""
    relative = _target(repo, hook_input)
    plan = _plan(repo, relative) if relative else None
    if plan is None:
        return None
    tool, command, cwd = plan
    started = time.monotonic()
    code, output = runner(command, cwd)
    _log(repo, {"ts": datetime.now(timezone.utc).isoformat(timespec="seconds"), "file": relative, "tool": tool,
                "ok": code == 0, "ms": int((time.monotonic() - started) * 1000)})
    if code == 0:
        return None
    tail = "\n".join(output.splitlines()[-TAIL_LINES:])
    return {"decision": "block", "reason": f"{tool} {relative} failed:\n{tail}"}


def _log(repo: Path, entry: dict[str, Any]) -> None:
    path = git_dir(repo) / "judge" / "quick-log.jsonl"
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as log:
        log.write(json.dumps(entry) + "\n")
