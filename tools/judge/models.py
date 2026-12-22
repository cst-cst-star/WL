"""Contracts between Claude, the judge and Codex. The JSON schemas Codex must follow are generated from these."""
from pathlib import Path
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

Stage = Literal["brainstorm", "spec", "plan", "implement", "review"]
Tier = Literal["T0", "T1", "T2"]
Mode = Literal["human", "codex"]
FailureCategory = Literal["resource", "network", "model", "data", "security"]

Text = Annotated[str, Field(min_length=1)]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Option(StrictModel):
    id: Text
    summary: Text
    pros: list[str]
    cons: list[str]


class DecisionRequest(StrictModel):
    """What Claude asks the judge to decide; written by Claude, so validated like any other input."""

    stage: Stage
    kind: Literal["design", "style"]
    question: Text
    options: Annotated[list[Option], Field(min_length=2, max_length=4)]
    recommendation: Text
    claude_tier: Tier
    touched_paths: list[str]
    context: str

    @model_validator(mode="after")
    def _options_resolve(self):
        ids = [option.id for option in self.options]
        if len(set(ids)) != len(ids):
            raise ValueError("option ids must be unique")
        if self.recommendation not in ids:
            raise ValueError(f"recommendation {self.recommendation!r} is not an option id")
        return self


class Source(StrictModel):
    url: Annotated[str, Field(pattern=r"^https?://[^\s/]+\S*$")]
    takeaway: Text


class DecisionVerdict(StrictModel):
    """Codex's answer. Checks that need the request or the policy live in validate.py."""

    decision: Literal["choose", "reject", "escalate"]
    choice: str | None
    tier: Tier
    confidence: Literal["low", "medium", "high"]
    rationale: Text
    cited_clauses: list[str]
    precedent: str | None
    sources: list[Source]
    search_skipped_reason: str | None

    @model_validator(mode="after")
    def _consistent(self):
        if (self.decision == "choose") != (self.choice is not None):
            raise ValueError("choice is required for 'choose' and forbidden otherwise")
        if self.decision != "escalate" and not self.cited_clauses:
            raise ValueError("cited_clauses needs at least one clause unless escalating")
        return self


class Finding(StrictModel):
    severity: Literal["critical", "major", "minor"]
    kind: Literal["defect", "undeclared_decision", "policy_violation"]
    file: Text
    line: Annotated[int, Field(ge=1)]
    problem: Text
    failure_scenario: Text


FindingId = Annotated[str, Field(pattern=r"^F-\d+$")]  # assigned by Python, never by the model


class StoredFinding(Finding):
    """A finding kept between review rounds, so the next round can refer to it by ID."""

    id: FindingId


class Disposition(StrictModel):
    """What the implementer did about one stored review finding (spec 2026-12-03 §5.2)."""

    id: FindingId
    status: Literal["fixed", "declined"]
    commit: str | None
    note: Text

    @model_validator(mode="after")
    def _fixed_names_its_commit(self):
        if self.status == "fixed" and not self.commit:
            raise ValueError("a fixed finding names the commit that fixed it")
        return self


class Dispositions(StrictModel):
    """The `--dispositions` file: one entry per stored blocking finding."""

    dispositions: list[Disposition]


class ReviewFindings(StrictModel):
    """Codex lists findings only; Python computes pass or fail from their severity."""

    findings: list[Finding]


class Resolution(StrictModel):
    """Codex's verdict on one stored finding in an incremental round."""

    id: Text
    status: Literal["resolved", "unresolved"]
    reason: Text


class IncrementalFindings(StrictModel):
    """Codex's answer in an incremental round: a resolution per stored finding plus new findings."""

    resolutions: list[Resolution]
    findings: list[Finding]


class ReviewState(StrictModel):
    """What `review` remembers per branch and checkpoint between rounds (spec 2026-12-03 §5.1)."""

    fails: Annotated[int, Field(ge=0)]
    reviewed_head: str | None = None
    snapshot_sha256: str | None = None
    status: Literal["passed", "failed", "escalated"] | None = None
    findings: list[StoredFinding] = []


def read_state(path: Path) -> ReviewState:
    """Read the review state. The pre-upgrade `{"fails": n}` file keeps its count but knows no findings, so the
    next round is a full review; a missing or corrupt file reads as a fresh state, as before."""
    try:
        return ReviewState.model_validate_json(path.read_text())
    except (OSError, ValueError, ValidationError):
        return ReviewState(fails=0)


class JudgeFailure(StrictModel):
    category: FailureCategory
    retryable: bool
    stage: Text
    message: Text  # our own wording only, never provider error text


class JudgeError(Exception):
    def __init__(self, failure: JudgeFailure):
        super().__init__(f"{failure.category}: {failure.message}")
        self.failure = failure


def output_schema(model: type[BaseModel]) -> dict[str, Any]:
    """The model's JSON schema in strict form: closed objects with every property required."""
    schema = model.model_json_schema()
    _make_strict(schema)
    return schema


def _make_strict(node: Any) -> None:
    if isinstance(node, dict):
        if "properties" in node:
            node["additionalProperties"] = False
            node["required"] = list(node["properties"])
        for value in node.values():
            _make_strict(value)
    elif isinstance(node, list):
        for value in node:
            _make_strict(value)
