from tests.judge_fakes import make_repo, write
from tools.judge.check import MAX_BLOCKS, check, fingerprint


class FakeRunner:
    """Stands in for pyflakes and pytest: returns scripted (code, output) per command name."""

    def __init__(self, lint=(0, ""), tests=(0, "5 passed"), frontend=None):
        self.results = {"pyflakes": lint, "pytest": tests, **(frontend or {})}
        self.commands = []

    def __call__(self, command, cwd):
        # [python, "-m", <tool>, ...] or [npm, "--prefix", "frontend", "run", <script>]
        name = command[-1] if command[0] == "npm" else command[2]
        self.commands.append(name)
        return self.results.get(name, (0, ""))


class RecordingRunner(FakeRunner):
    """Also keeps each full command, for tests about what a tool is asked to check."""

    def __init__(self):
        super().__init__()
        self.full = []

    def __call__(self, command, cwd):
        self.full.append(command)
        return super().__call__(command, cwd)


def hook(session="s1"):
    return {"session_id": session, "stop_hook_active": False}


def test_pass_is_silent_and_runs_lint_then_tests(tmp_path):
    repo = make_repo(tmp_path / "repo")
    runner = FakeRunner()
    assert check(repo, hook(), runner) is None
    assert runner.commands == ["pyflakes", "pytest"]


def test_lint_covers_every_listed_python_file(tmp_path):
    repo = make_repo(tmp_path / "repo", {"src/a.py": "x = 1\n", "gone.py": "x = 1\n"})
    write(repo, "new/b.py", "y = 1\n")  # untracked
    (repo / "gone.py").unlink()  # tracked, but deleted in the working tree
    runner = RecordingRunner()
    check(repo, hook(), runner)
    assert runner.full[0][3:] == ["new/b.py", "src/a.py"]


def test_repo_without_python_files_skips_lint(tmp_path):
    repo = make_repo(tmp_path / "repo", {"README.md": "hello\n"})
    runner = FakeRunner()
    assert check(repo, hook(), runner) is None
    assert runner.commands == ["pytest"]  # pyflakes without arguments would wait on stdin


def test_unchanged_tree_after_pass_is_skipped(tmp_path):
    repo = make_repo(tmp_path / "repo")
    runner = FakeRunner()
    check(repo, hook(), runner)
    check(repo, hook(), runner)
    assert runner.commands == ["pyflakes", "pytest"]


def test_edit_after_pass_reruns(tmp_path):
    repo = make_repo(tmp_path / "repo")
    runner = FakeRunner()
    check(repo, hook(), runner)
    write(repo, "README.md", "changed\n")
    check(repo, hook(), runner)
    assert runner.commands.count("pytest") == 2


def test_binary_untracked_file_changes_fingerprint(tmp_path):
    repo = make_repo(tmp_path / "repo")
    write(repo, "blob.bin", b"\x00\x01")
    before = fingerprint(repo)
    write(repo, "blob.bin", b"\x00\x02")
    assert fingerprint(repo) != before


def test_failure_blocks_with_trimmed_tail(tmp_path):
    repo = make_repo(tmp_path / "repo")
    output = "\n".join(f"line {i}" for i in range(100))
    result = check(repo, hook(), FakeRunner(tests=(1, output)))
    assert result["decision"] == "block"
    assert "pytest failed" in result["reason"]
    assert "line 99" in result["reason"] and "line 60" in result["reason"] and "line 59" not in result["reason"]


def test_lint_failure_skips_pytest(tmp_path):
    repo = make_repo(tmp_path / "repo")
    runner = FakeRunner(lint=(1, "x.py:1: undefined name"))
    result = check(repo, hook(), runner)
    assert runner.commands == ["pyflakes"] and "pyflakes failed" in result["reason"]


def test_fourth_failure_releases_with_system_message(tmp_path):
    repo = make_repo(tmp_path / "repo")
    runner = FakeRunner(tests=(1, "boom"))
    results = [check(repo, hook(), runner) for _ in range(MAX_BLOCKS + 1)]
    assert [r.get("decision") for r in results[:MAX_BLOCKS]] == ["block"] * MAX_BLOCKS
    assert "decision" not in results[-1] and "human" in results[-1]["systemMessage"]


def test_failing_check_is_rerun_even_if_tree_unchanged(tmp_path):
    repo = make_repo(tmp_path / "repo")
    runner = FakeRunner(tests=(1, "boom"))
    check(repo, hook(), runner)
    check(repo, hook(), runner)
    assert runner.commands.count("pytest") == 2


def test_pass_resets_block_count(tmp_path):
    repo = make_repo(tmp_path / "repo")
    failing, passing = FakeRunner(tests=(1, "boom")), FakeRunner()
    for _ in range(MAX_BLOCKS):
        check(repo, hook(), failing)
    check(repo, hook(), passing)
    write(repo, "README.md", "new failure\n")
    assert check(repo, hook(), failing)["decision"] == "block"


def test_sessions_have_separate_caps(tmp_path):
    repo = make_repo(tmp_path / "repo")
    runner = FakeRunner(tests=(1, "boom"))
    for _ in range(MAX_BLOCKS):
        check(repo, hook("s1"), runner)
    assert check(repo, hook("s2"), runner)["decision"] == "block"


def test_pass_in_one_session_skips_the_unchanged_tree_in_the_next(tmp_path):
    repo = make_repo(tmp_path / "repo")
    runner = FakeRunner()
    check(repo, hook("s1"), runner)
    assert check(repo, hook("s2"), runner) is None
    assert runner.commands == ["pyflakes", "pytest"]


def test_edit_after_another_sessions_pass_reruns(tmp_path):
    repo = make_repo(tmp_path / "repo")
    runner = FakeRunner()
    check(repo, hook("s1"), runner)
    write(repo, "README.md", "changed\n")
    check(repo, hook("s2"), runner)
    assert runner.commands.count("pytest") == 2


def test_corrupt_state_files_rerun_the_checks(tmp_path):
    repo = make_repo(tmp_path / "repo")
    state_dir = repo / ".git" / "judge"
    state_dir.mkdir()
    (state_dir / "check-passed.json").write_text("[1, 2]")
    (state_dir / "check-s1.json").write_text("not json")
    runner = FakeRunner(tests=(1, "boom"))
    assert check(repo, hook(), runner)["decision"] == "block"


def test_session_id_cannot_escape_the_state_dir(tmp_path):
    repo = make_repo(tmp_path / "repo")
    check(repo, hook("../../evil"), FakeRunner(tests=(1, "boom")))
    assert not (repo / "evil.json").exists() and not (tmp_path / "evil.json").exists()
    assert list((repo / ".git" / "judge").glob("check-*.json"))


def test_git_problem_reports_without_blocking(tmp_path):
    plain = tmp_path / "plain"
    plain.mkdir()
    result = check(plain, hook(), FakeRunner())
    assert "decision" not in result and "could not run" in result["systemMessage"]


def test_block_reason_lets_claude_stop_for_the_user(tmp_path):
    repo = make_repo(tmp_path / "repo")
    reason = check(repo, hook(), FakeRunner(tests=(1, "boom")))["reason"]
    assert "waiting for the user" in reason and "end the turn" in reason


def test_tracked_binary_edits_change_the_fingerprint(tmp_path):
    repo = make_repo(tmp_path / "repo", {"fixtures/blob.bin": b"\x00\x01\x02\x03"})
    write(repo, "fixtures/blob.bin", b"\x00\x09\x02\x03")
    first = fingerprint(repo)
    write(repo, "fixtures/blob.bin", b"\x00\x08\x02\x03")  # same size, different bytes
    assert fingerprint(repo) != first


def test_staged_and_unstaged_binary_states_differ(tmp_path):
    from tests.judge_fakes import git

    repo = make_repo(tmp_path / "repo", {"blob.bin": b"\x00\x01"})
    write(repo, "blob.bin", b"\x00\x02")
    git(repo, "add", "blob.bin")
    staged = fingerprint(repo)
    write(repo, "blob.bin", b"\x00\x03")
    assert fingerprint(repo) != staged


def test_binary_edit_after_a_pass_reruns_the_checks(tmp_path):
    repo = make_repo(tmp_path / "repo", {"blob.bin": b"\x00\x01"})
    runner = FakeRunner()
    write(repo, "blob.bin", b"\x00\x02")
    check(repo, hook(), runner)
    write(repo, "blob.bin", b"\x00\x03")
    check(repo, hook(), runner)
    assert runner.commands.count("pytest") == 2


def test_fingerprint_uses_full_blob_ids_not_abbreviated_ones(tmp_path, monkeypatch):
    """A binary diff shows only 'Binary files differ' plus blob ids; abbreviated ids (core.abbrev can be 4)
    could collide between two edits, so the fingerprint must hash full ids."""
    from tests.judge_fakes import git
    from tools.judge import check as check_module

    repo = make_repo(tmp_path / "repo", {"blob.bin": b"\x00\x01"})
    git(repo, "config", "core.abbrev", "4")
    write(repo, "blob.bin", b"\x00\x02")
    seen = []
    real_update = check_module.hashlib.sha256

    class Recorder:
        def __init__(self):
            self._h = real_update()

        def update(self, data):
            seen.append(data)
            self._h.update(data)

        def hexdigest(self):
            return self._h.hexdigest()

    monkeypatch.setattr(check_module.hashlib, "sha256", Recorder)
    fingerprint(repo)
    hashed = b"".join(seen).decode(errors="replace")
    blob = git(repo, "hash-object", "blob.bin").strip()
    assert blob in hashed  # the full 40-hex id of the working-tree bytes


# Frontend gate: typecheck, lint, vitest, run only when frontend/ changed since its last pass.

FRONTEND = ["typecheck", "lint", "test"]


def frontend_repo(tmp_path):
    repo = make_repo(tmp_path / "repo", {"README.md": "hello\n", "app.py": "x = 1\n", "frontend/package.json": "{}\n", "frontend/src/a.ts": "1\n"})
    (repo / "frontend" / "node_modules").mkdir()  # ignored by the real .gitignore; untracked here, outside the scope
    (repo / ".gitignore").write_text("frontend/node_modules/\n")
    return repo


def test_repo_without_frontend_runs_python_checks_only(tmp_path):
    repo = make_repo(tmp_path / "repo")
    runner = FakeRunner()
    assert check(repo, hook(), runner) is None
    assert runner.commands == ["pyflakes", "pytest"]


def test_frontend_checks_follow_the_python_checks(tmp_path):
    repo = frontend_repo(tmp_path)
    runner = FakeRunner()
    assert check(repo, hook(), runner) is None
    assert runner.commands == ["pyflakes", "pytest", *FRONTEND]


def test_python_only_edit_after_a_pass_skips_the_frontend(tmp_path):
    repo = frontend_repo(tmp_path)
    runner = FakeRunner()
    check(repo, hook(), runner)
    write(repo, "app.py", "x = 2\n")
    check(repo, hook(), runner)
    assert runner.commands == ["pyflakes", "pytest", *FRONTEND, "pyflakes", "pytest"]


def test_committing_python_changes_does_not_rerun_the_frontend(tmp_path):
    from tests.judge_fakes import git

    repo = frontend_repo(tmp_path)
    runner = FakeRunner()
    check(repo, hook(), runner)
    write(repo, "app.py", "x = 1\n")
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", "python only")
    check(repo, hook(), runner)
    assert runner.commands.count("typecheck") == 1


def test_frontend_edit_reruns_the_frontend_checks(tmp_path):
    repo = frontend_repo(tmp_path)
    runner = FakeRunner()
    check(repo, hook(), runner)
    write(repo, "frontend/src/a.ts", "2\n")
    check(repo, hook(), runner)
    assert runner.commands.count("typecheck") == 2


def test_untracked_frontend_file_reruns_the_frontend_checks(tmp_path):
    repo = frontend_repo(tmp_path)
    runner = FakeRunner()
    check(repo, hook(), runner)
    write(repo, "frontend/src/new.ts", "3\n")
    check(repo, hook(), runner)
    assert runner.commands.count("test") == 2


def test_frontend_failure_blocks_with_its_script_name(tmp_path):
    repo = frontend_repo(tmp_path)
    runner = FakeRunner(frontend={"typecheck": (2, "a.ts(1,1): error TS2322")})
    result = check(repo, hook(), runner)
    assert result["decision"] == "block"
    assert "frontend typecheck failed" in result["reason"] and "TS2322" in result["reason"]
    assert runner.commands == ["pyflakes", "pytest", "typecheck"]


def test_after_a_frontend_failure_only_the_frontend_reruns(tmp_path):
    repo = frontend_repo(tmp_path)
    check(repo, hook(), FakeRunner(frontend={"test": (1, "1 failed")}))
    runner = FakeRunner()
    assert check(repo, hook(), runner) is None
    assert runner.commands == FRONTEND


def test_missing_frontend_toolchain_says_so_without_blocking(tmp_path):
    repo = frontend_repo(tmp_path)
    (repo / "frontend" / "node_modules").rmdir()
    runner = FakeRunner()
    result = check(repo, hook(), runner)
    assert "decision" not in result and "npm --prefix frontend ci" in result["systemMessage"]
    assert runner.commands == ["pyflakes", "pytest"]
    assert "npm --prefix frontend ci" in check(repo, hook(), runner)["systemMessage"]  # not recorded as a pass


def test_pass_resets_the_cap_to_a_full_allowance(tmp_path):
    repo = make_repo(tmp_path / "repo")
    failing = FakeRunner(tests=(1, "boom"))
    check(repo, hook(), failing)
    check(repo, hook(), FakeRunner())
    write(repo, "README.md", "new failure\n")
    results = [check(repo, hook(), failing) for _ in range(MAX_BLOCKS)]
    assert [r.get("decision") for r in results] == ["block"] * MAX_BLOCKS


def test_run_command_returns_the_exit_code_and_both_streams(tmp_path):
    import sys

    from tools.judge.check import run_command

    script = "import sys; print('to-out'); print('to-err', file=sys.stderr); sys.exit(3)"
    code, output = run_command([sys.executable, "-c", script], tmp_path)
    assert code == 3 and isinstance(output, str)
    assert output.index("to-out") < output.index("to-err")


def test_run_command_reports_a_missing_program_as_a_failure(tmp_path):
    from tools.judge.check import run_command

    code, output = run_command(["no-such-program"], tmp_path)
    assert code == 127 and "no-such-program could not start" in output
