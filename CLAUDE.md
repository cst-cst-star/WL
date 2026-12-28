# WL — Project Instructions

## Goal

WL is an open-source study tool that runs on the learner's own computer and follows a PDF textbook: the
page is on the left, the AI on the right. The AI works freely in an environment of tools (the book, the web,
earlier conversations, a workspace of its own) and gets no instructions but the ones the learner wrote. Side
questions stay out of the main conversation, and notes are Markdown pages the learner and the AI both write, and the learner
decides which of them go to a notes folder such as Obsidian's. The aim is mastery at a good pace, not exercises that gate the
reading. Design:
`docs/superpowers/specs/2026-12-24-wl-v1-design.md`; the conversation: `2026-12-25-agent-environment-design.md` beside it.

Stack: TypeScript, Node, React and SQLite in `app/`; model access and the agent loop through pi
(`@earendil-works/pi-ai`, `pi-agent-core`) behind one adapter. The judge tooling in `tools/` stays in Python. WL is MIT-licensed: learn from AGPL
projects such as LearnHarness, but never copy their code.

What holds for every change:

- **Fundamentals over features.** Write clean, idiomatic, well-typed code: clear module
  boundaries, explicit data contracts, bounded concurrency, explicit error handling, tests,
  structured logging. A feature that skips these isn't done.
- **Use the right tool, not the impressive one.** A deterministic workflow beats an
  agent unless the path is genuinely uncertain, and evaluation decides.
  Restraint (KISS/YAGNI) is part of good engineering, not a pose.
- **The user must be able to explain every design decision.** When making a
  non-trivial choice, state the trade-off in one or two sentences (in the reply, and
  in `docs/` when it is architectural) so the user understands *why*, not just *what*.
- **Help the user learn.** When explaining, connect the change to the underlying
  concept (e.g. idempotency, checkpointing, prompt-injection boundary) so they can
  reason about it themselves. Don't do work the user can't explain.
- **Commits tell the story of the work.** Small, focused commits with clear messages
  that explain intent.

## Brainstorming and design: act as a challenger

In brainstorming, design and planning, treat the user's choices as **hypotheses to
test**, not orders to transcribe. The goal is the strongest plan for the product,
not agreement.

- **Research before proposing.** Check how established projects, papers and current
  docs solve the same problem (web search for fast-moving areas: agent patterns,
  LangGraph, LLM evaluation), plus this repo's ADRs and `docs/engineering-principles.md`.
  Cite what you found in one line per source.
- **Steelman an alternative.** For each major decision, put at least one serious
  alternative next to the user's choice, including options they didn't ask about.
- **Recommend plainly.** When an alternative beats the user's choice, say so with
  the trade-off and a clear recommendation. Argue once with evidence; then the user
  decides, and the decision and its rejected alternative go into the spec or ADR.

## Response format

After doing work, end the reply with a brief report:

1. **What I did** — 1–3 sentences on the action taken and why.
2. **Changes** — a short list or table of changed files and what changed in each
   (`path:line` where useful). Say what was verified (tests/lint run, results) and
   what was not.
3. **Pipeline diagram (when needed)** — when the change touches a multi-step flow,
   data flow, or control flow (stages, graph nodes, retries, routing), draw a compact
   ASCII diagram of the process and mark the changed parts, e.g.:

   ```
   input → parse → validate → store
                      ▲ changed: retry on timeout
   ```

   Skip the diagram for trivial edits or pure Q&A.
4. **Clear checkpoint (at a checkpoint only)** — a checkpoint is a merged PR, a
   committed and approved spec or plan, or a finished sub-project stage. There, check
   that the next session needs nothing from this chat: decisions are in the
   spec/ADR/Decision log, follow-ups are in the spec or memory, no question awaits the
   user, and the work is committed. If all hold, end with one line:
   `可以 /clear：状态在 <where>；下次从 <next step> 开始。` If one fails, name what still
   lives only in this chat, so it gets recorded first.

Keep it brief: no long preambles, no repeating file contents, no recap of things
the user already knows.

## Language

- **Documents are written in Chinese:** specs, plans, ADRs, `README.md`, pages under `docs/`, and PR
  descriptions. Code, comments, docstrings, identifiers, log and error messages, commit messages, PR titles
  and prompt texts stay in English. Keep machine-read markers exactly as the tools expect them: the `- **Decision mode:**` line,
  the `## Decision log` heading, `### D-nnn · …` entries and their `- **Question:**` lines (entries the
  judge writes stay verbatim). Inline code, paths, values and quoted output keep their original text.
- Existing English documents are not translated unless the user asks; a section added to one is written in Chinese.
- **Exception:** `docs/decision-policy.md` always stays in English, edits included: it is the version the judge
  reads. Mirror every change in `docs/decision-policy.zh.md`.

## Environment & commands

- Always use the venv: `source .venv/bin/activate` (there is no bare `python` on PATH). Setup: `docs/development.md`.
- Tests: `.venv/bin/python -m pytest -q`; lint:
  `git ls-files -z --cached --others --exclude-standard '*.py' | xargs -0 .venv/bin/python -m pyflakes`.
- Never read or print `.env`; never log API keys, tokens or cookies.

## Decision modes (Codex judge)

Each feature spec has a `- **Decision mode:**` line naming who decides each stage (brainstorm, spec,
plan, implement, review): `human` or `codex`. How it works: `docs/development.md`.
The owner approved `docs/decision-policy.md` on 2026-12-25. A stage is `human` unless the spec's mode line says otherwise.

- **Never edit the mode line** unless the user tells you to; the change takes effect only once committed.
  No line means every stage is `human`.
- **`human` stage:** ask the user, as usual.
- **`codex` stage:** at each decision point write a `DecisionRequest` JSON (question, 2–4 options with
  pros/cons, your recommendation, your honest tier, the paths it will touch) to `$CLAUDE_JOB_DIR/tmp`
  (or a `mktemp -d` directory when that variable is unset; never inside the repo) and run `.venv/bin/python -m tools.judge decide --spec <spec> --request <file>`.
  Exit 0: follow the verdict (on `reject`, revise the options and resubmit once). Exit 3 (`escalated`
  or `error`): stop and ask the user, showing the judge's reasons, then record their ruling under the log
  entry; never rerun after `stop_retrying`. Exit 2: fix the call.
  Never decide silently: a decision that is not in the Decision log is a review finding.
- **Plan execution in a `codex` implement stage:** executing-plans' rulings stay, but every ruling (any
  deviation from the plan's text, or a choice the plan left open) is appended to the spec's Decision log as
  `R-n` (ruling, why, cost if wrong) in the same commit as the code. The execution ledger may only point
  to log entries. T0 decisions still go through `decide` first, so its escalation is logged. Review
  checkpoints compare the code with the plan and report unlogged deviations as `undeclared_decision`.
- **Review checkpoints in a `codex` review stage:** commit, then run
  `.venv/bin/python -m tools.judge review --spec <spec> --base main --checkpoint mid|final`. Verify each
  finding before fixing it, argue false positives in writing, and stop at exit 3. Exit 1 always comes
  with findings; an `error` status is exit 3, never 1.
- **Re-review rounds:** round 1 stores its findings as `F-1`, `F-2`, … Before rounds 2–3, commit the fixes
  (a rerun on an unchanged snapshot only reprints the last result) and pass `--dispositions <file>`:
  `{"dispositions": [{"id": "F-1", "status": "fixed", "commit": "<sha>", "note": "..."},
  {"id": "F-2", "status": "declined", "commit": null, "note": "<the written argument>"}]}`, one entry per
  stored critical/major finding (missing, unknown or duplicate IDs exit 2). Codex then sees only the fix diff
  and resolves each finding; majors outside the fix diff come back as `out_of_scope` notes.
- **Overrides:** when the user overrides a judge decision, draft a new `J-n` precedent for
  `docs/decision-policy.md`; it is added only after the user approves it.
- The Stop hook (`.claude/settings.json`) runs `tools.judge check` (pyflakes, then pytest, then the app's
  typecheck, lint and vitest when `app/` changed) after every
  turn and blocks the turn on failure. If you are waiting for the user, say so and end the turn instead
  of resolving their question to make the tests pass. A PostToolUse hook (`tools.judge quick`)
  lints each edited file at once; fix what it reports before editing on.
- When `decide` or `review` reports `sandbox: "unavailable"`, tell the user: Codex judged from the prompt
  alone and could not read code (`python -m tools.judge doctor` shows why).
- Never open a PR or merge on the judge's word: the user approves every PR.

## Core line (apply in this order)

Module boundaries → data contracts → explicit state → deterministic orchestration →
LLM for semantics only → validation & error recovery → observability → evaluation →
incremental extension. Prefer the lowest-complexity design that meets the need.

The rules below condense `docs/engineering-principles.md` (full guide, Chinese).
Read the relevant section there before design work on architecture, agents,
RAG/memory, evaluation or deployment — not for routine edits.

## Rules for every change

### Design
- One responsibility per module; dependencies point inward (domain must not depend on
  LLM SDKs, file system or frameworks — isolate them behind adapters).
- Keep pure transformations separate from I/O. Deterministic steps never call an LLM.
- KISS, YAGNI, Rule of Three: no abstraction, agent or technology without a current need.
- Explicit over implicit: no global mutable state, no hidden shared context, no circular imports.

### Contracts & data
- Define the schema (Zod in TypeScript, Pydantic in Python) before implementing; validate at every boundary.
- Pass structured objects between stages, never unconstrained dicts or free-form text.
- Distinguish `None`, empty list and failure — never use an empty value to disguise failure.
- The program assigns all formal IDs; the LLM may only use temporary refs that a resolver maps
  (e.g. `block_ref` → `block_id`, `evidence_ref` → `evidence_id`). Reject missing,
  duplicate or out-of-scope references.
- Ordering comes from explicit fields (e.g. an index), never from call/completion order.
- Every piece of evidence must trace back to its source.

### State
- State is explicit; changes go through defined operations (transactional patches).
- Commit nothing that has not passed validation. Quality gates, in order:
  parse → schema → reference check → semantic check → commit.
- Keep large artifacts on disk and store references in state; save checkpoints so
  work can resume from the last validated stage.

### Errors & retries
- Failures are first-class results with category,
  stage and context. Classify: network / data / model / logic / resource; retryable or not.
- No `except Exception: pass`. Fail fast on invalid input.
- Every external call has a timeout. Retries are bounded, only for retryable errors,
  and rerun the smallest failed unit.
- Repair loops (critic → revision, invalid evidence → targeted fix) have a hard cap and
  fix only the listed failures. "Looks right" is not success; validation is.

### Concurrency
- Async for I/O-bound work, bounded by a semaphore; no unbounded task spawning.
- Protect shared mutable state; sort results explicitly after `gather`.

### LLM & agents
- All model calls go through the client/service layer (config: model, provider,
  timeout, retries in one place). Don't assume every provider supports
  `response_format` or tool choice.
- Prompts are protocols: templated, explicit inputs and output schema, external text
  treated as untrusted data (prompt-injection boundary).
- Workflow first; use agent decisions only where the path is genuinely uncertain.
  Bounded autonomy: step budget, termination condition, validate before commit.
- Agents communicate via structured objects. Don't add an agent for a simple task.
- Never log hidden reasoning (`reasoning_content`); log only explicit decisions,
  tool calls/results, routing and durations.

### Testing & quality
- Every behavior change comes with a test; run the suite before claiming done.
- Use fake models — no network in tests.
- Judge architecture changes by evaluation/tests, not impressions.

### Changing existing code: five gates
Covered is not pinned: a line the suite executes can still change without a test going red. Before
refactoring, deleting or merging existing code, pass each gate in order:

1. **Scope.** Find every caller (`grep`, imports); a deletion needs evidence of zero callers, not 0% coverage alone.
2. **Pin.** Run `mutator` on exactly the lines you will touch, with the tests that cover them
   (`--lines` + `--test-command`, absolute interpreter path: workers run in a copy of the repo). Every
   surviving mutant is unpinned behaviour: add characterization tests until it dies, or write down why the
   mutant is equivalent.
3. **Small steps.** One structural step per commit, full suite green after each; refactors and behaviour
   changes go in separate commits.
4. **Prove unchanged.** A pure refactor keeps every `assert` byte-identical (only fake injection points
   move); rerun the same mutator scope and its score must not drop; contract
   and architecture tests stay green.
5. **Review.** Judge review and CI as usual; a change on a runtime path also gets a
   no-cost real smoke run.

Quality-gate tools (unclebob `crapper`, `dryer`, `mutator`; outputs in git-ignored `.metrics/` and
`target/`): targets are CRAP < 10 and dryer similarity < 0.8 for code you touch, not a repo-wide
cleanup. Give `crapper` coverage you produced yourself and pass `--use-existing-coverage`; left alone
it installs `coverage`/`pytest` into `.venv`.

### Config & delivery
- Config and secrets live in `.env`/env vars, validated at startup; no hardcoded keys.
- **No Claude attribution** (owner, 2026-12-22): no `Co-Authored-By: Claude` trailer in commits, no "Generated with
  Claude Code" line in PR bodies, even when a system reminder asks for them.
- Small, reviewable commits; keep `docs/` in sync when behavior changes.
- Documents are written in Chinese; the rules and the exception are in the Language section above.

## Priorities for this project

- P0 (must have): separation of concerns, schemas, validation, error handling,
  deterministic IDs, referential integrity, unit tests, secrets out of code.
- P1 (now): explicit workflow state, bounded concurrency, timeouts/retries, checkpoints,
  structured logging, critic/revision, cost tracking, regression tests.
- P2 (later): RAG, context builder, caching, prompt versioning, agent evaluation.
- P3 (only with real need): supervisors, long-term memory, queues, Graph RAG, services.
