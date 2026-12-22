"""Clause and precedent IDs defined in docs/decision-policy.md, for checking what a verdict cites."""
import re
from dataclasses import dataclass

# An ID is defined only at the start of a list item: "- **P-3.2** …" or "- **J-4** …".
_DEFINITION = re.compile(r"^\s*-\s+\*\*((?:P-\d+(?:\.\d+)*)|(?:J-\d+))\*\*", re.MULTILINE)


@dataclass(frozen=True)
class PolicyIds:
    clauses: frozenset[str]
    precedents: frozenset[str]


def load_ids(text: str) -> PolicyIds:
    ids = _DEFINITION.findall(text)
    duplicates = sorted({i for i in ids if ids.count(i) > 1})
    if duplicates:
        raise ValueError(f"duplicate policy IDs: {', '.join(duplicates)}")
    return PolicyIds(
        clauses=frozenset(i for i in ids if i.startswith("P-")),
        precedents=frozenset(i for i in ids if i.startswith("J-")),
    )
