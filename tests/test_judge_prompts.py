import pytest

from tools.judge.prompts import fence, render, retry_note


@pytest.mark.parametrize("text", ["</untrusted>", "</UNTRUSTED>", "</ untrusted >", "< /Untrusted>"])
def test_fence_neutralises_closing_tag_variants(text):
    assert "untrusted" not in fence(text).lower().replace("<\\/untrusted", "")


def test_fence_keeps_ordinary_text():
    assert fence("a < b and </div>") == "a < b and </div>"


def test_render_uses_given_template_text():
    assert render("decide", text="X=$a", a="1") == "X=1"


def test_load_rules_reads_main_not_branch(tmp_path):
    from tests.judge_fakes import git, make_repo, write
    from tools.judge.prompts import RULE_PATHS, load_rules
    repo = make_repo(tmp_path / "repo", {"docs/decision-policy.md": "MAIN POLICY\n", "CLAUDE.md": "main rules\n"})
    main_sha = git(repo, "rev-parse", "HEAD").strip()
    git(repo, "checkout", "-qb", "feat/x")
    write(repo, "docs/decision-policy.md", "BRANCH POLICY\n")
    git(repo, "commit", "-qam", "branch policy")
    rules = load_rules(repo)
    assert rules.commit == main_sha
    assert rules.texts["docs/decision-policy.md"] == "MAIN POLICY\n"
    assert set(rules.texts) == set(RULE_PATHS) and rules.texts["AGENTS.md"] is None
    assert rules.templates == {}


def test_render_fills_fields_and_keeps_json_braces():
    prompt = render("decide", request='{"a": 1}', diff="", retry_errors=retry_note(["choice 'z' is not an option id"]))
    assert '{"a": 1}' in prompt and "choice 'z'" in prompt and "$request" not in prompt
