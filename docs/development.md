# 开发流程

## 环境

```shell
python3 -m venv .venv
.venv/bin/python -m pip install -e ".[dev]"
```

如果报错 `ensurepip is not available`（系统没装 `python3-venv`），又不想用 sudo，可以借用本机任意一个已有的 pip：

```shell
python3 -m venv --clear --without-pip .venv
<另一个 venv>/bin/python -m pip --python .venv/bin/python install pip
.venv/bin/python -m pip install -e ".[dev]"
```

## 验证

```shell
.venv/bin/python -m pytest -q                                   # 约 1 分钟，主要是 judge 的测试
git ls-files -z --cached --others --exclude-standard '*.py' | xargs -0 .venv/bin/python -m pyflakes
```

lint 命令包含还没 `git add` 的新文件。如果删了文件但还没提交，它会报 `No such file`；Stop hook 会自动跳过这类文件。

## Claude Code 的自动检查（`.claude/settings.json`）

| 机制 | 何时触发 | 做什么 |
|---|---|---|
| Stop hook：`python -m tools.judge check` | 每轮回复结束 | pyflakes（git 列出的全部 `.py`）+ pytest；`frontend/` 自上次通过后有变化时，再跑前端的 typecheck、lint、vitest（约 90 s）。失败就挡住本轮，让 Claude 继续修，最多连续 3 次 |
| PostToolUse hook：`python -m tools.judge quick` | 每次 Edit/Write 之后 | 只检查刚改的那一个文件：`.py` 用 pyflakes（约 0.2 s），`frontend/` 下的 `.ts/.tsx` 用 eslint（约 3 s） |
| `permissions.deny` | Claude 用 Read 工具读文件时 | 拒绝读 `.env`、`.env.*` |

几个取舍：

- **前端检查按目录判断要不要跑。** 前端指纹用的是 `frontend/` 在 HEAD 里的 tree id，不是 commit id。所以只改 Python 或只提交 Python 时不会重跑前端，否则每轮要多等 90 秒。没装前端依赖（没有 `frontend/node_modules`）时，hook 会提示 `npm --prefix frontend ci`，但不会把这次记成“通过”。
- **deny 规则比 CLAUDE.md 里的一句话更可靠。** CLAUDE.md 只是请求，deny 由工具层强制执行。它管不到 Bash（比如 `cat .env`），所以 CLAUDE.md 里那条规则仍然保留。`tests/test_harness_settings.py` 把这些规则和两个 hook 固定住，防止被悄悄删掉。
- **为什么还要 `quick`。** Stop hook 要到一轮结束才报 lint 错误，而那时已经在错误上叠了几次编辑。每次检查都会追加一行到 `.git/judge/quick-log.jsonl`（文件、工具、是否通过、耗时）。

## Codex 审查与决策（可选）

`tools/judge/` 让 Codex 担任 Claude 的审查员，并在书面决策策略（[`docs/decision-policy.md`](decision-policy.md)）约束下替人做 T1 级别的小决定；重要决定和 PR 审批始终由人负责。**目前所有阶段都是 `human`**：policy 从 YK 迁移而来，要等所有者针对本项目批准后才能启用 `codex`。

模块从 YK 仓库（`362b34d`）复制，不含 replay 评测。代码注释里的 `spec 2026-10-22`、`spec 2026-10-26`、`spec 2026-12-03` 指 YK 仓库 `docs/superpowers/specs/` 下的 judge 设计文档；YK 之后的修复需要手工同步过来。

```shell
npm i -g @openai/codex && codex login       # 一次性安装与登录
.venv/bin/python -m tools.judge check                  # Stop hook：pyflakes + pytest，前端有变化时加跑前端检查（无模型）
.venv/bin/python -m tools.judge decide --spec <spec> --request <request.json>
.venv/bin/python -m tools.judge review --spec <spec> --base main --checkpoint final
.venv/bin/python -m tools.judge doctor [--live]        # 沙箱实际拦住了什么；--live 多做一次真实模型调用
```

不安装 Codex 时，`decide` / `review` 会以退出码 3 上交给人，项目其余部分照常工作；测试使用假的 `codex`，不联网。

Judge 的规则（policy、`CLAUDE.md`、`AGENTS.md`、工程原则）固定从 `main` 的最新提交读取，和改动代码一起直接放进 prompt，总量有 600 KB 的字节预算（`JUDGE_PROMPT_MAX_BYTES`）。Codex 在 `judge` 权限配置下运行：只能读快照，拒绝读取疑似密钥的文件，不能写，也看不到 API key。每次调用前会先用探针检查沙箱，权限比预期宽就直接拒绝。Codex 会自动加载 `~/.agents/skills` 里的用户 skill（`--ignore-user-config` 也挡不住），所以 judge 默认把 Codex 放在一个临时的空 HOME 里运行，同时让 `CODEX_HOME` 仍然指向真实目录以保留登录（`JUDGE_SKILLS=off`，设为 `inherit` 可关闭隔离）。`doctor --live` 的 `skills` 行会实测这一点。

`review` 还会把 `docs/superpowers/plans/` 里 `**Spec:**` 行指向该 spec 的 plan 原文放进 prompt（与 spec 一样属于必选部分），让 Codex 把实现与 plan 写死的名字、签名、路径和数值逐项对照：偏离 plan、却没有在 spec 的 Decision log 里留下 `D-n`/`R-n` 记录的决定，会被报为 `undeclared_decision`。找不到 plan 时 prompt 会注明未做对照，输出里的 `plans` 为空。

### Codex sandbox (AppArmor)

Ubuntu 23.10+ 默认开启 `kernel.apparmor_restrict_unprivileged_userns=1`，Codex 的 bwrap 沙箱会因此无法启动（`doctor` 显示 `sandbox: unavailable`）。为 bwrap 单独加一个 AppArmor 配置即可，不需要关闭系统限制：

```shell
sudo tee /etc/apparmor.d/bwrap >/dev/null <<'PROFILE'
abi <abi/4.0>,
include <tunables/global>

profile bwrap /usr/bin/bwrap flags=(unconfined) {
  userns,
  include if exists <local/bwrap>
}
PROFILE
sudo apparmor_parser -r /etc/apparmor.d/bwrap
.venv/bin/python -m tools.judge doctor                 # 期望：sandbox: ok
```

撤销：`sudo apparmor_parser -R /etc/apparmor.d/bwrap`，然后删除该文件。
