"""What goes into a judge prompt: the mandatory sections plus as many changed files as the byte budget allows.

`build_prompt` is pure: callers read the files and pass their text in. Under budget, every changed file is
included. Over budget, files are dropped from the least important tier up (spec 2026-10-26 §4), whole files
only, and each dropped file is listed in the prompt so Codex knows to read it from the snapshot.
"""
import hashlib
import json
from dataclasses import dataclass
from typing import Iterable

from .models import JudgeError, JudgeFailure, StrictModel
from .prompts import fence, render
from .snapshot import Snapshot, read_no_follow

OVER_BUDGET = "over budget"
_NOTE_HEADER = ("\nThese changed files are not in this prompt; they are in the snapshot, so read them if you need them:\n"
                '<untrusted name="dropped-files">\n')
_NOTE_FOOTER = "</untrusted>\n"


@dataclass(frozen=True)
class ContextFile:
    path: str
    text: str | None  # None when the file cannot be placed in a prompt; skip_reason says why
    skip_reason: str | None


class DroppedFile(StrictModel):
    path: str
    reason: str


class PromptContext(StrictModel):
    prompt: str
    prompt_sha256: str
    prompt_bytes: int
    included: list[str]
    dropped: list[DroppedFile]


def read_changed(snap: Snapshot, paths: Iterable[str]) -> list[ContextFile]:
    """Changed files as the snapshot holds them, read only through `read_no_follow` (never through a link)."""
    files = []
    for path in sorted(set(paths)):
        raw = read_no_follow(snap.root, path)
        if raw is None:
            reason = "symlink or special file" if path in snap.skipped else "deleted"
            files.append(ContextFile(path=path, text=None, skip_reason=reason))
        elif b"\0" in raw:
            files.append(ContextFile(path=path, text=None, skip_reason="binary"))
        else:
            try:
                files.append(ContextFile(path=path, text=raw.decode("utf-8"), skip_reason=None))
            except UnicodeDecodeError:
                files.append(ContextFile(path=path, text=None, skip_reason="not utf-8"))
    return files


def tier(path: str, touched: frozenset[str]) -> int:
    """1 = the files a decision is about, 2 = production code, 3 = docs and config, 4 = tests."""
    if path in touched:
        return 1
    if path.startswith("tests/"):
        return 4
    return 2 if path.endswith(".py") else 3


def file_block(path: str, text: str) -> str:
    # json.dumps puts the path in quotes with `"` and newlines escaped, so it stays inside the attribute.
    body = fence(text) if text.endswith("\n") else fence(text) + "\n"
    return f'<untrusted name="file" path={fence(json.dumps(path))}>\n{body}</untrusted>\n'


def _note(dropped: list[DroppedFile]) -> str:
    if not dropped:
        return ""
    lines = "".join(f"- {fence(json.dumps(item.path))} ({item.reason})\n" for item in dropped)
    return _NOTE_HEADER + lines + _NOTE_FOOTER


def _size(text: str) -> int:
    return len(text.encode("utf-8"))


def _too_big(message: str) -> JudgeError:
    return JudgeError(JudgeFailure(category="resource", retryable=False, stage="context", message=message))


def build_prompt(template: str, fields: dict[str, str], files: list[ContextFile], touched: frozenset[str],
                 max_bytes: int, template_text: str | None = None) -> PromptContext:
    """`fields` are the mandatory sections, already fenced; they are never cut.

    `template_text` replaces the template file (the replay's other arm); None uses the file on disk.
    """
    skipped = sorted((DroppedFile(path=f.path, reason=f.skip_reason or "unreadable") for f in files if f.text is None),
                     key=lambda item: item.path)
    candidates = sorted((f for f in files if f.text is not None), key=lambda f: (tier(f.path, touched), f.path))
    base = _size(render(template, text=template_text, **fields, files="", dropped_note=""))
    if base + _size(_note(skipped)) > max_bytes:
        raise _too_big(f"the mandatory prompt sections need more than {max_bytes} bytes")

    included: list[str] = []
    blocks: list[str] = []
    dropped: list[DroppedFile] = []
    used = base
    blocks_by_path = {f.path: file_block(f.path, f.text or "") for f in candidates}
    for index, candidate in enumerate(candidates):
        rest = [blocks_by_path[f.path] for f in candidates[index:]]
        if used + sum(map(_size, rest)) + _size(_note(skipped + dropped)) <= max_bytes:
            # Everything left fits without growing the note: take it all (the note can outweigh tiny files).
            included += [f.path for f in candidates[index:]]
            blocks += rest
            break
        block = blocks_by_path[candidate.path]
        # Worst case for the files not decided yet: all of them dropped. Then the final prompt still fits.
        later = [DroppedFile(path=f.path, reason=OVER_BUDGET) for f in candidates[index + 1:]]
        if used + _size(block) + _size(_note(skipped + dropped + later)) <= max_bytes:
            included.append(candidate.path)
            blocks.append(block)
            used += _size(block)
        else:
            dropped.append(DroppedFile(path=candidate.path, reason=OVER_BUDGET))
    all_dropped = sorted(skipped + dropped, key=lambda item: item.path)
    prompt = render(template, text=template_text, **fields, files="".join(blocks), dropped_note=_note(all_dropped))
    if _size(prompt) > max_bytes:  # only if the list of dropped paths alone outgrows the budget
        raise _too_big(f"the list of dropped files does not fit in {max_bytes} bytes")
    return PromptContext(prompt=prompt, prompt_sha256=hashlib.sha256(prompt.encode("utf-8")).hexdigest(),
                         prompt_bytes=_size(prompt), included=included, dropped=all_dropped)
