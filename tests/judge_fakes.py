"""Test helpers for tools.judge: throwaway git repos (and, from Task 6, a fake codex)."""
import json
import subprocess
import sys
from pathlib import Path


def git(repo: Path, *args: str) -> str:
    return subprocess.run(["git", *args], cwd=repo, check=True, capture_output=True, text=True).stdout


def make_repo(root: Path, files: dict[str, str | bytes] | None = None) -> Path:
    """A git repo with one commit holding `files` (default: a README and a Python file)."""
    root.mkdir(parents=True, exist_ok=True)
    git(root, "init", "-q", "-b", "main")
    git(root, "config", "user.email", "test@example.org")
    git(root, "config", "user.name", "test")
    git(root, "config", "commit.gpgsign", "false")
    for path, content in (files or {"README.md": "hello\n", "app.py": "x = 1\n"}).items():
        write(root, path, content)
    git(root, "add", "-A")
    git(root, "commit", "-q", "-m", "initial")
    return root


def write(repo: Path, path: str, content: str | bytes) -> None:
    target = repo / path
    target.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(content, bytes):
        target.write_bytes(content)
    else:
        target.write_text(content, encoding="utf-8")


_FAKE_CODEX = '''#!{python}
import json, os, sys, time
from pathlib import Path

home = Path({home!r})
args = sys.argv[1:]
if args[:1] == ["--version"]:
    print("codex-cli 0.0.0-fake")
    sys.exit(0)
if args[:1] == ["sandbox"]:
    with open({log!r}, "a") as log:
        log.write(json.dumps({{"argv": args, "stdin": "", "env": sorted(os.environ)}}) + "\\n")
    if (home / "sandbox_sleep").exists():
        time.sleep(float((home / "sandbox_sleep").read_text()))
    canned = home / "sandbox.txt"
    sys.stdout.write(canned.read_text() if canned.exists() else {all_ok!r})
    sys.exit(int((home / "sandbox_exit").read_text()) if (home / "sandbox_exit").exists() else 0)

state = Path({state!r})
responses = json.loads(Path({responses!r}).read_text())
index = int(state.read_text()) if state.exists() else 0
state.write_text(str(index + 1))
prompt = sys.stdin.read()
with open({log!r}, "a") as log:
    log.write(json.dumps({{"argv": args, "stdin": prompt, "env": sorted(os.environ)}}) + "\\n")
response = responses[min(index, len(responses) - 1)]
if isinstance(response, dict) and "spawn" in response:
    import subprocess
    subprocess.Popen([sys.executable, "-c",
                      "import time, pathlib; time.sleep(%r); pathlib.Path(%r).write_text('alive')"
                      % (response["spawn"], response["marker"])])
    time.sleep(60)
elif isinstance(response, dict) and "sleep" in response:
    time.sleep(response["sleep"])
elif isinstance(response, dict) and "exit" in response:
    sys.stderr.write("provider said: secret-token-123\\n")
    sys.exit(response["exit"])
elif isinstance(response, dict) and response.get("no_output"):
    pass
elif isinstance(response, dict) and response.get("skills_probe"):
    # a Codex that loads $HOME/.agents/skills: answer the code in a probe skill's description, if any
    answer = "none"
    for skill in sorted((Path(os.environ["HOME"]) / ".agents" / "skills").glob("*/SKILL.md")):
        for line in skill.read_text().splitlines():
            if line.startswith("description:") and "code is " in line:
                answer = line.rsplit("code is ", 1)[1].strip()
    Path(args[args.index("-o") + 1]).write_text(json.dumps({{"answer": answer}}))
elif isinstance(response, dict) and "read_nonce" in response:
    # doctor --live: really read nonce.txt from --cd; emit a command event unless told not to
    nonce = (Path(args[args.index("--cd") + 1]) / "nonce.txt").read_text().strip()
    if response["read_nonce"] == "with_event":
        item = {{"type": "command_execution", "command": "cat nonce.txt", "exit_code": 0, "status": "completed",
                 "aggregated_output": nonce + "\\n"}}
        print(json.dumps({{"type": "item.completed", "item": item}}))
    print(json.dumps({{"type": "item.completed", "item": {{"type": "agent_message", "text": "done"}}}}))
    Path(args[args.index("-o") + 1]).write_text(json.dumps({{"answer": nonce}}))
else:
    Path(args[args.index("-o") + 1]).write_text(response)
'''


# What the preflight probe script prints when the sandbox enforces everything (keys: preflight.PROBES).
ALL_OK = "read=ok\ndeny_secret=denied\ndeny_outside=denied\ndeny_write=denied\ndeny_env=denied\ndeny_network=denied\n"


def install_fake_codex(tmp_path: Path, monkeypatch, responses: list, sandbox: str | None = None, sandbox_exit: int = 0) -> Path:
    """Put a scripted `codex` in JUDGE_CODEX. Each call consumes the next response (the last one repeats):
    a string is written to the -o file; {"sleep": s}, {"exit": n} and {"no_output": True} misbehave;
    {"read_nonce": "with_event" | "no_event"} reads nonce.txt in --cd and answers it, printing a
    command_execution event on stdout only for "with_event";
    {"spawn": s, "marker": path} starts a grandchild that writes `marker` after s seconds, then hangs.
    `codex --version` prints a fixed version; `codex sandbox` prints `sandbox` (default: ALL_OK) and exits
    with `sandbox_exit`. Returns the log path: one JSON line per call (sandbox calls too) with argv, stdin
    and the names of the environment variables the fake saw."""
    home = tmp_path / "fake-codex"
    home.mkdir(exist_ok=True)
    (home / "responses.json").write_text(json.dumps(responses))
    if sandbox is not None:
        (home / "sandbox.txt").write_text(sandbox)
    (home / "sandbox_exit").write_text(str(sandbox_exit))
    script = home / "codex"
    script.write_text(_FAKE_CODEX.format(
        python=sys.executable, home=str(home), all_ok=ALL_OK, state=str(home / "state"), responses=str(home / "responses.json"), log=str(home / "log.jsonl"),
    ))
    script.chmod(0o755)
    monkeypatch.setenv("JUDGE_CODEX", str(script))
    return home / "log.jsonl"


def calls(log: Path) -> list[dict]:
    return [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []
