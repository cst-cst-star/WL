"""The spec is the record: read a feature's decision modes from it and append decisions to its Decision log."""
import re
import typing
from pathlib import Path

from .models import DecisionRequest, DecisionVerdict, JudgeFailure, Mode, Stage
from .validate import Settlement

STAGES: tuple[Stage, ...] = typing.get_args(Stage)
LOG_HEADING = "## Decision log"

_MODE_LINE = re.compile(r"^- \*\*Decision mode:\*\*(.*)$", re.MULTILINE)
_ENTRY_ID = re.compile(r"^### D-(\d+)\b", re.MULTILINE)
_LOG_HEADING = re.compile(r"^## Decision log[ \t]*$", re.MULTILINE)
_NEXT_SECTION = re.compile(r"^## ", re.MULTILINE)
_LINE_BREAKS = re.compile(r"\s*[\r\n]+\s*")


_REQUEST_PREFIX = "- **Request:** "


def parse_entry_request(entry_text: str) -> DecisionRequest | None:
    """The request a Decision log entry recorded; None for entries written before requests were recorded."""
    for line in entry_text.splitlines():
        if line.startswith(_REQUEST_PREFIX):
            return DecisionRequest.model_validate_json(line[len(_REQUEST_PREFIX):])
    return None


def _inline(text: str) -> str:
    """Model and implementer text stays on one line, so it can never add headings or entries to the spec."""
    return _LINE_BREAKS.sub(" ", text).strip()


def mode_line(spec_text: str) -> str | None:
    match = _MODE_LINE.search(spec_text)
    return match.group(0).strip() if match else None


def parse_modes(spec_text: str) -> dict[Stage, Mode]:
    """Each stage's mode; anything missing, unrecognised or assigned more than once is 'human' (fail closed)."""
    modes: dict[Stage, Mode] = {stage: "human" for stage in STAGES}
    match = _MODE_LINE.search(spec_text)
    if not match:
        return modes
    assignments = [tuple(part.strip() for part in pair.partition("=")[::2]) for pair in match.group(1).split(",")]
    stages = [stage for stage, _ in assignments]
    for stage, mode in assignments:
        if stage in modes and mode == "codex" and stages.count(stage) == 1:
            modes[stage] = "codex"
    return modes


def _entry(entry_id: str, request: DecisionRequest, verdict: DecisionVerdict | None,
           settlement: Settlement, failure: JudgeFailure | None) -> str:
    decision = "escalate" if settlement.status == "escalated" or verdict is None else verdict.decision
    lines = [
        f"### {entry_id} · {request.stage} · {settlement.tier} · codex · {decision}",
        f"- **Question:** {request.question}",
        "- **Options:** " + "; ".join(f"{option.id} — {option.summary}" for option in request.options),
        f"- **Recommendation:** {request.recommendation} · **Claude tier:** {request.claude_tier}",
        # The whole request as one JSON line (JSON escapes newlines), so a later evaluation can replay it.
        f"{_REQUEST_PREFIX}{request.model_dump_json()}",
    ]
    if verdict is not None:
        if verdict.choice is not None:
            summary = next(o.summary for o in request.options if o.id == verdict.choice)
            lines.append(f"- **Choice:** {verdict.choice}: {summary}")
        clauses = ", ".join(verdict.cited_clauses) or "none"
        lines.append(f"- **Clauses:** {clauses} · **Confidence:** {verdict.confidence}")
        if verdict.sources:
            lines.append("- **Sources:** " + "; ".join(f"{s.url} ({s.takeaway})" for s in verdict.sources))
        else:
            lines.append(f"- **Sources:** none ({verdict.search_skipped_reason})")
        lines.append(f"- **Rationale:** {verdict.rationale}")
    if settlement.reasons:
        lines.append("- **Reasons:** " + "; ".join(settlement.reasons))
    if failure is not None:
        lines.append(f"- **Failure:** {failure.category}: {failure.message}")
    return "\n".join(_inline(line) for line in lines) + "\n"


def decision_log(spec_text: str) -> str:
    """The body of the spec's Decision log section ('' if there is none)."""
    text = spec_text.replace("\r\n", "\n")
    heading = _LOG_HEADING.search(text)
    if heading is None:
        return ""
    next_section = _NEXT_SECTION.search(text, heading.end())
    return text[heading.end():next_section.start() if next_section else len(text)].strip("\n")


def count_rejects(spec_text: str, question: str) -> int:
    """How often Codex already rejected every option for this question (read from the log, not trusted input)."""
    entries = spec_text.replace("\r\n", "\n").split("\n### D-")[1:]
    wanted = f"- **Question:** {_inline(question)}"
    return sum(1 for entry in entries if entry.split("\n", 1)[0].endswith("· reject") and wanted in entry.splitlines())


def append_entry(spec_path: Path, request: DecisionRequest, verdict: DecisionVerdict | None,
                 settlement: Settlement, failure: JudgeFailure | None = None) -> str:
    """Append one entry to the spec's Decision log and return its ID (assigned here, never by a model)."""
    text = spec_path.read_text(encoding="utf-8").replace("\r\n", "\n")
    numbers = [int(n) for n in _ENTRY_ID.findall(text)]
    entry_id = f"D-{max(numbers, default=0) + 1:03d}"

    heading = _LOG_HEADING.search(text)
    if heading is None:
        text = text.rstrip("\n") + f"\n\n{LOG_HEADING}\n"
        heading = _LOG_HEADING.search(text)
    body_start = heading.end() + 1
    next_section = _NEXT_SECTION.search(text, body_start)
    end = len(text) if next_section is None else next_section.start()

    body = "\n".join(line for line in text[body_start:end].splitlines() if not line.startswith("None yet"))
    body = body.strip("\n")
    body = "\n" + (body + "\n\n" if body else "") + _entry(entry_id, request, verdict, settlement, failure)
    rest = text[end:]
    spec_path.write_text(text[:body_start] + body + ("\n" + rest if rest else ""), encoding="utf-8")
    return entry_id
