"""The few git queries the judge needs. Every call has a timeout; failures become JudgeError in our own words."""
import re
import subprocess
from pathlib import Path

from .guard import secret_like
from .models import JudgeError, JudgeFailure

GIT_TIMEOUT_S = 60


def _run(repo: Path, *args: str) -> subprocess.CompletedProcess:
    try:
        return subprocess.run(["git", *args], cwd=repo, capture_output=True, check=False, timeout=GIT_TIMEOUT_S)
    except (OSError, subprocess.TimeoutExpired) as error:
        raise JudgeError(JudgeFailure(
            category="resource", retryable=False, stage="git", message=f"git {args[0]} could not run ({type(error).__name__})",
        )) from None


def _run_ok(repo: Path, *args: str) -> bytes:
    result = _run(repo, *args)
    if result.returncode != 0:
        raise JudgeError(JudgeFailure(
            category="data", retryable=False, stage="git", message=f"git {args[0]} failed with status {result.returncode}",
        ))
    return result.stdout


def run_git(repo: Path, *args: str) -> str:
    return _run_ok(repo, *args).decode("utf-8", errors="replace")


def _paths(raw: bytes) -> list[str]:
    return sorted({p.decode("utf-8", errors="surrogateescape") for p in raw.split(b"\0") if p})


def git_dir(repo: Path) -> Path:
    return Path(run_git(repo, "rev-parse", "--absolute-git-dir").strip())


def listed_files(repo: Path) -> list[str]:
    """Tracked files plus untracked files that are not ignored; ignored files (secrets, outputs) never appear."""
    return _paths(_run_ok(repo, "ls-files", "-z", "--cached", "--others", "--exclude-standard"))


def untracked_files(repo: Path) -> list[str]:
    return _paths(_run_ok(repo, "ls-files", "-z", "--others", "--exclude-standard"))


# The guard parses these diffs, so their shape must not depend on the user's git config:
# fixed a/ b/ prefixes, unquoted UTF-8 paths, no colour, no external diff or textconv drivers.
_DIFF = ("-c", "core.quotePath=false", "diff", "--no-color", "--no-ext-diff", "--no-textconv",
         "--src-prefix=a/", "--dst-prefix=b/")


def working_diff(repo: Path) -> str:
    """Uncommitted changes against HEAD, untracked (non-ignored) files included as new files.

    Secret-like untracked files and symlinks are left out: this text goes into a prompt.
    """
    parts = [run_git(repo, *_DIFF, "HEAD")]
    untracked = untracked_files(repo)
    hidden = set(secret_like(untracked))
    for path in untracked:
        if path in hidden or (repo / path).is_symlink():
            continue
        result = _run(repo, *_DIFF, "--no-index", "--", "/dev/null", path)
        if result.returncode not in (0, 1):  # --no-index exits 1 when the files differ
            raise JudgeError(JudgeFailure(
                category="data", retryable=False, stage="git", message=f"git diff failed for an untracked file ({result.returncode})",
            ))
        parts.append(result.stdout.decode("utf-8", errors="replace"))
    return "".join(parts)


def changed_files(repo: Path) -> list[str]:
    """Staged and unstaged changed paths, NUL-separated so no file name is ever quoted or misparsed."""
    return _paths(_run_ok(repo, "diff", "--name-only", "--no-renames", "-z", "HEAD"))


def branch_files(repo: Path, base: str) -> list[str]:
    return _paths(_run_ok(repo, "diff", "--name-only", "--no-renames", "-z", f"{base}...HEAD"))


def fingerprint_diff(repo: Path, *paths: str) -> str:
    """Staged and unstaged changes with full 40-hex blob ids, for change detection only; `paths` limits it.

    A binary change prints just 'Binary files differ' plus abbreviated ids (core.abbrev may be 4), which
    could collide between two edits; full ids are content hashes. Guard and prompts keep working_diff.
    """
    return run_git(repo, *_DIFF, "--full-index", "HEAD", "--", *paths)


def tree_id(repo: Path, path: str) -> str:
    """The id of the directory `path` in HEAD's tree, or '' if HEAD has no such directory (or no commit)."""
    result = _run(repo, "rev-parse", "--verify", "--quiet", f"HEAD:{path}")
    return result.stdout.decode().strip() if result.returncode == 0 else ""


def branch_diff(repo: Path, base: str) -> str:
    return run_git(repo, *_DIFF, f"{base}...HEAD")


def diff_since(repo: Path, rev: str) -> str:
    """What changed from `rev` to HEAD: an incremental review round's fix diff."""
    return run_git(repo, *_DIFF, f"{rev}..HEAD")


def files_since(repo: Path, rev: str) -> list[str]:
    return _paths(_run_ok(repo, "diff", "--name-only", "--no-renames", "-z", f"{rev}..HEAD"))


def is_clean(repo: Path) -> bool:
    return not run_git(repo, "status", "--porcelain", "--untracked-files=normal").strip()


def show_at(repo: Path, rev: str, path: str) -> str | None:
    """A file's committed content at `rev`, or None if that commit has no such file."""
    result = _run(repo, "show", f"{rev}:{path}")
    return result.stdout.decode("utf-8", errors="replace") if result.returncode == 0 else None


def show_head(repo: Path, path: str) -> str | None:
    return show_at(repo, "HEAD", path)


def resolve(repo: Path, rev: str) -> str:
    """The full commit id `rev` names, so rules are read from one fixed commit even if the branch moves."""
    return run_git(repo, "rev-parse", "--verify", "--quiet", f"{rev}^{{commit}}").strip()


def is_ancestor(repo: Path, rev: str, of: str) -> bool:
    return _run(repo, "merge-base", "--is-ancestor", rev, of).returncode == 0


def merge_base(repo: Path, a: str, b: str) -> str:
    return run_git(repo, "merge-base", a, b).strip()


def current_branch(repo: Path) -> str:
    return run_git(repo, "rev-parse", "--abbrev-ref", "HEAD").strip()


def commit_exists(repo: Path, rev: str) -> bool:
    return _run(repo, "rev-parse", "--verify", "--quiet", f"{rev}^{{commit}}").returncode == 0


def head_sha(repo: Path) -> str:
    """HEAD's commit id, or '' in a repository without commits."""
    result = _run(repo, "rev-parse", "--verify", "--quiet", "HEAD")
    return result.stdout.decode().strip() if result.returncode == 0 else ""


_HUNK = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@")


def new_side_lines(diff: str) -> dict[str, set[int]]:
    """The added lines of each file in a unified diff, numbered as in the new version.

    A finding anchored on one of these lines is about the change itself (spec 2026-12-03 §5.2). Deleted files
    and pure deletions add nothing.
    """
    lines: dict[str, set[int]] = {}
    path: str | None = None
    number = 0
    for line in diff.splitlines():
        if line.startswith("+++ "):
            target = line[4:]
            path = target[2:] if target.startswith("b/") else None
            continue
        if line.startswith("diff --git ") or line.startswith("--- "):
            continue
        hunk = _HUNK.match(line)
        if hunk:
            number = int(hunk.group(1))
            continue
        if path is None:
            continue
        if line.startswith("+"):
            lines.setdefault(path, set()).add(number)
            number += 1
        elif line.startswith(" "):
            number += 1
    return lines
