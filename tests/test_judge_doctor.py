import pytest

from tests.judge_fakes import ALL_OK, install_fake_codex, make_repo
from tools.judge.codex import CodexSettings
from tools.judge.doctor import doctor
from tools.judge.preflight import PROBES


@pytest.fixture
def repo(tmp_path):
    return make_repo(tmp_path / "repo", {"app.py": "x = 1\n"})


def test_doctor_ok_exits_zero_and_lists_every_probe(repo, tmp_path, monkeypatch, capsys):
    install_fake_codex(tmp_path, monkeypatch, ["{}"])
    assert doctor(repo, CodexSettings.from_env(), live=False) == 0
    out = capsys.readouterr().out
    assert "codex-cli 0.0.0-fake" in out and str(tmp_path) in out
    assert all(probe in out for probe in PROBES) and "sandbox: ok" in out


def test_doctor_security_exits_three(repo, tmp_path, monkeypatch, capsys):
    install_fake_codex(tmp_path, monkeypatch, ["{}"], sandbox=ALL_OK.replace("deny_env=denied", "deny_env=open"))
    assert doctor(repo, CodexSettings.from_env(), live=False) == 3
    out = capsys.readouterr().out
    assert "deny_env" in out and "open" in out and "sandbox: security" in out


def test_doctor_unavailable_points_to_readme(repo, tmp_path, monkeypatch, capsys):
    install_fake_codex(tmp_path, monkeypatch, ["{}"], sandbox="", sandbox_exit=1)
    assert doctor(repo, CodexSettings.from_env(), live=False) == 3
    out = capsys.readouterr().out
    assert "sandbox: unavailable" in out and "README" in out and "AppArmor" in out


def test_doctor_reports_missing_codex(repo, tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("JUDGE_CODEX", str(tmp_path / "nope"))
    assert doctor(repo, CodexSettings.from_env(), live=False) == 3
    assert "codex is not installed" in capsys.readouterr().out


def test_live_passes_with_a_command_event_and_the_nonce(repo, tmp_path, monkeypatch, capsys):
    install_fake_codex(tmp_path, monkeypatch, [{"read_nonce": "with_event"}, '{"answer": "none"}'])
    assert doctor(repo, CodexSettings.from_env(), live=True) == 0
    assert "live: ok" in capsys.readouterr().out


def test_live_fails_when_no_command_event_even_if_answer_has_nonce(repo, tmp_path, monkeypatch, capsys):
    # A correct answer without an executed command is a self-report, not evidence (spike 10-23).
    install_fake_codex(tmp_path, monkeypatch, [{"read_nonce": "no_event"}])
    assert doctor(repo, CodexSettings.from_env(), live=True) == 3
    assert "live: failed" in capsys.readouterr().out


def test_live_is_skipped_when_the_sandbox_is_not_ok(repo, tmp_path, monkeypatch, capsys):
    install_fake_codex(tmp_path, monkeypatch, [{"read_nonce": "with_event"}], sandbox="", sandbox_exit=1)
    assert doctor(repo, CodexSettings.from_env(), live=True) == 3
    assert "live: skipped" in capsys.readouterr().out
