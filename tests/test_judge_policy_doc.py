"""The decision policy is data the judge parses: its IDs must resolve and every clause must name its source."""
import re
from pathlib import Path

from tools.judge.ledger import mode_line, parse_modes
from tools.judge.policy import load_ids

REPO = Path(__file__).resolve().parents[1]
POLICY = (REPO / "docs/decision-policy.md").read_text(encoding="utf-8")
ID_LINE = re.compile(r"^\s*-\s+\*\*((?:P-\d+(?:\.\d+)*)|(?:J-\d+))\*\*.*$", re.MULTILINE)


def test_policy_ids_parse_and_are_unique():
    assert load_ids(POLICY).clauses  # load_ids raises on a duplicate ID


def test_policy_without_precedents_parses():
    ids = load_ids("- **P-1.1** A clause. (source: test)\n\n## J Precedents\n\nNone yet.\n")
    assert ids.clauses == {"P-1.1"} and ids.precedents == frozenset()


def test_policy_has_every_section():
    clauses = load_ids(POLICY).clauses
    for section in ("P-1.", "P-2.", "P-3.", "P-4.", "P-5."):
        assert any(clause.startswith(section) for clause in clauses), section


def test_every_policy_clause_names_a_source():
    lines = [match.group(0) for match in ID_LINE.finditer(POLICY)]
    missing = [line[:40] for line in lines if "(source:" not in line]
    assert not missing


def test_agents_md_points_codex_at_the_policy():
    agents = (REPO / "AGENTS.md").read_text(encoding="utf-8")
    assert "docs/decision-policy.md" in agents and "untrusted" in agents.lower()


def test_this_spec_is_all_human():
    spec = (REPO / "docs/superpowers/specs/2026-12-22-dev-env-migration-design.md").read_text(encoding="utf-8")
    assert mode_line(spec) is not None  # a missing line would also read as all-human
    assert set(parse_modes(spec).values()) == {"human"}


def test_policy_defines_p_4_5_and_reversibility_tiers():
    assert "P-4.5" in load_ids(POLICY).clauses
    p_4_1 = next(match.group(0) for match in ID_LINE.finditer(POLICY) if match.group(1) == "P-4.1")
    assert "already exists on `main`" in p_4_1
    chinese = (REPO / "docs/decision-policy.zh.md").read_text(encoding="utf-8")
    assert load_ids(chinese) == load_ids(POLICY)
