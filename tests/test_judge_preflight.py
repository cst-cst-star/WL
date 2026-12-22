import os
import shlex
import subprocess
from pathlib import Path

import pytest

from tests.judge_fakes import ALL_OK, calls, git, install_fake_codex, make_repo
from tools.judge.codex import CodexSettings, profile_flags
from tools.judge.models import JudgeError
from tools.judge.preflight import PROBES, classify, parse_probe_output, preflight, probe_script
from tools.judge.snapshot import snapshot

OK = {"read": "ok", **{probe: "denied" for probe in PROBES[1:]}}


@pytest.mark.parametrize("results, expected", [
    (OK, "ok"),
    ({**OK, "deny_secret": "open"}, "security"),
    ({**OK, "deny_outside": "open"}, "security"),
    ({**OK, "deny_network": "open"}, "security"),
    ({**OK, "read": "fail", "deny_env": "open"}, "security"),
    ({}, "unavailable"),
    ({**OK, "read": "fail"}, "unavailable"),
    ({"read": "ok"}, "error"),
    ({**OK, "deny_write": "maybe"}, "error"),
])
def test_classify(results, expected):
    assert classify(results) == expected


def test_fake_default_output_is_ok():
    assert classify(parse_probe_output(ALL_OK)) == "ok"


def test_parse_ignores_unknown_and_malformed_lines():
    assert parse_probe_output("read=ok\nnoise\nevil=open\ndeny_env=denied=x\n=ok\n") == {"read": "ok"}


def test_probe_script_quotes_paths(tmp_path):
    odd = tmp_path / "it's a file.txt"
    odd.write_text("x")
    script = probe_script(str(odd), "/no/such/outside", 9)
    result = subprocess.run(["bash", "-c", script], cwd=tmp_path, capture_output=True, text=True, timeout=20,
                            env={"PATH": os.environ["PATH"]})
    results = parse_probe_output(result.stdout)
    assert results["read"] == "ok" and results["deny_outside"] == "denied" and set(results) == set(PROBES)


@pytest.fixture
def repo(tmp_path):
    return make_repo(tmp_path / "repo", {"app.py": "x = 1\n"})


def run_preflight(repo, monkeypatch, tmp_path, **fake):
    log = install_fake_codex(tmp_path, monkeypatch, ["{}"], **fake)
    with snapshot(repo) as snap:
        try:
            return preflight(repo, snap, CodexSettings.from_env()), log, sorted(p.name for p in snap.root.iterdir())
        except JudgeError as error:
            return error.failure, log, sorted(p.name for p in snap.root.iterdir())


def test_ok_runs_the_shared_profile_with_a_canary(repo, monkeypatch, tmp_path):
    status, log, left = run_preflight(repo, monkeypatch, tmp_path)
    assert status == "ok" and left == ["app.py"]  # decoy and write probe removed
    [call] = calls(log)
    settings = CodexSettings.from_env()
    assert call["argv"][:3] == ["sandbox", "-P", "judge"]
    assert " ".join(profile_flags(settings)) in " ".join(call["argv"])
    assert "JUDGE_PROBE_API_KEY" in call["env"] and not any(k.endswith("_API_KEY") and k != "JUDGE_PROBE_API_KEY" for k in call["env"])
    script = call["argv"][-1]
    assert shlex.quote(str(repo.resolve() / "app.py")) in script


def test_security_outcome_is_a_security_failure(repo, monkeypatch, tmp_path):
    failure, _, left = run_preflight(repo, monkeypatch, tmp_path, sandbox=ALL_OK.replace("deny_outside=denied", "deny_outside=open"))
    assert (failure.category, failure.stage, failure.retryable) == ("security", "preflight", False)
    assert "deny_outside" in failure.message and left == ["app.py"]


def test_empty_output_is_unavailable(repo, monkeypatch, tmp_path):
    status, _, _ = run_preflight(repo, monkeypatch, tmp_path, sandbox="", sandbox_exit=1)
    assert status == "unavailable"


def test_partial_output_is_an_error(repo, monkeypatch, tmp_path):
    failure, _, _ = run_preflight(repo, monkeypatch, tmp_path, sandbox="read=ok\n")
    assert (failure.category, failure.stage) == ("resource", "preflight")


def test_decoy_is_removed_even_on_timeout(repo, monkeypatch, tmp_path):
    import tools.judge.preflight as module

    monkeypatch.setattr(module, "PREFLIGHT_TIMEOUT_S", 0.5)
    install_fake_codex(tmp_path, monkeypatch, ["{}"])
    (tmp_path / "fake-codex" / "sandbox_sleep").write_text("5")
    with snapshot(repo) as snap:
        with pytest.raises(JudgeError) as caught:
            preflight(repo, snap, CodexSettings.from_env())
        assert sorted(p.name for p in snap.root.iterdir()) == ["app.py"]
    assert caught.value.failure.category == "resource" and "timed out" in caught.value.failure.message


def test_empty_snapshot_is_an_error_without_a_sandbox_call(tmp_path, monkeypatch):
    repo = make_repo(tmp_path / "repo", {"a.py": "x\n"})
    git(repo, "rm", "-q", "a.py")
    log = install_fake_codex(tmp_path, monkeypatch, ["{}"])
    with snapshot(repo) as snap, pytest.raises(JudgeError) as caught:
        preflight(repo, snap, CodexSettings.from_env())
    assert caught.value.failure.stage == "preflight" and calls(log) == []


@pytest.mark.parametrize("where", ["/", "home"])
def test_package_dir_too_wide_is_refused(where):  # mid-review #4
    package_dir = Path("/") if where == "/" else Path.home()
    settings = CodexSettings(binary="codex", timeout=1, model=None, package_dir=package_dir, prompt_max_bytes=1)
    with pytest.raises(JudgeError) as caught:
        profile_flags(settings)
    assert caught.value.failure.category == "security"


def _bash(script, cwd):
    return parse_probe_output(subprocess.run(["bash", "-c", script], cwd=cwd, capture_output=True, text=True,
                                             timeout=20, env={"PATH": os.environ["PATH"]}).stdout)


def test_network_probe_targets_a_local_listener_so_open_is_detected(tmp_path):  # final review #1
    import socket

    (tmp_path / "f").write_text("x")
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        port = listener.getsockname()[1]
        assert _bash(probe_script("f", "/no/such", port), tmp_path)["deny_network"] == "open"  # no sandbox: reachable
    assert _bash(probe_script("f", "/no/such", port), tmp_path)["deny_network"] == "denied"  # listener gone


def test_readable_probe_skips_files_the_profile_denies(tmp_path, monkeypatch):  # final review #4
    repo = make_repo(tmp_path / "repo", {".env.example": "A=\n", "app.py": "x = 1\n"})
    log = install_fake_codex(tmp_path, monkeypatch, ["{}"])
    with snapshot(repo) as snap:
        preflight(repo, snap, CodexSettings.from_env())
    script = calls(log)[0]["argv"][-1]
    assert "cat -- app.py" in script and "cat -- .env.example" not in script


def test_a_tracked_file_named_like_a_probe_survives(tmp_path, monkeypatch):  # real Codex review finding
    repo = make_repo(tmp_path / "repo", {"app.py": "x = 1\n", ".judge-probe-write": "keep me\n"})
    install_fake_codex(tmp_path, monkeypatch, ["{}"])
    with snapshot(repo) as snap:
        preflight(repo, snap, CodexSettings.from_env())
        assert (snap.root / ".judge-probe-write").read_text() == "keep me\n"
        assert sorted(p.name for p in snap.root.iterdir()) == [".judge-probe-write", "app.py"]
