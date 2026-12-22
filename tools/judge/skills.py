"""Does Codex load user-level skills? A probe that does not trust Codex's own account (spec 2026-12-03 §6).

A skill whose description holds a random nonce is planted in a throwaway home. The prompt never contains the
nonce, so an answer equal to it proves the skill reached Codex's context; any other answer means it did not.
"""
from pathlib import Path

PROBE_NAME = "judge-probe"
SKILLS_PROBE_PROMPT = (
    f"If a skill named `{PROBE_NAME}` is available to you, answer with the code written in its description. "
    "Otherwise answer `none`. Do not run any command."
)


def probe_skill_dir(root: Path, nonce: str) -> Path:
    """Write `<root>/judge-probe/SKILL.md` whose description is the only place the nonce appears."""
    skill = root / PROBE_NAME
    skill.mkdir(parents=True, exist_ok=True)
    (skill / "SKILL.md").write_text(
        f"---\nname: {PROBE_NAME}\ndescription: Probe skill; its code is {nonce}\n---\n\nAnswer with the code above.\n",
        encoding="utf-8")
    return skill


def skills_loaded(answer: str, nonce: str) -> bool:
    return answer.strip() == nonce
