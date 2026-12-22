"""The CLI boundary: one exit-code contract for every command, and the Stop hook can never break a turn."""
import io
import json

import pytest

from tests.judge_fakes import make_repo
from tools.judge import __main__ as cli


@pytest.fixture
def repo(tmp_path, monkeypatch):
    repo = make_repo(tmp_path / "repo")
    monkeypatch.chdir(repo)
    return repo


def test_check_prints_the_block_and_exits_zero(repo, monkeypatch, capsys):
    monkeypatch.setattr(cli, "check", lambda _repo, hook: {"decision": "block", "reason": "pytest failed"})
    monkeypatch.setattr("sys.stdin", io.StringIO('{"session_id": "s"}'))
    assert cli.main(["check"]) == 0
    assert json.loads(capsys.readouterr().out)["decision"] == "block"


def test_check_survives_malformed_stdin(repo, monkeypatch, capsys):
    seen = {}
    monkeypatch.setattr(cli, "check", lambda _repo, hook: seen.update(hook=hook))
    monkeypatch.setattr("sys.stdin", io.StringIO("{not json"))
    assert cli.main(["check"]) == 0
    assert seen["hook"] == {} and capsys.readouterr().out == ""


def test_check_crash_never_fails_the_hook(repo, monkeypatch, capsys):
    def crash(_repo, hook):
        raise RuntimeError("boom")

    monkeypatch.setattr(cli, "check", crash)
    monkeypatch.setattr("sys.stdin", io.StringIO("{}"))
    assert cli.main(["check"]) == 0
    assert "could not run" in json.loads(capsys.readouterr().out)["systemMessage"]


def test_quick_is_a_hook_with_the_same_contract(repo, monkeypatch, capsys):
    seen = {}

    def quick(_repo, hook):
        seen.update(hook=hook)
        return {"decision": "block", "reason": "pyflakes app.py failed"}

    monkeypatch.setattr(cli, "quick", quick)
    monkeypatch.setattr("sys.stdin", io.StringIO('{"tool_input": {"file_path": "app.py"}}'))
    assert cli.main(["quick"]) == 0
    assert seen["hook"]["tool_input"] == {"file_path": "app.py"}
    assert json.loads(capsys.readouterr().out)["decision"] == "block"


def test_quick_crash_never_fails_the_hook(repo, monkeypatch, capsys):
    def crash(_repo, hook):
        raise RuntimeError("boom")

    monkeypatch.setattr(cli, "quick", crash)
    monkeypatch.setattr("sys.stdin", io.StringIO("[]"))
    assert cli.main(["quick"]) == 0
    assert "judge quick could not run" in json.loads(capsys.readouterr().out)["systemMessage"]


def test_review_arguments_are_wired(repo, monkeypatch):
    calls = []
    monkeypatch.setattr(cli, "review", lambda *args: calls.append(args) or 1)
    assert cli.main(["review", "--spec", "docs/s.md", "--checkpoint", "mid"]) == 1
    _repo, spec, base, checkpoint, _settings, dispositions = calls[0]
    assert (str(spec), base, checkpoint, dispositions) == ("docs/s.md", "main", "mid", None)
    cli.main(["review", "--spec", "docs/s.md", "--checkpoint", "mid", "--dispositions", "d.json"])
    assert str(calls[1][-1]) == "d.json"


@pytest.mark.parametrize("command", [
    ["review", "--spec", "s.md", "--checkpoint", "final"],
    ["decide", "--spec", "s.md", "--request", "r.json"],
])
def test_unexpected_crash_is_an_escalation_not_a_failed_review(repo, monkeypatch, capsys, command):
    def crash(*_args):
        raise OSError("disk full: /secret/path")

    monkeypatch.setattr(cli, command[0], crash)
    assert cli.main(command) == 3
    out = json.loads(capsys.readouterr().out)
    assert out["status"] == "error" and out["message"] == "unexpected OSError"
    assert "secret" not in json.dumps(out)


def test_repeated_crashes_tell_claude_to_stop_retrying(repo, monkeypatch, capsys):
    monkeypatch.setattr(cli, "review", lambda *_args: (_ for _ in ()).throw(OSError()))
    outputs = []
    for _ in range(2):
        cli.main(["review", "--spec", "s.md", "--checkpoint", "final"])
        outputs.append(json.loads(capsys.readouterr().out))
    assert [o["stop_retrying"] for o in outputs] == [False, True]


def test_doctor_runs_from_the_cli(repo, tmp_path, monkeypatch, capsys):
    from tests.judge_fakes import install_fake_codex

    install_fake_codex(tmp_path, monkeypatch, ["{}"])
    assert cli.main(["doctor"]) == 0
    assert "sandbox: ok" in capsys.readouterr().out
