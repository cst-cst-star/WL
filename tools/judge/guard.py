"""Deterministic T0 rules: what a diff touches that Codex may never decide on. Pure functions, no I/O."""
import posixpath
import re
from dataclasses import dataclass, field
from fnmatch import fnmatch
from pathlib import PurePosixPath
from typing import Collection, Iterable

PROTECTED_PREFIXES = ("AGENTS.md", "CLAUDE.md", ".claude/", "tools/judge/", "docs/decision-policy.md", "docs/adr/")

_HEADER = re.compile(r"^diff --git a/(.+) b/(.+)$")
_PROMPT = re.compile(r"PROMPT|prompt_version")
# A module-level prompt constant, e.g. `PROMPT = """…`, `KNOWLEDGE_SYSTEM_PROMPT = …` or `MERGE_PROMPT: str = …`.
_PROMPT_DEFINITION = re.compile(r"^\s*[A-Z0-9_]*PROMPT[A-Z0-9_]*\s*(:[^=\n]+)?=(?!=)", re.MULTILINE)
_TEST_DEF = re.compile(r"^\s*(async\s+)?def test_")
_ASSERT = re.compile(r"^\s*assert\b")
_SKIP = re.compile(r"pytest\.mark\.(skip|xfail)|pytest\.skip\(")


@dataclass(frozen=True)
class GuardHit:
    rule: str
    path: str


@dataclass
class _FileChange:
    paths: set[str] = field(default_factory=set)
    deleted: bool = False
    added: list[str] = field(default_factory=list)
    removed: list[str] = field(default_factory=list)


def _header_paths(line: str) -> set[str]:
    """Paths from `diff --git a/X b/Y`. When X == Y (every change but a rename) split exactly in half,
    so a path that itself contains " b/" is not cut apart; renames are corrected by their rename lines."""
    rest = line[len("diff --git a/"):]
    half = (len(rest) - len(" b/")) // 2
    if rest == f"{rest[:half]} b/{rest[:half]}":
        return {rest[:half]}
    header = _HEADER.match(line)
    return {header.group(1), header.group(2)}


def _parse(diff: str) -> list[_FileChange]:
    files: list[_FileChange] = []
    in_hunk = False
    for line in diff.splitlines():
        header = _HEADER.match(line)
        if header:
            files.append(_FileChange(paths=_header_paths(line)))
            in_hunk = False
        elif not files:
            continue
        elif line.startswith("@@"):
            in_hunk = True
        elif not in_hunk:
            if line.startswith("deleted file mode"):
                files[-1].deleted = True
            elif line.startswith("rename from "):
                files[-1].paths = {line[len("rename from "):]}  # exact, unlike a header guess
            elif line.startswith("rename to "):
                files[-1].paths.add(line[len("rename to "):])
        elif line.startswith("+"):
            files[-1].added.append(line[1:])
        elif line.startswith("-"):
            files[-1].removed.append(line[1:])
    return files


def changed_paths(diff: str) -> set[str]:
    """Every path a unified diff touches, both sides of a rename included."""
    return {path for change in _parse(diff) for path in change.paths}


def _is_protected(path: str) -> bool:
    return any(path == prefix or (prefix.endswith("/") and path.startswith(prefix)) for prefix in PROTECTED_PREFIXES)


def _count(pattern: re.Pattern, lines: list[str]) -> int:
    return sum(1 for line in lines if pattern.search(line))


def _weakens_tests(change: _FileChange) -> bool:
    return (
        change.deleted
        or _count(_TEST_DEF, change.removed) > _count(_TEST_DEF, change.added)
        or _count(_ASSERT, change.removed) > _count(_ASSERT, change.added)
        or _count(_SKIP, change.added) > 0
    )


def defines_prompt(text: str) -> bool:
    """Whether a module defines a prompt constant; any change to such a module counts as a prompt change."""
    return bool(_PROMPT_DEFINITION.search(text))


def is_product_module(path: str) -> bool:
    """Any Python file outside tests/ and tools/: wherever product code lives, its prompts are guarded."""
    return path.endswith(".py") and not path.startswith(("tests/", "tools/"))


def _path_hits(path: str, prompt_files: Collection[str]) -> set[GuardHit]:
    hits = set()
    if _is_protected(path):
        hits.add(GuardHit("protected", path))
    if path == "pyproject.toml":
        hits.add(GuardHit("dependency", path))
    if path in prompt_files:
        hits.add(GuardHit("prompt", path))
    return hits


def normalise(path: str) -> str | None:
    """A repo-relative POSIX path in canonical form, or None if it is empty or points outside the repo.

    Touched paths are written by the implementer, so './pyproject.toml' or 'docs/../AGENTS.md' must match
    the same rules as their canonical spelling.
    """
    if not path.strip() or posixpath.isabs(path):
        return None
    canonical = posixpath.normpath(path)
    return None if canonical == ".." or canonical.startswith("../") or canonical == "." else canonical


def t0_hits(paths: Iterable[str], diff: str, prompt_files: Collection[str] = ()) -> list[GuardHit]:
    """T0 rules hit by the paths a decision will touch and by the current diff, sorted and unique.

    `prompt_files` are the modules that define a prompt constant (found by the caller, which does the I/O).
    A path that cannot be normalised into the repo is itself a T0 hit.
    """
    hits: set[GuardHit] = set()
    for path in paths:
        canonical = normalise(path)
        hits |= {GuardHit("unsafe-path", path)} if canonical is None else _path_hits(canonical, prompt_files)
    for change in _parse(diff):
        for path in change.paths:
            hits |= _path_hits(path, prompt_files)
            if is_product_module(path) and _count(_PROMPT, change.added + change.removed):
                hits.add(GuardHit("prompt", path))
            if path.startswith("tests/") and _weakens_tests(change):
                hits.add(GuardHit("test-weakening", path))
    return sorted(hits, key=lambda hit: (hit.rule, hit.path))


# File-name globs that look like secrets: the snapshot refuses them and the Codex sandbox denies reading them.
SECRET_GLOBS = (".env*", "*cookie*", "*.pem", "*.key", "id_rsa*")


def secret_like(paths: Iterable[str]) -> list[str]:
    """Paths whose file name looks like a secret, so they must never reach Codex (`.env*.example` is a template)."""
    found = []
    for path in paths:
        name = PurePosixPath(path).name.lower()
        if any(fnmatch(name, glob) for glob in SECRET_GLOBS) and not (name.startswith(".env") and name.endswith(".example")):
            found.append(path)
    return found
