from __future__ import annotations

from collections.abc import Iterator

import pytest
from conftest import issue_agent_token
from fastapi.testclient import TestClient

from sangam.api import create_app
from sangam.config import Settings
from sangam.errors import ConflictError, ValidationError
from sangam.idempotency import reserved_write


class Ledger:
    def __init__(self, *, landed: bool = False) -> None:
        self.landed = landed
        self.events: list[str] = []

    def reserve(self) -> str:
        self.events.append("reserve")
        return "claim"

    def committed(self, claim: str) -> bool:
        self.events.append(f"committed?:{claim}")
        return self.landed

    def release(self, claim: str, error: Exception) -> None:
        self.events.append(f"release:{claim}:{type(error).__name__}")

    def confirm(self, claim: str) -> None:
        self.events.append(f"confirm:{claim}")


def test_success_confirms_the_claim_without_releasing_it() -> None:
    ledger = Ledger()
    with reserved_write(
        ledger.reserve,
        release=ledger.release,
        release_on=(ConflictError,),
        committed=ledger.committed,
        confirm=ledger.confirm,
    ) as claim:
        ledger.events.append(f"body:{claim}")
    assert ledger.events == ["reserve", "body:claim", "confirm:claim"]


def test_known_failure_releases_the_claim_and_propagates() -> None:
    ledger = Ledger()
    with (
        pytest.raises(ConflictError),
        reserved_write(
            ledger.reserve,
            release=ledger.release,
            release_on=(ConflictError, ValidationError),
            committed=ledger.committed,
            confirm=ledger.confirm,
        ),
    ):
        raise ConflictError("stale")
    assert ledger.events == ["reserve", "committed?:claim", "release:claim:ConflictError"]


def test_known_failure_after_the_write_landed_keeps_the_claim() -> None:
    ledger = Ledger(landed=True)
    with (
        pytest.raises(ConflictError),
        reserved_write(
            ledger.reserve,
            release=ledger.release,
            release_on=(ConflictError,),
            committed=ledger.committed,
        ),
    ):
        raise ConflictError("lost response")
    assert ledger.events == ["reserve", "committed?:claim"]


def test_known_failure_releases_unconditionally_without_a_commit_probe() -> None:
    ledger = Ledger(landed=True)
    with (
        pytest.raises(ValidationError),
        reserved_write(ledger.reserve, release=ledger.release, release_on=(Exception,)),
    ):
        raise ValidationError("bad input")
    assert ledger.events == ["reserve", "release:claim:ValidationError"]


def test_ambiguous_failure_keeps_the_claim_for_a_retry() -> None:
    ledger = Ledger()
    with (
        pytest.raises(RuntimeError),
        reserved_write(
            ledger.reserve,
            release=ledger.release,
            release_on=(ConflictError,),
            committed=ledger.committed,
            confirm=ledger.confirm,
        ),
    ):
        raise RuntimeError("connection dropped")
    assert ledger.events == ["reserve"]


def test_interruption_keeps_the_claim_even_when_every_exception_releases() -> None:
    ledger = Ledger()
    with (
        pytest.raises(KeyboardInterrupt),
        reserved_write(ledger.reserve, release=ledger.release, release_on=(Exception,)),
    ):
        raise KeyboardInterrupt
    assert ledger.events == ["reserve"]


def test_failed_reservation_never_runs_the_body_or_settles() -> None:
    ledger = Ledger()
    entered = False

    def refuse() -> str:
        raise ConflictError("already reserved")

    with (
        pytest.raises(ConflictError),
        reserved_write(
            refuse, release=ledger.release, release_on=(ConflictError,), confirm=ledger.confirm
        ),
    ):
        entered = True
    assert not entered
    assert ledger.events == []


def test_failed_confirmation_does_not_release_the_claim() -> None:
    ledger = Ledger()

    def confirm(claim: str) -> None:
        raise ConflictError("settlement failed")

    with (
        pytest.raises(ConflictError),
        reserved_write(
            ledger.reserve, release=ledger.release, release_on=(ConflictError,), confirm=confirm
        ),
    ):
        ledger.events.append("body")
    assert ledger.events == ["reserve", "body"]


def test_body_can_return_through_the_reservation() -> None:
    ledger = Ledger()

    def run() -> str:
        with reserved_write(
            ledger.reserve,
            release=ledger.release,
            release_on=(Exception,),
            confirm=ledger.confirm,
        ) as claim:
            return claim
        raise AssertionError("unreachable")

    assert run() == "claim"
    assert ledger.events == ["reserve", "confirm:claim"]


@pytest.fixture
def mcp_client(settings: Settings) -> Iterator[TestClient]:
    settings.mcp_enabled = True
    with TestClient(create_app(settings)) as client:
        yield client


def write_outcomes(client: TestClient) -> dict[str, str]:
    with client.app.state.services.documents.database.connection() as connection:
        rows = connection.execute(
            "SELECT operation_key, outcome FROM mcp_execution_writes"
        ).fetchall()
    return {row["operation_key"]: row["outcome"] for row in rows}


def test_mcp_execution_writes_settle_through_the_shared_reservation(
    mcp_client: TestClient,
) -> None:
    runtime = mcp_client.app.state.mcp_runtime
    state = runtime.state
    principal = runtime.principal(issue_agent_token(mcp_client, capabilities=("update",)))
    assert state.begin(principal, "execution", "fingerprint", capacity=True)
    known = (ConflictError,)

    with state.reserved_write(principal, "execution", "pending", None, release_on=known):
        initial = write_outcomes(mcp_client)["pending"]
    with state.reserved_write(
        principal, "execution", "confirmed", None, release_on=known, confirm=True
    ):
        pass
    with (
        pytest.raises(ConflictError),
        state.reserved_write(principal, "execution", "rejected", None, release_on=known),
    ):
        raise ConflictError("stale")
    with (
        pytest.raises(RuntimeError),
        state.reserved_write(principal, "execution", "ambiguous", None, release_on=known),
    ):
        raise RuntimeError("connection dropped")
    with (
        pytest.raises(ConflictError),
        state.reserved_write(principal, "execution", "confirmed", None, release_on=known),
    ):
        raise ConflictError("retry after commit")
    with (
        pytest.raises(ConflictError),
        state.reserved_write(principal, None, "untracked", None, release_on=known),
    ):
        raise ConflictError("no receipt")

    assert write_outcomes(mcp_client) == {
        "pending": initial,
        "confirmed": "committed",
        "rejected": "rejected",
        "ambiguous": initial,
    }
