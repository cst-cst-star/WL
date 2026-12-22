import shutil
import tempfile
from pathlib import Path

import pytest

from tests.judge_fakes import git, make_repo, write
from tools.judge.git import (
    branch_diff, git_dir, is_clean, listed_files, run_git, show_head, untracked_files, working_diff,
)
from tools.judge.models import JudgeError
from tools.judge.snapshot import snapshot


def test_snapshot_includes_uncommitted_edit(tmp_path):
    repo = make_repo(tmp_path / "repo", {"a.txt": "committed\n"})
    write(repo, "a.txt", "edited\n")
    with snapshot(repo) as snap:
        assert (snap.root / "a.txt").read_text() == "edited\n"


def test_snapshot_includes_untracked_file(tmp_path):
    repo = make_repo(tmp_path / "repo")
    write(repo, "new/module.py", "x = 1\n")
    with snapshot(repo) as snap:
        assert (snap.root / "new/module.py").read_text() == "x = 1\n"


def test_snapshot_excludes_ignored_files(tmp_path):
    repo = make_repo(tmp_path / "repo", {".gitignore": "outputs/\n.env\n"})
    write(repo, "outputs/x.json", "{}")
    write(repo, ".env", "API_KEY=never")
    with snapshot(repo) as snap:
        assert not (snap.root / "outputs").exists()
        assert not (snap.root / ".env").exists()
        assert (snap.root / ".gitignore").exists()


def test_snapshot_skips_deleted_tracked_file(tmp_path):
    repo = make_repo(tmp_path / "repo", {"a.txt": "a", "b.txt": "b"})
    (repo / "a.txt").unlink()
    with snapshot(repo) as snap:
        assert not (snap.root / "a.txt").exists() and (snap.root / "b.txt").exists()


def test_snapshot_handles_spaces_unicode_and_binary(tmp_path):
    repo = make_repo(tmp_path / "repo", {"my notes/é.md": "café\n"})
    write(repo, "data/blob.bin", b"\x00\xff\x10")
    with snapshot(repo) as snap:
        assert (snap.root / "my notes/é.md").read_text(encoding="utf-8") == "café\n"
        assert (snap.root / "data/blob.bin").read_bytes() == b"\x00\xff\x10"


def test_snapshot_refuses_secret_like_untracked_file(tmp_path):
    repo = make_repo(tmp_path / "repo")
    write(repo, "secrets/.env.prod", "TOKEN=x")
    with pytest.raises(JudgeError) as caught:
        with snapshot(repo):
            pass
    assert caught.value.failure.category == "security"
    assert "secrets/.env.prod" in caught.value.failure.message
    assert "TOKEN" not in caught.value.failure.message


def test_snapshot_dir_removed_after_exit_and_on_error(tmp_path):
    repo = make_repo(tmp_path / "repo")
    with snapshot(repo) as snap:
        kept = snap.root
    assert not kept.exists()
    with pytest.raises(RuntimeError):
        with snapshot(repo) as snap:
            kept = snap.root
            raise RuntimeError("boom")
    assert not kept.exists()


def test_run_git_outside_repo_is_a_data_error(tmp_path):
    with pytest.raises(JudgeError) as caught:
        run_git(tmp_path, "status")
    assert caught.value.failure.category == "data"


def test_git_queries(tmp_path):
    repo = make_repo(tmp_path / "repo", {"a.txt": "a\n"})
    assert is_clean(repo) and git_dir(repo) == repo / ".git"
    assert listed_files(repo) == ["a.txt"]
    git(repo, "checkout", "-q", "-b", "feat")
    write(repo, "a.txt", "b\n")
    write(repo, "new.txt", "n\n")
    assert not is_clean(repo)
    assert untracked_files(repo) == ["new.txt"]
    assert "+b" in working_diff(repo)
    assert show_head(repo, "a.txt") == "a\n" and show_head(repo, "missing.txt") is None
    git(repo, "commit", "-qam", "change")
    assert "+b" in branch_diff(repo, "main")


def test_snapshot_never_follows_symlinks(tmp_path):
    repo = make_repo(tmp_path / "repo", {".gitignore": ".env\n"})
    write(repo, ".env", "SECRET=1")
    (repo / "notes.txt").symlink_to(".env")
    (repo / "abs.txt").symlink_to(repo / ".env")
    with snapshot(repo) as snap:
        assert not (snap.root / "notes.txt").exists() and not (snap.root / "notes.txt").is_symlink()
        assert not (snap.root / "abs.txt").exists() and not (snap.root / "abs.txt").is_symlink()
        assert all("SECRET" not in p.read_text() for p in snap.root.rglob("*") if p.is_file())


def test_unreadable_file_is_a_resource_failure(tmp_path):
    repo = make_repo(tmp_path / "repo", {"a.txt": "a"})
    (repo / "a.txt").chmod(0)
    try:
        with pytest.raises(JudgeError) as caught:
            with snapshot(repo):
                pass
    finally:
        (repo / "a.txt").chmod(0o644)
    assert caught.value.failure.category == "resource"


def _replace_dir_with_symlink(repo, tmp_path):
    """A tracked dir/config.txt whose dir/ is swapped locally for a link to a private directory."""
    private = tmp_path / "private"
    private.mkdir()
    (private / "config.txt").write_text("PRIVATE-TOKEN-123")
    shutil.rmtree(repo / "dir")
    (repo / "dir").symlink_to(private, target_is_directory=True)


def test_parent_directory_symlink_refuses_the_whole_snapshot(tmp_path):
    repo = make_repo(tmp_path / "repo", {"dir/config.txt": "public\n", "a.txt": "a"})
    _replace_dir_with_symlink(repo, tmp_path)
    with pytest.raises(JudgeError) as caught:
        with snapshot(repo):
            pass
    failure = caught.value.failure
    assert failure.category == "security" and "dir/config.txt" in failure.message
    assert "PRIVATE" not in failure.message


def test_private_content_never_lands_in_any_snapshot(tmp_path):
    repo = make_repo(tmp_path / "repo", {"dir/config.txt": "public\n"})
    _replace_dir_with_symlink(repo, tmp_path)
    created = []
    real_mkdtemp = tempfile.mkdtemp
    try:
        tempfile.mkdtemp = lambda **kw: created.append(real_mkdtemp(**kw)) or created[-1]
        with pytest.raises(JudgeError):
            with snapshot(repo):
                pass
    finally:
        tempfile.mkdtemp = real_mkdtemp
    assert all(not Path(d).exists() for d in created)  # removed, and the refusal came before any copy


def test_committed_symlink_is_skipped_and_reported(tmp_path):
    repo = make_repo(tmp_path / "repo", {"README.md": "hi\n"})
    (repo / "link.md").symlink_to("README.md")
    git(repo, "add", "link.md")
    git(repo, "commit", "-qm", "link")
    with snapshot(repo) as snap:
        assert not (snap.root / "link.md").exists() and (snap.root / "README.md").exists()
        assert snap.skipped == ["link.md"]


def test_every_open_refuses_to_follow_symlinks(tmp_path, monkeypatch):
    import os
    from tools.judge import snapshot as snapshot_module

    repo = make_repo(tmp_path / "repo", {"deep/er/file.txt": "x"})
    flags = []
    real_open = os.open

    def spy(path, flag, *args, **kwargs):
        if path in {"deep", "er", "file.txt"}:  # only the repo's own components, not tempdir cleanup
            flags.append(flag)
        return real_open(path, flag, *args, **kwargs)

    monkeypatch.setattr(snapshot_module.os, "open", spy)
    with snapshot(repo):
        while_copying = list(flags)  # cleanup of the temp copy afterwards is not repo access
    assert len(while_copying) == 3 and all(flag & os.O_NOFOLLOW for flag in while_copying)


def test_tracked_dir_replaced_by_a_regular_file_is_a_deleted_path(tmp_path):
    repo = make_repo(tmp_path / "repo", {"dir/config.txt": "public\n", "a.txt": "a"})
    shutil.rmtree(repo / "dir")
    (repo / "dir").write_text("now a file")
    with snapshot(repo) as snap:
        assert (snap.root / "a.txt").exists() and snap.skipped == []


def test_snapshot_lists_files_and_hashes_their_content(tmp_path):
    repo = make_repo(tmp_path / "repo", {"b.py": "1\n", "a.py": "2\n"})
    with snapshot(repo) as snap:
        first = snap.sha256
        assert snap.files == ["a.py", "b.py"]
    with snapshot(repo) as snap:
        assert snap.sha256 == first
    write(repo, "a.py", "3\n")
    with snapshot(repo) as snap:
        assert snap.sha256 != first and len(first) == 64


def test_read_changed_never_follows_a_symlink(tmp_path):  # R09
    from tools.judge.context import read_changed

    repo = make_repo(tmp_path / "repo", {"a.py": "x = 1\n", "img.bin": b"\x00\x01", "latin.txt": b"caf\xe9"})
    (repo / "link.py").symlink_to("a.py")
    git(repo, "add", "link.py")
    with snapshot(repo) as snap:
        files = {f.path: f for f in read_changed(snap, ["a.py", "img.bin", "latin.txt", "link.py", "gone.py"])}
    assert files["a.py"].text == "x = 1\n"
    assert {p: f.skip_reason for p, f in files.items() if f.text is None} == {
        "img.bin": "binary", "latin.txt": "not utf-8", "link.py": "symlink or special file", "gone.py": "deleted"}


@pytest.mark.parametrize("path", ["../outside.txt", "a/../../outside.txt", "./a.py", "a//b.py"])
def test_read_no_follow_refuses_dot_and_empty_parts(tmp_path, path):  # mid-review #3
    from tools.judge.snapshot import read_no_follow

    repo = make_repo(tmp_path / "repo", {"a.py": "x\n", "a/b.py": "y\n"})
    (tmp_path / "outside.txt").write_text("private\n")
    assert read_no_follow(repo, path) is None
