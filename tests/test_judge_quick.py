import json

from tests.judge_fakes import make_repo, write
from tools.judge.quick import quick


class FakeRunner:
    def __init__(self, result=(0, "")):
        self.result = result
        self.calls = []

    def __call__(self, command, cwd):
        self.calls.append((command, cwd))
        return self.result


def edited(path, tool="Edit"):
    return {"tool_name": tool, "tool_input": {"file_path": str(path)}}


def frontend_repo(tmp_path):
    repo = make_repo(tmp_path / "repo", {"app.py": "x = 1\n", "frontend/package.json": "{}\n", "frontend/src/a.ts": "1\n"})
    (repo / "frontend" / "node_modules" / ".bin").mkdir(parents=True)
    return repo


def log_lines(repo):
    return [json.loads(line) for line in (repo / ".git" / "judge" / "quick-log.jsonl").read_text().splitlines()]


def test_python_file_gets_pyflakes_on_that_file_only(tmp_path):
    repo = frontend_repo(tmp_path)
    runner = FakeRunner()
    assert quick(repo, edited(repo / "app.py"), runner) is None
    (command, cwd), = runner.calls
    assert command[1:] == ["-m", "pyflakes", "app.py"] and cwd == repo


def test_frontend_ts_file_gets_eslint_from_inside_frontend(tmp_path):
    repo = frontend_repo(tmp_path)
    runner = FakeRunner()
    quick(repo, edited(repo / "frontend" / "src" / "a.ts", "Write"), runner)
    (command, cwd), = runner.calls
    assert command == [str(repo / "frontend" / "node_modules" / ".bin" / "eslint"), "src/a.ts"]
    assert cwd == repo / "frontend"


def test_failure_blocks_with_the_tool_file_and_output(tmp_path):
    repo = frontend_repo(tmp_path)
    result = quick(repo, edited(repo / "app.py"), FakeRunner((1, "app.py:1:1: undefined name 'y'")))
    assert result["decision"] == "block"
    assert "pyflakes app.py" in result["reason"] and "undefined name" in result["reason"]


def test_other_files_are_not_checked_or_logged(tmp_path):
    repo = frontend_repo(tmp_path)
    write(repo, "README.md", "x\n")
    runner = FakeRunner()
    for path in (repo / "README.md", repo / "frontend" / "package.json", tmp_path / "outside.py", repo / "gone.py"):
        assert quick(repo, edited(path), runner) is None
    assert runner.calls == [] and not (repo / ".git" / "judge" / "quick-log.jsonl").exists()


def test_frontend_file_without_toolchain_is_skipped(tmp_path):
    repo = frontend_repo(tmp_path)
    (repo / "frontend" / "node_modules" / ".bin").rmdir()
    runner = FakeRunner()
    assert quick(repo, edited(repo / "frontend" / "src" / "a.ts"), runner) is None
    assert runner.calls == []


def test_missing_or_malformed_input_is_ignored(tmp_path):
    repo = frontend_repo(tmp_path)
    runner = FakeRunner()
    for hook_input in ({}, {"tool_input": "x"}, {"tool_input": {"file_path": 3}}):
        assert quick(repo, hook_input, runner) is None
    assert runner.calls == []


def test_every_check_is_logged_for_the_trial_review(tmp_path):
    repo = frontend_repo(tmp_path)
    quick(repo, edited(repo / "app.py"), FakeRunner())
    quick(repo, edited(repo / "frontend" / "src" / "a.ts"), FakeRunner((1, "error")))
    first, second = log_lines(repo)
    assert first["file"] == "app.py" and first["tool"] == "pyflakes" and first["ok"] is True
    assert second["file"] == "frontend/src/a.ts" and second["tool"] == "eslint" and second["ok"] is False
    assert all(isinstance(entry["ms"], int) and entry["ms"] >= 0 and entry["ts"] for entry in (first, second))
