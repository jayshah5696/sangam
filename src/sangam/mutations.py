from __future__ import annotations

import threading
from collections.abc import Iterator
from contextlib import ExitStack, contextmanager


class MutationCoordinator:
    """Coordinates document pipelines with generation-consistent snapshots.

    Document mutations may proceed concurrently for different documents, but a
    mutation for one document owns its complete database/materialization/search
    pipeline. Backups take an exclusive generation barrier and therefore observe
    neither half of an in-flight mutation.

    A thread holds at most one generation role. Mutations nest inside mutations,
    but any nesting that involves ``exclusive`` would wait on its own thread, so
    it raises ``RuntimeError`` instead.
    """

    def __init__(self) -> None:
        self._condition = threading.Condition()
        self._local = threading.local()
        self._active_mutations = 0
        self._backup_active = False
        self._waiting_backups = 0
        self._exclusive_owner_tid: int | None = None
        self._document_locks: dict[str, threading.RLock] = {}
        self._document_lock_users: dict[str, int] = {}
        self._keyed_creation_locks: dict[tuple[str, str], threading.RLock] = {}
        self._keyed_creation_users: dict[tuple[str, str], int] = {}
        self._path_locks: dict[str, threading.RLock] = {}
        self._path_lock_users: dict[str, int] = {}
        self._creation_lock = threading.RLock()

    @contextmanager
    def creation(
        self, actor_id: str | None = None, idempotency_key: str | None = None
    ) -> Iterator[None]:
        """Serialize idempotent identity selection for newly created documents.

        When actor_id and idempotency_key are provided, locking is scoped to the
        idempotent request identity so independent creations can execute concurrently.
        """
        if actor_id is not None and idempotency_key is not None:
            key = (actor_id, idempotency_key)
            lock = self._retain_keyed_creation_lock(key)
            try:
                with lock:
                    yield
            finally:
                self._release_keyed_creation_lock(key)
        else:
            with self._creation_lock:
                yield

    @contextmanager
    def organization_plan(self, actor_id: str, idempotency_key: str) -> Iterator[None]:
        """Let one thread run a keyed plan; a concurrent retry waits for its result.

        Enter this before any generation or document lock, because the plan takes
        both. Its key space is separate from ``creation``, so a document created with
        the same idempotency key never waits on a plan.
        """
        with self.creation(
            actor_id=f"organization-plan:{actor_id}", idempotency_key=idempotency_key
        ):
            yield

    @contextmanager
    def document(self, document_id: str) -> Iterator[None]:
        lock = self._retain_document_lock(document_id)
        try:
            with self.mutation(), lock:
                yield
        finally:
            self._release_document_lock(document_id)

    @contextmanager
    def documents(self, *document_ids: str) -> Iterator[None]:
        """Acquire a known set together so replay cannot invert document locks."""
        retained = [
            (document_id, self._retain_document_lock(document_id))
            for document_id in sorted(set(document_ids))
        ]
        try:
            with self.mutation(), ExitStack() as stack:
                for _, lock in retained:
                    stack.enter_context(lock)
                yield
        finally:
            for document_id, _ in reversed(retained):
                self._release_document_lock(document_id)

    @contextmanager
    def mutation(self) -> Iterator[None]:
        """Enter a mutation generation without requiring a document identity."""
        if getattr(self._local, "mutating", False):
            yield
            return
        with self._condition:
            if self._exclusive_owner_tid == threading.get_ident():
                raise RuntimeError("A mutation cannot start inside its own exclusive generation")
            while self._backup_active or self._waiting_backups:
                self._condition.wait()
            self._active_mutations += 1
        self._local.mutating = True
        try:
            yield
        finally:
            self._local.mutating = False
            with self._condition:
                self._active_mutations -= 1
                if self._active_mutations == 0:
                    self._condition.notify_all()

    @contextmanager
    def exclusive(self) -> Iterator[None]:
        """Own the database/workspace generation for a structural operation.

        Backups and multi-document filesystem operations use this barrier so no
        document mutation can observe or create a half-applied generation.
        """
        owner_tid = threading.get_ident()
        if getattr(self._local, "mutating", False):
            raise RuntimeError("An exclusive generation cannot start inside a mutation")
        with self._condition:
            if self._exclusive_owner_tid == owner_tid:
                raise RuntimeError("An exclusive generation cannot be nested")
            self._waiting_backups += 1
            try:
                while self._backup_active or self._active_mutations:
                    self._condition.wait()
                self._backup_active = True
                self._exclusive_owner_tid = owner_tid
            finally:
                self._waiting_backups -= 1
                if self._waiting_backups == 0 and not self._backup_active:
                    self._condition.notify_all()
        try:
            yield
        finally:
            with self._condition:
                self._backup_active = False
                self._exclusive_owner_tid = None
                self._condition.notify_all()

    @contextmanager
    def backup(self) -> Iterator[None]:
        """Exclude mutations while a database/workspace generation is captured."""
        with self.exclusive():
            yield

    def _retain_document_lock(self, document_id: str) -> threading.RLock:
        with self._condition:
            lock = self._document_locks.setdefault(document_id, threading.RLock())
            self._document_lock_users[document_id] = (
                self._document_lock_users.get(document_id, 0) + 1
            )
            return lock

    def _release_document_lock(self, document_id: str) -> None:
        with self._condition:
            remaining = self._document_lock_users[document_id] - 1
            if remaining:
                self._document_lock_users[document_id] = remaining
            else:
                del self._document_lock_users[document_id]
                del self._document_locks[document_id]

    def _retain_keyed_creation_lock(self, key: tuple[str, str]) -> threading.RLock:
        with self._condition:
            lock = self._keyed_creation_locks.setdefault(key, threading.RLock())
            self._keyed_creation_users[key] = self._keyed_creation_users.get(key, 0) + 1
            return lock

    def _release_keyed_creation_lock(self, key: tuple[str, str]) -> None:
        with self._condition:
            remaining = self._keyed_creation_users[key] - 1
            if remaining:
                self._keyed_creation_users[key] = remaining
            else:
                del self._keyed_creation_users[key]
                del self._keyed_creation_locks[key]

    @contextmanager
    def path(self, normalized_path: str) -> Iterator[None]:
        """Coordinate file operations targeting the exact same workspace path."""
        lock = self._retain_path_lock(normalized_path)
        try:
            with lock:
                yield
        finally:
            self._release_path_lock(normalized_path)

    @contextmanager
    def paths(self, *normalized_paths: str | None) -> Iterator[None]:
        """Coordinate file operations targeting multiple workspace paths in lock-order."""
        unique_paths = sorted({p for p in normalized_paths if p})
        retained = [(p, self._retain_path_lock(p)) for p in unique_paths]
        try:
            with ExitStack() as stack:
                for _, lock in retained:
                    stack.enter_context(lock)
                yield
        finally:
            for p, _ in reversed(retained):
                self._release_path_lock(p)

    def _retain_path_lock(self, path: str) -> threading.RLock:
        with self._condition:
            lock = self._path_locks.setdefault(path, threading.RLock())
            self._path_lock_users[path] = self._path_lock_users.get(path, 0) + 1
            return lock

    def _release_path_lock(self, path: str) -> None:
        with self._condition:
            remaining = self._path_lock_users[path] - 1
            if remaining:
                self._path_lock_users[path] = remaining
            else:
                del self._path_lock_users[path]
                del self._path_locks[path]
