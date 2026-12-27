from __future__ import annotations

import hashlib
import random
import re
import sys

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


@pytest.mark.parametrize("name", SECRET_NAMES)
def test_each_secret_name_is_redacted_like_the_plain_patterns(name: str) -> None:
    assert security.sanitize_sensitive_text(f"{name}=x1") == f"{name}=[REDACTED]"
    for text in (f"my-{name}_2 : 'a b'", f"{name.upper()}\n=\nx", f"{name[:-1]}=x", f"{name} x"):
        assert security.sanitize_sensitive_text(sparse(text)) == plain_sanitize(sparse(text))


@pytest.mark.parametrize("text", EDGE_CASES)
def test_edge_cases_match_the_plain_patterns(text: str) -> None:
    for variant in (text, sparse(text)):
        assert security.sanitize_sensitive_text(variant) == plain_sanitize(variant)


def assert_redaction_patterns_reviewed() -> None:
    for name, (digest, flags) in PATTERN_CONTRACTS.items():
        pattern = getattr(security, name)
        actual = hashlib.sha256(pattern.pattern.encode()).hexdigest(), pattern.flags
        assert actual == (digest, flags), (
            f"{name} changed: review its gate and update the equivalence cases"
        )


def test_pattern_changes_require_a_gate_review() -> None:
    assert_redaction_patterns_reviewed()


@pytest.mark.parametrize("change", ["alternative", "flags"])
def test_pattern_guard_rejects_an_unreviewed_change(
    monkeypatch: pytest.MonkeyPatch, change: str
) -> None:
    original = security._TOKEN_PATTERN
    changed = (
        re.compile(original.pattern + "|new_credential")
        if change == "alternative"
        else re.compile(original.pattern, re.IGNORECASE)
    )
    monkeypatch.setattr(security, "_TOKEN_PATTERN", changed)
    with pytest.raises(AssertionError, match="review its gate"):
        assert_redaction_patterns_reviewed()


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
