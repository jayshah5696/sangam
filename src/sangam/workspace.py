from __future__ import annotations

import errno
import hashlib
import io
import mimetypes
import os
import tempfile
import time
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from pathlib import Path, PurePosixPath
from typing import BinaryIO, Protocol

from sangam.errors import ConflictError, InvalidPathError, NotFoundError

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

DOCUMENT_SUFFIXES = {".md", ".html", ".htm", ".csv", ".pdf"}


_HASH_REUSE_MIN_AGE_NS = 2_000_000_000


def _hash_file(path: Path) -> str:
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def _hash_present_file(path: Path) -> str | None:
    """Hash a scanned file, or return None when it left the workspace mid-scan."""
    try:
        return _hash_file(path)
    except FileNotFoundError:
        return None


@lru_cache(maxsize=1024)
def _hash_unchanged_file(path: Path, identity: tuple[int, ...]) -> str:
    """Cache one hash per file identity; any write or replacement changes the identity."""
    return _hash_file(path)


def text_content_type(path: str) -> str:
    """The type a text document at this path must have."""
    suffix = PurePosixPath(path).suffix.lower()
    return {".html": "text/html", ".htm": "text/html", ".csv": "text/csv"}.get(
        suffix, "text/markdown"
    )


def canonicalize_document_path(raw_path: str) -> str:
    """Validate document-path syntax without consulting the filesystem."""
    normalized = _canonicalize_relative_path(raw_path, kind="Document")
    if PurePosixPath(normalized).suffix.lower() not in DOCUMENT_SUFFIXES:
        raise InvalidPathError("Sangam document paths must end in .md, .html, .htm, .csv, or .pdf")
    return normalized


def _canonicalize_relative_path(
    raw_path: str,
    *,
    kind: str,
    strip_outer_slashes: bool = False,
) -> str:
    if "\x00" in raw_path:
        raise InvalidPathError(f"{kind} paths cannot contain null bytes")
    if any(ord(char) < 32 or ord(char) == 127 for char in raw_path):
        raise InvalidPathError(f"{kind} paths cannot contain control characters")
    if "\\" in raw_path:
        raise InvalidPathError(f"{kind} paths must use forward slashes")
    if kind == "Folder" and raw_path.strip().startswith("/"):
        raise InvalidPathError("Folder path must stay inside the workspace")
    stripped_path = raw_path.strip()
    if strip_outer_slashes:
        stripped_path = stripped_path.strip("/")
    raw_parts = stripped_path.split("/")
    if any(part != part.strip() for part in raw_parts):
        raise InvalidPathError(
            f"{kind} path components cannot contain leading or trailing whitespace"
        )
    path = PurePosixPath(stripped_path)
    if (
        not stripped_path
        or path.is_absolute()
        or any(part.strip() in {"", ".", ".."} for part in raw_parts)
    ):
        message = (
            "Path must be a relative path inside the workspace"
            if kind == "Document"
            else "Folder path must stay inside the workspace"
        )
        raise InvalidPathError(message)
    if any(part.endswith(".") for part in raw_parts):
        raise InvalidPathError(f"{kind} path components cannot end with a dot")
    if any(
        part.upper() in _RESERVED_NAMES or part.split(".", 1)[0].upper() in _RESERVED_NAMES
        for part in raw_parts
    ):
        raise InvalidPathError(f"{kind} path cannot access reserved system or device names")
    if any(part.strip().startswith(".") or ".sangam-" in part for part in raw_parts):
        raise InvalidPathError(f"{kind} path cannot access hidden or reserved system locations")
    return path.as_posix()


class WorkspaceFilesystem(Protocol):
    def normalize_document_path(self, raw_path: str) -> str: ...

    def normalize_folder_path(self, raw_path: str) -> str: ...

    def write_atomic(self, path: str, content: str) -> str: ...

    def write_atomic_bytes(self, path: str, content: bytes, *, overwrite: bool = False) -> str: ...

    def write_atomic_stream(
        self, path: str, content: BinaryIO, *, overwrite: bool = False
    ) -> str: ...

    def delete_document(self, path: str) -> None: ...

    def discard_moved_document(self, source_path: str, destination_path: str) -> None: ...

    def move_document(self, source_path: str, destination_path: str) -> None: ...

    def trash_document(
        self, document_id: str, path: str, content_hash: str, size_bytes: int
    ) -> None: ...

    def restore_trash_document(
        self, document_id: str, path: str, content_hash: str, size_bytes: int
    ) -> None: ...

    def has_trashed_document(self, document_id: str) -> bool: ...

    def scan_documents(self) -> dict[str, str]: ...

    def is_document_file(self, path: str) -> bool: ...

    def read_document(self, path: str) -> str: ...

    def read_binary(self, path: str) -> bytes: ...

    def binary_size(self, path: str) -> int: ...

    def binary_hash(self, path: str) -> str: ...

    def iter_binary(
        self, path: str, *, start: int = 0, end: int | None = None, chunk_size: int = 1024 * 1024
    ) -> Iterator[bytes]: ...

    def title_from_path(self, path: str) -> str: ...

    def create_folder(self, path: str) -> None: ...

    def rename_folder(self, source_path: str, destination_path: str) -> None: ...

    def folder_path_exists(self, path: str) -> bool: ...

    def folder_path_is_file(self, path: str) -> bool: ...

    def read_asset(self, path: str, *, max_bytes: int) -> tuple[bytes, str]: ...

    def write_asset(self, path: str, content: bytes) -> None: ...


class DiskWorkspaceFilesystem:
    def __init__(self, root: Path) -> None:
        self.root = root
        self.root.mkdir(parents=True, exist_ok=True)

    def normalize_document_path(self, raw_path: str) -> str:
        normalized = canonicalize_document_path(raw_path)
        self._require_inside_workspace(normalized, noun="Path")
        return normalized

    def normalize_folder_path(self, raw_path: str) -> str:
        normalized = _canonicalize_relative_path(raw_path, kind="Folder", strip_outer_slashes=True)
        self._require_inside_workspace(normalized, noun="Folder path")
        return normalized

    def _require_inside_workspace(self, normalized: str, *, noun: str) -> None:
        root = self.root.resolve()
        candidate = (root / normalized).resolve(strict=False)
        if not candidate.is_relative_to(root):
            raise InvalidPathError(f"{noun} escapes the configured workspace root")

    def _document_path(self, path: str) -> Path:
        normalized = self.normalize_document_path(path)
        return self.root.resolve() / normalized

    def _folder_path(self, path: str) -> Path:
        normalized = self.normalize_folder_path(path)
        return self.root.resolve() / normalized

    def write_atomic(self, path: str, content: str) -> str:
        return self.write_atomic_bytes(path, content.encode("utf-8"), overwrite=True)

    def write_atomic_bytes(self, path: str, content: bytes, *, overwrite: bool = False) -> str:
        return self.write_atomic_stream(path, io.BytesIO(content), overwrite=overwrite)

    def write_atomic_stream(self, path: str, content: BinaryIO, *, overwrite: bool = False) -> str:
        return self._write_stream_to(self._document_path(path), content, overwrite=overwrite)

    def write_asset(self, path: str, content: bytes) -> None:
        """Write a content-addressed asset once; an identical existing file is kept."""
        normalized = _canonicalize_relative_path(path, kind="Asset")
        self._require_inside_workspace(normalized, noun="Asset path")
        destination = self.root.resolve() / normalized
        if destination.is_file() and destination.read_bytes() == content:
            return
        try:
            self._write_stream_to(destination, io.BytesIO(content), overwrite=False)
        except InvalidPathError:
            if destination.is_file() and destination.read_bytes() == content:
                return
            raise

    def _write_stream_to(self, destination: Path, content: BinaryIO, *, overwrite: bool) -> str:
        """Write a file, reserving the destination when hard links are unsupported.

        A crash can leave an empty reservation. Another process can replace the
        reservation after its ownership check and before the final rename.
        """
        if destination.exists() and not overwrite:
            raise InvalidPathError("A workspace file already exists at that path")
        destination.parent.mkdir(parents=True, exist_ok=True)
        descriptor, temporary_name = tempfile.mkstemp(
            prefix=f".{destination.name}.sangam-", dir=destination.parent
        )
        temporary = Path(temporary_name)
        try:
            digest = hashlib.sha256()
            try:
                output = os.fdopen(descriptor, "wb")
            except Exception:
                os.close(descriptor)
                raise
            with output:
                while chunk := content.read(65536):
                    output.write(chunk)
                    digest.update(chunk)
                output.flush()
                os.fsync(output.fileno())
            with temporary.open("rb") as written:
                actual_hash = hashlib.file_digest(written, "sha256").hexdigest()
            expected_hash = digest.hexdigest()
            if actual_hash != expected_hash:
                raise OSError("Materialized file hash does not match the committed revision")
            if overwrite:
                os.replace(temporary, destination)
            else:
                try:
                    os.link(temporary, destination)
                except FileExistsError as error:
                    raise InvalidPathError(
                        "A workspace file already exists at that path"
                    ) from error
                except OSError as error:
                    if error.errno not in {
                        errno.EPERM,
                        errno.ENOTSUP,
                        errno.EOPNOTSUPP,
                        errno.ENOSYS,
                    }:
                        raise
                    self._replace_reserved_destination(temporary, destination)
            self._fsync_directory(destination.parent)
        finally:
            temporary.unlink(missing_ok=True)
        return expected_hash

    @staticmethod
    def _replace_reserved_destination(temporary: Path, destination: Path) -> None:
        try:
            descriptor = os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        except FileExistsError as error:
            raise InvalidPathError("A workspace file already exists at that path") from error
        try:
            reservation = os.fstat(descriptor)

            def unchanged_reservation() -> bool:
                current = destination.stat(follow_symlinks=False)
                return (
                    os.path.samestat(reservation, current)
                    and current.st_size == 0
                    and current.st_mtime_ns == reservation.st_mtime_ns
                    and current.st_ctime_ns == reservation.st_ctime_ns
                )

            try:
                if not unchanged_reservation():
                    raise InvalidPathError("Workspace file reservation was replaced")
                os.replace(temporary, destination)
            except Exception:
                try:
                    if unchanged_reservation():
                        destination.unlink()
                except FileNotFoundError:
                    pass
                raise
        finally:
            os.close(descriptor)

    def delete_document(self, path: str) -> None:
        document = self._document_path(path)
        if document.exists():
            document.unlink()
            self._fsync_directory(document.parent)

    def discard_moved_document(self, source_path: str, destination_path: str) -> None:
        source = self._document_path(source_path)
        destination = self._document_path(destination_path)
        if source_path.casefold() == destination_path.casefold():
            try:
                same_file = source.samefile(destination)
            except FileNotFoundError:
                same_file = False
            if same_file:
                if not source.parent.samefile(destination.parent):
                    source.unlink()
                elif source.name != destination.name:
                    names = {entry.name for entry in source.parent.iterdir()}
                    if source.name in names and destination.name in names:
                        source.unlink()
                self._fsync_directory(destination.parent)
                return
        self.delete_document(source_path)

    def move_document(self, source_path: str, destination_path: str) -> None:
        source = self._document_path(source_path)
        destination = self._document_path(destination_path)
        if not source.is_file():
            raise NotFoundError(f"Document file not found on disk: {source_path}")
        if source == destination:
            return
        if destination.exists():
            raise InvalidPathError("Destination document path already exists on disk")
        destination.parent.mkdir(parents=True, exist_ok=True)
        try:
            os.link(source, destination)
        except FileExistsError as error:
            raise InvalidPathError("Destination document path already exists on disk") from error
        self._discard_original(source, replacement=destination)
        self._fsync_directory(destination.parent)
        if source.parent != destination.parent and source.parent.exists():
            self._fsync_directory(source.parent)

    def _discard_original(self, original: Path, *, replacement: Path) -> None:
        """Finish a copy-then-remove step, leaving exactly one copy on either outcome.

        If the original cannot be removed, the operation did not happen: the new
        copy is withdrawn so a failed step never leaves live and trash bytes together.
        """
        try:
            original.unlink(missing_ok=True)
        except OSError:
            replacement.unlink(missing_ok=True)
            self._fsync_directory(replacement.parent)
            raise

    @property
    def _trash_root(self) -> Path:
        trash_dir = self.root.resolve() / ".sangam-trash"
        trash_dir.mkdir(parents=True, exist_ok=True)
        return trash_dir

    def _trash_path(self, document_id: str) -> Path:
        if "\x00" in document_id:
            raise InvalidPathError("Document ID cannot contain null bytes")
        if any(ord(char) < 32 or ord(char) == 127 for char in document_id):
            raise InvalidPathError("Document ID cannot contain control characters")
        if "/" in document_id or "\\" in document_id or ".." in document_id:
            raise InvalidPathError("Document ID cannot contain path traversal separators")
        trash_root = self._trash_root
        candidate = (trash_root / f"{document_id}.pdf").resolve(strict=False)
        if not candidate.is_relative_to(trash_root):
            raise InvalidPathError("Trash path escapes the configured trash root")
        return candidate

    def trash_document(
        self, document_id: str, path: str, content_hash: str, size_bytes: int
    ) -> None:
        source = self._document_path(path)
        if not source.is_file():
            raise NotFoundError(f"Workspace file not found to trash: {path}")
        actual_size = source.stat().st_size
        if actual_size != size_bytes:
            raise ConflictError(
                "Document size does not match expected size for trash retention",
                details={"expected_size": size_bytes, "actual_size": actual_size},
            )
        actual_hash = hashlib.sha256(source.read_bytes()).hexdigest()
        if actual_hash != content_hash:
            raise ConflictError(
                "Document hash does not match expected hash for trash retention",
                details={"expected_hash": content_hash, "actual_hash": actual_hash},
            )
        target = self._trash_path(document_id)
        descriptor, temporary_name = tempfile.mkstemp(
            prefix=f".{document_id}.sangam-trash-", dir=self._trash_root
        )
        temporary = Path(temporary_name)
        try:
            try:
                output = os.fdopen(descriptor, "wb")
            except Exception:
                os.close(descriptor)
                raise
            with output:
                output.write(source.read_bytes())
                output.flush()
                os.fsync(output.fileno())
            retained_hash = hashlib.sha256(temporary.read_bytes()).hexdigest()
            if retained_hash != content_hash:
                raise OSError("Retained trash file hash does not match expected content hash")
            os.replace(temporary, target)
            self._fsync_directory(self._trash_root)
        finally:
            temporary.unlink(missing_ok=True)
        self._discard_original(source, replacement=target)
        self._fsync_directory(source.parent)

    def restore_trash_document(
        self, document_id: str, path: str, content_hash: str, size_bytes: int
    ) -> None:
        destination = self._document_path(path)
        if destination.exists():
            raise ConflictError(f"Destination path is already occupied: {path}")
        retained = self._trash_path(document_id)
        if not retained.is_file():
            raise NotFoundError(f"Retained trash copy not found for document: {document_id}")
        actual_size = retained.stat().st_size
        if actual_size != size_bytes:
            raise ConflictError(
                "Retained trash document size does not match expected size",
                details={"expected_size": size_bytes, "actual_size": actual_size},
            )
        actual_hash = hashlib.sha256(retained.read_bytes()).hexdigest()
        if actual_hash != content_hash:
            raise ConflictError(
                "Retained trash document hash does not match expected hash",
                details={"expected_hash": content_hash, "actual_hash": actual_hash},
            )
        destination.parent.mkdir(parents=True, exist_ok=True)
        descriptor, temporary_name = tempfile.mkstemp(
            prefix=f".{destination.name}.sangam-", dir=destination.parent
        )
        temporary = Path(temporary_name)
        try:
            try:
                output = os.fdopen(descriptor, "wb")
            except Exception:
                os.close(descriptor)
                raise
            with output:
                output.write(retained.read_bytes())
                output.flush()
                os.fsync(output.fileno())
            restored_hash = hashlib.sha256(temporary.read_bytes()).hexdigest()
            if restored_hash != content_hash:
                raise OSError("Restored document hash does not match expected content hash")
            try:
                os.link(temporary, destination)
            except FileExistsError as error:
                raise ConflictError(f"Destination path is already occupied: {path}") from error
            self._fsync_directory(destination.parent)
        finally:
            temporary.unlink(missing_ok=True)
        self._discard_original(retained, replacement=destination)
        self._fsync_directory(self._trash_root)

    def has_trashed_document(self, document_id: str) -> bool:
        return self._trash_path(document_id).is_file()

    def scan_documents(self) -> dict[str, str]:
        files: dict[str, Path] = {}
        root = self.root.resolve()
        for file_path in root.rglob("*"):
            if file_path.is_symlink() or not file_path.is_file():
                continue
            if file_path.suffix.lower() not in DOCUMENT_SUFFIXES:
                continue
            try:
                resolved = file_path.resolve(strict=False)
            except OSError:
                continue
            if not resolved.is_relative_to(root):
                continue
            relative_parts = file_path.relative_to(root).parts
            if any(part.startswith(".") or ".sangam-" in part for part in relative_parts):
                continue
            relative = file_path.relative_to(root).as_posix()
            files[relative] = file_path
        with ThreadPoolExecutor() as executor:
            hashes = zip(files, executor.map(_hash_present_file, files.values()), strict=True)
            return {path: digest for path, digest in hashes if digest is not None}

    def scan_markdown(self) -> dict[str, str]:
        """Compatibility alias for older clients; Phase 4 scans every text document."""
        return self.scan_documents()

    def is_document_file(self, path: str) -> bool:
        return self._document_path(path).is_file()

    def read_document(self, path: str) -> str:
        """Read text exactly as stored, so its hash matches the file's own bytes."""
        return self._document_path(path).read_bytes().decode("utf-8")

    def read_binary(self, path: str) -> bytes:
        return self._document_path(path).read_bytes()

    def binary_size(self, path: str) -> int:
        return self._document_path(path).stat().st_size

    def binary_hash(self, path: str) -> str:
        """Hash a file, reusing the last result while its inode and times are unchanged."""
        document = self._document_path(path)
        status = document.stat()
        newest_change_ns = max(status.st_mtime_ns, status.st_ctime_ns)
        if time.time_ns() - newest_change_ns < _HASH_REUSE_MIN_AGE_NS:
            return _hash_file(document)
        identity = (
            status.st_dev,
            status.st_ino,
            status.st_size,
            status.st_mtime_ns,
            status.st_ctime_ns,
        )
        return _hash_unchanged_file(document, identity)

    def iter_binary(
        self, path: str, *, start: int = 0, end: int | None = None, chunk_size: int = 1024 * 1024
    ) -> Iterator[bytes]:
        document = self._document_path(path)
        remaining = None if end is None else end - start + 1
        with document.open("rb") as handle:
            handle.seek(start)
            while remaining is None or remaining > 0:
                size = chunk_size if remaining is None else min(chunk_size, remaining)
                chunk = handle.read(size)
                if not chunk:
                    break
                yield chunk
                if remaining is not None:
                    remaining -= len(chunk)

    def title_from_path(self, path: str) -> str:
        document = self._document_path(path)
        return document.stem.replace("-", " ").strip().title() or document.name

    def create_folder(self, path: str) -> None:
        try:
            self._folder_path(path).mkdir(parents=True, exist_ok=True)
        except (FileExistsError, NotADirectoryError) as error:
            raise InvalidPathError("A workspace file already exists at that folder path") from error

    def folder_path_exists(self, path: str) -> bool:
        return self._folder_path(path).exists()

    def folder_path_is_file(self, path: str) -> bool:
        return self._folder_path(path).is_file()

    def rename_folder(self, source_path: str, destination_path: str) -> None:
        source = self._folder_path(source_path)
        destination = self._folder_path(destination_path)
        if not source.is_dir():
            raise NotFoundError(f"Folder not found on disk: {source_path}")
        if destination.exists():
            raise InvalidPathError("Destination folder path already exists")
        destination.parent.mkdir(parents=True, exist_ok=True)
        source.rename(destination)
        self._fsync_directory(destination.parent)
        if source.parent != destination.parent:
            self._fsync_directory(source.parent)

    def read_asset(self, path: str, *, max_bytes: int) -> tuple[bytes, str]:
        """Read a referenced file of any type; callers decide which types they expose."""
        normalized = _canonicalize_relative_path(path, kind="Asset")
        self._require_inside_workspace(normalized, noun="Asset path")
        candidate = self.root.resolve() / normalized
        if not candidate.is_file():
            raise InvalidPathError("Publication asset was not found")
        size = candidate.stat().st_size
        if size > max_bytes:
            raise InvalidPathError("Publication asset exceeds the configured size limit")
        media_type = mimetypes.guess_type(candidate.name)[0] or "application/octet-stream"
        return candidate.read_bytes(), media_type

    @staticmethod
    def _fsync_directory(directory: Path) -> None:
        try:
            descriptor = os.open(directory, os.O_RDONLY)
            try:
                os.fsync(descriptor)
            finally:
                os.close(descriptor)
        except OSError:
            pass
