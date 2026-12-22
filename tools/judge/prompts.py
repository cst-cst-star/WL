"""Prompt templates are files (protocols, versioned), filled with string.Template so JSON braces stay literal."""
import re
from dataclasses import dataclass, field
from pathlib import Path
from string import Template

PROMPT_VERSION = "judge-v5"
# The rules every judge prompt carries, read from the tip of the owner's branch (spec 2026-10-26 §4). Never from
# a ref the judged party chooses: `--base` only selects the diff and must be an ancestor of this ref.
RULES_REF = "refs/heads/main"  # the branch, never a tag named "main" (git resolves tags first)
RULE_PATHS = ("docs/decision-policy.md", "CLAUDE.md", "AGENTS.md", "docs/engineering-principles.md")
_DIR = Path(__file__).with_name("prompts")
_CLOSING_TAG = re.compile(r"<\s*/\s*untrusted", re.IGNORECASE)


def fence(content: str) -> str:
    """Make untrusted text safe to place inside <untrusted> tags: it cannot close the tag early."""
    return _CLOSING_TAG.sub(r"<\\/untrusted", content)


SANDBOX_NOTES = {
    "ok": "",
    "unavailable": ("\nYou cannot run commands in this session: the sandbox did not start. Judge only from the content in\n"
                    "this prompt, and do not claim to have read files.\n"),
}


def rules_section(texts: dict[str, str | None], base: str) -> str:
    """One <rule> block per rule file; a file missing at the base says so instead of vanishing."""
    blocks = []
    for path in RULE_PATHS:
        text = texts.get(path)
        body = text.rstrip("\n") if text is not None else f"(not present at {base})"
        blocks.append(f'<rule path="{path}">\n{body}\n</rule>')
    return "\n".join(blocks)


def retry_note(errors: list[str]) -> str:
    """Appended on the single retry: what our gates rejected last time, in our own words."""
    if not errors:
        return ""
    listed = "\n".join(f"- {error}" for error in errors)
    return f"\nYour previous answer was rejected by validation. Fix exactly these problems:\n{listed}\n"


@dataclass(frozen=True)
class Rules:
    """The rule texts and prompt templates one judge run uses.

    Production always uses load_rules(repo): the tip of RULES_REF and the templates on disk. Only the replay
    builds other Rules (spec 2026-12-03 §7.3a), to compare two versions of the policy and prompts on one input.
    """
    commit: str
    texts: dict[str, str | None]
    templates: dict[str, str] = field(default_factory=dict)  # template name -> text; missing = the file on disk

    def section(self) -> str:
        return rules_section(self.texts, self.commit)


def load_rules(repo: Path, ref: str = RULES_REF) -> Rules:
    from .git import resolve, show_at  # local: git imports guard, which must not depend on prompts
    commit = resolve(repo, ref)
    return Rules(commit=commit, texts={path: show_at(repo, commit, path) for path in RULE_PATHS})


def render(name: str, *, text: str | None = None, **fields: str) -> str:
    template = text if text is not None else (_DIR / f"{name}.md").read_text(encoding="utf-8")
    return Template(template).safe_substitute(fields)
