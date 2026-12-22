"""A throwaway copy of the working tree for Codex to read: current edits included, ignored files never.

The repo directory holds .env and cookies.txt, so Codex never runs there. Copying only what git lists (tracked + untracked-but-not-ignored) keeps secrets out of the snapshot,
while still showing Codex uncommitted work, which a worktree at HEAD would hide.

Symlinks are never followed. Each path is opened one component at a time with O_NOFOLLOW relative to
the previous directory's file descriptor, so the kernel refuses a link at any level and nothing can be
swapped between a check and the copy (no TOCTOU window). A listed file under a symlinked directory is
an anomaly git never produces (e.g. a tracked dir/ replaced by a link to elsewhere) and refuses the whole
snapshot; a file that is itself a symlink is skipped and reported.

Codex's permission profile then confines it to this directory (spec 2026-10-26 §5); the snapshot keeps
secrets out of that directory in the first place.
"""
import errno
import hashlib
import os
import shutil
import stat
import tempfile
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterator

from .git import listed_files
from .guard import secret_like
from .models import JudgeError, JudgeFailure

_DIR_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | getattr(os, "O_CLOEXEC", 0)
_FILE_FLAGS = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | getattr(os, "O_CLOEXEC", 0)  # NONBLOCK: never hang on a FIFO
_SYMLINK_ERRNOS = {errno.ELOOP, errno.ENOTDIR}  # O_NOFOLLOW on a link; a link where a directory was expected


@dataclass
class Snapshot:
    root: Path
    skipped: list[str] = field(default_factory=list)  # files that are themselves symlinks or not regular files
    files: list[str] = field(default_factory=list)  # copied paths, sorted
    sha256: str = ""  # over the sorted (path, content) pairs: which code a run saw (run metadata)


class _Skip(Exception):
    """This listed path has nothing to copy (deleted on disk, or a symlink / special file itself)."""


def _fail(category: str, path: str, reason: str) -> JudgeError:
    # Paths and errno names only: file contents never reach an error message.
    return JudgeError(JudgeFailure(category=category, retryable=False, stage="snapshot", message=f"{path}: {reason}"))


def _open_file(repo_fd: int, path: str) -> int:
    """An fd for `path` under repo_fd, refusing a symlink at every component."""
    *parents, name = path.split("/")
    if any(part in ("", ".", "..") for part in (*parents, name)):  # git never lists these; a caller's path might
        raise _Skip
    fds = [repo_fd]
    try:
        for part in parents:
            try:
                fds.append(os.open(part, _DIR_FLAGS, dir_fd=fds[-1]))
            except FileNotFoundError:
                raise _Skip from None
            except OSError as error:
                if error.errno not in _SYMLINK_ERRNOS:
                    raise
                # ENOTDIR also means "a plain file where the directory was": the listed path is just gone.
                if not stat.S_ISLNK(os.stat(part, dir_fd=fds[-1], follow_symlinks=False).st_mode):
                    raise _Skip from None
                raise _fail("security", path, "a parent directory is a symlink; refusing the snapshot") from None
        try:
            return os.open(name, _FILE_FLAGS, dir_fd=fds[-1])
        except FileNotFoundError:
            raise _Skip from None
        except OSError as error:
            if error.errno == errno.ELOOP:
                raise _Skip(path) from None
            raise
    finally:
        for fd in fds[1:]:
            os.close(fd)


def _copy(repo_fd: int, path: str, root: Path) -> bytes:
    fd = _open_file(repo_fd, path)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise _Skip(path)
        target = root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        with os.fdopen(os.dup(fd), "rb") as source:
            content = source.read()
        target.write_bytes(content)
        return content
    finally:
        os.close(fd)


def read_no_follow(repo: Path, path: str) -> bytes | None:
    """A repo file's bytes, opened like the snapshot does: never through a symlink at any component.

    None for a deleted file, a file that is itself a symlink, or a non-regular file; a symlinked parent
    directory raises a security JudgeError.
    """
    repo_fd = os.open(repo, _DIR_FLAGS & ~os.O_NOFOLLOW)
    try:
        fd = _open_file(repo_fd, path)
    except _Skip:
        return None
    finally:
        os.close(repo_fd)
    with os.fdopen(fd, "rb") as source:
        return source.read() if stat.S_ISREG(os.fstat(source.fileno()).st_mode) else None


@contextmanager
def snapshot(repo: Path) -> Iterator[Snapshot]:
    files = listed_files(repo)
    secrets = secret_like(files)
    if secrets:
        raise JudgeError(JudgeFailure(
            category="security", retryable=False, stage="snapshot",
            message=f"secret-like files are not git-ignored: {', '.join(secrets)}",
        ))
    snap = Snapshot(root=Path(tempfile.mkdtemp(prefix="judge-")))
    repo_fd = os.open(repo, _DIR_FLAGS & ~os.O_NOFOLLOW)  # the repo root itself is the user's own choice
    digest = hashlib.sha256()
    try:
        for path in sorted(files):
            try:
                content = _copy(repo_fd, path, snap.root)
            except _Skip as skip:
                if skip.args:  # a symlink or special file, not a deleted one
                    snap.skipped.append(path)
            except JudgeError:
                raise
            except OSError as error:
                raise _fail("resource", path, f"cannot copy into the snapshot ({errno.errorcode.get(error.errno, type(error).__name__)})") from None
            else:
                snap.files.append(path)
                # The length prefix keeps the encoding unambiguous even when content holds NUL bytes.
                digest.update(path.encode("utf-8", "surrogateescape") + b"\0" + str(len(content)).encode() + b"\0" + content)
        snap.sha256 = digest.hexdigest()
        yield snap
    finally:
        os.close(repo_fd)
        shutil.rmtree(snap.root, ignore_errors=True)
