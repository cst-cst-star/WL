import pytest

from tools.judge.guard import (SECRET_GLOBS, GuardHit, changed_paths, defines_prompt, is_product_module, secret_like,
                               t0_hits)


def diff_for(path, *lines, header=()):
    body = "\n".join(lines)
    extra = "".join(f"{h}\n" for h in header)
    return f"diff --git a/{path} b/{path}\n{extra}--- a/{path}\n+++ b/{path}\n@@ -1,3 +1,3 @@\n{body}\n"


def rules(hits):
    return {(hit.rule, hit.path) for hit in hits}


@pytest.mark.parametrize("path, hit", [
    ("AGENTS.md", True), ("CLAUDE.md", True), (".claude/settings.json", True),
    ("tools/judge/guard.py", True), ("docs/decision-policy.md", True), ("docs/adr/0003-x.md", True),
    ("tools/other.py", False), ("docs/knowledge.md", False), ("CLAUDE.md.bak", False),
    ("docs/adr-notes.md", False),
])
def test_protected_paths(path, hit):
    assert (("protected", path) in rules(t0_hits([path], ""))) is hit


def test_any_pyproject_change_is_a_dependency_hit():
    diff = diff_for("pyproject.toml", '-version = "0.1.0"', '+version = "0.2.0"')
    assert ("dependency", "pyproject.toml") in rules(t0_hits([], diff))


def test_prompt_constant_edit_is_a_hit():
    diff = diff_for("analysis/knowledge/specialist.py", '+KNOWLEDGE_PROMPT = "new"')
    assert ("prompt", "analysis/knowledge/specialist.py") in rules(t0_hits([], diff))


def test_prompt_version_edit_is_a_hit():
    diff = diff_for("analysis/knowledge/specialist.py", '-    prompt_version="knowledge-v1"')
    assert ("prompt", "analysis/knowledge/specialist.py") in rules(t0_hits([], diff))


@pytest.mark.parametrize("path, expected", [
    ("src/x.py", True), ("app.py", True), ("tests/test_x.py", False), ("tools/x.py", False), ("src/x.md", False),
])
def test_product_modules_are_python_outside_tests_and_tools(path, expected):
    assert is_product_module(path) is expected


def test_prompt_constant_edit_in_any_product_module_is_a_hit():
    diff = diff_for("src/agent.py", '+AGENT_PROMPT = "new"')
    assert ("prompt", "src/agent.py") in rules(t0_hits([], diff))


def test_prompt_word_outside_product_code_is_not_a_hit():
    diff = diff_for("tests/test_x.py", '+KNOWLEDGE_PROMPT = "new"')
    assert not any(hit.rule == "prompt" for hit in t0_hits([], diff))


def test_unchanged_context_line_is_not_a_prompt_hit():
    diff = diff_for("analysis/knowledge/specialist.py", ' KNOWLEDGE_PROMPT = "same"', "+x = 1")
    assert not any(hit.rule == "prompt" for hit in t0_hits([], diff))


def test_deleted_test_file_is_weakening():
    diff = diff_for("tests/test_x.py", "-def test_a():", "-    assert True", header=("deleted file mode 100644",))
    assert ("test-weakening", "tests/test_x.py") in rules(t0_hits([], diff))


def test_removing_an_assert_is_weakening():
    diff = diff_for("tests/test_x.py", "-    assert result == 2", " def test_a():")
    assert ("test-weakening", "tests/test_x.py") in rules(t0_hits([], diff))


def test_removing_a_test_function_is_weakening():
    diff = diff_for("tests/test_x.py", "-def test_b():", "+def helper():")
    assert ("test-weakening", "tests/test_x.py") in rules(t0_hits([], diff))


def test_replacing_an_assert_is_not_weakening():
    diff = diff_for("tests/test_x.py", "-    assert result == 2", "+    assert result == 3")
    assert not t0_hits([], diff)


@pytest.mark.parametrize("line", [
    "+@pytest.mark.skip(reason='later')", "+@pytest.mark.xfail", "+    pytest.skip('flaky')",
])
def test_adding_skip_is_weakening(line):
    diff = diff_for("tests/test_x.py", line)
    assert ("test-weakening", "tests/test_x.py") in rules(t0_hits([], diff))


def test_rename_counts_both_sides():
    diff = "diff --git a/docs/adr/x.md b/docs/x.md\nsimilarity index 100%\nrename from docs/adr/x.md\nrename to docs/x.md\n"
    assert changed_paths(diff) == {"docs/adr/x.md", "docs/x.md"}
    assert ("protected", "docs/adr/x.md") in rules(t0_hits([], diff))


def test_hits_are_sorted_and_unique():
    hits = t0_hits(["tools/judge/b.py", "AGENTS.md", "AGENTS.md"], diff_for("pyproject.toml", "+x"))
    assert hits == sorted(set(hits), key=lambda hit: (hit.rule, hit.path))
    assert GuardHit("protected", "AGENTS.md") in hits


@pytest.mark.parametrize("name, secret", [
    (".env", True), (".env.local", True), (".env.example", False), ("config/.env.prod", True),
    ("cookies.txt", True), ("My_Cookies.json", True), ("server.pem", True), ("tls.key", True),
    ("id_rsa.pub", True), ("keyboard.py", False), ("docs/env.md", False), ("monkey.py", False),
])
def test_secret_like(name, secret):
    assert (secret_like([name]) == [name]) is secret


def test_touched_pyproject_is_a_dependency_hit_before_any_edit():
    assert ("dependency", "pyproject.toml") in rules(t0_hits(["pyproject.toml"], ""))


def test_touching_a_prompt_module_is_a_prompt_hit():
    module = "analysis/knowledge/specialist.py"
    assert ("prompt", module) in rules(t0_hits([module], "", prompt_files={module}))


def test_editing_a_prompt_body_is_a_prompt_hit():
    module = "analysis/knowledge/specialist.py"
    diff = diff_for(module, "-Return concepts.", "+Return concepts and claims.")
    assert ("prompt", module) in rules(t0_hits([], diff, prompt_files={module}))


@pytest.mark.parametrize("text, defines", [
    ('KNOWLEDGE_SYSTEM_PROMPT = """\nYou are…"""\n', True),
    ("    MERGE_PROMPT: str = 'x'\n", True),
    ("x = 1\nprompt = build()\n", False),
    ("# see KNOWLEDGE_PROMPT\n", False),
])
def test_defines_prompt(text, defines):
    assert defines_prompt(text) is defines


@pytest.mark.parametrize("spelling, rule, path", [
    ("./tools/judge/validate.py", "protected", "tools/judge/validate.py"),
    ("tools//judge/validate.py", "protected", "tools/judge/validate.py"),
    ("docs/../AGENTS.md", "protected", "AGENTS.md"),
    ("./pyproject.toml", "dependency", "pyproject.toml"),
])
def test_touched_paths_are_normalised_before_matching(spelling, rule, path):
    assert (rule, path) in rules(t0_hits([spelling], ""))


@pytest.mark.parametrize("spelling", ["/etc/passwd", "../outside.py", "a/../../outside.py", ""])
def test_paths_outside_the_repo_are_t0(spelling):
    assert [hit.rule for hit in t0_hits([spelling], "")] == ["unsafe-path"]


def test_prompt_modules_match_normalised_paths():
    module = "analysis/knowledge/specialist.py"
    assert ("prompt", module) in rules(t0_hits([f"./{module}"], "", prompt_files={module}))


@pytest.mark.parametrize("text", ['PROMPT = """\nYou are…"""\n', "PROMPT: str = 'x'\n", "_PROMPT = 'x'\n"])
def test_a_constant_named_exactly_prompt_is_found(text):
    assert defines_prompt(text)


@pytest.mark.parametrize("text", ["if PROMPT == other:\n", "prompts = []\n", "x = PROMPT\n"])
def test_uses_of_prompt_are_not_definitions(text):
    assert not defines_prompt(text)


def test_secret_globs_are_the_single_list():
    assert SECRET_GLOBS == (".env*", "*cookie*", "*.pem", "*.key", "id_rsa*")
    assert secret_like([".env.example", ".env", "a/cookies.txt", "k.PEM"]) == [".env", "a/cookies.txt", "k.PEM"]
