# 开发环境迁移 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 WL 拥有可用的 judge、自动检查 hook 和通用工程规则，且不带 YK 的业务内容。

**Architecture:** 从 YK `362b34d` 用 `git archive` 取文件，先解耦并让测试通过，再加规则文件，最后启用 hook。hook 放最后，避免环境未就绪时拦截回合。

**Tech Stack:** Python 3.12、pydantic 2、pytest、pyflakes、Codex CLI、GitHub Actions

**Spec:** `docs/superpowers/specs/2026-12-22-dev-env-migration-design.md`

## Global Constraints

- 来源固定为 `/home/linuxuser/projects/YK` 的 `362b34d`；对 YK 只读。
- 在分支 `feat/dev-env-migration` 上工作；合并到 `main` 需要 owner 批准。
- 提交信息用英文，不带任何 Claude 署名；文档用中文，代码、注释、`docs/decision-policy.md` 用英文。
- 不读取、不复制 `.env` 和 `cookies.txt`。
- 依赖只有 `pydantic>=2.7,<3`、`pytest>=7`、`pyflakes>=3`；`requires-python = ">=3.12"`。
- 全量测试在本机（2 核）约 1 分钟；可把 `test_judge_review.py` 与其余测试分两组并行跑。

## Review Focus

- 仓库里没有 `.py`：`check` 跳过 pyflakes 且不挂起（pyflakes 无参数时会读 stdin）。→ Task 1
- 已跟踪的 `.py` 在工作区被删除：不把不存在的路径传给 pyflakes。→ Task 1
- 新建但未 `git add` 的 `.py`：也要被 lint。→ Task 1
- 新源码目录（如 `src/`）里的 prompt 常量改动：必须上交给人。→ Task 1
- policy 没有任何判例：ID 解析正常，不报错。→ Task 2

---

### Task 1: judge 模块与测试

**Files:**
- Create: `pyproject.toml`、`.gitignore`、`tools/__init__.py`、`tools/judge/**`、`tests/test_judge_*.py`、`tests/judge_fakes.py`
- 本任务不带：`tools/judge/replay/`、`tests/test_judge_replay_*.py`、`tests/test_judge_policy_doc.py`（后者在 Task 2）

**Interfaces:**
- Consumes: `listed_files(repo: Path) -> list[str]`（`tools/judge/git.py`，已有）
- Produces: `is_product_module(path: str) -> bool`（`tools/judge/guard.py`）；CLI `python -m tools.judge {check,quick,decide,review,doctor}`；环境变量 `JUDGE_CODEX`、`JUDGE_MODEL`、`JUDGE_TIMEOUT`、`JUDGE_PROMPT_MAX_BYTES`、`JUDGE_SKILLS`

- [ ] **Step 1:** 建分支，用 `git archive 362b34d` 导出上述文件。写 `pyproject.toml`：项目名 `wl`，`dependencies = []`，`dev` extra 含三个依赖，`[tool.setuptools] packages = []`，pytest `testpaths = ["tests"]`。`.gitignore` 保留 YK 的 Python、`.env*`、`cookies.txt`、`outputs/`、`frontend/`、`.metrics/`、`target/` 条目，去掉 `eval/` 条目。
- [ ] **Step 2:** 建环境：`python3 -m venv .venv && .venv/bin/python -m pip install -e ".[dev]"`。预期：安装成功。
- [ ] **Step 3:** 从 `__main__.py` 删除 `replay` 的 import、子命令、分发和 docstring 里的名字。运行 `.venv/bin/python -m pytest -q`，预期：`421 passed`（未解耦的基线）。
- [ ] **Step 4:** 在 `tools/` 和 `tests/` 改名：`YK_JUDGE_`→`JUDGE_`、`YK_PROBE_`→`JUDGE_PROBE_`、`yk-judge-`→`judge-`、`yk-probe`→`judge-probe`、`the YK repository`→`this repository`、`judge-v4`→`judge-v5`（含 `prompts.py` 的 `PROMPT_VERSION`），其余 YK 字样改为中性说法。验证：`grep -rniE 'yk' tools tests --include=*.py --include=*.md` 无输出，测试仍为 `421 passed`。提交。
- [ ] **Step 5:** 写失败测试。

```python
# tests/test_judge_check.py；RecordingRunner 继承 FakeRunner，另存完整命令到 self.full
def test_lint_covers_every_listed_python_file(tmp_path):
    repo = make_repo(tmp_path / "repo", {"src/a.py": "x = 1\n", "gone.py": "x = 1\n"})
    write(repo, "new/b.py", "y = 1\n")      # untracked
    (repo / "gone.py").unlink()             # tracked, deleted in the working tree
    runner = RecordingRunner()
    check(repo, hook(), runner)
    assert runner.full[0][3:] == ["new/b.py", "src/a.py"]

def test_repo_without_python_files_skips_lint(tmp_path):
    repo = make_repo(tmp_path / "repo", {"README.md": "hello\n"})
    runner = FakeRunner()
    assert check(repo, hook(), runner) is None
    assert runner.commands == ["pytest"]

# tests/test_judge_guard.py
@pytest.mark.parametrize("path, expected", [
    ("src/x.py", True), ("app.py", True), ("tests/test_x.py", False), ("tools/x.py", False), ("src/x.md", False)])
def test_product_modules_are_python_outside_tests_and_tools(path, expected):
    assert is_product_module(path) is expected

def test_prompt_constant_edit_in_any_product_module_is_a_hit():
    diff = diff_for("src/agent.py", '+AGENT_PROMPT = "new"')
    assert ("prompt", "src/agent.py") in rules(t0_hits([], diff))
```

- [ ] **Step 6:** 运行这四个测试，预期：失败。
- [ ] **Step 7:** 实现。`check._commands(repo)`：pyflakes 的参数是 `listed_files(repo)` 中存在的 `.py`，已排序；列表为空则不含 pyflakes。`guard.is_product_module`：以 `.py` 结尾且不在 `tests/`、`tools/` 下；`guard.t0_hits` 和 `decide._prompt_modules` 改用它。
- [ ] **Step 8:** 调整依赖旧行为的夹具，断言不动：`judge_fakes.make_repo` 的默认文件和 `test_judge_check.py` 的 `frontend_repo` 各加 `"app.py": "x = 1\n"`；`test_python_only_edit_after_a_pass_skips_the_frontend` 改写入 `"x = 2\n"`，否则文件没有变化。
- [ ] **Step 9:** 运行全量测试和 `.venv/bin/python -m pyflakes tools tests/*.py`。预期：全部通过，pyflakes 无输出。提交。

### Task 2: 规则文件

**Files:**
- Create: `CLAUDE.md`、`AGENTS.md`、`docs/decision-policy.md`、`docs/decision-policy.zh.md`、`docs/engineering-principles.md`、`docs/development.md`、`tests/test_judge_policy_doc.py`

**Interfaces:**
- Consumes: `load_ids`、`mode_line`、`parse_modes`（Task 1）
- Produces: P-1.1、P-2.*、P-3.*、P-4.*、P-5.*；没有 J 条目

- [ ] **Step 1:** 复制并修改 `test_judge_policy_doc.py`：`test_policy_ids_parse_and_are_unique` 断言 `ids.clauses and ids.precedents == frozenset()`；`test_this_spec_is_all_human` 指向本迁移的 spec；其余不变。运行，预期：因缺少 policy 文件失败。
- [ ] **Step 2:** 写 `docs/decision-policy.md` 与中文镜像。P-2、P-4、P-5 原文保留；P-3 保留全部条目。来源里的 `spec 2026-…`、`ADR-…`、`Knowledge spec` 前加 `YK`。J 段写 `None yet.`。状态写明：2026-12-22 从 YK 迁移，待 owner 审批，批准前所有阶段保持 `human`。P-1 只有一条：

```markdown
- **P-1.1** The project goal is not set yet. Until the owner writes it here, escalate every decision whose answer depends on what the project is for. (source: spec 2026-12-22 §4)
```

- [ ] **Step 3:** 写 `CLAUDE.md`。
  - 原样保留：Brainstorming、Response format、Language、Core line、Rules for every change（含五道关）。
  - 重写：Goal 写“未定，owner 填写”，保留不依赖产品的条目（基本功优先、选对工具、owner 能解释每个决定、帮助学习、提交讲清意图）。命令改为 WL 的 venv、pytest、pyflakes。
  - 删除：流水线说明、`run_pipeline.py`、cookies、DeepSeek，以及指向 YK 文件的引用（`trace.py`、`test_aggregation.py`、⑤ D-001、OpenAPI 快照、`test_architecture.py`、ingest/player）。Priorities 去掉 YK 专属项。
  - 新增：不留 Claude 署名；judge 设计的指引改为 `docs/development.md`。
- [ ] **Step 4:** 写 `AGENTS.md`：标题改为 WL，设计指引改为 `docs/development.md`，规则不变。
- [ ] **Step 5:** 写 `docs/engineering-principles.md`：删除 §14、§22、第十六部分（YouTube 项目映射，含 §41、§42），改写开头两句对 YouTube 项目的引用；其余原样，编号不重排。
- [ ] **Step 6:** 写 `docs/development.md`：保留检查、hook、Codex 和 AppArmor 说明，改用 `JUDGE_*`；`quick` 不再标为试用；注明代码注释里的 `spec 2026-10-22`、`2026-10-26`、`2026-12-03` 指 YK 仓库的设计文档。
- [ ] **Step 7:** 验证：`grep -nE 'YouTube|run_pipeline|cookies\.txt|DeepSeek|CSR|VSR' CLAUDE.md AGENTS.md docs/engineering-principles.md` 只允许出现 AGENTS.md 里“不读 `cookies.txt`”一行；全量测试通过。提交。

### Task 3: 启用 hook 与 CI

**Files:**
- Create: `.claude/settings.json`、`tests/test_harness_settings.py`、`.github/workflows/ci.yml`

**Interfaces:**
- Consumes: `python -m tools.judge check|quick`、`.venv`（Task 1）

- [ ] **Step 1:** 复制 `test_harness_settings.py`，deny 只断言 `Read(./.env)` 和 `Read(./.env.*)`。运行，预期：因缺少 settings 失败。
- [ ] **Step 2:** 复制 `.claude/settings.json`，删去 `cookies.txt` 一条，hook 命令和超时不变。
- [ ] **Step 3:** 写 `ci.yml`：只留 `test` 任务，Python 3.12，安装 `.[dev]`，lint 用 `git ls-files -z '*.py' | xargs -0 python -m pyflakes`，测试用 `python -m pytest -q`；去掉 `fetch-depth: 0`。
- [ ] **Step 4:** 按 settings 里的原命令手动跑两个 hook，stdin 传 hook JSON。预期：`check` 无输出且生成 `.git/judge/check-passed.json`；对含未使用 import 的临时 `.py`，`quick` 输出 `"decision": "block"`。删除该临时文件。
- [ ] **Step 5:** 运行 `.venv/bin/python -m tools.judge doctor`，预期：`sandbox: ok`。全量测试通过后提交。
- [ ] **Step 6:** 在真实会话中编辑一个 `.py` 并结束回合，确认 `.git/judge/quick-log.jsonl` 新增一行、`check-passed.json` 已更新。若当前会话没有加载新 settings，请 owner 重开会话后再验证，未验证前不宣称完成。

### Task 4: 协作偏好记忆

**Files:**
- Create: `/home/linuxuser/.claude/projects/-home-linuxuser-WL/memory/` 下 6 个文件和 `MEMORY.md`（不进仓库）

- [ ] **Step 1:** 改写 6 条：`feedback-reply-in-chinese`、`feedback-ask-in-chat`、`feedback-explain-findings-with-context`、`feedback-verify-before-handoff`、`user-workflow-preferences`、`feedback-no-claude-coauthor`。保留规则、原因和用法，去掉 YK 的 PR 编号与功能名，注明来自 YK、2026-12-22 经 owner 同意用于 WL。
- [ ] **Step 2:** 写 `MEMORY.md`，每条一行。验证：6 个链接都指向存在的文件，正文里的 `[[…]]` 只指向这 6 条。

## 收尾

一次整分支审查，修复后向 owner 报告；owner 批准后合并到 `main`。WL 没有远程仓库，所以 CI 只能在本地核对命令，推送后才会真正运行。
