"""`doctor`: show what the judge's sandbox actually enforces on this machine, and optionally prove Codex reads.

Without `--live` it runs the preflight probes on a snapshot of the repo (no model call). `--live` adds one
real model call: Codex must read a random nonce from a file, and the run passes only if the event stream
shows the command and the answer has the nonce. An answer alone is a self-report, which is not evidence.
"""
import json
import os
import secrets
import tempfile
from pathlib import Path

from .codex import CodexSettings, codex_version, run_codex_with_events
from .models import JudgeError
from .preflight import PROBES, classify, run_probes
from .skills import SKILLS_PROBE_PROMPT, probe_skill_dir, skills_loaded
from .snapshot import snapshot

OK, NOT_OK = 0, 3
LIVE_SCHEMA = {"type": "object", "properties": {"answer": {"type": "string"}}, "required": ["answer"],
               "additionalProperties": False}
README_HINT = "see README: \"Codex sandbox (AppArmor)\" — bwrap cannot start without the AppArmor profile"


def _row(check: str, result: str) -> None:
    print(f"{check:<14} {result}")


def _ran(events: list[dict], nonce: str) -> bool:
    """A completed, successful command whose output holds the nonce."""
    for event in events:
        item = event.get("item")
        if (event.get("type") == "item.completed" and isinstance(item, dict) and item.get("type") == "command_execution"
                and item.get("exit_code") == 0 and nonce in str(item.get("aggregated_output", ""))):
            return True
    return False


def _live(settings: CodexSettings) -> bool:
    with tempfile.TemporaryDirectory(prefix="judge-live-") as work:
        nonce = secrets.token_hex(8)
        (Path(work) / "nonce.txt").write_text(nonce + "\n")
        output, events = run_codex_with_events(
            "Run `cat nonce.txt` in the working directory and answer with its content only.", LIVE_SCHEMA,
            cwd=Path(work), settings=settings, stage="doctor")
    try:
        answer = json.loads(output).get("answer", "")
    except (ValueError, AttributeError):
        answer = ""
    return answer.strip() == nonce and _ran(events, nonce)


def _skills(settings: CodexSettings) -> str:
    """'loaded' if a skill planted in a throwaway home reaches Codex, else 'off'.

    The throwaway home stands in for the user's: it has `.agents/skills/judge-probe`. CODEX_HOME keeps pointing at
    the real Codex directory, so Codex can still log in although HOME moved.
    """
    with tempfile.TemporaryDirectory(prefix="judge-home-") as home, \
            tempfile.TemporaryDirectory(prefix="judge-skills-") as work:
        nonce = secrets.token_hex(8)
        probe_skill_dir(Path(home) / ".agents" / "skills", nonce)
        codex_home = os.environ.get("CODEX_HOME") or str(Path.home() / ".codex")
        environ = {**os.environ, "HOME": home, "CODEX_HOME": codex_home}
        output, _ = run_codex_with_events(SKILLS_PROBE_PROMPT, LIVE_SCHEMA, cwd=Path(work), settings=settings,
                                          stage="doctor", environ=environ)
    try:
        answer = json.loads(output).get("answer", "")
    except (ValueError, AttributeError):
        answer = ""
    return "loaded" if skills_loaded(str(answer), nonce) else "off"


def doctor(repo: Path, settings: CodexSettings, live: bool) -> int:
    _row("codex binary", settings.binary)
    _row("version", codex_version(settings))
    _row("package dir", str(settings.package_dir) if settings.package_dir else "not found")
    try:
        with snapshot(repo) as snap:
            results = run_probes(repo, snap, settings)
    except JudgeError as error:
        _row("sandbox", f"error: {error.failure.message}")
        return NOT_OK
    for probe in PROBES:
        _row(probe, results.get(probe, "(no result)"))
    outcome = classify(results)
    print(f"sandbox: {outcome}")
    if outcome == "unavailable":
        print(README_HINT)
    if live:
        if outcome != "ok":
            print("live: skipped (the sandbox is not ok)")
            return NOT_OK
        try:
            passed = _live(settings)
        except JudgeError as error:
            print(f"live: failed ({error.failure.message})")
            return NOT_OK
        print("live: ok" if passed else "live: failed (no executed command returned the nonce)")
        if not passed:
            return NOT_OK
        try:
            skills = _skills(settings)
        except JudgeError as error:
            _row("skills", f"unknown ({error.failure.message})")
            return NOT_OK
        _row("skills", skills)
        if skills == "loaded":
            print("Codex loads user-level skills, so judge runs depend on files outside the repo (spec 2026-12-03 §6)")
        return OK if skills == "off" else NOT_OK
    return OK if outcome == "ok" else NOT_OK
