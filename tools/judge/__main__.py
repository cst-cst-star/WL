"""CLI: python -m tools.judge {check,quick,decide,review,doctor}. Run from the repository root.

One exit-code contract for decide and review: 0 passed/decided, 1 review failed (findings on stdout,
never anything else), 2 usage error, 3 hand to a human (escalation or error). The hooks (check, quick) always
exit 0.
"""
import argparse
import json
import logging
import sys
from pathlib import Path
from typing import Callable

from .check import check
from .codex import CodexSettings
from .errors import error_fields, record
from .decide import decide
from .doctor import doctor
from .quick import quick
from .models import JudgeError
from .review import review


ESCALATED = 3


def _guarded(repo: Path, command: str, run: Callable[[], int]) -> int:
    """An unexpected crash must not exit 1, which means 'review failed, findings on stdout'."""
    try:
        return run()
    except Exception as error:  # the command boundary: classify, report, escalate
        streak = record(repo, command, errored=True)
        print(json.dumps({"status": "error", "message": f"unexpected {type(error).__name__}", **error_fields(streak)}))
        logging.getLogger("tools.judge").error("command=%s outcome=error unexpected=%s", command, type(error).__name__)
        return ESCALATED


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m tools.judge", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("check", help="Stop hook: lint and tests, blocking the turn on failure (reads hook JSON on stdin)")
    commands.add_parser("quick", help="PostToolUse hook (trial): lint the one file just edited (reads hook JSON on stdin)")
    decide_cmd = commands.add_parser("decide", help="answer a decision point in a codex-mode stage")
    decide_cmd.add_argument("--spec", type=Path, required=True)
    decide_cmd.add_argument("--request", type=Path, required=True)
    review_cmd = commands.add_parser("review", help="review the committed branch at a checkpoint")
    review_cmd.add_argument("--spec", type=Path, required=True)
    review_cmd.add_argument("--base", default="main")
    review_cmd.add_argument("--checkpoint", choices=("mid", "final"), required=True)
    review_cmd.add_argument("--dispositions", type=Path, default=None,
                            help="rounds 2-3: JSON answering each stored blocking finding (fixed or declined)")
    doctor_cmd = commands.add_parser("doctor", help="show what the Codex sandbox enforces here (exit 0 only if ok)")
    doctor_cmd.add_argument("--live", action="store_true", help="also prove with one real model call that Codex reads files")
    args = parser.parse_args(argv)

    logging.basicConfig(level=logging.INFO, stream=sys.stderr, format="%(name)s %(levelname)s %(message)s")
    repo = Path.cwd()
    if args.command in ("check", "quick"):
        hook = check if args.command == "check" else quick
        try:
            hook_input = json.loads(sys.stdin.read() or "{}")
        except ValueError:
            hook_input = {}
        try:
            result = hook(repo, hook_input if isinstance(hook_input, dict) else {})
        except Exception as error:  # a hook must never break the turn; say so instead
            result = {"systemMessage": f"judge {args.command} could not run: unexpected {type(error).__name__}"}
        if result is not None:
            print(json.dumps(result))
        return 0  # a hook signals through its JSON, never through the exit code
    try:
        settings = CodexSettings.from_env()
    except JudgeError as error:
        print(f"judge: {error}", file=sys.stderr)
        return 2
    if args.command == "decide":
        return _guarded(repo, "decide", lambda: decide(repo, args.spec, args.request, settings))
    if args.command == "review":
        return _guarded(repo, "review", lambda: review(repo, args.spec, args.base, args.checkpoint, settings,
                                                               args.dispositions))
    if args.command == "doctor":
        return _guarded(repo, "doctor", lambda: doctor(repo, settings, args.live))
    return 2


if __name__ == "__main__":
    sys.exit(main())
