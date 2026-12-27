from __future__ import annotations

import hashlib
import hmac
import json
import logging
import re
import secrets
import sqlite3
import uuid
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import PurePosixPath
from typing import Literal, Protocol

import jwt
from jwt import PyJWKClient

from sangam.capabilities import Capability
from sangam.db import Database, utc_now
from sangam.errors import (
    AuthenticationError,
    ConflictError,
    CredentialConflictError,
    NotFoundError,
    ValidationError,
    validate_metadata_text,
)
from sangam.schemas import Actor, AgentToken, IssuedAgentToken, TokenScope

logger = logging.getLogger(__name__)

SENSITIVE_HEADER_NAMES: set[str] = {
    "authorization",
    "sangam-publication",
    "sangam-preview",
    "cf-access-jwt-assertion",
    "cookie",
    "set-cookie",
    "x-api-key",
    "api-key",
    "x-auth-token",
    "x-access-token",
    "x-secret-key",
    "x-private-key",
    "x-user-token",
    "x-bearer-token",
    "x-session-id",
    "x-csrf-token",
    "x-xsrf-token",
    "sec-websocket-protocol",
    "proxy-authorization",
    "proxy-authenticate",
    "passphrase",
    "x-client-cert",
    "ssl-client-cert",
    "x-tls-client-cert",
    "x-amz-security-token",
    "x-oauth-basic",
    "x-sangam-trusted-identity",
    "sangam-trusted-identity",
    "x-refresh-token",
    "x-auth-secret",
    "x-api-secret",
    "x-webhook-secret",
    "x-app-secret",
    "x-session-secret",
    "x-amzn-oidc-data",
    "x-amzn-oidc-accesstoken",
    "x-amzn-oidc-identity",
    "x-jwt-assertion",
    "x-sig",
    "x-signature",
    "x-hub-signature",
    "x-hub-signature-256",
    "x-auth-request-access-token",
    "forwarded-authorization",
    "x-forwarded-authorization",
    "x-forwarded-jwt",
    "x-gitlab-token",
}

_SENSITIVE_HEADER_KEYWORDS: tuple[str, ...] = (
    "authorization",
    "token",
    "secret",
    "password",
    "key",
    "auth",
    "credential",
    "cookie",
    "session",
    "jwt",
    "bearer",
    "trusted-identity",
    "sangam-publication",
    "sangam-preview",
    "cf-access-jwt-assertion",
    "passphrase",
    "proxy-authenticate",
    "cert",
    "signature",
)

_SENSITIVE_DATA_KEY_TERMS: tuple[str, ...] = (
    "secret",
    "password",
    "passwd",
    "token",
    "credential",
    "credentials",
    "api_key",
    "api_credentials",
    "db_pass",
    "auth",
    "authorization",
    "auth_header",
    "private_key",
    "access_key",
    "secret_key",
    "cookie",
    "session",
    "jwt",
    "bearer",
    "env",
    "private_payload",
    "passphrase",
    "dsn",
    "connection_string",
    "database_url",
    "priv_key",
    "tls_key",
    "client_secret",
    "auth_token",
    "refresh_token",
    "access_token",
    "api_token",
    "access_token_secret",
    "pem",
    "cert",
    "certificate",
    "signature",
    "oauth_token",
    "env_var",
    "env_val",
    "secret_val",
    "api_secret",
    "account_key",
    "id_token",
    "signing_key",
    "encryption_key",
    "user_key",
    "conn_str",
    "app_secret",
    "webhook_secret",
    "deploy_key",
    "ssh_key",
    "bot_token",
    "app_key",
    "user_token",
    "client_cert",
    "cert_data",
    "p12",
    "pfx",
    "keystore",
    "sts_token",
    "jwt_token",
    "api_sig",
    "access_secret",
    "session_key",
    "user_secret",
    "admin_token",
    "master_key",
    "encryption_passphrase",
)

_SAFE_KEY_EXCEPTIONS: set[str] = {
    "token_id",
    "token_label",
    "token_count",
    "has_active_token",
    "expires_at",
    "created_at",
    "updated_at",
    "revoked_at",
}

_SAFE_HEADER_EXCEPTIONS: set[str] = {
    "idempotency-key",
    "x-sangam-operation-id",
    "x-sangam-document-id",
    "x-sangam-revision-id",
    "x-sangam-context-id",
    "x-sangam-chat-entry",
    "x-sangam-workspace-context",
    "sec-ch-ua-key",
}

_TOKEN_PATTERN = re.compile(
    r"\b(sgm_[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)?|v1\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+|ey[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|sk-proj-[a-zA-Z0-9_-]{16,}|sk-ant-[a-zA-Z0-9_-]{16,}|sk-[a-zA-Z0-9_-]{12,}|gh[opusr]_[a-zA-Z0-9_-]{16,}|github_pat_[a-zA-Z0-9_-]{16,}|A[KS]IA[0-9A-Z]{16}|glpat-[a-zA-Z0-9_-]{16,}|xox[a-z]-[a-zA-Z0-9_-]{10,}|hf_[a-zA-Z0-9_-]{16,}|AIzaSy[a-zA-Z0-9_-]{33}|ya29\.[a-zA-Z0-9_-]+|sk_(?:live|test)_[a-zA-Z0-9]{10,}|rk_(?:live|test)_[a-zA-Z0-9]{10,}|whsec_[a-zA-Z0-9]{10,}|sq0(?:idp|atp)-[a-zA-Z0-9_-]{10,}|npm_[a-zA-Z0-9]{36}|pypi-[a-zA-Z0-9_-]{30,}|SG\.[a-zA-Z0-9_-]{22}\.[a-zA-Z0-9_-]{43})\b"
)

_URI_CREDENTIAL_PATTERN = re.compile(r"\b([a-zA-Z0-9+.-]+://)([^:\s\"'@]+):([^@\s\"']+)(@)")

_BEARER_PATTERN = re.compile(r"(?i)\bbearer\s+[a-zA-Z0-9_\-\.~+/=]+")

_SECRET_ASSIGNMENT_PATTERN = re.compile(
    r"(?i)\b([a-z0-9_-]*(?:secret|token|password|passwd|passphrase|db_pass|pass_|private_key|api_key|auth_key|access_key|credential|priv_key|tls_key|env_var|env_val|key|dsn|database_url|connection_string|conn_str|cert|certificate|signature|jwt|p12|pfx|keystore|sts_token)[a-z0-9_-]*)\s*[:=]\s*('(?:\\[\s\S]|[^'])*'|\"(?:\\[\s\S]|[^\"])*\"|[^\s'\"\\,{}]+)"
)

_RESERVED_NAMES: set[str] = {
    "CON",
    "PRN",
    "AUX",
    "NUL",
    "COM1",
    "COM2",
    "COM3",
    "COM4",
    "COM5",
    "COM6",
    "COM7",
    "COM8",
    "COM9",
    "LPT1",
    "LPT2",
    "LPT3",
    "LPT4",
    "LPT5",
    "LPT6",
    "LPT7",
    "LPT8",
    "LPT9",
}

_PRIVATE_PEM = re.compile(
    r"-----BEGIN (?P<kind>(?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY)-----"
    r".*?-----END (?P=kind)-----",
    re.DOTALL,
)


def _token_gate(prefix: str, rest: str) -> re.Pattern[str]:
    """Match whenever one _TOKEN_PATTERN alternative does, literal first to search fast."""
    return re.compile(rf"{prefix}(?<=\b{prefix}){rest}")


_TOKEN_GATES: tuple[re.Pattern[str], ...] = (
    _token_gate(r"sgm_", r"[a-zA-Z0-9_-]"),
    _token_gate(r"v1\.", r"[a-zA-Z0-9_-]+\."),
    _token_gate(r"ey", r"[A-Za-z0-9_-]{10,}\."),
    _token_gate(r"sk-", r"[a-zA-Z0-9_-]{12}"),
    _token_gate(r"gh[opusr]_", r"[a-zA-Z0-9_-]{16}"),
    _token_gate(r"github_pat_", r"[a-zA-Z0-9_-]{16}"),
    _token_gate(r"A[KS]IA", r"[0-9A-Z]{16}"),
    _token_gate(r"glpat-", r"[a-zA-Z0-9_-]{16}"),
    _token_gate(r"xox[a-z]-", r"[a-zA-Z0-9_-]{10}"),
    _token_gate(r"hf_", r"[a-zA-Z0-9_-]{16}"),
    _token_gate(r"AIzaSy", r"[a-zA-Z0-9_-]{33}"),
    _token_gate(r"ya29\.", r"[a-zA-Z0-9_-]"),
    _token_gate(r"[sr]k_(?:live|test)_", r"[a-zA-Z0-9]{10}"),
    _token_gate(r"whsec_", r"[a-zA-Z0-9]{10}"),
    _token_gate(r"sq0(?:idp|atp)-", r"[a-zA-Z0-9_-]{10}"),
    _token_gate(r"npm_", r"[a-zA-Z0-9]{36}"),
    _token_gate(r"pypi-", r"[a-zA-Z0-9_-]{30}"),
    _token_gate(r"SG\.", r"[a-zA-Z0-9_-]{22}\."),
)

_ASSIGNMENT_SEPARATOR = re.compile(r"[:=]")
_ASSIGNMENT_NAME_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789_-"
_DENSE_SEPARATOR_SPACING = 32
_ASSIGNMENT_KEYWORD = re.compile(
    r"secret|token|pass|key|credential|env_va|dsn|database_url|connection_string|conn_str|cert"
    r"|signature|jwt|p12|pfx"
)
_WORD_BOUNDARY = re.compile(r"\b")


def _fold_ignorecase(value: str) -> str:
    """Lowercase without changing length, folding the non-ASCII letters (?i) treats as ASCII."""
    for letter, ascii_letter in (
        ("\u0130", "i"),
        ("\u0131", "i"),
        ("\u017f", "s"),
        ("\u212a", "k"),
    ):
        value = value.replace(letter, ascii_letter)
    return value.lower()


def _redact_secret_assignments(value: str) -> str:
    """Equal _SECRET_ASSIGNMENT_PATTERN.sub, tried only on names before a ':' or '='.

    Text dense with separators uses the plain pattern, which is faster there.
    """
    separators = value.count(":") + value.count("=")
    if separators * _DENSE_SEPARATOR_SPACING > len(value):
        return _SECRET_ASSIGNMENT_PATTERN.sub(r"\1=[REDACTED]", value)
    folded = _fold_ignorecase(value)
    parts: list[str] = []
    done = 0
    floor = 0
    for separator in _ASSIGNMENT_SEPARATOR.finditer(folded):
        if separator.start() < done:
            continue
        before = folded[floor : separator.start()].rstrip()
        start = floor + len(before.rstrip(_ASSIGNMENT_NAME_CHARS))
        end = floor + len(before)
        floor = separator.end()
        if not _ASSIGNMENT_KEYWORD.search(folded, start, end):
            continue
        for boundary in _WORD_BOUNDARY.finditer(value, start, end):
            match = _SECRET_ASSIGNMENT_PATTERN.match(value, boundary.start())
            if match:
                parts += (value[done : match.start()], match[1], "=[REDACTED]")
                done = floor = match.end()
                break
    parts.append(value[done:])
    return "".join(parts)


@dataclass(frozen=True)
class _RedactionRule:
    name: str
    pattern: re.Pattern[str]
    replacement: str
    gate: Callable[[str], bool] | None = None
    substitute: Callable[[str], str] | None = None

    def apply(self, value: str) -> str:
        if self.gate is not None and not self.gate(value):
            return value
        if self.substitute is not None:
            return self.substitute(value)
        return self.pattern.sub(self.replacement, value)


_REDACTION_RULES = (
    _RedactionRule("_PRIVATE_PEM", _PRIVATE_PEM, "[REDACTED]", lambda text: "-----BEGIN " in text),
    _RedactionRule(
        "_TOKEN_PATTERN",
        _TOKEN_PATTERN,
        "[REDACTED]",
        lambda text: any(gate.search(text) for gate in _TOKEN_GATES),
    ),
    _RedactionRule(
        "_URI_CREDENTIAL_PATTERN",
        _URI_CREDENTIAL_PATTERN,
        r"\1[REDACTED]:[REDACTED]\4",
        lambda text: "://" in text,
    ),
    _RedactionRule(
        "_BEARER_PATTERN",
        _BEARER_PATTERN,
        "Bearer [REDACTED]",
        lambda text: "bearer" in text.lower(),
    ),
    _RedactionRule(
        "_SECRET_ASSIGNMENT_PATTERN",
        _SECRET_ASSIGNMENT_PATTERN,
        r"\1=[REDACTED]",
        substitute=_redact_secret_assignments,
    ),
)


def sanitize_sensitive_text(value: str) -> str:
    """Redact secrets, running each pattern only where the text could match it."""
    for rule in _REDACTION_RULES:
        value = rule.apply(value)
    return value


def sanitize_headers(headers: Mapping[str, str] | Iterable[tuple[str, str]]) -> dict[str, str]:
    """Strip sensitive headers such as tokens, cookies, and JWT assertions."""
    result: dict[str, str] = {}
    items = headers.items() if isinstance(headers, Mapping) else headers
    for key, value in items:
        norm_key = str(key).strip().casefold()
        if norm_key in SENSITIVE_HEADER_NAMES or (
            norm_key not in _SAFE_HEADER_EXCEPTIONS
            and any(term in norm_key for term in _SENSITIVE_HEADER_KEYWORDS)
        ):
            result[str(key)] = "[REDACTED]"
        else:
            result[str(key)] = sanitize_sensitive_text(str(value))
    return result


def sanitize_sensitive_data(value: object) -> object:
    """Recursively redact sensitive token strings, passwords, and secret fields."""
    if isinstance(value, str):
        return sanitize_sensitive_text(value)
    if isinstance(value, dict):
        sanitized_dict: dict[str, object] = {}
        for k, v in value.items():
            k_str = str(k)
            k_norm = k_str.strip().casefold()
            if k_norm not in _SAFE_KEY_EXCEPTIONS and any(
                term in k_norm for term in _SENSITIVE_DATA_KEY_TERMS
            ):
                sanitized_dict[k_str] = "[REDACTED]"
            else:
                sanitized_dict[k_str] = sanitize_sensitive_data(v)
        return sanitized_dict
    if isinstance(value, (list, tuple, set, frozenset)):
        sanitized_items = [sanitize_sensitive_data(item) for item in value]
        if isinstance(value, tuple):
            return tuple(sanitized_items)
        if isinstance(value, (set, frozenset)):
            return set(sanitized_items) if isinstance(value, set) else frozenset(sanitized_items)
        return sanitized_items
    return value


class SanitizingLogFilter(logging.Filter):
    """Redact formatted messages and traceback text before handlers emit a record."""

    def filter(self, record: logging.LogRecord) -> bool:
        if record.args:
            if isinstance(record.args, Mapping):
                sanitized_dict = sanitize_sensitive_data(record.args)
                if isinstance(sanitized_dict, Mapping):
                    record.args = sanitized_dict
            elif isinstance(record.args, tuple):
                record.args = tuple(
                    sanitize_sensitive_data(arg)
                    if isinstance(arg, (dict, list, str, tuple, set, frozenset))
                    else arg
                    for arg in record.args
                )
        structured_access = (
            record.name == "uvicorn.access"
            and isinstance(record.args, tuple)
            and len(record.args) == 5
        )
        if not structured_access:
            record.msg = sanitize_sensitive_text(record.getMessage())
            record.args = ()
        if record.exc_info and not record.exc_text:
            record.exc_text = logging.Formatter().formatException(record.exc_info)
        if record.exc_text:
            record.exc_text = sanitize_sensitive_text(record.exc_text)
        if record.stack_info:
            record.stack_info = sanitize_sensitive_text(record.stack_info)
        return True


def configure_sanitizing_logging() -> None:
    """Attach SanitizingLogFilter to root and server loggers to prevent stdout leaks."""
    sanitizing_filter = SanitizingLogFilter()
    root_logger = logging.getLogger()
    if not any(isinstance(f, SanitizingLogFilter) for f in root_logger.filters):
        root_logger.addFilter(sanitizing_filter)
    for handler in root_logger.handlers:
        if not any(isinstance(f, SanitizingLogFilter) for f in handler.filters):
            handler.addFilter(sanitizing_filter)
    for name in ("uvicorn", "uvicorn.access", "uvicorn.error", "sangam"):
        target_logger = logging.getLogger(name)
        if not any(isinstance(f, SanitizingLogFilter) for f in target_logger.filters):
            target_logger.addFilter(sanitizing_filter)
        for handler in target_logger.handlers:
            if not any(isinstance(f, SanitizingLogFilter) for f in handler.filters):
                handler.addFilter(sanitizing_filter)


class AccessIdentityVerifier(Protocol):
    def verify(self, raw_token: str) -> str: ...


class CloudflareAccessVerifier:
    """Validate an Access application JWT before mapping the local human."""

    def __init__(self, *, team_domain: str, audience: str, allowed_email: str) -> None:
        self.issuer = team_domain.rstrip("/")
        if not self.issuer.startswith("https://"):
            raise ValueError("Cloudflare Access team domain must use https://")
        self.audience = audience
        self.allowed_email = allowed_email.strip().casefold()
        self.jwks = PyJWKClient(f"{self.issuer}/cdn-cgi/access/certs", lifespan=3600)

    def verify(self, raw_token: str) -> str:
        try:
            signing_key = self.jwks.get_signing_key_from_jwt(raw_token)
            claims = jwt.decode(
                raw_token,
                signing_key.key,
                algorithms=["RS256"],
                audience=self.audience,
                issuer=self.issuer,
                options={"require": ["exp", "iat", "iss", "aud", "email"]},
            )
            email = str(claims["email"]).strip().casefold()
        except (jwt.PyJWTError, KeyError, TypeError, ValueError) as error:
            raise AuthenticationError("The Cloudflare Access identity is invalid") from error
        if not hmac.compare_digest(email, self.allowed_email):
            raise AuthenticationError("The Cloudflare Access identity is not authorized")
        return email


@dataclass(frozen=True)
class ScopeGrant:
    capability: Capability
    path_prefix: str | None


@dataclass(frozen=True)
class PublicationAccess:
    """Access context for a public, private, or tokenized publication read."""

    unlisted_token: str | None = None
    administrator: bool = False
    actor_id: str | None = None


@dataclass(frozen=True)
class Principal:
    actor_id: str
    display_name: str
    identity_kind: str
    operation_id: str
    token_id: str | None = None
    scopes: tuple[ScopeGrant, ...] = ()
    administrator: bool = False
    via: str | None = None
    approved_by: str | None = None

    @classmethod
    def trusted_human(cls, *, actor_id: str, display_name: str, operation_id: str) -> Principal:
        return cls(
            actor_id=actor_id,
            display_name=display_name,
            identity_kind="human",
            operation_id=operation_id,
            administrator=True,
        )


def normalize_scope_prefix(value: str | None) -> str | None:
    if value is None:
        return None
    if "\x00" in value:
        raise ValidationError("Token path scope prefix cannot contain null bytes")
    if any(ord(char) < 32 or ord(char) == 127 for char in value):
        raise ValidationError("Token path scope prefix cannot contain control characters")
    if value.strip() in {"", "/", "/**", "**", "/*", "*"}:
        return None
    candidate = value.strip().replace("\\", "/")
    if candidate.endswith("/**"):
        candidate = candidate[:-3]
    elif candidate.endswith("/*"):
        candidate = candidate[:-2]
    candidate = candidate.strip("/")
    if "*" in candidate:
        raise ValidationError("Only trailing /* and /** scope aliases are supported")
    pure = PurePosixPath(candidate)
    raw_parts = candidate.split("/")
    if (
        not candidate
        or pure.is_absolute()
        or any(part.strip() in {"", ".", ".."} for part in raw_parts)
    ):
        raise ValidationError("Token path scope must be a workspace-relative prefix")
    if any(part != part.strip() for part in raw_parts):
        raise ValidationError(
            "Token path scope prefix components cannot contain leading or trailing whitespace"
        )
    if any(part.endswith(".") for part in raw_parts):
        raise ValidationError("Token path scope prefix components cannot end with a dot")
    if any(
        part.upper() in _RESERVED_NAMES or part.split(".", 1)[0].upper() in _RESERVED_NAMES
        for part in raw_parts
    ):
        raise ValidationError(
            "Token path scope prefix cannot access reserved system or device names"
        )
    if any(part.strip().startswith(".") or ".sangam-" in part for part in raw_parts):
        raise ValidationError(
            "Token path scope prefix cannot access hidden or reserved system locations"
        )
    return pure.as_posix()


def path_matches(prefix: str | None, path: str | None) -> bool:
    if prefix is None:
        return True
    if path is None:
        return False
    norm_prefix = prefix.strip().rstrip("/")
    if not norm_prefix:
        return True
    norm_path = path.strip().rstrip("/")
    return norm_path == norm_prefix or norm_path.startswith(f"{norm_prefix}/")


class IdentityService:
    """Owns persistent actors and one-time bearer-token issuance."""

    _agent_id = re.compile(r"^agent:[a-z0-9][a-z0-9._-]{1,63}$")
    _last_used_interval = timedelta(minutes=5)

    def __init__(self, database: Database) -> None:
        self.database = database

    def list_actors(self) -> list[Actor]:
        with self.database.connection() as connection:
            rows = connection.execute(
                "SELECT actor_id, display_name, identity_kind, created_at "
                "FROM actors ORDER BY display_name COLLATE NOCASE, actor_id"
            ).fetchall()
        return [Actor.model_validate(dict(row)) for row in rows]

    def list_tokens(self) -> list[AgentToken]:
        denied_since = (datetime.now(UTC) - timedelta(days=1)).isoformat().replace("+00:00", "Z")
        with self.database.connection() as connection:
            rows = connection.execute(
                """
                SELECT t.*, a.display_name AS actor_display_name,
                    COALESCE(denied.recent_denied_count, 0) AS recent_denied_count
                FROM actor_tokens t
                JOIN actors a ON a.actor_id = t.actor_id
                LEFT JOIN (
                    SELECT token_id, COUNT(*) AS recent_denied_count
                    FROM operation_events
                    WHERE outcome = 'denied' AND created_at >= ? AND token_id IS NOT NULL
                    GROUP BY token_id
                ) denied ON denied.token_id = t.token_id
                ORDER BY t.created_at DESC, t.token_id DESC
                """,
                (denied_since,),
            ).fetchall()
            scope_rows = connection.execute(
                """
                SELECT token_id, capability, path_prefix FROM token_scopes
                ORDER BY token_id, capability, path_prefix
                """
            ).fetchall()
            scopes_by_token: dict[str, list[sqlite3.Row]] = {}
            for scope in scope_rows:
                scopes_by_token.setdefault(scope["token_id"], []).append(scope)
            return [
                self._token_from_row(
                    connection,
                    row,
                    scopes=scopes_by_token.get(row["token_id"], []),
                    recent_denied_count=row["recent_denied_count"],
                )
                for row in rows
            ]

    def issue_agent_token(
        self,
        *,
        actor_id: str,
        display_name: str,
        label: str,
        scopes: list[TokenScope],
        expires_at: str | None,
        rotated_from_token_id: str | None = None,
    ) -> IssuedAgentToken:
        validate_metadata_text(display_name, "Agent display name")
        validate_metadata_text(label, "Token label")
        normalized_actor_id = actor_id.strip().lower()
        if not self._agent_id.fullmatch(normalized_actor_id):
            raise ValidationError("Agent IDs must look like agent:researcher")
        normalized_name = " ".join(display_name.strip().split())
        normalized_label = " ".join(label.strip().split())
        if not normalized_name or not normalized_label:
            raise ValidationError("Agent display name and token label are required")
        normalized_expiry = self._validate_expiry(expires_at)
        grants = self._normalize_scopes(scopes)
        token_id = f"agt_{uuid.uuid4().hex[:16]}"
        secret = secrets.token_urlsafe(32)
        raw_token = f"sgm_{token_id}.{secret}"
        secret_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
        now = utc_now()
        with self.database.transaction() as connection:
            existing = connection.execute(
                "SELECT identity_kind, display_name FROM actors WHERE actor_id = ?",
                (normalized_actor_id,),
            ).fetchone()
            if existing and existing["identity_kind"] != "agent":
                raise ValidationError("That actor ID belongs to a non-agent identity")
            if existing and existing["display_name"] != normalized_name:
                raise CredentialConflictError(
                    "That agent ID already has a different display name",
                    details={"actor_id": normalized_actor_id},
                )
            connection.execute(
                """
                INSERT INTO actors(
                    actor_id, display_name, actor_type, created_at, identity_kind
                ) VALUES (?, ?, 'client', ?, 'agent')
                ON CONFLICT(actor_id) DO NOTHING
                """,
                (normalized_actor_id, normalized_name, now),
            )
            if rotated_from_token_id is not None:
                old = connection.execute(
                    """
                    SELECT actor_id, revoked_at, expires_at
                    FROM actor_tokens WHERE token_id = ?
                    """,
                    (rotated_from_token_id,),
                ).fetchone()
                if not old or old["actor_id"] != normalized_actor_id:
                    raise NotFoundError("Token to rotate was not found for this agent")
                if old["revoked_at"] is not None:
                    raise CredentialConflictError("Revoked agent tokens cannot be rotated")
                connection.execute(
                    """
                    UPDATE actor_tokens SET revoked_at = COALESCE(revoked_at, ?)
                    WHERE token_id = ?
                    """,
                    (now, rotated_from_token_id),
                )
            connection.execute(
                """
                INSERT INTO actor_tokens(
                    token_id, actor_id, label, secret_hash, created_at, expires_at,
                    revoked_at, last_used_at, rotated_from_token_id
                ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?)
                """,
                (
                    token_id,
                    normalized_actor_id,
                    normalized_label,
                    secret_hash,
                    now,
                    normalized_expiry,
                    rotated_from_token_id,
                ),
            )
            connection.executemany(
                "INSERT INTO token_scopes(token_id, capability, path_prefix) VALUES (?, ?, ?)",
                [(token_id, grant.capability.value, grant.path_prefix or "") for grant in grants],
            )
            self.database.set_audit_target(resource_id=token_id)
            row = connection.execute(
                """
                SELECT t.*, a.display_name AS actor_display_name
                FROM actor_tokens t JOIN actors a ON a.actor_id = t.actor_id
                WHERE t.token_id = ?
                """,
                (token_id,),
            ).fetchone()
            if row is None:
                raise RuntimeError("Issued token could not be reloaded")
            result = self._token_from_row(connection, row)
        return IssuedAgentToken(**result.model_dump(), token=raw_token)

    def rotate_token(self, token_id: str) -> IssuedAgentToken:
        with self.database.connection() as connection:
            row = connection.execute(
                """
                SELECT t.*, a.display_name AS actor_display_name
                FROM actor_tokens t JOIN actors a ON a.actor_id = t.actor_id
                WHERE t.token_id = ?
                """,
                (token_id,),
            ).fetchone()
            if row is None:
                raise NotFoundError(f"Agent token not found: {token_id}")
            token = self._token_from_row(connection, row)
        now_dt = datetime.now(UTC)
        expires_at = token.expires_at
        if expires_at is not None:
            old_expiry = self._parse_timestamp(expires_at)
            if old_expiry <= now_dt:
                created_dt = self._parse_timestamp(token.created_at)
                duration = max(old_expiry - created_dt, timedelta(days=7))
                expires_at = (now_dt + duration).astimezone(UTC).isoformat(timespec="microseconds")

        return self.issue_agent_token(
            actor_id=token.actor_id,
            display_name=token.actor_display_name,
            label=token.label,
            scopes=token.scopes,
            expires_at=expires_at,
            rotated_from_token_id=token_id,
        )

    def update_token(
        self,
        token_id: str,
        *,
        expected_version: int,
        label: str,
        scopes: list[TokenScope],
        expires_at: str | None,
        actor_id: str,
    ) -> AgentToken:
        validate_metadata_text(label, "Token label")
        normalized_label = " ".join(label.strip().split())
        if not normalized_label:
            raise ValidationError("Token label is required")
        grants = self._normalize_scopes(scopes)
        now = utc_now()
        with self.database.transaction() as connection:
            row = connection.execute(
                """
                SELECT t.*, a.display_name AS actor_display_name
                FROM actor_tokens t JOIN actors a ON a.actor_id = t.actor_id
                WHERE t.token_id = ?
                """,
                (token_id,),
            ).fetchone()
            if row is None:
                raise NotFoundError(f"Agent token not found: {token_id}")
            if row["revoked_at"] is not None:
                raise CredentialConflictError("Revoked agent tokens cannot be edited")
            now_datetime = datetime.now(UTC)
            normalized_expiry = self._validate_update_expiry(expires_at, now=now_datetime)
            if (
                row["expires_at"] is not None
                and self._parse_timestamp(row["expires_at"]) <= now_datetime
                and normalized_expiry is not None
                and self._parse_timestamp(normalized_expiry) <= now_datetime
            ):
                raise ValidationError(
                    "To re-activate an expired token, set its expiration to the future"
                )
            if row["version"] != expected_version:
                raise ConflictError(
                    "Agent token changed since it was loaded",
                    details={
                        "current_version": row["version"],
                        "expected_version": expected_version,
                    },
                )
            before = self._token_from_row(connection, row)
            next_version = expected_version + 1
            connection.execute(
                """
                UPDATE actor_tokens SET label = ?, expires_at = ?, version = ?
                WHERE token_id = ?
                """,
                (normalized_label, normalized_expiry, next_version, token_id),
            )
            connection.execute("DELETE FROM token_scopes WHERE token_id = ?", (token_id,))
            connection.executemany(
                "INSERT INTO token_scopes(token_id, capability, path_prefix) VALUES (?, ?, ?)",
                [(token_id, grant.capability.value, grant.path_prefix or "") for grant in grants],
            )
            updated_row = connection.execute(
                """
                SELECT t.*, a.display_name AS actor_display_name
                FROM actor_tokens t JOIN actors a ON a.actor_id = t.actor_id
                WHERE t.token_id = ?
                """,
                (token_id,),
            ).fetchone()
            if updated_row is None:
                raise RuntimeError("Updated token could not be reloaded")
            updated = self._token_from_row(connection, updated_row)
            self.database.set_audit_target(
                resource_id=token_id, details={"current_metadata_version": next_version}
            )
            connection.execute(
                """
                INSERT INTO actor_token_events(
                    event_id, token_id, actor_id, operation, version,
                    before_json, after_json, created_at
                ) VALUES (?, ?, ?, 'update', ?, ?, ?, ?)
                """,
                (
                    str(uuid.uuid4()),
                    token_id,
                    actor_id,
                    next_version,
                    json.dumps(before.model_dump(mode="json"), sort_keys=True),
                    json.dumps(updated.model_dump(mode="json"), sort_keys=True),
                    now,
                ),
            )
            return updated

    def revoke_token(self, token_id: str) -> AgentToken:
        now = utc_now()
        with self.database.transaction() as connection:
            connection.execute(
                "UPDATE actor_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE token_id = ?",
                (now, token_id),
            )
            self.database.set_audit_target(resource_id=token_id)
            row = connection.execute(
                """
                SELECT t.*, a.display_name AS actor_display_name
                FROM actor_tokens t JOIN actors a ON a.actor_id = t.actor_id
                WHERE t.token_id = ?
                """,
                (token_id,),
            ).fetchone()
            if row is None:
                raise NotFoundError(f"Agent token not found: {token_id}")
            return self._token_from_row(connection, row)

    def authenticate(self, raw_token: str, *, operation_id: str) -> Principal:
        token_id = self._parse_token_id(raw_token)
        now = datetime.now(UTC)
        with self.database.connection() as connection:
            row = connection.execute(
                """
                SELECT t.*, a.display_name, a.identity_kind
                FROM actor_tokens t JOIN actors a ON a.actor_id = t.actor_id
                WHERE t.token_id = ?
                """,
                (token_id,),
            ).fetchone()
            if row is None or not hmac.compare_digest(
                row["secret_hash"], hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
            ):
                raise AuthenticationError("The bearer token is invalid")
            if row["revoked_at"] is not None:
                raise AuthenticationError("The bearer token has been revoked")
            if row["expires_at"] is not None and self._parse_timestamp(row["expires_at"]) <= now:
                raise AuthenticationError("The bearer token has expired")
            scope_rows = connection.execute(
                "SELECT capability, path_prefix FROM token_scopes WHERE token_id = ?",
                (token_id,),
            ).fetchall()
        last_used_at = row["last_used_at"]
        if last_used_at is None or self._parse_timestamp(last_used_at) <= (
            now - self._last_used_interval
        ):
            self._touch_last_used(token_id, now=now)
        return Principal(
            actor_id=row["actor_id"],
            display_name=row["display_name"],
            identity_kind=row["identity_kind"],
            operation_id=operation_id,
            token_id=token_id,
            scopes=tuple(
                ScopeGrant(
                    capability=Capability(scope["capability"]),
                    path_prefix=scope["path_prefix"] or None,
                )
                for scope in scope_rows
            ),
        )

    def _touch_last_used(self, token_id: str, *, now: datetime) -> None:
        timestamp = now.isoformat(timespec="microseconds")
        cutoff = (now - self._last_used_interval).isoformat(timespec="microseconds")
        try:
            with self.database.connection() as connection:
                connection.execute(
                    """
                    UPDATE actor_tokens SET last_used_at = ?
                    WHERE token_id = ? AND revoked_at IS NULL
                        AND (last_used_at IS NULL OR last_used_at <= ?)
                    """,
                    (timestamp, token_id, cutoff),
                )
        except sqlite3.OperationalError:
            logger.warning("Could not update agent-token last-use telemetry", exc_info=True)

    def reauthorize(self, principal: Principal) -> Principal:
        """Refresh an authenticated in-flight actor's token lifetime and current grants."""
        if principal.token_id is None:
            return principal
        with self.database.connection() as connection:
            row = connection.execute(
                "SELECT t.*, a.display_name, a.identity_kind FROM actor_tokens t "
                "JOIN actors a ON a.actor_id = t.actor_id WHERE t.token_id = ? AND t.actor_id = ?",
                (principal.token_id, principal.actor_id),
            ).fetchone()
            if row is None or row["revoked_at"] is not None:
                raise AuthenticationError("The bearer token has been revoked")
            if row["expires_at"] is not None and self._parse_timestamp(
                row["expires_at"]
            ) <= datetime.now(UTC):
                raise AuthenticationError("The bearer token has expired")
            scopes = connection.execute(
                "SELECT capability, path_prefix FROM token_scopes WHERE token_id = ?",
                (principal.token_id,),
            ).fetchall()
        return Principal(
            actor_id=principal.actor_id,
            display_name=row["display_name"],
            identity_kind=row["identity_kind"],
            operation_id=principal.operation_id,
            token_id=principal.token_id,
            via=principal.via,
            approved_by=principal.approved_by,
            scopes=tuple(
                ScopeGrant(Capability(scope["capability"]), scope["path_prefix"] or None)
                for scope in scopes
            ),
        )

    @staticmethod
    def _parse_token_id(raw_token: str) -> str:
        if not raw_token.startswith("sgm_agt_"):
            raise AuthenticationError("The bearer token format is invalid")
        prefix, separator, secret = raw_token.partition(".")
        token_id = prefix.removeprefix("sgm_")
        if not separator or not secret or not token_id.startswith("agt_"):
            raise AuthenticationError("The bearer token format is invalid")
        return token_id

    @staticmethod
    def _parse_timestamp(value: str) -> datetime:
        parsed = datetime.fromisoformat(value)
        return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)

    @classmethod
    def _validate_expiry(cls, expires_at: str | None) -> str | None:
        if expires_at is None:
            return None
        try:
            parsed = cls._parse_timestamp(expires_at)
        except ValueError as error:
            raise ValidationError("Token expiration must be an ISO 8601 timestamp") from error
        if parsed <= datetime.now(UTC):
            raise ValidationError("Token expiration must be in the future")
        return parsed.astimezone(UTC).isoformat(timespec="microseconds")

    @classmethod
    def _validate_update_expiry(cls, expires_at: str | None, *, now: datetime) -> str | None:
        normalized = cls._validate_expiry(expires_at)
        if normalized is not None and cls._parse_timestamp(normalized) <= now:
            raise ValidationError("Token expiration must be in the future")
        return normalized

    @staticmethod
    def _normalize_scopes(scopes: list[TokenScope]) -> tuple[ScopeGrant, ...]:
        grants = {
            ScopeGrant(Capability(scope.capability), normalize_scope_prefix(scope.path_prefix))
            for scope in scopes
        }
        if not grants:
            raise ValidationError("At least one token scope is required")
        return tuple(
            sorted(grants, key=lambda item: (item.capability.value, item.path_prefix or ""))
        )

    @staticmethod
    def _token_from_row(
        connection: sqlite3.Connection,
        row: sqlite3.Row,
        *,
        scopes: list[sqlite3.Row] | None = None,
        recent_denied_count: int = 0,
    ) -> AgentToken:
        if scopes is None:
            scopes = connection.execute(
                """
                SELECT capability, path_prefix FROM token_scopes
                WHERE token_id = ? ORDER BY capability, path_prefix
                """,
                (row["token_id"],),
            ).fetchall()
        return AgentToken(
            token_id=row["token_id"],
            actor_id=row["actor_id"],
            actor_display_name=row["actor_display_name"],
            label=row["label"],
            scopes=[
                TokenScope(capability=scope["capability"], path_prefix=scope["path_prefix"] or None)
                for scope in scopes
            ],
            version=row["version"],
            created_at=row["created_at"],
            expires_at=row["expires_at"],
            revoked_at=row["revoked_at"],
            last_used_at=row["last_used_at"],
            rotated_from_token_id=row["rotated_from_token_id"],
            recent_denied_count=recent_denied_count,
        )


class AuthenticationService:
    """Resolves transport assertions into one immutable request principal."""

    def __init__(
        self,
        *,
        identity: IdentityService,
        auth_mode: Literal["single_user", "trusted_proxy", "cloudflare_access"],
        trusted_identity_value: str,
        trusted_human_actor_id: str,
        trusted_human_display_name: str,
        access_identity_verifier: AccessIdentityVerifier | None = None,
    ) -> None:
        if auth_mode not in {"single_user", "trusted_proxy", "cloudflare_access"}:
            raise ValueError(f"Unsupported authentication mode: {auth_mode}")
        self.identity = identity
        self.auth_mode = auth_mode
        self.trusted_identity_value = trusted_identity_value
        self.trusted_human_actor_id = trusted_human_actor_id
        self.trusted_human_display_name = trusted_human_display_name
        self.access_identity_verifier = access_identity_verifier
        if auth_mode == "cloudflare_access" and access_identity_verifier is None:
            raise ValueError("Cloudflare Access authentication requires a configured verifier")

    def resolve(
        self,
        *,
        authorization_header: str | None,
        trusted_identity_assertion: str | None,
        operation_id: str,
        access_jwt_assertion: str | None = None,
    ) -> Principal:
        if authorization_header:
            scheme, separator, credential = authorization_header.partition(" ")
            credential = credential.strip()
            if not separator or scheme.casefold() != "bearer" or not credential:
                raise AuthenticationError("Authorization must use a Bearer token")
            return self.identity.authenticate(credential, operation_id=operation_id)
        if self.auth_mode == "cloudflare_access":
            if not access_jwt_assertion or self.access_identity_verifier is None:
                raise AuthenticationError("A Cloudflare Access identity assertion is required")
            self.access_identity_verifier.verify(access_jwt_assertion)
            return Principal.trusted_human(
                actor_id=self.trusted_human_actor_id,
                display_name=self.trusted_human_display_name,
                operation_id=operation_id,
            )
        if self.auth_mode == "trusted_proxy" and (
            trusted_identity_assertion != self.trusted_identity_value
        ):
            raise AuthenticationError("A trusted human identity assertion is required")
        return Principal.trusted_human(
            actor_id=self.trusted_human_actor_id,
            display_name=self.trusted_human_display_name,
            operation_id=operation_id,
        )

    def resolve_publication_access(
        self,
        *,
        authorization_header: str | None,
        trusted_identity_assertion: str | None,
        access_jwt_assertion: str | None,
        operation_id: str,
    ) -> PublicationAccess:
        """Resolve optional publication credentials without requiring login for public reads."""
        if authorization_header:
            scheme, separator, credential = authorization_header.partition(" ")
            credential = credential.strip()
            if scheme.casefold() == "sangam-publication":
                if not separator or not credential:
                    raise AuthenticationError("Publication authorization is malformed")
                return PublicationAccess(unlisted_token=credential)
            principal = self.resolve(
                authorization_header=authorization_header,
                trusted_identity_assertion=trusted_identity_assertion,
                operation_id=operation_id,
                access_jwt_assertion=access_jwt_assertion,
            )
            return PublicationAccess(
                administrator=principal.administrator,
                actor_id=principal.actor_id,
            )

        if self.auth_mode == "cloudflare_access":
            if access_jwt_assertion:
                principal = self.resolve(
                    authorization_header=None,
                    trusted_identity_assertion=None,
                    operation_id=operation_id,
                    access_jwt_assertion=access_jwt_assertion,
                )
                return PublicationAccess(
                    administrator=principal.administrator,
                    actor_id=principal.actor_id,
                )
            return PublicationAccess()

        if self.auth_mode == "trusted_proxy":
            administrator = trusted_identity_assertion == self.trusted_identity_value
            return PublicationAccess(
                administrator=administrator,
                actor_id=self.trusted_human_actor_id if administrator else None,
            )

        return PublicationAccess(
            administrator=True,
            actor_id=self.trusted_human_actor_id,
        )
