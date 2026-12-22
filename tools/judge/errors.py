"""Consecutive judge errors per command. Escalating on an error is right; retrying it forever is not.

Every error still exits 3 ("hand to a human"). From the second error in a row the output also says
`stop_retrying`, so even an implementer that ignores the exit code gets a bounded number of attempts.
"""
import json
from pathlib import Path

from .git import git_dir
from .models import JudgeError

MAX_CONSECUTIVE_ERRORS = 2


def _path(repo: Path, command: str) -> Path:
    return git_dir(repo) / "judge" / f"errors-{command}.json"


def record(repo: Path, command: str, errored: bool) -> int:
    """Update the streak and return it (0 after a real answer). Untrackable state counts as one error."""
    try:
        path = _path(repo, command)
    except JudgeError:
        return 1 if errored else 0
    try:
        streak = int(json.loads(path.read_text())["count"]) if errored else 0
    except (OSError, ValueError, KeyError, TypeError):
        streak = 0
    streak = streak + 1 if errored else 0
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({"count": streak}))
    except OSError:
        pass  # losing the streak only makes the next error look like the first; it never hides one
    return streak


def error_fields(streak: int) -> dict:
    stop = streak >= MAX_CONSECUTIVE_ERRORS
    return {
        "consecutive_errors": streak,
        "stop_retrying": stop,
        "next_step": "stop and ask the user; do not run this command again" if stop else "ask the user, or retry once",
    }
