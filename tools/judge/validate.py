"""Quality gates for Codex output, in order: parse → schema → references → semantics. Pure functions."""
import json
from dataclasses import dataclass, field
from typing import Literal, TypeVar

from pydantic import BaseModel, ValidationError

from .guard import GuardHit
from .models import (DecisionRequest, DecisionVerdict, Disposition, Finding, IncrementalFindings, ReviewFindings,
                     StoredFinding, Tier)
from .policy import PolicyIds

M = TypeVar("M", bound=BaseModel)

_STRICTNESS = {"T0": 0, "T1": 1, "T2": 2}


class VerdictError(ValueError):
    """Codex output failed a gate. The errors are our own wording, safe to quote back to Codex on retry."""

    def __init__(self, errors: list[str]):
        super().__init__("; ".join(errors))
        self.errors = errors


@dataclass(frozen=True)
class Settlement:
    status: Literal["decided", "escalated"]
    tier: Tier
    reasons: list[str] = field(default_factory=list)


def _parse(raw: str, model: type[M]) -> M:
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as error:
        raise VerdictError([f"output is not valid JSON (line {error.lineno}, column {error.colno})"]) from None
    try:
        return model.model_validate(data)
    except ValidationError as error:
        raise VerdictError([
            f"{'.'.join(map(str, e['loc'])) or 'output'}: {e['msg']}" for e in error.errors()
        ]) from None


def _check(errors: list[str]) -> None:
    if errors:
        raise VerdictError(errors)


def parse_decision(raw: str, request: DecisionRequest, ids: PolicyIds) -> DecisionVerdict:
    verdict = _parse(raw, DecisionVerdict)

    option_ids = {option.id for option in request.options}
    known = ids.clauses | ids.precedents
    references = [f"cited ID {c!r} does not exist in the policy" for c in verdict.cited_clauses if c not in known]
    if verdict.choice is not None and verdict.choice not in option_ids:
        references.append(f"choice {verdict.choice!r} is not an option id")
    if verdict.precedent is not None and verdict.precedent not in ids.precedents:
        references.append(f"precedent {verdict.precedent!r} does not exist in the policy")
    _check(references)

    semantics = []
    if verdict.decision != "escalate" and not any(c in ids.clauses for c in verdict.cited_clauses):
        semantics.append("cite at least one P- clause: a precedent (J-) alone does not apply the value order")
    if request.kind == "design" and verdict.decision == "choose" and not verdict.sources:
        semantics.append("a design choice needs at least one source from the web search")
    if (request.kind == "style" and verdict.decision != "escalate"
            and not verdict.sources and not verdict.search_skipped_reason):
        semantics.append("a style answer without sources needs a search_skipped_reason")
    _check(semantics)
    return verdict


def parse_review(raw: str, diff_files: set[str]) -> ReviewFindings:
    findings = _parse(raw, ReviewFindings)
    _check([
        f"finding on {f.file!r} is outside the reviewed diff" for f in findings.findings if f.file not in diff_files
    ])
    return findings


def blocking(finding: Finding) -> bool:
    return finding.severity in ("critical", "major")


def review_passes(findings: ReviewFindings) -> bool:
    return not any(blocking(f) for f in findings.findings)


def _duplicates(ids: list[str]) -> list[str]:
    return sorted({i for i in ids if ids.count(i) > 1})


def check_dispositions(dispositions: list[Disposition], stored: list[StoredFinding]) -> list[str]:
    """Usage errors (exit 2, Codex never called): every stored blocking finding needs exactly one disposition."""
    known = {f.id for f in stored}
    ids = [d.id for d in dispositions]
    return ([f"no disposition for blocking finding {f.id}" for f in stored if blocking(f) and f.id not in ids]
            + [f"disposition for unknown finding {i}" for i in sorted(set(ids) - known)]
            + [f"more than one disposition for {i}" for i in _duplicates(ids)])


def parse_incremental(raw: str, stored: list[StoredFinding], diff_files: set[str]) -> IncrementalFindings:
    """An incremental answer resolves each stored blocking finding exactly once and names only known IDs."""
    result = _parse(raw, IncrementalFindings)
    known = {f.id for f in stored}
    ids = [r.id for r in result.resolutions]
    _check([f"resolution for unknown finding {i!r}" for i in sorted(set(ids) - known)]
           + [f"finding {i!r} has more than one resolution" for i in _duplicates(ids)]
           + [f"stored finding {f.id!r} needs a resolution" for f in stored if blocking(f) and f.id not in ids]
           + [f"finding on {f.file!r} is outside the reviewed diff" for f in result.findings
              if f.file not in diff_files])
    return result


def in_fix_diff(finding: Finding, hunks: dict[str, set[int]]) -> bool:
    return finding.line in hunks.get(finding.file, set())


def new_blocking(result: IncrementalFindings, hunks: dict[str, set[int]]) -> list[Finding]:
    """New findings that block: critical anywhere, major only on a line the fix changed."""
    return [f for f in result.findings
            if f.severity == "critical" or (f.severity == "major" and in_fix_diff(f, hunks))]


def incremental_passes(result: IncrementalFindings, stored: list[StoredFinding],
                       hunks: dict[str, set[int]]) -> tuple[bool, list[Finding]]:
    """(passed, out_of_scope): pass needs every stored blocking finding resolved and no new blocking finding.
    Majors and minors outside the fix diff are notes: round-1 scope or noise (spec 2026-12-03 §5.2)."""
    status = {r.id: r.status for r in result.resolutions}
    stored_resolved = all(status.get(f.id) == "resolved" for f in stored if blocking(f))
    out_of_scope = [f for f in result.findings if f.severity != "critical" and not in_fix_diff(f, hunks)]
    return stored_resolved and not new_blocking(result, hunks), out_of_scope


def strictest(*tiers: Tier) -> Tier:
    return min(tiers, key=_STRICTNESS.__getitem__)


def settle(request: DecisionRequest, verdict: DecisionVerdict, hits: list[GuardHit], prior_rejects: int = 0) -> Settlement:
    """Merge the guard's, Claude's and Codex's tiers (strictest wins) and decide whether to escalate.

    `prior_rejects` comes from the Decision log, not from the implementer, so it cannot be under-reported.
    """
    tier = strictest("T0" if hits else "T2", request.claude_tier, verdict.tier)
    reasons = [f"guard: {hit.rule} {hit.path}" for hit in hits]
    if tier == "T0" and not hits:
        reasons.append("tier T0")
    if verdict.decision == "escalate":
        reasons.append("codex escalated")
    if verdict.confidence == "low":
        reasons.append("low confidence")
    if verdict.decision == "reject" and prior_rejects >= 1:
        reasons.append("rejected twice")
    return Settlement("escalated" if reasons else "decided", tier, reasons)
