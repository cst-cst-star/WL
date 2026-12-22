import pytest

from tests.judge_fakes import install_fake_codex, make_repo
from tools.judge.codex import CodexSettings
from tools.judge.doctor import doctor
from tools.judge.skills import SKILLS_PROBE_PROMPT, probe_skill_dir, skills_loaded


@pytest.fixture
def repo(tmp_path):
    return make_repo(tmp_path / "repo", {"app.py": "x = 1\n"})


def test_probe_skill_carries_nonce_only_in_description(tmp_path):
    skill = probe_skill_dir(tmp_path, "c0ffee12")
    text = (skill / "SKILL.md").read_text()
    frontmatter = text.split("---")[1]
    lines = dict(line.split(":", 1) for line in frontmatter.strip().splitlines())
    assert lines["name"].strip() == "judge-probe"
    assert "c0ffee12" in lines["description"]
    assert text.count("c0ffee12") == 1
    assert "c0ffee12" not in SKILLS_PROBE_PROMPT


def test_loaded_only_when_answer_is_the_nonce():
    assert skills_loaded("abc", "abc") is True
    assert skills_loaded(" abc\n", "abc") is True
    assert skills_loaded("none", "abc") is False
    assert skills_loaded("xabcx", "abc") is False


def test_doctor_live_reports_skills_loaded_and_fails(repo, tmp_path, monkeypatch, capsys):
    install_fake_codex(tmp_path, monkeypatch, [{"read_nonce": "with_event"}, {"skills_probe": True}])
    monkeypatch.setenv("JUDGE_SKILLS", "inherit")  # without isolation, the planted skill reaches Codex
    assert doctor(repo, CodexSettings.from_env(), live=True) == 3
    out = capsys.readouterr().out
    assert "live: ok" in out
    assert any(line.split() == ["skills", "loaded"] for line in out.splitlines())


def test_doctor_live_reports_skills_off(repo, tmp_path, monkeypatch, capsys):
    # A Codex that does load $HOME/.agents/skills: the default isolation still keeps the probe out.
    install_fake_codex(tmp_path, monkeypatch, [{"read_nonce": "with_event"}, {"skills_probe": True}])
    assert doctor(repo, CodexSettings.from_env(), live=True) == 0
    assert any(line.split() == ["skills", "off"] for line in capsys.readouterr().out.splitlines())


def test_skills_probe_keeps_the_codex_login_dir(repo, tmp_path, monkeypatch, capsys):
    from tests.judge_fakes import calls
    log = install_fake_codex(tmp_path, monkeypatch, [{"read_nonce": "with_event"}, '{"answer": "none"}'])
    monkeypatch.delenv("CODEX_HOME", raising=False)
    doctor(repo, CodexSettings.from_env(), live=True)
    probe_call = calls(log)[-1]
    assert "CODEX_HOME" in probe_call["env"]
