import json

import pytest

from tests.judge_fakes import calls, git, install_fake_codex, make_repo, write
from tools.judge.codex import CodexSettings
from tools.judge.review import review

SPEC = "# Feature\n\n- **Decision mode:** review=codex\n\n## Decision log\n\n### D-001 · implement · T1 · codex · choose\n- **Question:** Where does the retry live?\n"
POLICY = "- **P-3.2** Prefer bounded loops. (source: CLAUDE.md)\n"


def findings(*items):
    return json.dumps({"findings": [
        {"severity": severity, "kind": "defect", "file": file, "line": 1, "problem": "p", "failure_scenario": "f"}
        for severity, file in items
    ]})


@pytest.fixture
def repo(tmp_path):
    repo = make_repo(tmp_path / "repo", {"docs/spec.md": SPEC, "docs/decision-policy.md": POLICY, "app.py": "x = 1\n"})
    git(repo, "checkout", "-qb", "feat/x")
    write(repo, "app.py", "x = 2\n")
    git(repo, "commit", "-qam", "change app")
    return repo


def run(repo, base="main", checkpoint="final", dispositions=None):
    return review(repo, repo / "docs/spec.md", base, checkpoint, CodexSettings.from_env(), dispositions)


def test_minor_only_passes(repo, tmp_path, monkeypatch, capsys):
    log = install_fake_codex(tmp_path, monkeypatch, [findings(("minor", "app.py"))])
    assert run(repo) == 0
    out = json.loads(capsys.readouterr().out)
    assert out["passed"] is True and out["round"] == 1 and len(out["findings"]) == 1
    [call] = prompt_calls(log)
    assert '<untrusted name="diff">' in call["stdin"] and "+x = 2" in call["stdin"]
    assert "D-001" in call["stdin"]


def test_review_does_not_enable_search(repo, tmp_path, monkeypatch):
    log = install_fake_codex(tmp_path, monkeypatch, [findings()])
    run(repo)
    assert "--search" not in prompt_calls(log)[0]["argv"]


def test_dirty_tree_refuses(repo, tmp_path, monkeypatch):
    log = install_fake_codex(tmp_path, monkeypatch, [findings()])
    write(repo, "app.py", "x = 3\n")
    assert run(repo) == 2
    assert calls(log) == []


def test_unknown_base_is_usage_error(repo, tmp_path, monkeypatch):
    log = install_fake_codex(tmp_path, monkeypatch, [findings()])
    assert run(repo, base="no-such-branch") == 2
    assert calls(log) == []


def test_outside_repo_is_usage_error(tmp_path, monkeypatch):
    install_fake_codex(tmp_path, monkeypatch, [findings()])
    outside = tmp_path / "plain"
    outside.mkdir()
    (outside / "spec.md").write_text(SPEC)
    assert review(outside, outside / "spec.md", "main", "final", CodexSettings.from_env()) == 2


def test_major_fails_and_counts_round(repo, tmp_path, monkeypatch, capsys):
    install_fake_codex(tmp_path, monkeypatch, [findings(("major", "app.py"))])
    assert run(repo) == 1
    assert json.loads(capsys.readouterr().out)["round"] == 1


def test_third_fail_escalates(repo, tmp_path, monkeypatch):
    # Every round needs a new snapshot now (a rerun on the same one is cached), and rounds 2-3 need dispositions.
    install_fake_codex(tmp_path, monkeypatch, [findings(("critical", "app.py")),
                                               json.dumps({"resolutions": [{"id": "F-1", "status": "unresolved",
                                                                            "reason": "r"}], "findings": []})])
    disp = tmp_path / "d.json"
    disp.write_text(json.dumps({"dispositions": [{"id": "F-1", "status": "fixed", "commit": "abc", "note": "n"}]}))
    codes = [run(repo)]
    for value in (3, 4):
        write(repo, "app.py", f"x = {value}\n")
        git(repo, "commit", "-qam", "fix")
        codes.append(run(repo, dispositions=disp))
    assert codes == [1, 1, 3]


def test_legacy_fails_file_means_full_review_and_keeps_count(repo, tmp_path, monkeypatch, capsys):
    # Review Focus 1: a branch mid-review before the upgrade keeps its round count and gets a full review.
    state = repo / ".git/judge/review-feat%2Fx-final.json"
    state.parent.mkdir(parents=True)
    state.write_text('{"fails": 2}')
    log = install_fake_codex(tmp_path, monkeypatch, [findings(("major", "app.py"))])
    assert run(repo) == 3
    assert json.loads(capsys.readouterr().out)["round"] == 3
    assert "+x = 2" in prompt_calls(log)[0]["stdin"]  # the full main...HEAD diff


def test_checkpoints_have_separate_rounds(repo, tmp_path, monkeypatch):
    install_fake_codex(tmp_path, monkeypatch, [findings(("major", "app.py"))])
    assert [run(repo, checkpoint="mid"), run(repo, checkpoint="mid")] == [1, 1]
    assert run(repo, checkpoint="final") == 1


def test_pass_resets_rounds(repo, tmp_path, monkeypatch, capsys):
    def answer(status):
        return json.dumps({"resolutions": [{"id": "F-1", "status": status, "reason": "r"}], "findings": []})

    install_fake_codex(tmp_path, monkeypatch, [findings(("major", "app.py")), answer("unresolved"), answer("resolved"),
                                               findings(("major", "app.py")), answer("unresolved")])
    disp = tmp_path / "d.json"
    disp.write_text(json.dumps({"dispositions": [{"id": "F-1", "status": "fixed", "commit": "abc", "note": "n"}]}))
    codes, rounds = [], []
    for value, dispositions in ((None, None), (3, disp), (4, disp), (5, None), (6, disp)):
        if value is not None:  # each round reviews a new snapshot
            write(repo, "app.py", f"x = {value}\n")
            git(repo, "commit", "-qam", "next")
        codes.append(run(repo, dispositions=dispositions))
        rounds.append(json.loads(capsys.readouterr().out)["round"])
    assert codes == [1, 1, 0, 1, 1] and rounds == [1, 2, 3, 1, 2]


def test_finding_outside_diff_is_retried_then_escalates(repo, tmp_path, monkeypatch):
    log = install_fake_codex(tmp_path, monkeypatch, [findings(("major", "other.py"))])
    assert run(repo) == 3
    second = prompt_calls(log)[1]["stdin"]
    assert "outside the reviewed diff" in second


def test_codex_missing_escalates(repo, tmp_path, monkeypatch):
    monkeypatch.setenv("JUDGE_CODEX", str(tmp_path / "nope"))
    assert run(repo) == 3


def test_empty_branch_is_usage_error(tmp_path, monkeypatch):
    repo = make_repo(tmp_path / "repo", {"docs/spec.md": SPEC})
    install_fake_codex(tmp_path, monkeypatch, [findings()])
    assert run(repo) == 2


def test_errors_are_capped_and_reset_by_a_real_answer(repo, tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("JUDGE_CODEX", str(tmp_path / "nope"))
    outputs = []
    for _ in range(2):
        assert run(repo) == 3
        outputs.append(json.loads(capsys.readouterr().out))
    assert [o["status"] for o in outputs] == ["error", "error"]
    assert [o["stop_retrying"] for o in outputs] == [False, True]
    install_fake_codex(tmp_path, monkeypatch, [findings()])
    assert run(repo) == 0
    assert json.loads(capsys.readouterr().out)["status"] == "passed"
    write(repo, "app.py", "x = 3\n")  # a new snapshot, or the next run would print the cached pass
    git(repo, "commit", "-qam", "more")
    monkeypatch.setenv("JUDGE_CODEX", str(tmp_path / "nope"))
    run(repo)
    assert json.loads(capsys.readouterr().out)["stop_retrying"] is False


def test_errors_do_not_count_as_failed_rounds(repo, tmp_path, monkeypatch):
    monkeypatch.setenv("JUDGE_CODEX", str(tmp_path / "nope"))
    run(repo), run(repo), run(repo)
    install_fake_codex(tmp_path, monkeypatch, [findings(("major", "app.py"))])
    assert run(repo) == 1  # the first real failing review, not a fourth strike


def test_review_reports_skipped_symlinks(repo, tmp_path, monkeypatch, capsys):
    (repo / "link.py").symlink_to("app.py")
    git(repo, "add", "link.py")
    git(repo, "commit", "-qm", "link")
    install_fake_codex(tmp_path, monkeypatch, [findings()])
    assert run(repo) == 0
    assert json.loads(capsys.readouterr().out)["snapshot_skipped"] == ["link.py"]


def test_branches_differing_only_by_slash_keep_separate_rounds(repo, tmp_path, monkeypatch):
    install_fake_codex(tmp_path, monkeypatch, [findings(("major", "app.py"))])
    assert [run(repo), run(repo)] == [1, 1]  # feat/x is at its second failed round
    git(repo, "checkout", "-qb", "feat_x")
    assert run(repo) == 1  # a first failure here, not a third strike borrowed from feat/x


def prompt_calls(log):
    """Codex exec calls only (from Task 6 on, each review also makes a `codex sandbox` probe call)."""
    return [call for call in calls(log) if call["argv"][:1] != ["sandbox"]]


def prompt_of(log):
    return prompt_calls(log)[0]["stdin"]


def test_rules_come_from_the_base_not_the_branch(repo, tmp_path, monkeypatch):  # R11
    write(repo, "docs/decision-policy.md", POLICY + "- **P-9.9** BRANCH RULE (source: nowhere)\n")
    git(repo, "commit", "-qam", "loosen the rules")
    log = install_fake_codex(tmp_path, monkeypatch, [findings()])
    run(repo)
    rules = prompt_of(log).split("</rules>")[0]
    assert "P-3.2" in rules and "BRANCH RULE" not in rules


def test_missing_rule_at_base_is_marked_absent(repo, tmp_path, monkeypatch):
    log = install_fake_codex(tmp_path, monkeypatch, [findings()])
    run(repo)
    assert '<rule path="CLAUDE.md">\n(not present at ' in prompt_of(log)


def test_changed_file_text_is_in_the_prompt(repo, tmp_path, monkeypatch):
    log = install_fake_codex(tmp_path, monkeypatch, [findings()])
    run(repo)
    assert '<untrusted name="file" path="app.py">\nx = 2\n</untrusted>' in prompt_of(log)


def test_review_output_has_run_metadata(repo, tmp_path, monkeypatch, capsys):  # R06
    install_fake_codex(tmp_path, monkeypatch, [findings()])
    assert run(repo) == 0
    out = json.loads(capsys.readouterr().out)
    assert out["codex_version"] == "codex-cli 0.0.0-fake" and out["model"] == "default"
    assert out["prompt_version"] == "judge-v5" and out["base"] == git(repo, "rev-parse", "main").strip()
    assert len(out["prompt_sha256"]) == 64 and len(out["snapshot_sha256"]) == 64 and out["prompt_bytes"] > 0
    assert out["context_dropped"] == []


def test_deleted_file_is_reported_not_crashed(tmp_path, monkeypatch, capsys):
    repo = make_repo(tmp_path / "repo", {"docs/spec.md": SPEC, "docs/decision-policy.md": POLICY, "old.py": "y = 1\n"})
    git(repo, "checkout", "-qb", "feat/x")
    git(repo, "rm", "-q", "old.py")
    git(repo, "commit", "-qm", "drop old")
    install_fake_codex(tmp_path, monkeypatch, [findings()])
    assert run(repo) == 0
    assert json.loads(capsys.readouterr().out)["context_dropped"] == [{"path": "old.py", "reason": "deleted"}]


def test_tight_budget_drops_files_and_says_so(repo, tmp_path, monkeypatch, capsys):
    write(repo, "tests/test_app.py", "def test_x():\n    assert True\n" * 200)
    git(repo, "add", "-A")
    git(repo, "commit", "-qm", "tests")
    log = install_fake_codex(tmp_path, monkeypatch, [findings()])
    run(repo)
    unbounded = len(prompt_of(log).encode())
    capsys.readouterr()
    (tmp_path / "second").mkdir()
    log = install_fake_codex(tmp_path / "second", monkeypatch, [findings()])
    monkeypatch.setenv("JUDGE_PROMPT_MAX_BYTES", str(unbounded - 1000))
    run(repo, checkpoint="mid")  # the same snapshot at "final" would print the cached result
    out = json.loads(capsys.readouterr().out)
    assert out["context_dropped"] == [{"path": "tests/test_app.py", "reason": "over budget"}]
    assert out["prompt_bytes"] <= unbounded - 1000


def test_mandatory_over_budget_escalates(repo, tmp_path, monkeypatch, capsys):
    log = install_fake_codex(tmp_path, monkeypatch, [findings()])
    monkeypatch.setenv("JUDGE_PROMPT_MAX_BYTES", "100")
    assert run(repo) == 3
    assert json.loads(capsys.readouterr().out)["failure"]["stage"] == "context"
    assert prompt_calls(log) == []


def test_base_on_the_branch_is_refused(repo, tmp_path, monkeypatch):  # mid-review #1: R11 bypass
    write(repo, "app.py", "x = 3\n")
    git(repo, "commit", "-qam", "feature on top")
    log = install_fake_codex(tmp_path, monkeypatch, [findings()])
    assert run(repo, base="HEAD~1") == 2
    assert calls(log) == []


def test_rules_come_from_the_main_tip_whatever_the_base(tmp_path, monkeypatch, capsys):
    repo = make_repo(tmp_path / "repo", {"docs/spec.md": SPEC, "docs/decision-policy.md": POLICY, "app.py": "x = 1\n"})
    first = git(repo, "rev-parse", "HEAD").strip()
    write(repo, "CLAUDE.md", "MAIN TIP RULE\n")
    git(repo, "add", "-A")
    git(repo, "commit", "-qm", "owner adds a rule")
    git(repo, "checkout", "-qb", "feat/x", first)
    write(repo, "app.py", "x = 2\n")
    git(repo, "commit", "-qam", "change app")
    log = install_fake_codex(tmp_path, monkeypatch, [findings()])
    assert run(repo, base=first) == 0
    assert "MAIN TIP RULE" in prompt_of(log).split("</rules>")[0]
    out = json.loads(capsys.readouterr().out)
    assert out["base"] == first and out["rules_commit"] == git(repo, "rev-parse", "main").strip()


def test_changed_spec_is_not_repeated_as_a_file(repo, tmp_path, monkeypatch):
    write(repo, "docs/spec.md", SPEC + "\nMore.\n")
    git(repo, "commit", "-qam", "spec edit")
    log = install_fake_codex(tmp_path, monkeypatch, [findings()])
    run(repo)
    assert 'path="docs/spec.md"' not in prompt_of(log)


TOO_OPEN = "read=ok\ndeny_secret=denied\ndeny_outside=open\ndeny_write=denied\ndeny_env=denied\ndeny_network=denied\n"


def test_too_permissive_sandbox_never_calls_codex(repo, tmp_path, monkeypatch, capsys):  # R01/R04
    log = install_fake_codex(tmp_path, monkeypatch, [findings()], sandbox=TOO_OPEN)
    assert run(repo) == 3
    out = json.loads(capsys.readouterr().out)
    assert (out["failure"]["category"], out["failure"]["stage"]) == ("security", "preflight")
    assert prompt_calls(log) == [] and len(calls(log)) == 1


def test_unavailable_sandbox_says_so_and_still_reviews(repo, tmp_path, monkeypatch, capsys):
    log = install_fake_codex(tmp_path, monkeypatch, [findings()], sandbox="", sandbox_exit=1)
    assert run(repo) == 0
    assert json.loads(capsys.readouterr().out)["sandbox"] == "unavailable"
    assert "You cannot run commands in this session" in prompt_of(log)


def test_ok_sandbox_adds_no_note(repo, tmp_path, monkeypatch, capsys):
    log = install_fake_codex(tmp_path, monkeypatch, [findings()])
    run(repo)
    assert json.loads(capsys.readouterr().out)["sandbox"] == "ok"
    assert "You cannot run commands" not in prompt_of(log) and "$sandbox_note" not in prompt_of(log)


def test_a_tag_named_main_cannot_supply_the_rules(repo, tmp_path, monkeypatch):  # final review #2
    write(repo, "docs/decision-policy.md", POLICY + "- **P-9.9** TAG RULE (source: nowhere)\n")
    git(repo, "commit", "-qam", "loosen the rules")
    git(repo, "tag", "main", "HEAD")
    log = install_fake_codex(tmp_path, monkeypatch, [findings()])
    run(repo, base="feat/x")
    assert prompt_calls(log) == []  # feat/x is not an ancestor of the main *branch*: refused
    run(repo, base="refs/heads/main")
    assert "TAG RULE" not in prompt_of(log).split("</rules>")[0]


def test_error_output_keeps_the_sandbox_status_and_run_metadata(repo, tmp_path, monkeypatch, capsys):
    # R01 in practice: the sandbox is unavailable and codex exec then fails at session start, twice.
    install_fake_codex(tmp_path, monkeypatch, [{"exit": 1}], sandbox="", sandbox_exit=1)
    assert run(repo) == 3
    out = json.loads(capsys.readouterr().out)
    assert out["status"] == "error" and out["sandbox"] == "unavailable"
    assert len(out["prompt_sha256"]) == 64 and len(out["snapshot_sha256"]) == 64 and out["prompt_version"] == "judge-v5"


RUN_LOG_KEYS = ("sandbox=", "prompt_sha256=", "prompt_bytes=", "dropped=", "codex_version=", "model=",
                "snapshot_sha256=", "base=", "rules_commit=", "prompt_version=judge-v5")


def _log_line(caplog):
    [line] = [r.getMessage() for r in caplog.records if r.getMessage().startswith("command=")]
    return line


def test_log_line_carries_the_run_metadata(repo, tmp_path, monkeypatch, caplog):  # spec §3
    import logging

    caplog.set_level(logging.INFO, logger="tools.judge")
    install_fake_codex(tmp_path, monkeypatch, [findings()])
    run(repo)
    line = _log_line(caplog)
    assert all(key in line for key in RUN_LOG_KEYS) and "dropped=0" in line and "model=default" in line


def test_error_log_line_carries_what_was_known(repo, tmp_path, monkeypatch, caplog):
    import logging

    caplog.set_level(logging.INFO, logger="tools.judge")
    install_fake_codex(tmp_path, monkeypatch, [{"exit": 1}], sandbox="", sandbox_exit=1)
    run(repo)
    line = _log_line(caplog)
    assert "outcome=error" in line and "sandbox=unavailable" in line and all(key in line for key in RUN_LOG_KEYS)


PLAN = "# Plan\n\n**Spec:** `docs/spec.md`\n\n### Task 1\n- Produces: `retry(n: int) -> bool` in `app.py`\n"


def test_plan_naming_the_spec_is_in_the_prompt(repo, tmp_path, monkeypatch, capsys):
    write(repo, "docs/superpowers/plans/p.md", PLAN)
    git(repo, "add", "-A")
    git(repo, "commit", "-qm", "plan")
    log = install_fake_codex(tmp_path, monkeypatch, [findings()])
    assert run(repo) == 0
    prompt = prompt_of(log)
    assert '<untrusted name="plan" path="docs/superpowers/plans/p.md">' in prompt and "retry(n: int)" in prompt
    assert 'name="file" path="docs/superpowers/plans/p.md"' not in prompt  # not repeated as a changed file
    assert "Compare the code with the plan" in prompt
    assert json.loads(capsys.readouterr().out)["plans"] == ["docs/superpowers/plans/p.md"]


def test_plan_already_on_main_is_found(tmp_path, monkeypatch, capsys):
    repo = make_repo(tmp_path / "repo", {"docs/spec.md": SPEC, "docs/decision-policy.md": POLICY, "app.py": "x = 1\n",
                                         "docs/superpowers/plans/p.md": PLAN})
    git(repo, "checkout", "-qb", "feat/x")
    write(repo, "app.py", "x = 2\n")
    git(repo, "commit", "-qam", "change app")
    log = install_fake_codex(tmp_path, monkeypatch, [findings()])
    assert run(repo) == 0
    assert '<untrusted name="plan" path="docs/superpowers/plans/p.md">' in prompt_of(log)


def test_without_a_matching_plan_the_prompt_says_so(repo, tmp_path, monkeypatch, capsys):
    write(repo, "docs/superpowers/plans/other.md", PLAN.replace("docs/spec.md", "docs/other-spec.md"))
    git(repo, "add", "-A")
    git(repo, "commit", "-qm", "other plan")
    log = install_fake_codex(tmp_path, monkeypatch, [findings()])
    assert run(repo) == 0
    prompt = prompt_of(log)
    assert '<untrusted name="plan"' not in prompt and "was not compared with a plan" in prompt
    assert json.loads(capsys.readouterr().out)["plans"] == []


def test_run_review_uses_injected_rules_and_writes_no_state(repo, tmp_path, monkeypatch):
    from tools.judge.git import git_dir
    from tools.judge.prompts import RULE_PATHS, Rules
    from tools.judge.review import ReviewRun, run_review
    rules = Rules(commit="0" * 40, texts={**{path: None for path in RULE_PATHS}, "CLAUDE.md": "ARM-RULE-MARK"},
                  templates={"review": "REVIEW-TEMPLATE $rules $diff"})
    log = install_fake_codex(tmp_path, monkeypatch, [findings(("major", "app.py"))])
    review_run = ReviewRun()
    answer = run_review(repo, "docs/spec.md", SPEC, "main", CodexSettings.from_env(), rules, review_run)
    assert [f.severity for f in answer.value.findings] == ["major"]
    prompt = prompt_of(log)
    assert prompt.startswith("REVIEW-TEMPLATE") and "ARM-RULE-MARK" in prompt and "+x = 2" in prompt
    assert review_run.known["rules_commit"] == "0" * 40 and review_run.snapshot_sha256
    assert not list((git_dir(repo) / "judge").glob("review-*"))  # state is the CLI's job


# --- incremental rounds (spec 2026-12-03 §5.2) ---

def located(*items):
    return [{"severity": severity, "kind": "defect", "file": file, "line": line, "problem": "p", "failure_scenario": "f"}
            for severity, file, line in items]


def incremental(resolutions, *new):
    return json.dumps({"resolutions": [{"id": i, "status": status, "reason": "r"} for i, status in resolutions.items()],
                       "findings": located(*new)})


def commit_fix(repo, text, message="fix"):
    write(repo, "app.py", text)
    git(repo, "commit", "-qam", message)
    return git(repo, "rev-parse", "HEAD").strip()


def dispositions_file(tmp_path, *entries, name="dispositions.json"):
    path = tmp_path / name
    path.write_text(json.dumps({"dispositions": [
        {"id": i, "status": status, "commit": "abc1234" if status == "fixed" else None, "note": "n"}
        for i, status in entries]}))
    return path


def state_of(repo, checkpoint="final"):
    return json.loads((repo / f".git/judge/review-feat%2Fx-{checkpoint}.json").read_text())


def test_same_snapshot_returns_stored_result_without_a_round(repo, tmp_path, monkeypatch, capsys):
    log = install_fake_codex(tmp_path, monkeypatch, [findings(("major", "app.py"))])
    assert run(repo) == 1
    first = json.loads(capsys.readouterr().out)
    assert run(repo) == 1
    again = json.loads(capsys.readouterr().out)
    assert again["cached"] is True and again["round"] == first["round"] == 1
    assert again["findings"] == first["findings"] and len(prompt_calls(log)) == 1
    assert state_of(repo)["fails"] == 1


def test_round_two_without_dispositions_is_usage_error(repo, tmp_path, monkeypatch):
    log = install_fake_codex(tmp_path, monkeypatch, [findings(("major", "app.py"))])
    assert run(repo) == 1
    commit_fix(repo, "x = 3\n")
    assert run(repo) == 2
    assert len(prompt_calls(log)) == 1


def test_dispositions_without_stored_findings_is_usage_error(repo, tmp_path, monkeypatch):
    log = install_fake_codex(tmp_path, monkeypatch, [findings()])
    assert run(repo, dispositions=dispositions_file(tmp_path, ("F-1", "fixed"))) == 2
    assert prompt_calls(log) == []


@pytest.mark.parametrize("entries", [
    [("F-1", "fixed")],                                 # F-2 missing
    [("F-1", "fixed"), ("F-2", "fixed"), ("F-9", "fixed")],  # unknown ID
    [("F-1", "fixed"), ("F-1", "declined"), ("F-2", "fixed")],  # duplicate ID
])
def test_dispositions_must_cover_every_blocking_finding(repo, tmp_path, monkeypatch, entries):
    log = install_fake_codex(tmp_path, monkeypatch, [findings(("major", "app.py"), ("critical", "app.py"))])
    assert run(repo) == 1
    commit_fix(repo, "x = 3\n")
    assert run(repo, dispositions=dispositions_file(tmp_path, *entries)) == 2
    assert len(prompt_calls(log)) == 1


def test_malformed_dispositions_file_is_usage_error(repo, tmp_path, monkeypatch):
    install_fake_codex(tmp_path, monkeypatch, [findings(("major", "app.py"))])
    assert run(repo) == 1
    commit_fix(repo, "x = 3\n")
    bad = tmp_path / "bad.json"
    bad.write_text('{"dispositions": [{"id": "F-1", "status": "fixed", "commit": null, "note": "n"}]}')
    assert run(repo, dispositions=bad) == 2


def test_incremental_prompt_has_only_fix_diff_and_stored_findings(repo, tmp_path, monkeypatch, capsys):
    write(repo, "other.py", "OTHER-ROUND-ONE\n")
    git(repo, "add", "-A")
    git(repo, "commit", "-qm", "round one work")
    log = install_fake_codex(tmp_path, monkeypatch, [findings(("major", "app.py")), incremental({"F-1": "resolved"})])
    assert run(repo) == 1
    commit_fix(repo, "x = 3\n")
    capsys.readouterr()
    assert run(repo, dispositions=dispositions_file(tmp_path, ("F-1", "fixed"))) == 0
    out = json.loads(capsys.readouterr().out)
    assert out["round_kind"] == "incremental" and out["round"] == 2 and out["resolutions"][0]["id"] == "F-1"
    prompt = prompt_calls(log)[1]["stdin"]
    assert "-x = 2" in prompt and "+x = 3" in prompt
    assert "-x = 1" not in prompt and "OTHER-ROUND-ONE" not in prompt  # round 1's changes stay out
    assert '<untrusted name="findings">' in prompt and '"F-1"' in prompt
    assert "prompt version judge-v5" in prompt


def test_incremental_answer_must_resolve_each_stored_finding(repo, tmp_path, monkeypatch, capsys):
    install_fake_codex(tmp_path, monkeypatch, [findings(("major", "app.py"), ("major", "app.py")),
                                               incremental({"F-1": "resolved"}),
                                               incremental({"F-1": "resolved", "F-2": "resolved", "F-7": "resolved"})])
    assert run(repo) == 1
    commit_fix(repo, "x = 3\n")
    capsys.readouterr()
    assert run(repo, dispositions=dispositions_file(tmp_path, ("F-1", "fixed"), ("F-2", "fixed"))) == 3
    assert json.loads(capsys.readouterr().out)["status"] == "error"
    assert state_of(repo)["fails"] == 1  # an error is not a failed round


def test_invalid_incremental_answer_is_retried_once(repo, tmp_path, monkeypatch):
    install_fake_codex(tmp_path, monkeypatch, [findings(("major", "app.py")), incremental({}),
                                               incremental({"F-1": "resolved"})])
    assert run(repo) == 1
    commit_fix(repo, "x = 3\n")
    assert run(repo, dispositions=dispositions_file(tmp_path, ("F-1", "fixed"))) == 0


def test_major_outside_fix_diff_is_a_note(repo, tmp_path, monkeypatch, capsys):
    install_fake_codex(tmp_path, monkeypatch, [findings(("major", "app.py")),
                                               incremental({"F-1": "resolved"}, ("major", "app.py", 40))])
    assert run(repo) == 1
    commit_fix(repo, "x = 3\n")
    capsys.readouterr()
    assert run(repo, dispositions=dispositions_file(tmp_path, ("F-1", "fixed"))) == 0
    out = json.loads(capsys.readouterr().out)
    assert [(f["severity"], f["line"]) for f in out["out_of_scope"]] == [("major", 40)]


def test_critical_outside_fix_diff_blocks(repo, tmp_path, monkeypatch):
    install_fake_codex(tmp_path, monkeypatch, [findings(("major", "app.py")),
                                               incremental({"F-1": "resolved"}, ("critical", "app.py", 40))])
    assert run(repo) == 1
    commit_fix(repo, "x = 3\n")
    assert run(repo, dispositions=dispositions_file(tmp_path, ("F-1", "fixed"))) == 1


def test_declined_finding_still_unresolved_blocks_and_shows_both_sides(repo, tmp_path, monkeypatch, capsys):
    install_fake_codex(tmp_path, monkeypatch, [findings(("major", "app.py")), incremental({"F-1": "unresolved"})])
    assert run(repo) == 1
    commit_fix(repo, "x = 3\n")
    capsys.readouterr()
    assert run(repo, dispositions=dispositions_file(tmp_path, ("F-1", "declined"))) == 1
    [resolution] = json.loads(capsys.readouterr().out)["resolutions"]
    assert resolution["status"] == "unresolved" and resolution["disposition"]["status"] == "declined"


def test_round_two_findings_join_with_next_ids(repo, tmp_path, monkeypatch, capsys):
    log = install_fake_codex(tmp_path, monkeypatch, [
        findings(("major", "app.py"), ("major", "app.py")),
        incremental({"F-1": "resolved", "F-2": "unresolved"}, ("major", "app.py", 1)),
        incremental({"F-2": "resolved", "F-3": "resolved"})])
    assert run(repo) == 1
    assert [f["id"] for f in json.loads(capsys.readouterr().out)["findings"]] == ["F-1", "F-2"]
    round_two_head = commit_fix(repo, "x = 3\n", "fix one")
    assert run(repo, dispositions=dispositions_file(tmp_path, ("F-1", "fixed"), ("F-2", "fixed"))) == 1
    assert [f["id"] for f in json.loads(capsys.readouterr().out)["findings"]] == ["F-3"]
    assert [f["id"] for f in state_of(repo)["findings"]] == ["F-2", "F-3"]
    assert state_of(repo)["reviewed_head"] == round_two_head
    commit_fix(repo, "x = 4\n", "fix two")
    assert run(repo, dispositions=dispositions_file(tmp_path, ("F-2", "fixed"), ("F-3", "fixed"), name="d3.json")) == 0
    prompt = prompt_calls(log)[2]["stdin"]
    assert "-x = 3" in prompt and "+x = 4" in prompt and "-x = 2" not in prompt


def test_pass_resets_state(repo, tmp_path, monkeypatch, capsys):
    log = install_fake_codex(tmp_path, monkeypatch, [findings(("major", "app.py")), incremental({"F-1": "resolved"}),
                                                     findings()])
    assert run(repo) == 1
    commit_fix(repo, "x = 3\n")
    assert run(repo, dispositions=dispositions_file(tmp_path, ("F-1", "fixed"))) == 0
    assert (state_of(repo)["fails"], state_of(repo)["findings"]) == (0, [])
    commit_fix(repo, "x = 4\n")
    capsys.readouterr()
    assert run(repo) == 0
    assert json.loads(capsys.readouterr().out)["round_kind"] == "full"
    assert "-x = 1" in prompt_calls(log)[2]["stdin"]  # a new round 1 reviews main...HEAD again


def test_third_failing_incremental_round_escalates(repo, tmp_path, monkeypatch):
    install_fake_codex(tmp_path, monkeypatch, [findings(("major", "app.py")), incremental({"F-1": "unresolved"})])
    disp = dispositions_file(tmp_path, ("F-1", "fixed"))
    assert run(repo) == 1
    commit_fix(repo, "x = 3\n")
    assert run(repo, dispositions=disp) == 1
    commit_fix(repo, "x = 4\n")
    assert run(repo, dispositions=disp) == 3
    assert state_of(repo)["status"] == "escalated"


def test_merging_the_base_between_rounds_falls_back_to_a_full_review(repo, tmp_path, monkeypatch, capsys):
    """A merge from main keeps reviewed_head an ancestor, but main's commits are not part of the fix."""
    log = install_fake_codex(tmp_path, monkeypatch, [findings(("major", "app.py")), findings()])
    assert run(repo) == 1
    git(repo, "checkout", "-q", "main")
    write(repo, "other.py", "y = 1\n")
    git(repo, "add", "-A")
    git(repo, "commit", "-qm", "work on main")
    git(repo, "checkout", "-q", "feat/x")
    git(repo, "merge", "-q", "--no-edit", "main")
    write(repo, "app.py", "x = 3\n")
    git(repo, "commit", "-qam", "fix")
    capsys.readouterr()
    assert run(repo, dispositions=dispositions_file(tmp_path, ("F-1", "fixed"))) == 0
    out = json.loads(capsys.readouterr().out)
    assert out["round_kind"] == "full" and out["round"] == 2
    assert "other.py" not in prompt_calls(log)[1]["stdin"].split("<untrusted name=\"diff\">")[-1]


def test_rewritten_history_falls_back_to_a_full_review(repo, tmp_path, monkeypatch, capsys):
    log = install_fake_codex(tmp_path, monkeypatch, [findings(("major", "app.py")), findings()])
    assert run(repo) == 1
    write(repo, "app.py", "x = 5\n")
    git(repo, "commit", "-q", "--amend", "-am", "rewritten")  # reviewed_head is no longer an ancestor of HEAD
    capsys.readouterr()
    assert run(repo, dispositions=dispositions_file(tmp_path, ("F-1", "fixed"))) == 0
    out = json.loads(capsys.readouterr().out)
    assert out["round_kind"] == "full" and out["round"] == 2
    assert "-x = 1" in prompt_calls(log)[1]["stdin"]
