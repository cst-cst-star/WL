import pytest
from pydantic import ValidationError

from tools.judge.models import (
    DecisionRequest, DecisionVerdict, Disposition, Dispositions, Finding, IncrementalFindings, JudgeError,
    JudgeFailure, ReviewState, Source, StoredFinding, output_schema, read_state,
)


def request(**overrides):
    data = {
        "stage": "implement", "kind": "design", "question": "Where does the retry live?",
        "options": [
            {"id": "a", "summary": "in the adapter", "pros": [], "cons": []},
            {"id": "b", "summary": "in the command", "pros": [], "cons": []},
        ],
        "recommendation": "a", "claude_tier": "T1", "touched_paths": [], "context": "",
    }
    return {**data, **overrides}


def verdict(**overrides):
    data = {
        "decision": "choose", "choice": "a", "tier": "T1", "confidence": "high",
        "rationale": "smallest unit", "cited_clauses": ["P-3.2"], "precedent": None,
        "sources": [], "search_skipped_reason": None,
    }
    return {**data, **overrides}


def test_request_rejects_unknown_recommendation():
    with pytest.raises(ValidationError, match="recommendation"):
        DecisionRequest.model_validate(request(recommendation="z"))


def test_request_rejects_duplicate_option_ids():
    options = [{"id": "a", "summary": "x", "pros": [], "cons": []}] * 2
    with pytest.raises(ValidationError, match="unique"):
        DecisionRequest.model_validate(request(options=options))


@pytest.mark.parametrize("count", [1, 5])
def test_request_needs_two_to_four_options(count):
    options = [{"id": str(i), "summary": "x", "pros": [], "cons": []} for i in range(count)]
    with pytest.raises(ValidationError):
        DecisionRequest.model_validate(request(options=options, recommendation="0"))


def test_request_cannot_claim_its_own_attempt_number():
    # Python counts earlier rejects in the Decision log; the implementer's own count is not trusted.
    with pytest.raises(ValidationError):
        DecisionRequest.model_validate(request(attempt=2))


def test_verdict_choose_requires_choice():
    with pytest.raises(ValidationError, match="choice"):
        DecisionVerdict.model_validate(verdict(choice=None))


def test_verdict_reject_must_not_carry_choice():
    with pytest.raises(ValidationError, match="choice"):
        DecisionVerdict.model_validate(verdict(decision="reject", choice="a"))


def test_verdict_needs_a_clause_unless_escalating():
    with pytest.raises(ValidationError, match="cited_clauses"):
        DecisionVerdict.model_validate(verdict(cited_clauses=[]))
    escalation = DecisionVerdict.model_validate(verdict(decision="escalate", choice=None, cited_clauses=[]))
    assert escalation.cited_clauses == []


@pytest.mark.parametrize("url", ["ftp://x.org", "javascript:alert(1)", "https://", "https://a b.org"])
def test_source_url_must_be_http(url):
    with pytest.raises(ValidationError):
        Source(url=url, takeaway="x")


def test_finding_line_starts_at_one():
    with pytest.raises(ValidationError):
        Finding(severity="major", kind="defect", file="a.py", line=0, problem="p", failure_scenario="f")


def test_models_forbid_extra_fields():
    with pytest.raises(ValidationError):
        DecisionVerdict.model_validate(verdict(verdict="pass"))


def _objects(node):
    if isinstance(node, dict):
        if "properties" in node:
            yield node
        for value in node.values():
            yield from _objects(value)
    elif isinstance(node, list):
        for value in node:
            yield from _objects(value)


def test_output_schema_is_strict():
    schema = output_schema(DecisionVerdict)
    objects = list(_objects(schema))
    assert len(objects) >= 2  # the verdict and the nested Source
    for obj in objects:
        assert obj["additionalProperties"] is False
        assert set(obj["required"]) == set(obj["properties"])


def test_judge_error_carries_failure():
    failure = JudgeFailure(category="resource", retryable=False, stage="decide", message="codex is not installed")
    error = JudgeError(failure)
    assert error.failure is failure
    assert "codex is not installed" in str(error)


def stored(id_="F-1"):
    return {"id": id_, "severity": "major", "kind": "defect", "file": "app.py", "line": 1, "problem": "p",
            "failure_scenario": "f"}


def test_fixed_disposition_requires_commit():
    with pytest.raises(ValidationError):
        Disposition(id="F-1", status="fixed", commit=None, note="done")
    assert Disposition(id="F-1", status="declined", commit=None, note="false positive: see test").status == "declined"
    assert Dispositions.model_validate({"dispositions": [
        {"id": "F-1", "status": "fixed", "commit": "abc1234", "note": "bounded the loop"}]}).dispositions[0].commit


@pytest.mark.parametrize("bad", ["1", "F-", "f-1", "F-1a"])
def test_stored_finding_ids_are_python_style(bad):
    with pytest.raises(ValidationError):
        StoredFinding.model_validate(stored(bad))


def test_read_state_round_trips(tmp_path):
    path = tmp_path / "review.json"
    state = ReviewState(fails=1, reviewed_head="abc1234", snapshot_sha256="0" * 64, status="failed",
                        findings=[StoredFinding.model_validate(stored())])
    path.write_text(state.model_dump_json())
    assert read_state(path) == state


def test_read_state_reads_the_legacy_fails_file(tmp_path):
    path = tmp_path / "review.json"
    path.write_text('{"fails": 2}')
    assert read_state(path) == ReviewState(fails=2, reviewed_head=None, snapshot_sha256=None, status=None,
                                           findings=[])


@pytest.mark.parametrize("text", [None, "", "not json", "[]", '{"fails": "x"}', '{"fails": 1, "extra": 2}'])
def test_missing_or_corrupt_state_reads_as_empty(tmp_path, text):
    path = tmp_path / "review.json"
    if text is not None:
        path.write_text(text)
    assert read_state(path) == ReviewState(fails=0, reviewed_head=None, snapshot_sha256=None, status=None,
                                           findings=[])


def test_incremental_findings_shape():
    parsed = IncrementalFindings.model_validate({
        "resolutions": [{"id": "F-1", "status": "unresolved", "reason": "loop still unbounded"}],
        "findings": []})
    assert parsed.resolutions[0].status == "unresolved"
