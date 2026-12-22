import pytest

from tools.judge.ledger import append_entry, count_rejects, mode_line, parse_modes
from tools.judge.models import DecisionRequest, DecisionVerdict, JudgeFailure
from tools.judge.validate import Settlement

SPEC_HEAD = "# Feature\n\n- **Status:** draft\n"
MODE = "- **Decision mode:** brainstorm=human, spec=human, plan=codex, implement=codex, review=codex\n"


def make_request():
    return DecisionRequest.model_validate({
        "stage": "implement", "kind": "design", "question": "Where does the retry live?",
        "options": [
            {"id": "a", "summary": "in the adapter", "pros": [], "cons": []},
            {"id": "b", "summary": "in the command", "pros": [], "cons": []},
        ],
        "recommendation": "a", "claude_tier": "T1", "touched_paths": [], "context": "",
    })


def make_verdict():
    return DecisionVerdict.model_validate({
        "decision": "choose", "choice": "a", "tier": "T1", "confidence": "high",
        "rationale": "retry the smallest unit", "cited_clauses": ["P-3.2", "J-4"], "precedent": "J-4",
        "sources": [{"url": "https://example.org/r", "takeaway": "retry at the call site"}],
        "search_skipped_reason": None,
    })


DECIDED = Settlement("decided", "T1", [])


def test_modes_default_to_human_without_line():
    assert set(parse_modes(SPEC_HEAD).values()) == {"human"}
    assert len(parse_modes(SPEC_HEAD)) == 5
    assert mode_line(SPEC_HEAD) is None


def test_modes_parse_mixed_stages():
    modes = parse_modes(SPEC_HEAD + MODE)
    assert modes["brainstorm"] == "human" and modes["plan"] == "codex" and modes["review"] == "codex"
    assert mode_line(SPEC_HEAD + MODE) == MODE.strip()


def test_missing_stage_falls_back_to_human():
    modes = parse_modes("- **Decision mode:** plan=codex\n")
    assert modes["plan"] == "codex" and modes["implement"] == "human"


def test_unknown_mode_value_falls_back_to_human():
    assert parse_modes("- **Decision mode:** plan=auto, implement=codex\n")["plan"] == "human"


def test_append_creates_heading_when_missing(tmp_path):
    spec = tmp_path / "spec.md"
    spec.write_text(SPEC_HEAD)
    assert append_entry(spec, make_request(), make_verdict(), DECIDED) == "D-001"
    text = spec.read_text()
    assert text.startswith(SPEC_HEAD)
    assert "\n## Decision log\n" in text and text.index("## Decision log") < text.index("### D-001")


def test_append_replaces_none_yet_placeholder(tmp_path):
    spec = tmp_path / "spec.md"
    spec.write_text(SPEC_HEAD + "\n## Decision log\n\nNone yet: every stage is human.\n")
    append_entry(spec, make_request(), make_verdict(), DECIDED)
    assert "None yet" not in spec.read_text()
    assert "## Decision log\n\n### D-001" in spec.read_text()


def test_append_assigns_sequential_ids(tmp_path):
    spec = tmp_path / "spec.md"
    spec.write_text(SPEC_HEAD + "\n## Decision log\n\n### D-002 · plan · T1 · codex · choose\n- **Question:** q\n")
    assert append_entry(spec, make_request(), make_verdict(), DECIDED) == "D-003"
    assert spec.read_text().index("### D-002") < spec.read_text().index("### D-003")
    assert "## Decision log\n\n### D-002" in spec.read_text()


def test_entry_lists_clauses_sources_and_confidence(tmp_path):
    spec = tmp_path / "spec.md"
    spec.write_text(SPEC_HEAD)
    append_entry(spec, make_request(), make_verdict(), DECIDED)
    text = spec.read_text()
    assert "### D-001 · implement · T1 · codex · choose\n" in text
    assert "- **Question:** Where does the retry live?\n" in text
    assert "- **Choice:** a: in the adapter\n" in text
    assert "- **Clauses:** P-3.2, J-4 · **Confidence:** high\n" in text
    assert "- **Sources:** https://example.org/r (retry at the call site)\n" in text
    assert "- **Rationale:** retry the smallest unit\n" in text


def test_escalated_codex_verdict_is_logged_as_escalate(tmp_path):
    spec = tmp_path / "spec.md"
    spec.write_text(SPEC_HEAD)
    append_entry(spec, make_request(), make_verdict(), Settlement("escalated", "T0", ["tier T0"]))
    text = spec.read_text()
    assert "### D-001 · implement · T0 · codex · escalate\n" in text
    assert "- **Reasons:** tier T0\n" in text


def test_failure_entry_shows_category_not_choice(tmp_path):
    spec = tmp_path / "spec.md"
    spec.write_text(SPEC_HEAD)
    failure = JudgeFailure(category="resource", retryable=False, stage="decide", message="codex is not installed")
    append_entry(spec, make_request(), None, Settlement("escalated", "T1", ["judge failure"]), failure)
    text = spec.read_text()
    assert "### D-001 · implement · T1 · codex · escalate\n" in text
    assert "- **Failure:** resource: codex is not installed\n" in text
    assert "**Choice:**" not in text


def test_guard_entry_lists_reasons(tmp_path):
    spec = tmp_path / "spec.md"
    spec.write_text(SPEC_HEAD)
    append_entry(spec, make_request(), None, Settlement("escalated", "T0", ["guard: protected docs/adr/x.md"]))
    text = spec.read_text()
    assert "- **Reasons:** guard: protected docs/adr/x.md\n" in text
    assert "**Failure:**" not in text


def test_model_text_cannot_add_markdown_structure(tmp_path):
    spec = tmp_path / "spec.md"
    spec.write_text(SPEC_HEAD)
    verdict = make_verdict().model_copy(update={"rationale": "fine\n## Notes\r\n### D-999 fake"})
    append_entry(spec, make_request(), verdict, DECIDED)
    lines = spec.read_text().splitlines()
    assert not any(line.startswith(("## Notes", "### D-999")) for line in lines)
    assert "- **Rationale:** fine ## Notes ### D-999 fake" in lines
    assert append_entry(spec, make_request(), make_verdict(), DECIDED) == "D-002"


def test_heading_on_first_line_is_found(tmp_path):
    spec = tmp_path / "spec.md"
    spec.write_text("## Decision log\n\nNone yet.\n")
    append_entry(spec, make_request(), make_verdict(), DECIDED)
    assert spec.read_text().count("## Decision log") == 1


def test_heading_with_trailing_space_or_crlf_is_found(tmp_path):
    spec = tmp_path / "spec.md"
    spec.write_bytes(b"# F\r\n\r\n## Decision log  \r\n\r\nNone yet.\r\n")
    append_entry(spec, make_request(), make_verdict(), DECIDED)
    assert spec.read_text().count("## Decision log") == 1


def test_count_rejects_matches_the_question(tmp_path):
    spec = tmp_path / "spec.md"
    spec.write_text(SPEC_HEAD)
    reject = make_verdict().model_copy(update={"decision": "reject", "choice": None})
    append_entry(spec, make_request(), reject, DECIDED)
    append_entry(spec, make_request(), make_verdict(), DECIDED)
    text = spec.read_text()
    assert count_rejects(text, make_request().question) == 1
    assert count_rejects(text, "Another question?") == 0


def test_decision_log_returns_the_section_body():
    from tools.judge.ledger import decision_log

    text = SPEC_HEAD + "\n## Decision log\n\n### D-001 · a\n- x\n\n## Appendix\nlater\n"
    assert decision_log(text) == "### D-001 · a\n- x"
    assert decision_log(SPEC_HEAD) == ""


@pytest.mark.parametrize("line", [
    "- **Decision mode:** implement=codex, implement=human",
    "- **Decision mode:** implement=human, implement=codex",
    "- **Decision mode:** implement=codex, implement=codex",
])
def test_a_stage_assigned_twice_is_human(line):
    assert parse_modes(line)["implement"] == "human"


def _one_entry(tmp_path, request):
    spec = tmp_path / "spec.md"
    spec.write_text(SPEC_HEAD + MODE)
    entry_id = append_entry(spec, request, make_verdict(), DECIDED)
    text = spec.read_text()
    return text[text.index(f"### {entry_id}"):]


def test_entry_lists_options_recommendation_and_tier(tmp_path):
    entry = _one_entry(tmp_path, make_request())
    assert "- **Options:** a — in the adapter; b — in the command" in entry
    assert "- **Recommendation:** a · **Claude tier:** T1" in entry


def test_entry_request_round_trips(tmp_path):
    from tools.judge.ledger import parse_entry_request
    request = make_request().model_copy(update={
        "context": "line one\n### D-999 · fake heading\n`code` and \"quotes\"", "touched_paths": ["tools/x.py"]})
    entry = _one_entry(tmp_path, request)
    assert "\n### D-999" not in entry  # multi-line text cannot forge an entry
    assert parse_entry_request(entry) == request


def test_old_entry_without_request_parses_to_none():
    from tools.judge.ledger import parse_entry_request
    assert parse_entry_request("### D-001 · plan · T0 · codex · escalate\n- **Question:** q\n") is None
