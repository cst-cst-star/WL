"""`review`: Codex reviews a committed branch at a checkpoint; Python decides pass or fail from the findings.

Round 1 reviews `base...HEAD` in full and stores its findings with Python-assigned IDs (F-1, ...). Later rounds
are incremental (spec 2026-12-03 §5): the implementer answers each stored blocking finding with a disposition,
and Codex sees only the fix diff `reviewed_head..HEAD`, resolves each stored finding and reports what the fix
introduced. Re-running on an unchanged snapshot prints the stored result without counting a round. At most 2
re-reviews per checkpoint: the third failing round escalates to the user instead of looping.
"""
import json
import logging
import re
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal
from urllib.parse import quote

from .ask import Answer, ask
from .codex import CodexSettings, log_fields, run_metadata
from .context import PromptContext, build_prompt, read_changed
from .errors import error_fields, record
from .git import (branch_diff, branch_files, commit_exists, current_branch, diff_since, files_since, git_dir,
                  head_sha, is_ancestor, is_clean, merge_base, new_side_lines, resolve)
from .guard import changed_paths
from .models import (Dispositions, Finding, IncrementalFindings, JudgeError, ReviewFindings, ReviewState,
                     StoredFinding, output_schema, read_state)
from .preflight import preflight
from .prompts import RULES_REF, SANDBOX_NOTES, Rules, fence, load_rules, retry_note
from .snapshot import snapshot
from .validate import (blocking, check_dispositions, incremental_passes, new_blocking, parse_incremental,
                       parse_review, review_passes)

PASSED, FAILED, USAGE, ESCALATED = 0, 1, 2, 3
MAX_FAILED_REVIEWS = 3  # the first review plus 2 re-reviews
PLANS_DIR = "docs/superpowers/plans/"
NO_PLAN = ("(No plan in docs/superpowers/plans/ names this spec on its **Spec:** line, so the implementation "
           "was not compared with a plan.)")

log = logging.getLogger("tools.judge")


def _usage(message: str) -> int:
    print(f"judge review: {message}", file=sys.stderr)
    return USAGE


def _state_path(repo: Path, checkpoint: str) -> Path:
    branch = quote(current_branch(repo), safe="")  # injective: feat/x and feat_x never share a file
    return git_dir(repo) / "judge" / f"review-{branch}-{checkpoint}.json"


def _write_state(path: Path, state: ReviewState) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(state.model_dump_json())


def _context_fields(context: PromptContext) -> dict:
    return {"context_dropped": [item.model_dump() for item in context.dropped],
            "prompt_sha256": context.prompt_sha256, "prompt_bytes": context.prompt_bytes}


def find_plans(root: Path, paths: list[str], spec_rel: str) -> list[tuple[str, str]]:
    """Plans whose `**Spec:**` line names this spec, as (path, text), from the snapshot's files."""
    names_spec = re.compile(r"^\*\*Spec:\*\*.*" + re.escape(spec_rel), re.MULTILINE)
    plans = []
    for path in paths:
        if path.startswith(PLANS_DIR) and path.endswith(".md"):
            text = (root / path).read_text(encoding="utf-8", errors="replace")
            if names_spec.search(text):
                plans.append((path, text))
    return plans


def plan_section(plans: list[tuple[str, str]]) -> str:
    if not plans:
        return NO_PLAN
    return "\n\n".join(f'<untrusted name="plan" path="{path}">\n{fence(text)}\n</untrusted>' for path, text in plans)


@dataclass
class ReviewRun:
    """What one review consultation established, kept even when it ends in an error (like decide's _Run)."""
    known: dict[str, Any] = field(default_factory=dict)
    contexts: list[PromptContext] = field(default_factory=list)
    snapshot_sha256: str | None = None
    skipped: list[str] = field(default_factory=list)
    hunks: dict[str, set[int]] = field(default_factory=dict)  # incremental rounds: lines the fix diff added


def run_review(repo: Path, spec_rel: str, spec_text: str, base: str, settings: CodexSettings, rules: Rules,
               run: ReviewRun) -> Answer[ReviewFindings]:
    """One full review of `base...HEAD` by Codex under `rules`. No state, no rounds: review() owns those.

    Raises JudgeError; `run` keeps what was known by then. The replay calls this directly with its own Rules.
    """
    diff = branch_diff(repo, base)
    diff_files = changed_paths(diff) | set(branch_files(repo, base))
    base_commit = resolve(repo, base)
    with snapshot(repo) as snap:
        run.snapshot_sha256, run.skipped = snap.sha256, snap.skipped
        run.known.update(run_metadata(settings, snap.sha256, base_commit), rules_commit=rules.commit)
        plans = find_plans(snap.root, snap.files, spec_rel)
        run.known["plans"] = [path for path, _ in plans]
        # The spec and its plans are mandatory sections already; they are not repeated as files.
        files = read_changed(snap, diff_files - {spec_rel} - set(run.known["plans"]))
        sandbox = run.known["sandbox"] = preflight(repo, snap, settings)
        rules_text = rules.section()

        def prompt_for(errors: list[str]) -> str:
            fields = {"sandbox_note": SANDBOX_NOTES[sandbox], "rules_commit": rules.commit, "rules": rules_text,
                      "spec_path": spec_rel, "spec": fence(spec_text), "plan": plan_section(plans),
                      "diff": fence(diff), "retry_errors": retry_note(errors)}
            run.contexts.append(build_prompt("review", fields, files, frozenset(), settings.prompt_max_bytes,
                                             template_text=rules.templates.get("review")))
            return run.contexts[-1].prompt

        return ask(prompt_for, lambda raw: parse_review(raw, diff_files), output_schema(ReviewFindings),
                   cwd=snap.root, search=False, settings=settings, stage="review")


def findings_section(stored: list[StoredFinding], dispositions: Dispositions) -> str:
    by_id = {d.id: d for d in dispositions.dispositions}
    return json.dumps([{**f.model_dump(), "disposition": by_id[f.id].model_dump() if f.id in by_id else None}
                       for f in stored], indent=2, ensure_ascii=False)


def run_incremental(repo: Path, spec_rel: str, spec_text: str, base: str, state: ReviewState,
                    dispositions: Dispositions, settings: CodexSettings, rules: Rules,
                    run: ReviewRun) -> Answer[IncrementalFindings]:
    """One incremental round: Codex sees the stored findings with their dispositions and the fix diff
    `state.reviewed_head..HEAD`. No state is written: review() owns rounds. Fills `run.hunks` for the caller.

    Raises JudgeError; `run` keeps what was known by then. The replay calls this directly with its own Rules.
    """
    if state.reviewed_head is None:
        raise ValueError("an incremental round needs the reviewed head of the previous round")
    fix = diff_since(repo, state.reviewed_head)
    fix_files = changed_paths(fix) | set(files_since(repo, state.reviewed_head))
    run.hunks = new_side_lines(fix)
    # New findings must be on a file of the branch; whether they block depends on the fix diff's lines.
    diff_files = fix_files | changed_paths(branch_diff(repo, base)) | set(branch_files(repo, base))
    base_commit = resolve(repo, base)
    with snapshot(repo) as snap:
        run.snapshot_sha256, run.skipped = snap.sha256, snap.skipped
        run.known.update(run_metadata(settings, snap.sha256, base_commit), rules_commit=rules.commit,
                         reviewed_head=state.reviewed_head)
        plans = find_plans(snap.root, snap.files, spec_rel)
        run.known["plans"] = [path for path, _ in plans]
        files = read_changed(snap, fix_files - {spec_rel} - set(run.known["plans"]))
        sandbox = run.known["sandbox"] = preflight(repo, snap, settings)
        rules_text = rules.section()
        findings = findings_section(state.findings, dispositions)

        def prompt_for(errors: list[str]) -> str:
            fields = {"sandbox_note": SANDBOX_NOTES[sandbox], "rules_commit": rules.commit, "rules": rules_text,
                      "spec_path": spec_rel, "spec": fence(spec_text), "plan": plan_section(plans),
                      "reviewed_head": state.reviewed_head, "findings": fence(findings), "diff": fence(fix),
                      "retry_errors": retry_note(errors)}
            run.contexts.append(build_prompt("review-incremental", fields, files, frozenset(), settings.prompt_max_bytes,
                                             template_text=rules.templates.get("review-incremental")))
            return run.contexts[-1].prompt

        return ask(prompt_for, lambda raw: parse_incremental(raw, state.findings, diff_files),
                   output_schema(IncrementalFindings), cwd=snap.root, search=False, settings=settings, stage="review")


def _numbered(findings: list[Finding], first: int) -> list[StoredFinding]:
    return [StoredFinding(id=f"F-{n}", **f.model_dump()) for n, f in enumerate(findings, first)]


def _next_number(stored: list[StoredFinding]) -> int:
    return max((int(f.id.removeprefix("F-")) for f in stored), default=0) + 1


def _load_dispositions(path: Path, stored: list[StoredFinding]) -> Dispositions | str:
    """The parsed file, or the usage error to report."""
    try:
        dispositions = Dispositions.model_validate_json(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        return f"cannot read the dispositions file: {error}"
    errors = check_dispositions(dispositions.dispositions, stored)
    return "; ".join(errors) if errors else dispositions


@dataclass(frozen=True)
class RoundResult:
    """What one round decided, before it is written to the state file and printed."""
    kind: Literal["full", "incremental"]
    passed: bool
    findings: list[Finding | StoredFinding]  # this round's findings; stored ones carry their ID
    open: list[StoredFinding]  # what the next round must answer with dispositions
    resolutions: list[dict[str, Any]] = field(default_factory=list)
    out_of_scope: list[Finding] = field(default_factory=list)


def _full_round(findings: ReviewFindings) -> RoundResult:
    numbered = _numbered(findings.findings, 1)
    passed = review_passes(findings)
    return RoundResult("full", passed, list(numbered), [] if passed else numbered)


def _incremental_round(result: IncrementalFindings, state: ReviewState, dispositions: Dispositions,
                       hunks: dict[str, set[int]]) -> RoundResult:
    passed, out_of_scope = incremental_passes(result, state.findings, hunks)
    blocking_new = new_blocking(result, hunks)
    stored_new = iter(_numbered(blocking_new, _next_number(state.findings)))
    shown = [next(stored_new) if f in blocking_new else f for f in result.findings]
    status = {r.id: r.status for r in result.resolutions}
    unresolved = [f for f in state.findings if blocking(f) and status.get(f.id) != "resolved"]
    by_id = {d.id: d for d in dispositions.dispositions}
    resolutions = [{**r.model_dump(), "disposition": by_id[r.id].model_dump() if r.id in by_id else None}
                   for r in result.resolutions]
    opened = unresolved + [f for f in shown if isinstance(f, StoredFinding)]
    return RoundResult("incremental", passed, shown, [] if passed else opened, resolutions, out_of_scope)


def _cached(state: ReviewState, snapshot_sha256: str) -> int:
    """Nothing changed since the last round: print its result again, without counting a round (R07)."""
    status = state.status or "failed"
    print(json.dumps({"status": status, "passed": status == "passed", "round": state.fails, "cached": True,
                      "snapshot_sha256": snapshot_sha256, "findings": [f.model_dump() for f in state.findings]},
                     indent=2))
    log.info("command=review outcome=%s cached=true round=%d", status, state.fails)
    return {"passed": PASSED, "failed": FAILED, "escalated": ESCALATED}[status]


def review(repo: Path, spec: Path, base: str, checkpoint: Literal["mid", "final"], settings: CodexSettings,
           dispositions_path: Path | None = None) -> int:
    started = time.monotonic()
    try:
        spec_rel = spec.resolve().relative_to(repo.resolve()).as_posix()
        spec_text = spec.read_text(encoding="utf-8")
    except (OSError, ValueError) as error:
        return _usage(f"cannot read the spec: {error}")
    try:
        if not commit_exists(repo, base):
            return _usage(f"base {base!r} is not a commit in this repository")
        if not commit_exists(repo, RULES_REF) or not is_ancestor(repo, base, RULES_REF):
            return _usage(f"base {base!r} must be {RULES_REF!r} or one of its ancestors, so the diff covers the whole branch")
        if not is_clean(repo):
            return _usage("commit your work first: review covers exactly what will be in the PR")
        diff = branch_diff(repo, base)
        state_path = _state_path(repo, checkpoint)
        rules = load_rules(repo)
    except JudgeError as error:
        return _usage(f"not a usable git repository ({error.failure.message})")
    if not changed_paths(diff) | set(branch_files(repo, base)):
        return _usage(f"nothing to review: HEAD has no changes against {base!r}")

    state = read_state(state_path)
    review_run = ReviewRun()
    try:
        with snapshot(repo) as snap:
            current = snap.sha256
        if state.status is not None and state.snapshot_sha256 == current:
            return _cached(state, current)
        has_open = any(blocking(f) for f in state.findings)
        incremental = (has_open and state.reviewed_head is not None and commit_exists(repo, state.reviewed_head)
                       and is_ancestor(repo, state.reviewed_head, "HEAD")
                       # a merge from base moves the fork point; base's commits are not part of the fix
                       and merge_base(repo, base, state.reviewed_head) == merge_base(repo, base, "HEAD"))
        dispositions = Dispositions(dispositions=[])
        if dispositions_path is not None:
            if not has_open:
                return _usage("--dispositions given, but no blocking findings are stored for this checkpoint")
            loaded = _load_dispositions(dispositions_path, state.findings)
            if isinstance(loaded, str):
                return _usage(loaded)
            dispositions = loaded
        elif incremental:
            ids = ", ".join(f.id for f in state.findings if blocking(f))
            return _usage(f"round {state.fails + 1} is incremental: pass --dispositions with one entry for each of {ids}")
        if incremental:
            answer: Answer = run_incremental(repo, spec_rel, spec_text, base, state, dispositions, settings, rules,
                                             review_run)
            result = _incremental_round(answer.value, state, dispositions, review_run.hunks)
        else:  # round 1, a legacy state file, rewritten history or a merge from base
            answer = run_review(repo, spec_rel, spec_text, base, settings, rules, review_run)
            result = _full_round(answer.value)
    except JudgeError as error:
        streak = record(repo, "review", errored=True)
        known = review_run.known
        if review_run.contexts:
            known.update(_context_fields(review_run.contexts[-1]))
        print(json.dumps({"status": "error", "failure": error.failure.model_dump(), **error_fields(streak), **known},
                         indent=2))
        log.info("command=review checkpoint=%s outcome=error reason=%s streak=%d %s", checkpoint,
                 error.failure.category, streak, log_fields({**known, "dropped": len(known.get("context_dropped", []))}))
        return ESCALATED
    record(repo, "review", errored=False)

    round_ = state.fails + 1
    fails = 0 if result.passed else round_
    outcome = "passed" if result.passed else ("escalated" if fails >= MAX_FAILED_REVIEWS else "failed")
    _write_state(state_path, ReviewState(fails=fails, reviewed_head=head_sha(repo),
                                         snapshot_sha256=review_run.snapshot_sha256, status=outcome,
                                         findings=result.open))
    context, known = review_run.contexts[-1], review_run.known
    print(json.dumps({
        "status": outcome, "passed": result.passed, "round": round_, "round_kind": result.kind, "cached": False,
        "sandbox": known["sandbox"], "snapshot_skipped": review_run.skipped,
        "findings": [finding.model_dump() for finding in result.findings],
        "resolutions": result.resolutions, "out_of_scope": [finding.model_dump() for finding in result.out_of_scope],
        **_context_fields(context), **{key: value for key, value in known.items() if key != "sandbox"},
    }, indent=2))
    log.info("command=review checkpoint=%s outcome=%s round_kind=%s findings=%d round=%d retries=%d duration_ms=%d %s",
             checkpoint, outcome, result.kind, len(result.findings), round_, answer.retries,
             (time.monotonic() - started) * 1000,
             log_fields({**known, **_context_fields(context), "dropped": len(context.dropped)}))
    return {"passed": PASSED, "failed": FAILED, "escalated": ESCALATED}[outcome]
