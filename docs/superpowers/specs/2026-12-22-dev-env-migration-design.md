# 从 YK 迁移开发环境到 WL

- **状态：** 范围已由 owner 批准（2026-12-22）；计划待审
- **Decision mode:** brainstorm=human, spec=human, plan=human, implement=human, review=human
- **来源：** `/home/linuxuser/projects/YK` 的 `main`，提交 `362b34d`

## 1. 目的

WL 还没定做什么、用什么技术栈。先把 YK 里已验证的开发环境搬过来：judge 模块、项目级 Claude 配置、通用工程规则。
WL 定位后只需补内容，不需再搭环境。

- **目标：** judge 可用、两个 hook 真实触发、规则文件不含 YK 的业务内容。
- **非目标：** 搭业务代码骨架；把 judge 抽成共享包；修改 YK。
- **不能出现：** 空项目被 Stop hook 误拦；保护规则静默失效；YK 的判例影响 WL 的决策；密钥或 cookies 被复制。

## 2. 方案

| 方案 | 取舍 |
|---|---|
| **A. 复制并解耦（已选）** | WL 可独立修改；代价是 YK 以后的修复要手工同步 |
| B. 抽成两个项目共用的包 | 只维护一份；但要改动 YK，且只有两个使用方，过早抽象 |
| C. 原样复制 | 最快；但 lint 目录写死 `analysis/`，Stop hook 会拦截，prompt 保护会失效 |

## 3. 迁移范围

**迁移并修改**

- `tools/judge/`（不含 `replay/`）、`tools/__init__.py`、对应测试、`judge_fakes.py`、`test_harness_settings.py`。
- `.claude/settings.json`、`CLAUDE.md`、`AGENTS.md`、`docs/decision-policy.md` 及 `.zh.md`、`docs/engineering-principles.md`、`docs/development.md`、`.gitignore`、CI 的 Python 任务。
- 协作偏好记忆：中文回复、在聊天里提问、解释发现时带背景、交付前回读、spec→plan→PR 流程、不留 Claude 署名。

**不迁移：** `replay/` 与 `eval/judge/`、判例 J-1 至 J-17、YK 的 spec/plan/ADR、路线图记忆、`.env`、`cookies.txt`、`.venv`、`outputs/`、`data/`、`.metrics/`、`target/`。
插件、用户级 skills、Codex CLI、bwrap 的 AppArmor 配置、`~/tools/unclebob` 是本机共用的，无需处理。

## 4. 关键设计

1. **lint 范围自动发现。** 检查 git 列出的全部 `.py`（已跟踪和未忽略的未跟踪文件），没有 `.py` 时跳过 pyflakes。讨论时说的是“目录可配置”，这里改为自动发现：不需要配置，新增源码目录也不会漏检。
2. **prompt 保护按排除法。** `tests/`、`tools/` 之外的所有 `.py` 都算产品代码，不再绑定 `analysis/`。宁可多上交给人，也不静默放过。
3. **前端检查保留。** 没有 `frontend/package.json` 时不触发。
4. **去掉 YK 命名。** `YK_JUDGE_*` 改为 `JUDGE_*`。三个 prompt 模板第一行写着 "the YK repository"，改为 "this repository"，prompt 版本升为 `judge-v5`。
5. **policy 先占位。** P-1 只留一条：目标未定，凡依赖项目目标的决策一律上交。J 段为空。owner 审过之前不启用 `codex` 模式。
6. **规则只从 `main` 读。** 沿用 YK 的设计，因此规则文件合入 `main` 后 judge 才能使用。

## 5. 完成标准

- judge 测试全绿，pyflakes 无输出。
- 两个 hook 在真实会话中触发过，以 `.git/judge/` 下的记录为证。
- `python -m tools.judge doctor` 显示 `sandbox: ok`。
- `tools/`、`tests/`、`CLAUDE.md`、`AGENTS.md`、`docs/engineering-principles.md` 中没有 YK 业务内容。

## Decision log

None yet.
