import dataclasses
import os
import time
from pathlib import Path

import pytest

from tests.judge_fakes import calls, install_fake_codex
from tools.judge.codex import CodexSettings, build_command, codex_env, codex_version, run_codex, sandbox_command
from tools.judge.guard import SECRET_GLOBS
from tools.judge.models import JudgeError

SCHEMA = {"type": "object", "properties": {}, "additionalProperties": False, "required": []}


def settings(timeout=10.0):
    """The fake codex installed via JUDGE_CODEX, with a test-sized timeout."""
    return dataclasses.replace(CodexSettings.from_env(), timeout=timeout, model=None)


def plain(binary="codex", model=None):
    return CodexSettings(binary=binary, timeout=300, model=model, package_dir=Path("/pkg"), prompt_max_bytes=300_000)


def failure_of(call):
    with pytest.raises(JudgeError) as caught:
        call()
    return caught.value.failure


def test_build_command_uses_the_judge_profile():
    command = build_command(plain(), cwd=Path("/snap"), schema_path=Path("/s.json"), output_path=Path("/o.json"), search=False)
    # Verified against codex-cli 0.164.0 (spec §5): the snapshot is not a git repo, hence --skip-git-repo-check.
    assert command[:7] == ["codex", "exec", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules", "-c"]
    assert "--sandbox" not in command and "read-only" not in command
    joined = " ".join(command)
    assert 'default_permissions="judge"' in joined and '"/pkg"="read"' in joined and "glob_scan_max_depth=16" in joined
    assert all(f'"**/{glob}"="deny"' in joined for glob in SECRET_GLOBS)
    assert 'shell_environment_policy.inherit="core"' in joined and "features.memories=false" in joined
    assert "project_doc_max_bytes=0" in joined
    assert command[-7:] == ["--cd", "/snap", "--output-schema", "/s.json", "-o", "/o.json", "-"]


def test_sandbox_command_shares_the_profile():
    exec_flags = build_command(plain(), cwd=Path("/snap"), schema_path=Path("/s"), output_path=Path("/o"), search=False)
    command = sandbox_command(plain(), Path("/snap"), "echo hi")
    assert command[:6] == ["codex", "sandbox", "-P", "judge", "-C", "/snap"]
    assert command[-4:] == ["--", "bash", "-c", "echo hi"]
    profile = command[6:-4]
    assert " ".join(profile) in " ".join(exec_flags)


def test_codex_env_keeps_only_the_allowlist():
    env = codex_env({"PATH": "/bin", "HOME": "/h", "https_proxy": "p", "OPENAI_API_KEY": "k", "DEEPSEEK_API_KEY": "k", "OTHER_X": "1"})
    assert env == {"PATH": "/bin", "HOME": "/h", "https_proxy": "p"}


def test_codex_process_never_sees_api_keys(tmp_path, monkeypatch):
    log = install_fake_codex(tmp_path, monkeypatch, ["{}"])
    monkeypatch.setenv("DEEPSEEK_API_KEY", "secret")
    run_codex("p", SCHEMA, cwd=tmp_path, search=False, settings=settings(), stage="t")
    env = calls(log)[0]["env"]
    assert "PATH" in env and not any(key.endswith("_API_KEY") for key in env)


def _install(tmp_path, monkeypatch, package_json):
    real = tmp_path / "pkg" / "bin" / "codex.js"
    real.parent.mkdir(parents=True)
    real.write_text("#!/bin/sh\n")
    real.chmod(0o755)
    if package_json is not None:
        (tmp_path / "pkg" / "package.json").write_text(package_json)
    (tmp_path / "bin").mkdir()
    os.symlink(real, tmp_path / "bin" / "codex")
    monkeypatch.setenv("JUDGE_CODEX", str(tmp_path / "bin" / "codex"))


def test_npm_package_dir_is_two_levels_above_the_real_binary(tmp_path, monkeypatch):
    _install(tmp_path, monkeypatch, '{"name": "@openai/codex"}')
    assert CodexSettings.from_env().package_dir == (tmp_path / "pkg").resolve()


@pytest.mark.parametrize("package_json", [None, '{"name": "something-else"}', "not json"])
def test_other_layouts_grant_only_the_binary_directory(tmp_path, monkeypatch, package_json):  # final review #3
    # e.g. ~/.cargo/bin/codex: the grandparent ~/.cargo holds credentials.toml and must not become readable
    _install(tmp_path, monkeypatch, package_json)
    assert CodexSettings.from_env().package_dir == (tmp_path / "pkg" / "bin").resolve()


def test_unresolvable_binary_fails_when_a_command_is_built(tmp_path, monkeypatch):
    monkeypatch.setenv("JUDGE_CODEX", "/no/such/codex")
    missing = CodexSettings.from_env()
    assert missing.package_dir is None
    failure = failure_of(lambda: run_codex("p", SCHEMA, cwd=tmp_path, search=False, settings=missing, stage="decide"))
    assert (failure.category, failure.retryable, failure.message) == ("resource", False, "codex is not installed")


@pytest.mark.parametrize("value", ["0", "-5", "abc", "1.5"])
def test_bad_prompt_budget_is_rejected(tmp_path, monkeypatch, value):
    install_fake_codex(tmp_path, monkeypatch, ["{}"])
    monkeypatch.setenv("JUDGE_PROMPT_MAX_BYTES", value)
    failure = failure_of(CodexSettings.from_env)
    assert (failure.category, failure.stage) == ("resource", "config")


def test_codex_version_reads_the_binary(tmp_path, monkeypatch):
    install_fake_codex(tmp_path, monkeypatch, ["{}"])
    assert codex_version(settings()) == "codex-cli 0.0.0-fake"
    assert codex_version(plain(binary=str(tmp_path / "nope"))) == "unknown"


def test_build_command_adds_search_and_model():
    command = build_command(plain(model="gpt-x"), cwd=Path("/snap"), schema_path=Path("/s.json"), output_path=Path("/o.json"), search=True)
    # --search is a top-level flag: `codex --search exec ...` (as an exec flag codex exits 2).
    assert command[:3] == ["codex", "--search", "exec"]
    assert command[-3:] == ["--model", "gpt-x", "-"] and command.count("--search") == 1


def test_settings_from_env(tmp_path, monkeypatch):
    install_fake_codex(tmp_path, monkeypatch, ["{}"])
    binary = os.environ["JUDGE_CODEX"]
    monkeypatch.delenv("JUDGE_TIMEOUT", raising=False)
    monkeypatch.delenv("JUDGE_MODEL", raising=False)
    monkeypatch.delenv("JUDGE_PROMPT_MAX_BYTES", raising=False)
    package_dir = Path(binary).resolve().parent  # the fake is not an npm package: its own directory only
    assert CodexSettings.from_env() == CodexSettings(
        binary=binary, timeout=300.0, model=None, package_dir=package_dir, prompt_max_bytes=600_000)
    monkeypatch.setenv("JUDGE_TIMEOUT", "12.5")
    monkeypatch.setenv("JUDGE_MODEL", "gpt-x")
    monkeypatch.setenv("JUDGE_PROMPT_MAX_BYTES", "1000")
    assert CodexSettings.from_env() == CodexSettings(
        binary=binary, timeout=12.5, model="gpt-x", package_dir=package_dir, prompt_max_bytes=1000)


@pytest.mark.parametrize("value", ["0", "-3", "soon", "inf", "nan"])
def test_settings_reject_bad_timeout(tmp_path, monkeypatch, value):
    install_fake_codex(tmp_path, monkeypatch, ["{}"])
    monkeypatch.setenv("JUDGE_TIMEOUT", value)
    failure = failure_of(CodexSettings.from_env)
    assert failure.category == "resource" and not failure.retryable


def test_run_codex_returns_output_and_sends_prompt_on_stdin(tmp_path, monkeypatch):
    log = install_fake_codex(tmp_path, monkeypatch, ['{"ok": true}'])
    out = run_codex("judge this", SCHEMA, cwd=tmp_path, search=False, settings=settings(), stage="decide")
    assert out == '{"ok": true}'
    [call] = calls(log)
    assert call["stdin"] == "judge this"
    assert call["argv"][:2] == ["exec", "--ephemeral"]


def test_missing_binary_is_resource_not_retryable(tmp_path):
    missing = plain(binary=str(tmp_path / "nope"))  # package_dir set, binary gone: Popen reports it
    failure = failure_of(lambda: run_codex("p", SCHEMA, cwd=tmp_path, search=False, settings=missing, stage="decide"))
    assert (failure.category, failure.retryable, failure.message) == ("resource", False, "codex is not installed")


def test_nonzero_exit_is_retryable_model_failure_without_stderr(tmp_path, monkeypatch):
    install_fake_codex(tmp_path, monkeypatch, [{"exit": 7}])
    failure = failure_of(lambda: run_codex("p", SCHEMA, cwd=tmp_path, search=False, settings=settings(), stage="decide"))
    assert (failure.category, failure.retryable) == ("model", True)
    assert "status 7" in failure.message and "secret-token" not in failure.message


def test_timeout_is_retryable(tmp_path, monkeypatch):
    install_fake_codex(tmp_path, monkeypatch, [{"sleep": 5}])
    failure = failure_of(lambda: run_codex("p", SCHEMA, cwd=tmp_path, search=False, settings=settings(0.5), stage="decide"))
    assert (failure.category, failure.retryable) == ("network", True)
    assert "timed out" in failure.message


def test_no_output_file_is_model_failure(tmp_path, monkeypatch):
    install_fake_codex(tmp_path, monkeypatch, [{"no_output": True}])
    failure = failure_of(lambda: run_codex("p", SCHEMA, cwd=tmp_path, search=False, settings=settings(), stage="decide"))
    assert (failure.category, failure.retryable, failure.message) == ("model", True, "codex wrote no output")


def test_timeout_kills_codex_child_processes(tmp_path, monkeypatch):
    marker = tmp_path / "grandchild-alive"
    install_fake_codex(tmp_path, monkeypatch, [{"spawn": 1.5, "marker": str(marker)}])
    failure_of(lambda: run_codex("p", SCHEMA, cwd=tmp_path, search=False, settings=settings(0.5), stage="decide"))
    time.sleep(2.5)
    assert not marker.exists()


def test_log_fields_are_one_line_and_mark_unknowns():
    from tools.judge.codex import log_fields

    line = log_fields({"sandbox": "ok", "codex_version": "codex 1\nfake=line", "model": "my model", "dropped": 2})
    assert "\n" not in line and "codex_version=codex_1_fake=line" in line and "model=my_model" in line
    assert "dropped=2" in line and "prompt_sha256=-" in line


def test_default_prompt_budget_is_600k(tmp_path, monkeypatch):
    install_fake_codex(tmp_path, monkeypatch, ["{}"])
    monkeypatch.delenv("JUDGE_PROMPT_MAX_BYTES", raising=False)
    assert CodexSettings.from_env().prompt_max_bytes == 600_000


def _skills_settings(skills: str) -> CodexSettings:
    return CodexSettings(binary="codex", timeout=300, model=None, package_dir=Path("/pkg"), prompt_max_bytes=1,
                         skills=skills)


def test_skills_off_hides_user_skill_dirs(tmp_path):
    from tools.judge.codex import codex_process_env
    env = codex_process_env({"HOME": "/home/u", "PATH": "/bin", "SECRET": "x"}, _skills_settings("off"), tmp_path)
    assert env["HOME"] == str(tmp_path)
    assert env["CODEX_HOME"] == "/home/u/.codex"  # Codex still finds its login
    assert "SECRET" not in env


def test_skills_off_keeps_an_explicit_codex_home(tmp_path):
    from tools.judge.codex import codex_process_env
    env = codex_process_env({"HOME": "/home/u", "CODEX_HOME": "/opt/codex"}, _skills_settings("off"), tmp_path)
    assert env["CODEX_HOME"] == "/opt/codex" and env["HOME"] == str(tmp_path)


def test_skills_inherit_keeps_environment(tmp_path):
    from tools.judge.codex import codex_process_env
    environ = {"HOME": "/home/u", "PATH": "/bin"}
    assert codex_process_env(environ, _skills_settings("inherit"), tmp_path) == codex_env(environ)


def test_skills_setting_defaults_to_off_and_rejects_unknown(tmp_path, monkeypatch):
    install_fake_codex(tmp_path, monkeypatch, ["{}"])
    monkeypatch.delenv("JUDGE_SKILLS", raising=False)
    assert CodexSettings.from_env().skills == "off"
    monkeypatch.setenv("JUDGE_SKILLS", "inherit")
    assert CodexSettings.from_env().skills == "inherit"
    monkeypatch.setenv("JUDGE_SKILLS", "maybe")
    failure = failure_of(CodexSettings.from_env)
    assert failure.category == "resource" and not failure.retryable


def test_run_metadata_records_skills(tmp_path, monkeypatch):
    from tools.judge.codex import run_metadata
    install_fake_codex(tmp_path, monkeypatch, ["{}"])
    assert run_metadata(_skills_settings("off"), "sha", "base")["skills"] == "off"


def test_exec_runs_codex_in_a_throwaway_home(tmp_path, monkeypatch):
    import json
    install_fake_codex(tmp_path, monkeypatch, [{"skills_probe": True}])
    home = tmp_path / "home"
    (home / ".agents" / "skills" / "p").mkdir(parents=True)
    (home / ".agents" / "skills" / "p" / "SKILL.md").write_text("---\nname: p\ndescription: code is n0nce\n---\n")
    monkeypatch.setenv("HOME", str(home))
    output = run_codex("q", SCHEMA, cwd=tmp_path, search=False, settings=settings(), stage="t")
    assert json.loads(output)["answer"] == "none"


def test_interrupt_kills_the_codex_process_group(monkeypatch):
    import subprocess as sp

    import tools.judge.codex as codex_mod

    class Interrupted:
        pid = 4242
        returncode = None

        def communicate(self, *args, **kwargs):
            raise KeyboardInterrupt

        def wait(self):
            return 0

    killed = []
    monkeypatch.setattr(sp, "Popen", lambda *a, **k: Interrupted())
    monkeypatch.setattr(codex_mod.os, "killpg", lambda pid, sig: killed.append(pid))
    with pytest.raises(KeyboardInterrupt):
        codex_mod._run_bounded(["codex"], "p", 5, "decide")
    assert killed == [4242]
