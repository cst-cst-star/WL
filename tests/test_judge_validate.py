import json

import pytest

from tools.judge.guard import GuardHit
from tools.judge.models import DecisionRequest, DecisionVerdict, Disposition, StoredFinding
from tools.judge.policy import PolicyIds, load_ids
from tools.judge.validate import (
    VerdictError, check_dispositions, incremental_passes, parse_decision, parse_incremental, parse_review,
    review_passes, settle, strictest,
)

IDS = PolicyIds(clauses=frozenset({"P-2.1", "P-3.2"}), precedents=frozenset({"J-4"}))
SOURCE = {"url": "https://example.org/retries", "takeaway": "retry the smallest unit"}


def make_request(**overrides):
    data = {
        "stage": "implement", "kind": "design", "question": "Where does the retry live?",
        "options": [
            {"id": "a", "summary": "in the adapter", "pros": [], "cons": []},
            {"id": "b", "summary": "in the command", "pros": [], "cons": []},
        ],
        "recommendation": "a", "claude_tier": "T1", "touched_paths": [], "context": "",
    }
    return DecisionRequest.model_validate({**data, **overrides})


def raw_verdict(**overrides):
    data = {
        "decision": "choose", "choice": "a", "tier": "T1", "confidence": "high",
        "rationale": "smallest unit", "cited_clauses": ["P-3.2"], "precedent": None,
        "sources": [SOURCE], "search_skipped_reason": None,
    }
    return json.dumps({**data, **overrides})


def make_verdict(**overrides):
    return DecisionVerdict.model_validate_json(raw_verdict(**overrides))


def errors_of(call):
    with pytest.raises(VerdictError) as caught:
        call()
    return " ".join(caught.value.errors)


def test_load_ids_reads_clauses_and_precedents():
    text = "## P-3 Preferences\n- **P-3.2** Prefer bounded loops. (source: x)\n  - **J-4** ADR 0001 rejected multi-agent. (source: y)\n"
    assert load_ids(text) == PolicyIds(clauses=frozenset({"P-3.2"}), precedents=frozenset({"J-4"}))


def test_load_ids_ignores_mentions_in_prose():
    assert load_ids("See **P-3.2** above.\n") == PolicyIds(frozenset(), frozenset())


def test_load_ids_rejects_duplicates():
    with pytest.raises(ValueError, match="P-3.2"):
        load_ids("- **P-3.2** a\n- **P-3.2** b\n")


def test_parse_decision_accepts_a_valid_verdict():
    verdict = parse_decision(raw_verdict(precedent="J-4"), make_request(), IDS)
    assert verdict.choice == "a" and verdict.precedent == "J-4"


def test_parse_decision_rejects_non_json():
    assert "JSON" in errors_of(lambda: parse_decision("not json", make_request(), IDS))


def test_parse_decision_rejects_schema_violations():
    assert "confidence" in errors_of(lambda: parse_decision(raw_verdict(confidence="sure"), make_request(), IDS))


def test_parse_decision_rejects_unknown_choice():
    assert "'z'" in errors_of(lambda: parse_decision(raw_verdict(choice="z"), make_request(), IDS))


def test_parse_decision_rejects_unknown_clause():
    assert "P-9.9" in errors_of(lambda: parse_decision(raw_verdict(cited_clauses=["P-3.2", "P-9.9"]), make_request(), IDS))


def test_parse_decision_rejects_unknown_precedent():
    assert "J-7" in errors_of(lambda: parse_decision(raw_verdict(precedent="J-7"), make_request(), IDS))


def test_design_choice_needs_a_source():
    raw = raw_verdict(sources=[], search_skipped_reason="obvious")
    assert "source" in errors_of(lambda: parse_decision(raw, make_request(kind="design"), IDS))


def test_style_choice_may_skip_search_with_reason():
    raw = raw_verdict(sources=[], search_skipped_reason="naming follows the module")
    assert parse_decision(raw, make_request(kind="style"), IDS).sources == []


def test_empty_sources_need_a_skip_reason():
    raw = raw_verdict(sources=[], search_skipped_reason=None)
    assert "search_skipped_reason" in errors_of(lambda: parse_decision(raw, make_request(kind="style"), IDS))


def raw_findings(*findings):
    return json.dumps({"findings": [
        {"severity": severity, "kind": "defect", "file": file, "line": 3, "problem": "p", "failure_scenario": "f"}
        for severity, file in findings
    ]})


def test_parse_review_rejects_file_outside_diff():
    assert "other.py" in errors_of(lambda: parse_review(raw_findings(("major", "other.py")), {"a.py"}))


def test_review_fails_on_major_passes_on_minor():
    assert not review_passes(parse_review(raw_findings(("minor", "a.py"), ("major", "a.py")), {"a.py"}))
    assert review_passes(parse_review(raw_findings(("minor", "a.py")), {"a.py"}))
    assert review_passes(parse_review(raw_findings(), {"a.py"}))


def test_strictest_tier():
    assert strictest("T2", "T1") == "T1"
    assert strictest("T1", "T0", "T2") == "T0"


def test_choice_within_tier_is_decided():
    settlement = settle(make_request(), make_verdict(), [])
    assert (settlement.status, settlement.tier, settlement.reasons) == ("decided", "T1", [])


def test_guard_hit_forces_escalation_even_if_codex_chose():
    settlement = settle(make_request(), make_verdict(), [GuardHit("protected", "docs/adr/x.md")])
    assert (settlement.status, settlement.tier) == ("escalated", "T0")
    assert "guard: protected docs/adr/x.md" in settlement.reasons


def test_codex_tier_stricter_than_claude_wins():
    settlement = settle(make_request(claude_tier="T1"), make_verdict(tier="T0"), [])
    assert (settlement.status, settlement.tier) == ("escalated", "T0")


def test_claude_tier_cannot_loosen():
    settlement = settle(make_request(claude_tier="T0"), make_verdict(tier="T1"), [])
    assert (settlement.status, settlement.tier) == ("escalated", "T0")


def test_low_confidence_escalates():
    settlement = settle(make_request(), make_verdict(confidence="low"), [])
    assert settlement.status == "escalated" and "low confidence" in settlement.reasons


def test_codex_escalation_is_respected():
    verdict = make_verdict(decision="escalate", choice=None, cited_clauses=[])
    assert settle(make_request(), verdict, []).status == "escalated"


def test_first_reject_returns_to_claude_second_escalates():
    reject = make_verdict(decision="reject", choice=None)
    assert settle(make_request(), reject, [], prior_rejects=0).status == "decided"
    second = settle(make_request(), reject, [], prior_rejects=1)
    assert second.status == "escalated" and "rejected twice" in second.reasons


def test_cited_clauses_may_include_existing_precedents():
    verdict = parse_decision(raw_verdict(cited_clauses=["P-3.2", "J-4"], precedent="J-4"), make_request(), IDS)
    assert verdict.cited_clauses == ["P-3.2", "J-4"]


def test_unknown_precedent_in_cited_clauses_is_rejected():
    assert "J-99" in errors_of(lambda: parse_decision(raw_verdict(cited_clauses=["P-3.2", "J-99"]), make_request(), IDS))


def test_a_precedent_alone_does_not_justify_a_choice():
    errors = errors_of(lambda: parse_decision(raw_verdict(cited_clauses=["J-4"]), make_request(), IDS))
    assert "P-" in errors and "clause" in errors


def test_ids_are_matched_exactly_not_by_prefix():
    assert "P-3" in errors_of(lambda: parse_decision(raw_verdict(cited_clauses=["P-3"]), make_request(), IDS))


def test_design_escalation_needs_neither_sources_nor_a_skip_reason():
    raw = raw_verdict(decision="escalate", choice=None, cited_clauses=[], sources=[], search_skipped_reason=None)
    assert parse_decision(raw, make_request(kind="design"), IDS).decision == "escalate"


def test_style_choice_still_needs_a_skip_reason_without_sources():
    raw = raw_verdict(sources=[], search_skipped_reason=None)
    assert "search_skipped_reason" in errors_of(lambda: parse_decision(raw, make_request(kind="style"), IDS))


def finding(severity="major", file="app.py", line=1, **extra):
    return {"severity": severity, "kind": "defect", "file": file, "line": line, "problem": "p",
            "failure_scenario": "f", **extra}


STORED = [StoredFinding.model_validate(finding(id="F-1")), StoredFinding.model_validate(finding(id="F-2")),
          StoredFinding.model_validate(finding("minor", id="F-3"))]


def answer(resolutions, *new):
    return json.dumps({"resolutions": [{"id": i, "status": s, "reason": "r"} for i, s in resolutions],
                       "findings": list(new)})


def test_parse_incremental_accepts_every_blocking_resolution():
    parsed = parse_incremental(answer([("F-1", "resolved"), ("F-2", "unresolved")]), STORED, {"app.py"})
    assert [r.id for r in parsed.resolutions] == ["F-1", "F-2"]


@pytest.mark.parametrize("resolutions, message", [
    ([("F-1", "resolved")], "'F-2' needs a resolution"),
    ([("F-1", "resolved"), ("F-2", "resolved"), ("F-9", "resolved")], "unknown finding 'F-9'"),
    ([("F-1", "resolved"), ("F-1", "unresolved"), ("F-2", "resolved")], "'F-1' has more than one resolution"),
])
def test_parse_incremental_rejects_bad_resolutions(resolutions, message):
    with pytest.raises(VerdictError, match=message):
        parse_incremental(answer(resolutions), STORED, {"app.py"})


def test_parse_incremental_rejects_new_findings_outside_the_branch():
    with pytest.raises(VerdictError, match="outside the reviewed diff"):
        parse_incremental(answer([("F-1", "resolved"), ("F-2", "resolved")], finding(file="elsewhere.py")), STORED,
                          {"app.py"})


def test_minor_stored_finding_may_be_resolved_or_left_out():
    parse_incremental(answer([("F-1", "resolved"), ("F-2", "resolved"), ("F-3", "resolved")]), STORED, {"app.py"})


def test_incremental_passes_needs_every_blocking_stored_resolved():
    parsed = parse_incremental(answer([("F-1", "resolved"), ("F-2", "unresolved")]), STORED, {"app.py"})
    assert incremental_passes(parsed, STORED, {}) == (False, [])


@pytest.mark.parametrize("severity, line, passes, noted", [
    ("major", 5, False, False),     # in the fix diff: blocks
    ("major", 40, True, True),      # outside the fix diff: a note
    ("critical", 40, False, False),  # critical blocks anywhere
    ("minor", 5, True, False),       # minor in the fix diff: reported, never blocks
    ("minor", 40, True, True),
])
def test_incremental_passes_anchors_new_findings_in_the_fix_diff(severity, line, passes, noted):
    parsed = parse_incremental(answer([("F-1", "resolved"), ("F-2", "resolved")], finding(severity, line=line)),
                               STORED, {"app.py"})
    passed, out_of_scope = incremental_passes(parsed, STORED, {"app.py": {5, 6}})
    assert passed is passes and bool(out_of_scope) is noted


def disposition(id_, status="fixed"):
    return Disposition(id=id_, status=status, commit="abc1234" if status == "fixed" else None, note="n")


def test_check_dispositions():
    assert check_dispositions([disposition("F-1"), disposition("F-2", "declined")], STORED) == []
    assert check_dispositions([disposition("F-1"), disposition("F-2"), disposition("F-3")], STORED) == []  # minor ok
    assert check_dispositions([disposition("F-1")], STORED) == ["no disposition for blocking finding F-2"]
    assert check_dispositions([disposition("F-1"), disposition("F-2"), disposition("F-8")], STORED) == [
        "disposition for unknown finding F-8"]
    assert check_dispositions([disposition("F-1"), disposition("F-1"), disposition("F-2")], STORED) == [
        "more than one disposition for F-1"]
