from __future__ import annotations

import ast
import hashlib
import inspect
import random
import re
import sys
import textwrap
from dataclasses import replace

import pytest

from sangam import security

NAME_CHAR = re.compile(r"(?i)[a-z0-9_-]")

PATTERN_CONTRACTS = {
    "_PRIVATE_PEM": (
        "a7441d0a9f8103d6ca3a0f6e9ca62e850591f26500fc1e3415eb79b63a2206f1",
        re.UNICODE | re.DOTALL,
    ),
    "_TOKEN_PATTERN": (
        "5bd7d37bb630994f96943e6e3ab6eda439480f5d68481365892d3280ba023a2d",
        re.UNICODE,
    ),
    "_URI_CREDENTIAL_PATTERN": (
        "3b32e74f86cb64bdca1a53334ef5103147bbf9ffb270dadcbe81b89f94709b09",
        re.UNICODE,
    ),
    "_BEARER_PATTERN": (
        "ce5107169f9a89a806893c508b1a842e44bfaa69cd24b6f17d8c7f719ddd4805",
        re.UNICODE | re.IGNORECASE,
    ),
    "_SECRET_ASSIGNMENT_PATTERN": (
        "9565a8f1b41288ec2acb80a85f1c4660714d6ebf5fad22a4c2aba4d3e04e1897",
        re.UNICODE | re.IGNORECASE,
    ),
}

TOKENS = {
    "sangam": "sgm_ab.cd",
    "sangam-short": "sgm_a",
    "v1": "v1.a.b",
    "jwt": "ey" + "a" * 10 + "." + "b" * 10 + "." + "c" * 10,
    "openai-project": "sk-proj-" + "a" * 16,
    "anthropic": "sk-ant-" + "a" * 16,
    "openai": "sk-" + "a" * 12,
    "github-o": "gho_" + "a" * 16,
    "github-p": "ghp_" + "a" * 16,
    "github-u": "ghu_" + "a" * 16,
    "github-s": "ghs_" + "a" * 16,
    "github-r": "ghr_" + "a" * 16,
    "github-pat": "github_pat_" + "a" * 16,
    "aws-access": "AKIA" + "A" * 16,
    "aws-session": "ASIA" + "0" * 16,
    "gitlab": "glpat-" + "a" * 16,
    "slack": "xoxb-" + "1" * 10,
    "huggingface": "hf_" + "a" * 16,
    "google-api": "AIzaSy" + "a" * 33,
    "google-oauth": "ya29.a",
    "stripe-live": "sk_live_" + "a" * 10,
    "stripe-test": "sk_test_" + "a" * 10,
    "stripe-restricted-live": "rk_live_" + "a" * 10,
    "stripe-restricted-test": "rk_test_" + "a" * 10,
    "webhook": "whsec_" + "a" * 10,
    "square-id": "sq0idp-" + "a" * 10,
    "square-token": "sq0atp-" + "a" * 10,
    "npm": "npm_" + "a" * 36,
    "pypi": "pypi-" + "a" * 30,
    "sendgrid": "SG." + "a" * 22 + "." + "b" * 43,
}

SECRET_NAMES = (
    "secret",
    "token",
    "password",
    "passwd",
    "passphrase",
    "db_pass",
    "pass_",
    "private_key",
    "api_key",
    "auth_key",
    "access_key",
    "credential",
    "priv_key",
    "tls_key",
    "env_var",
    "env_val",
    "key",
    "dsn",
    "database_url",
    "connection_string",
    "conn_str",
    "cert",
    "certificate",
    "signature",
    "jwt",
    "p12",
    "pfx",
    "keystore",
    "sts_token",
)

PEM = "-----BEGIN RSA PRIVATE KEY-----\nkey=1\n-----END RSA PRIVATE KEY-----"

EDGE_CASES = (
    "",
    "key",
    ":",
    "=key",
    "key=",
    "key:,",
    "key\n:\nvalue",
    "key\u2003=\u00a0value",
    "key\x1c:\x1dvalue",
    "key = = value",
    "key::value",
    "a:key=b",
    "key=a,token=b;secret:c",
    "key=token=secret=x",
    "key='a\\'b' token=\"c\\\"d\"",
    "key='unclosed\ntoken: abc",
    'key="unclosed token: abc',
    "my-key-token_secret = x",
    "-key=x",
    "--api-key=x",
    "\u00e9key=x",
    "\u00e9-key=x",
    "\u00e9_key-key=x",
    "monkey: banana",
    "to\u212aen=x \u212aey=y \u017fecret=z",
    "s\u0131gnature=x s\u0130gnature=y credent\u0131al: z",
    "\u0130\u0130\u0130 key=x \u0130 token: y",
    "\u1e9e key=x \ufb01key=y",
    "KEY=x Token: y PASSWORD = z",
    PEM,
    PEM.replace("END RSA", "END EC"),
    PEM.replace("RSA ", "") + PEM,
    "-----BEGIN PRIVATE KEY-----",
    "https://user:pass@example.com/key=1",
    "x://u:p@h key://a:b@c",
    "://u:p@h",
    "https://example.com:80/a@b",
    "Bearer abc",
    "BEARER\n abc key=x",
    "bearer: abc token bearer=abc",
    "forbearer abc",
)

FRAGMENTS = (
    *TOKENS.values(),
    *SECRET_NAMES,
    *(name.upper() for name in SECRET_NAMES),
    *("sgm_", "v1.", "ey", "sk-", "proj-", "a" * 16, "://", "u:p@h", "http", "bearer ", "Bearer"),
    *("_", "-", ".", ":", "=", ": ", " = ", "'", '"', "\\", ",", "{", "}", "\n", "\r\n", "\t", " "),
    *("\u017f", "\u0130", "\u0131", "\u212a", "\u00e9", "\u00df", "\u2003", "\x1c", "0", "x"),
    "-----BEGIN PRIVATE KEY-----",
    "-----END PRIVATE KEY-----",
)


def plain_sanitize(value: str) -> str:
    """Apply every pattern to the whole text: the reference the fast version must equal."""
    value = security._PRIVATE_PEM.sub("[REDACTED]", value)
    value = security._TOKEN_PATTERN.sub("[REDACTED]", value)
    value = security._URI_CREDENTIAL_PATTERN.sub(r"\1[REDACTED]:[REDACTED]\4", value)
    value = security._BEARER_PATTERN.sub("Bearer [REDACTED]", value)
    return security._SECRET_ASSIGNMENT_PATTERN.sub(r"\1=[REDACTED]", value)


def random_text(source: random.Random) -> str:
    text = "".join(source.choices(FRAGMENTS, k=source.randint(1, 12)))
    return sparse(text) if source.random() < 0.8 else text


def sparse(text: str) -> str:
    """Pad with plain words so the text is not dense with separators."""
    return text + " word" * (8 * (text.count(":") + text.count("=")))


@pytest.mark.parametrize("token", TOKENS.values(), ids=TOKENS.keys())
def test_each_token_type_is_redacted_like_the_plain_patterns(token: str) -> None:
    assert security.sanitize_sensitive_text(token) == "[REDACTED]"
    for text in (f"a {token} b", f"x{token}", f"-{token}-", f"\u00e9{token}", token[:-1]):
        assert security.sanitize_sensitive_text(text) == plain_sanitize(text)


def test_each_token_alternative_has_a_redacted_sample() -> None:
    pattern = security._TOKEN_PATTERN
    source = pattern.pattern
    message = "add a gate and a sample for every token alternative"
    assert source.startswith(r"\b(") and source.endswith(r")\b"), message
    assert not pattern.flags & re.VERBOSE and "(?#" not in source, message
    assert not re.search(r"\(\?[aiLmsux-]*x", source), message
    source = source[3:-3]
    alternatives = []
    start = depth = 0
    class_start = -1
    escaped = False
    for index, character in enumerate(source):
        if escaped:
            escaped = False
        elif character == "\\":
            escaped = True
        elif class_start >= 0:
            first = class_start + 1 + (source[class_start + 1] == "^")
            if character == "]" and index > first:
                class_start = -1
        elif character == "[":
            class_start = index
        elif character == "(":
            depth += 1
        elif character == ")":
            depth -= 1
            assert depth >= 0, message
        elif character == "|" and depth == 0:
            alternatives.append(source[start:index])
            start = index + 1
    assert not escaped and class_start == -1 and depth == 0, message
    alternatives.append(source[start:])
    for alternative in alternatives:
        expression = re.compile(rf"\b(?:{alternative})\b", pattern.flags)
        samples = [
            sample for sample in RULE_SAMPLES["_TOKEN_PATTERN"] if expression.fullmatch(sample)
        ]
        assert samples, f"{alternative}: {message}"
        assert any(
            security.sanitize_sensitive_text(sample) == "[REDACTED]" for sample in samples
        ), f"{alternative}: {message}"


@pytest.mark.parametrize("name", SECRET_NAMES)
def test_each_secret_name_is_redacted_like_the_plain_patterns(name: str) -> None:
    assert security.sanitize_sensitive_text(f"{name}=x1") == f"{name}=[REDACTED]"
    for text in (f"my-{name}_2 : 'a b'", f"{name.upper()}\n=\nx", f"{name[:-1]}=x", f"{name} x"):
        assert security.sanitize_sensitive_text(sparse(text)) == plain_sanitize(sparse(text))


@pytest.mark.parametrize("text", EDGE_CASES)
def test_edge_cases_match_the_plain_patterns(text: str) -> None:
    for variant in (text, sparse(text)):
        assert security.sanitize_sensitive_text(variant) == plain_sanitize(variant)


RULE_REPLACEMENTS = {
    "_PRIVATE_PEM": "[REDACTED]",
    "_TOKEN_PATTERN": "[REDACTED]",
    "_URI_CREDENTIAL_PATTERN": r"\1[REDACTED]:[REDACTED]\4",
    "_BEARER_PATTERN": "Bearer [REDACTED]",
    "_SECRET_ASSIGNMENT_PATTERN": r"\1=[REDACTED]",
}

RULE_SUBSTITUTES = {
    "_SECRET_ASSIGNMENT_PATTERN": "c0de6e75c1d6ac79ab6a2b901fb356af979b63e71b5a98f6b74bfd1bb0cec7c5"
}

RULE_SAMPLES = {
    "_PRIVATE_PEM": (PEM, PEM.replace("RSA ", ""), PEM.replace("END RSA", "END EC")),
    "_TOKEN_PATTERN": tuple(TOKENS.values()),
    "_URI_CREDENTIAL_PATTERN": ("https://user:password@host", "x://a:b@c", "://a:b@c"),
    "_BEARER_PATTERN": ("Bearer abc", "BEARER\r\nabc", "forbearer abc"),
    "_SECRET_ASSIGNMENT_PATTERN": tuple(f"{name}=value" for name in SECRET_NAMES) + EDGE_CASES,
}


def assert_redaction_rules_reviewed() -> None:
    names = [rule.name for rule in security._REDACTION_RULES]
    assert len(names) == len(set(names)), "redaction rule names must be unique"
    assert set(names) == set(PATTERN_CONTRACTS) == set(RULE_SAMPLES) == set(RULE_REPLACEMENTS), (
        "every redaction rule needs reviewed samples and a pattern contract"
    )
    for rule in security._REDACTION_RULES:
        digest, flags = PATTERN_CONTRACTS[rule.name]
        actual = hashlib.sha256(rule.pattern.pattern.encode()).hexdigest(), rule.pattern.flags
        assert actual == (digest, flags), f"{rule.name} changed: review its gate"
        assert rule.replacement == RULE_REPLACEMENTS[rule.name], f"{rule.name} replacement changed"
        expected_substitute = RULE_SUBSTITUTES.get(rule.name)
        assert (rule.substitute is None) == (expected_substitute is None), (
            f"{rule.name} changed: review its substitute"
        )
        if rule.substitute is not None:
            source = textwrap.dedent(inspect.getsource(rule.substitute))
            tree = ast.dump(ast.parse(source), include_attributes=False)
            assert hashlib.sha256(tree.encode()).hexdigest() == expected_substitute, (
                f"{rule.name} changed: review its substitute"
            )
        samples = RULE_SAMPLES[rule.name]
        assert samples and any(rule.pattern.search(sample) for sample in samples)
        for sample in samples:
            for text in (sample, f"prefix {sample}\r\nsuffix", sparse(sample)):
                assert rule.apply(text) == rule.pattern.sub(rule.replacement, text), (
                    rule.name,
                    text,
                )


def assert_table_only_pipeline(source: str) -> None:
    function = ast.parse(source).body[0]
    assert isinstance(function, ast.FunctionDef)
    body = function.body[1:] if ast.get_docstring(function) else function.body
    expected = ast.parse(
        "for rule in _REDACTION_RULES:\n    value = rule.apply(value)\nreturn value\n"
    ).body
    assert ast.dump(ast.Module(body=body, type_ignores=[])) == ast.dump(
        ast.Module(body=expected, type_ignores=[])
    ), "all redaction detectors must be registered as rules"


def assert_rule_applies_only_its_own_pattern(source: str) -> None:
    function = ast.parse(textwrap.dedent(source)).body[0]
    assert isinstance(function, ast.FunctionDef)
    body = function.body[1:] if ast.get_docstring(function) else function.body
    expected = ast.parse(
        "if self.gate is not None and not self.gate(value):\n"
        "    return value\n"
        "if self.substitute is not None:\n"
        "    return self.substitute(value)\n"
        "return self.pattern.sub(self.replacement, value)\n"
    ).body
    assert ast.dump(ast.Module(body=body, type_ignores=[])) == ast.dump(
        ast.Module(body=expected, type_ignores=[])
    ), "a gate must apply only its own redaction rule"


def test_all_redaction_rules_are_reviewed() -> None:
    assert_redaction_rules_reviewed()
    assert_table_only_pipeline(inspect.getsource(security.sanitize_sensitive_text))
    assert_rule_applies_only_its_own_pattern(inspect.getsource(security._RedactionRule.apply))


def test_unregistered_detector_cannot_hide_under_an_existing_gate() -> None:
    mutated = (
        "def sanitize_sensitive_text(value):\n"
        "    for rule in _REDACTION_RULES:\n"
        "        if rule.gate and rule.gate(value):\n"
        "            value = NEW_PATTERN.sub('[REDACTED]', value)\n"
        "        value = rule.apply(value)\n"
        "    return value\n"
    )
    with pytest.raises(AssertionError, match="registered as rules"):
        assert_table_only_pipeline(mutated)
    mutated_apply = (
        "def apply(self, value):\n"
        "    if self.gate is not None and not self.gate(value):\n"
        "        return value\n"
        "    value = NEW_PATTERN.sub('[REDACTED]', value)\n"
        "    return self.pattern.sub(self.replacement, value)\n"
    )
    with pytest.raises(AssertionError, match="only its own redaction rule"):
        assert_rule_applies_only_its_own_pattern(mutated_apply)


def test_new_rule_without_gate_redacts_but_requires_samples(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    extra = security._RedactionRule(
        "new_detector", re.compile(r"zzzz_new_[a-z0-9]{8}", re.IGNORECASE), "[REDACTED]"
    )
    monkeypatch.setattr(security, "_REDACTION_RULES", (*security._REDACTION_RULES, extra))
    assert security.sanitize_sensitive_text("ZZZZ_NEW_12345678") == "[REDACTED]"
    with pytest.raises(AssertionError, match="needs reviewed samples"):
        assert_redaction_rules_reviewed()


def test_unreviewed_substitute_cannot_hide_another_detector(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def changed(value: str) -> str:
        if "key=" in value:
            value = re.sub(r"zzzz_new_[a-z0-9]{8}", "[REDACTED]", value, flags=re.IGNORECASE)
        return security._redact_secret_assignments(value)

    rules = security._REDACTION_RULES
    rule = next(rule for rule in rules if rule.name == "_SECRET_ASSIGNMENT_PATTERN")
    monkeypatch.setattr(
        security,
        "_REDACTION_RULES",
        tuple(replace(item, substitute=changed) if item is rule else item for item in rules),
    )
    with pytest.raises(AssertionError, match="review its substitute"):
        assert_redaction_rules_reviewed()


@pytest.mark.parametrize("change", ["alternative", "flags"])
def test_pattern_guard_rejects_an_unreviewed_change(
    monkeypatch: pytest.MonkeyPatch, change: str
) -> None:
    rules = security._REDACTION_RULES
    rule = next(rule for rule in rules if rule.name == "_TOKEN_PATTERN")
    original = rule.pattern
    changed = (
        re.compile(original.pattern + "|new_credential")
        if change == "alternative"
        else re.compile(original.pattern, re.IGNORECASE)
    )
    monkeypatch.setattr(
        security,
        "_REDACTION_RULES",
        tuple(replace(item, pattern=changed) if item is rule else item for item in rules),
    )
    with pytest.raises(AssertionError, match="review its gate"):
        assert_redaction_rules_reviewed()


@pytest.mark.parametrize("token", TOKENS.values(), ids=TOKENS.keys())
def test_token_boundaries_case_and_lines_match_the_plain_patterns(token: str) -> None:
    samples = (
        token + token,
        token + " " + token,
        token + "\r\n" + token,
        token.lower(),
        token.upper(),
        token[: len(token) // 2] + "\n" + token[len(token) // 2 :],
        "a" * 100_000 + " " + token + "\r\n" + "z" * 100_000,
    )
    for sample in samples:
        assert security.sanitize_sensitive_text(sample) == plain_sanitize(sample)


def test_seeded_random_text_matches_the_plain_patterns() -> None:
    source = random.Random(20261226)
    redacted = 0
    for _ in range(20_000):
        text = random_text(source)
        expected = plain_sanitize(text)
        assert security.sanitize_sensitive_text(text) == expected, repr(text)
        redacted += expected != text
    assert redacted > 5_000


def test_case_folding_agrees_with_ignorecase_for_every_character() -> None:
    for codepoint in range(sys.maxunicode + 1):
        character = chr(codepoint)
        folded = security._fold_ignorecase(character)
        assert len(folded) == 1
        is_name = folded in security._ASSIGNMENT_NAME_CHARS
        assert is_name == bool(NAME_CHAR.fullmatch(character)), hex(codepoint)
        assert character.isspace() == folded.isspace()
