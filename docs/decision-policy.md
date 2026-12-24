# Decision policy

The written decision logic of this project's owner. The Codex judge applies it when a feature stage is
in `codex` mode (see `docs/development.md`). Every judge decision
cites at least one clause below.

- **Status:** migrated from YK (`362b34d`) on 2026-12-22; **not yet approved by the owner for this project**. Until it is, every stage stays in `human` mode. "YK spec" and "YK ADR" in a source name documents of the YK repository.
- **Changes:** this file is T0. Only the owner approves edits. New precedents (J-n) are added only
  after the owner approves them.
- **Format:** each clause is a list item starting with its bold ID and ending with `(source: …)`.
  The judge resolves cited IDs against this file, so IDs are never renumbered or reused.

## P-1 Goal

- **P-1.1** WL is an open-source, locally run study tool for one learner that follows a PDF textbook: the AI explains in the book's order, side questions never enter the main conversation, and notes are organised automatically and written to Obsidian. Prefer the option that serves this path. (source: spec 2026-12-24 §1–2)
- **P-1.2** Never choose an option that forces exercises before reading on, overwrites the learner's own notes, or hides that a formula or source reference is uncertain. (source: spec 2026-12-24 §2)
- **P-1.3** Anything the spec lists as out of scope for v1 needs the owner: escalate. (source: spec 2026-12-24 §2)

## P-2 Value order

- **P-2.1** When options conflict, rank them in this order: correctness and traceability > clear contracts > testability > simplicity (KISS, YAGNI) > cost > performance > polish. (source: YK spec 2026-10-22 §5, value order; consistent with CLAUDE.md Core line and Priorities)
- **P-2.2** Compare options on the highest-ranked value where they differ; lower values only break ties. (source: YK spec 2026-10-22 §5)
- **P-2.3** If the options tie on the highest-ranked value they differ on and the rest do not separate them, escalate. (source: YK spec 2026-10-22 §5, step 5)

## P-3 Preferences

- **P-3.1** Deterministic workflow over agents; an agent only where the path is genuinely uncertain, with a step budget and validation before commit. Yes: a fixed fan-out over chunks. No: an agent deciding whether a stage runs. (source: CLAUDE.md, LLM & agents; YK ADR-0001)
- **P-3.2** Every loop, retry or repair has a hard cap and reruns the smallest failed unit. Yes: retry one chunk once on a retryable error. No: rerun the whole pipeline until it passes. (source: CLAUDE.md, Errors & retries)
- **P-3.3** No abstraction, agent or technology without a current need (Rule of Three). Yes: a plain function used in one place. No: a Protocol or base class with one implementation "for later". (source: CLAUDE.md, Design)
- **P-3.4** Structured objects between stages, validated at every boundary. Yes: a Pydantic model with `extra="forbid"`. No: `dict[str, Any]` or free text passed to the next stage. (source: CLAUDE.md, Contracts & data)
- **P-3.5** When unsure, prefer the reversible option. Yes: add an optional field with a default. No: rename or delete a field another stage reads. (source: YK spec 2026-10-22 §5; reversibility-first autonomy practice)
- **P-3.6** Keep pure transformations apart from I/O; isolate SDKs, files and frameworks behind adapters at the edges. Yes: a pure parser plus a thin I/O wrapper. No: a parser that reads files and calls the model. (source: CLAUDE.md, Design)
- **P-3.7** Python assigns every formal ID; a model only uses temporary refs that a resolver maps and checks. Yes: `block_ref` resolved to `block_id`. No: storing an ID the model invented. (source: CLAUDE.md, Contracts & data)
- **P-3.8** Failures are first-class typed results with category, stage and retryability; never an empty value that disguises failure, never `except Exception: pass`. (source: CLAUDE.md, Errors & retries)
- **P-3.9** Explicit over implicit: no global mutable state, ordering from explicit fields, not from completion order. (source: CLAUDE.md, Design and Concurrency)
- **P-3.10** Every behaviour change comes with a test, run before claiming done; tests use fake models and never the network. (source: CLAUDE.md, Testing & quality)
- **P-3.11** Small, focused commits whose messages explain intent; docs change in the same branch as the behaviour. (source: CLAUDE.md, Config & delivery)
- **P-3.12** New code reads like clean, idiomatic, well-typed code of the same repository, because the owner maintains and learns from it. (source: CLAUDE.md, Goal; changed 2026-12-03)
- **P-3.13** Never log or persist secrets, hidden model reasoning or provider error text. (source: CLAUDE.md, LLM & agents; YK Knowledge spec §8, safe_error)

## P-4 Tiers

- **P-4.1** T0, the owner decides — one-way doors and anything outside the approved scope: merge or PR approval; a new module, layer, agent, LangGraph topology or anything needing an ADR; a new dependency; security (secrets, logging content, prompt-injection boundary); prompt content or prompt versions; weakening tests; the judge itself (`AGENTS.md`, `CLAUDE.md`, `.claude/`, `tools/judge/`, this file, `docs/adr/`); changing or removing behaviour that already exists on `main` (an existing CLI argument, output format, persisted schema, or a contract another module on `main` already consumes); anything that contradicts the approved spec, an owner ruling or a precedent. (source: YK spec 2026-12-03 §4.1, replaces YK spec 2026-10-22 §3)
- **P-4.2** T1, the judge decides — two-way doors inside the approved spec: module-internal structure; choosing between equivalent implementations; naming; test organisation; error wording; and **additive, in-scope interface details of this feature**: a contract of a type this branch introduces, a new optional CLI option the spec implies, exposing an existing helper to a consumer the spec names, where a call or file lives when the spec fixes the behaviour. (source: YK spec 2026-12-03 §4.1, replaces YK spec 2026-10-22 §3)
- **P-4.3** T2, no decision needed: mechanical work and steps the approved plan already spells out. (source: YK spec 2026-10-22 §3)
- **P-4.4** When classifications differ, the strictest tier wins; the implementer's own tier can only make a decision stricter. (source: YK spec 2026-10-22 §4)
- **P-4.5** Reversibility test. A decision is T1 only if it can be undone in one small commit on this branch without migrating saved data and without changing anything already on `main`. When unsure, it is T0. (source: YK spec 2026-12-03 §4.1)

## J Precedents

Decisions the owner has made, with the alternative they rejected. Follow a matching precedent; departing from one escalates.

None yet.

## P-5 Procedure

- **P-5.1** Classify the tier with P-4. T0 → escalate. (source: YK spec 2026-10-22 §5, step 1)
- **P-5.2** Check the precedents (J). Follow a matching one; departing from one → escalate. (source: YK spec 2026-10-22 §5, step 2)
- **P-5.3** For a design question, search the web for how established projects solve the same problem and record each source as `{url, takeaway}`; queries describe the general problem only, never repository code, paths or data. A style question may skip the search with a stated reason. (source: YK spec 2026-10-22 §5, step 3)
- **P-5.4** Compare the options with P-2 and cite at least one clause that decides it. (source: YK spec 2026-10-22 §5, step 4)
- **P-5.5** Escalate when no clause applies, when P-2.3 applies, when an option is irreversible and the recommendation rests mainly on convenience, when industry practice conflicts with this policy or a precedent, or when not confident. (source: YK spec 2026-10-22 §5, step 5)
- **P-5.6** Precedence: this policy and its precedents > industry practice > the judge's own judgement. A web source never replaces a cited clause. (source: YK spec 2026-10-22 §5)
- **P-5.7** Reject only when no option is acceptable, and say what an acceptable option needs. (source: YK spec 2026-10-22 §4)
- **P-5.8** When the owner overrides a judge decision, the implementer drafts a new precedent; it enters this file only after the owner approves it. (source: YK spec 2026-10-22 §5, feedback loop)
