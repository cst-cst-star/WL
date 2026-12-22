"""`decide`: answer one of Claude's decision points in a `codex` stage, or escalate it to the user.

Flow: mode check → guard (no model) → snapshot → Codex with web search → gates → settle → Decision log.
Every failure escalates; nothing defaults to an approval.
"""
import json
import logging
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path

from pydantic import ValidationError

from .ask import ask
from .codex import CodexSettings, log_fields, run_metadata
from .context import PromptContext, build_prompt, read_changed
from .errors import error_fields, record
from .git import changed_files, commit_exists, resolve, show_at, show_head, untracked_files, working_diff
from .guard import changed_paths, defines_prompt, normalise, t0_hits
from .ledger import append_entry, count_rejects, mode_line, parse_modes
from .models import DecisionRequest, DecisionVerdict, JudgeError, output_schema
from .policy import PolicyIds, load_ids
from .preflight import SandboxStatus, preflight
from .prompts import RULES_REF, SANDBOX_NOTES, Rules, fence, load_rules, retry_note
from .snapshot import read_no_follow, snapshot
from .validate import Settlement, parse_decision, settle

DECIDED, USAGE, ESCALATED = 0, 2, 3
POLICY_PATH = "docs/decision-policy.md"

log = logging.getLogger("tools.judge")


def _usage(message: str) -> int:
    print(f"judge decide: {message}", file=sys.stderr)
    return USAGE


def load_committed_policy(repo: Path) -> PolicyIds:
    """Policy IDs from the policy at the tip of main, so no branch or uncommitted edit can make a citation valid."""
    if not commit_exists(repo, RULES_REF):
        raise ValueError(f"there is no {RULES_REF!r} branch to read the rules from")
    text = show_at(repo, RULES_REF, POLICY_PATH)
    if text is None:
        raise ValueError(f"{POLICY_PATH} is not committed on {RULES_REF!r}")
    return load_ids(text)


def _prompt_modules(repo: Path, paths: set[str]) -> set[str]:
    """Python modules under analysis/ that define a prompt constant, now or at HEAD."""
    found = set()
    for path in filter(None, map(normalise, paths)):
        if not (path.startswith("analysis/") and path.endswith(".py")):
            continue
        current = (read_no_follow(repo, path) or b"").decode("utf-8", errors="replace")  # never through a link
        if defines_prompt(current) or defines_prompt(show_head(repo, path) or ""):
            found.add(path)
    return found


@dataclass
class _Run:
    """What one Codex consultation leaves behind for the command's output."""
    verdict: DecisionVerdict | None = None
    retries: int = 0
    skipped: list[str] = field(default_factory=list)
    context: PromptContext | None = None
    sandbox: SandboxStatus | None = None
    metadata: dict[str, str] = field(default_factory=dict)


def judge_request(repo: Path, request: DecisionRequest, spec_rel: str, spec_text: str, ids: PolicyIds,
                  settings: CodexSettings, run: _Run, rules: Rules) -> Settlement:
    """Guard first (no model), then Codex. Raises JudgeError; the caller turns that into an escalation.

    No mode check and no Decision log: decide() does those. The replay calls this directly with its own Rules.
    """
    if request.claude_tier == "T0":
        return Settlement("escalated", "T0", ["claude tier T0"])
    diff = working_diff(repo)
    # Untracked files too: the diff leaves out symlinks and secret-like names, but their paths still count.
    # Paths come from -z listings too: a diff header quotes names with '"', tabs or newlines.
    paths = {*request.touched_paths, *changed_paths(diff), *changed_files(repo), *untracked_files(repo)}
    hits = t0_hits(paths, diff, _prompt_modules(repo, paths))
    if hits:
        return Settlement("escalated", "T0", [f"guard: {hit.rule} {hit.path}" for hit in hits])
    rules_commit = rules.commit
    rules_text = rules.section()
    touched = frozenset(filter(None, map(normalise, request.touched_paths)))

    with snapshot(repo) as snap:
        # Known before Codex runs, so an error output still says which code and rules this run used.
        run.metadata = {**run_metadata(settings, snap.sha256, resolve(repo, "HEAD")), "rules_commit": rules_commit}
        # The spec is a mandatory section already; as a changed file it would only take budget twice.
        files = read_changed(snap, {path for path in filter(None, map(normalise, paths)) if path != spec_rel})
        run.sandbox = sandbox = preflight(repo, snap, settings)

        def prompt_for(errors: list[str]) -> str:
            fields = {"sandbox_note": SANDBOX_NOTES[sandbox], "rules_commit": rules_commit, "rules": rules_text, "request": fence(request.model_dump_json(indent=2)),
                      "spec": fence(spec_text), "diff": fence(diff), "retry_errors": retry_note(errors)}
            run.context = build_prompt("decide", fields, files, touched, settings.prompt_max_bytes,
                                       template_text=rules.templates.get("decide"))
            return run.context.prompt

        answer = ask(prompt_for, lambda raw: parse_decision(raw, request, ids), output_schema(DecisionVerdict),
                     cwd=snap.root, search=True, settings=settings, stage="decide")
    run.verdict, run.retries, run.skipped = answer.value, answer.retries, snap.skipped
    return settle(request, answer.value, [], prior_rejects=count_rejects(spec_text, request.question))


def decide(repo: Path, spec: Path, request_path: Path, settings: CodexSettings) -> int:
    started = time.monotonic()
    try:
        request = DecisionRequest.model_validate_json(request_path.read_text(encoding="utf-8"))
    except (OSError, ValidationError) as error:
        return _usage(f"invalid request {request_path}: {type(error).__name__}")
    try:
        spec_rel = spec.resolve().relative_to(repo.resolve()).as_posix()
        spec_text = spec.read_text(encoding="utf-8")
        ids = load_committed_policy(repo)
    except (OSError, ValueError, JudgeError) as error:
        return _usage(f"cannot read the spec or {POLICY_PATH}: {error}")

    run = _Run()
    failure = None
    try:
        committed = show_head(repo, spec_rel)
        if committed is None or mode_line(committed) != mode_line(spec_text):
            return _usage("commit the spec's Decision mode line before deciding")
        if parse_modes(committed)[request.stage] != "codex":
            return _usage(f"stage {request.stage!r} is in human mode: ask the user")
        settlement = judge_request(repo, request, spec_rel, spec_text, ids, settings, run, load_rules(repo))
    except JudgeError as error:
        failure = error.failure
        settlement = Settlement("escalated", request.claude_tier, ["judge failure"])

    verdict = run.verdict
    entry = append_entry(spec, request, verdict, settlement, failure)
    streak = record(repo, "decide", errored=failure is not None)
    print(json.dumps({
        "status": "error" if failure else settlement.status, "tier": settlement.tier, "entry": entry,
        "reasons": settlement.reasons, "verdict": verdict.model_dump() if verdict else None,
        "failure": failure.model_dump() if failure else None, "sandbox": run.sandbox, "snapshot_skipped": run.skipped,
        **(error_fields(streak) if failure else {}),
        **({"context_dropped": [item.model_dump() for item in run.context.dropped],
            "prompt_sha256": run.context.prompt_sha256, "prompt_bytes": run.context.prompt_bytes} if run.context else {}),
        **run.metadata,
    }, indent=2))
    known = {**run.metadata, **({"sandbox": run.sandbox} if run.sandbox else {})}
    if run.context:
        known.update(prompt_sha256=run.context.prompt_sha256, prompt_bytes=run.context.prompt_bytes,
                     dropped=len(run.context.dropped))
    log.info("command=decide stage=%s outcome=%s tier=%s retries=%d duration_ms=%d %s", request.stage,
             settlement.status, settlement.tier, run.retries, (time.monotonic() - started) * 1000, log_fields(known))
    return DECIDED if settlement.status == "decided" else ESCALATED
