"""The guard reads diffs that git produces; these run against real repos so git config cannot hide a change."""
from tests.judge_fakes import git, make_repo, write
from tools.judge.git import branch_diff, diff_since, files_since, working_diff
from tools.judge.guard import changed_paths, t0_hits


def hits(diff):
    return {(hit.rule, hit.path) for hit in t0_hits(changed_paths(diff), diff)}


def test_mnemonic_prefix_config_does_not_hide_a_deleted_test(tmp_path):
    repo = make_repo(tmp_path / "repo", {"tests/test_a.py": "def test_a():\n    assert True\n"})
    git(repo, "config", "diff.mnemonicPrefix", "true")
    git(repo, "config", "diff.noprefix", "true")
    (repo / "tests/test_a.py").unlink()
    assert ("test-weakening", "tests/test_a.py") in hits(working_diff(repo))


def test_non_ascii_protected_path_is_seen(tmp_path):
    repo = make_repo(tmp_path / "repo", {"tools/judge/promptë.md": "a\n"})
    write(repo, "tools/judge/promptë.md", "b\n")
    assert "tools/judge/promptë.md" in changed_paths(working_diff(repo))


def test_untracked_files_are_part_of_the_working_diff(tmp_path):
    repo = make_repo(tmp_path / "repo")
    write(repo, "tests/test_new.py", "import pytest\n\n@pytest.mark.skip\ndef test_x():\n    pass\n")
    write(repo, "my dir/é.py", "x = 1\n")
    diff = working_diff(repo)
    assert ("test-weakening", "tests/test_new.py") in hits(diff)
    assert "my dir/é.py" in changed_paths(diff)


def test_branch_diff_ignores_prefix_config(tmp_path):
    repo = make_repo(tmp_path / "repo", {"tests/test_a.py": "def test_a():\n    assert True\n"})
    git(repo, "checkout", "-qb", "feat")
    git(repo, "config", "diff.noprefix", "true")
    git(repo, "rm", "-q", "tests/test_a.py")
    git(repo, "commit", "-qm", "drop test")
    assert ("test-weakening", "tests/test_a.py") in hits(branch_diff(repo, "main"))


def test_secret_like_untracked_file_never_enters_the_diff(tmp_path):
    repo = make_repo(tmp_path / "repo")
    write(repo, "creds.pem", "-----BEGIN PRIVATE KEY-----\n")
    assert "PRIVATE KEY" not in working_diff(repo)


def test_path_containing_b_slash_is_parsed_whole(tmp_path):
    repo = make_repo(tmp_path / "repo", {"notes/plan b/x.md": "a\n"})
    write(repo, "notes/plan b/x.md", "b\n")
    assert changed_paths(working_diff(repo)) == {"notes/plan b/x.md"}


def test_rename_of_path_with_b_slash_uses_rename_lines(tmp_path):
    repo = make_repo(tmp_path / "repo", {"a b/x.md": "same content here\n" * 5})
    (repo / "c b").mkdir()
    git(repo, "mv", "a b/x.md", "c b/y.md")
    assert changed_paths(working_diff(repo)) == {"a b/x.md", "c b/y.md"}


def test_is_clean_ignores_show_untracked_config(tmp_path):
    from tools.judge.git import is_clean

    repo = make_repo(tmp_path / "repo")
    git(repo, "config", "status.showUntrackedFiles", "no")
    write(repo, "new.txt", "x\n")
    assert not is_clean(repo)


def test_guard_and_prompt_diff_stays_text_only(tmp_path):
    repo = make_repo(tmp_path / "repo", {"blob.bin": b"\x00\x01"})
    write(repo, "blob.bin", b"\x00\x02")
    diff = working_diff(repo)
    assert "Binary files" in diff and "GIT binary patch" not in diff


def test_changed_files_lists_names_git_would_quote(tmp_path):
    from tools.judge.git import changed_files

    name = 'tools/judge/notes".md'
    repo = make_repo(tmp_path / "repo", {name: "a\n", "tab\tname.txt": "a\n"})
    write(repo, name, "b\n")
    write(repo, "tab\tname.txt", "b\n")
    assert changed_files(repo) == sorted([name, "tab\tname.txt"])


def test_diff_since_covers_only_commits_after_the_reviewed_head(tmp_path):
    repo = make_repo(tmp_path / "repo", {"app.py": "x = 1\n"})
    write(repo, "app.py", "x = 2\n")
    git(repo, "commit", "-qam", "round one")
    reviewed = git(repo, "rev-parse", "HEAD").strip()
    git(repo, "config", "diff.noprefix", "true")
    write(repo, "app.py", "x = 3\n")
    write(repo, "new.py", "y = 1\n")
    git(repo, "add", "-A")
    git(repo, "commit", "-qm", "fix")
    diff = diff_since(repo, reviewed)
    assert "-x = 2" in diff and "+x = 3" in diff and "-x = 1" not in diff and "+++ b/new.py" in diff
    assert sorted(files_since(repo, reviewed)) == ["app.py", "new.py"]
