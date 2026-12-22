"""The project's Claude Code settings are part of the harness: pin the rules a quiet edit could drop."""
import json
from pathlib import Path

SETTINGS = Path(__file__).resolve().parents[1] / ".claude" / "settings.json"


def _settings():
    return json.loads(SETTINGS.read_text())


def test_secret_files_are_denied_to_the_read_tool():
    deny = _settings()["permissions"]["deny"]
    for rule in ("Read(./.env)", "Read(./.env.*)"):
        assert rule in deny


def test_stop_hook_runs_the_judge_check():
    commands = [hook["command"] for entry in _settings()["hooks"]["Stop"] for hook in entry["hooks"]]
    assert any(command.endswith("-m tools.judge check") for command in commands)


def test_post_edit_hook_runs_the_quick_check():
    entries = _settings()["hooks"]["PostToolUse"]
    commands = [hook["command"] for entry in entries if "Edit" in entry["matcher"] for hook in entry["hooks"]]
    assert any(command.endswith("-m tools.judge quick") for command in commands)
