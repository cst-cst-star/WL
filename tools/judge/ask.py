"""One Codex question with the judge's retry rule: retry once, only for retryable failures or invalid output."""
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Generic, TypeVar

from .codex import CodexSettings, run_codex
from .models import JudgeError, JudgeFailure
from .validate import VerdictError

T = TypeVar("T")
MAX_ATTEMPTS = 2


@dataclass(frozen=True)
class Answer(Generic[T]):
    value: T
    retries: int


def ask(prompt_for: Callable[[list[str]], str], parse: Callable[[str], T], schema: dict[str, Any], *,
        cwd: Path, search: bool, settings: CodexSettings, stage: str) -> Answer[T]:
    """`prompt_for` receives the previous attempt's validation errors (empty on the first attempt)."""
    errors: list[str] = []
    for attempt in range(MAX_ATTEMPTS):
        try:
            raw = run_codex(prompt_for(errors), schema, cwd=cwd, search=search, settings=settings, stage=stage)
            return Answer(parse(raw), retries=attempt)
        except VerdictError as error:
            errors = error.errors
            last = JudgeFailure(category="model", retryable=True, stage=stage,
                                message="output failed validation: " + "; ".join(error.errors))
        except JudgeError as error:
            if not error.failure.retryable:
                raise
            errors = []
            last = error.failure
    raise JudgeError(last.model_copy(update={"retryable": False}))
