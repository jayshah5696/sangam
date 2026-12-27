from __future__ import annotations

import errno
import hashlib
import os
import stat
import threading
from pathlib import Path

import pytest

from sangam import workspace as workspace_module
from sangam.errors import ConflictError, InvalidPathError, ValidationError
from sangam.security import normalize_scope_prefix
from sangam.workspace import DiskWorkspaceFilesystem


def test_atomic_write_scan_and_delete(tmp_path: Path) -> None:
    workspace = DiskWorkspaceFilesystem(tmp_path / "workspace")

    first_hash = workspace.write_atomic("projects/note.md", "first")
    second_hash = workspace.write_atomic("projects/note.md", "second")

    assert first_hash == hashlib.sha256(b"first").hexdigest()
    assert second_hash == hashlib.sha256(b"second").hexdigest()
    assert workspace.read_document("projects/note.md") == "second"
    assert workspace.scan_markdown() == {"projects/note.md": second_hash}

    workspace.delete_document("projects/note.md")
    assert not workspace.is_document_file("projects/note.md")


@pytest.mark.parametrize(
    "bad_path",
    [
        "doc\x00.md",
        "doc\n.md",
        "doc\r.md",
        "doc\x1f.md",
        "doc\x7f.md",
        ".sangam-trash/stolen.md",
        ".git/HEAD.md",
        "folder/.sangam-trash/stolen.md",
    ],
)
def test_workspace_filesystem_rejects_dangerous_paths(tmp_path: Path, bad_path: str) -> None:
    workspace = DiskWorkspaceFilesystem(tmp_path / "workspace")
    with pytest.raises(InvalidPathError):
        workspace.normalize_document_path(bad_path)


@pytest.mark.parametrize(
    "bad_doc_id",
    [
        "../stolen",
        "sub/../../stolen",
        "doc\x00_id",
        "doc\n_id",
        "doc\r_id",
        "doc\x1f_id",
        "doc\x7f_id",
        "sub/folder",
        "sub\\folder",
        "..",
    ],
)
def test_trash_path_rejects_dangerous_document_ids(tmp_path: Path, bad_doc_id: str) -> None:
    workspace = DiskWorkspaceFilesystem(tmp_path / "workspace")
    content = "test content"
    content_hash = hashlib.sha256(content.encode("utf-8")).hexdigest()
    size_bytes = len(content.encode("utf-8"))
    workspace.write_atomic("test.md", content)

    with pytest.raises(InvalidPathError):
        workspace.has_trashed_document(bad_doc_id)

    with pytest.raises(InvalidPathError):
        workspace.trash_document(bad_doc_id, "test.md", content_hash, size_bytes)

    with pytest.raises(InvalidPathError):
        workspace.restore_trash_document(bad_doc_id, "restored.md", content_hash, size_bytes)


@pytest.mark.parametrize(
    "bad_scope",
    [
        "folder\x00",
        "folder\n",
        "folder\r",
        "folder\x1f",
        "folder\x7f",
        ".sangam-trash",
        ".git",
        "folder/.sangam-trash",
    ],
)
def test_normalize_scope_prefix_rejects_dangerous_scopes(bad_scope: str) -> None:
    with pytest.raises(ValidationError):
        normalize_scope_prefix(bad_scope)


def test_scan_ignores_sangam_temporary_files(tmp_path: Path) -> None:
    workspace = DiskWorkspaceFilesystem(tmp_path / "workspace")
    workspace.write_atomic("kept.md", "kept")
    temporary = workspace.root / ".ignored.md.sangam-interrupted.md"
    temporary.write_text("partial", encoding="utf-8")

    assert workspace.scan_markdown() == {
        "kept.md": hashlib.sha256(b"kept").hexdigest(),
    }


def test_scan_documents_skips_symlinks_and_traversal_targets(tmp_path: Path) -> None:
    workspace_dir = tmp_path / "workspace"
    workspace = DiskWorkspaceFilesystem(workspace_dir)
    workspace.write_atomic("valid.md", "valid content")

    outside_dir = tmp_path / "outside"
    outside_dir.mkdir()
    outside_doc = outside_dir / "secret.md"
    outside_doc.write_text("secret content", encoding="utf-8")

    (workspace_dir / "linked_secret.md").symlink_to(outside_doc)

    (workspace_dir / "linked_dir").symlink_to(outside_dir, target_is_directory=True)

    (workspace_dir / "linked_valid.md").symlink_to(workspace_dir / "valid.md")

    scanned = workspace.scan_documents()
    assert scanned == {
        "valid.md": hashlib.sha256(b"valid content").hexdigest(),
    }


def test_write_atomic_bytes_cleanup_on_hash_mismatch_failure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    workspace = DiskWorkspaceFilesystem(tmp_path / "workspace")
    destination_path = workspace.root / "corrupted.md"

    monkeypatch.setattr(
        hashlib, "file_digest", lambda _file, _algorithm: hashlib.sha256(b"corrupted content")
    )

    with pytest.raises(OSError, match="Materialized file hash does not match"):
        workspace.write_atomic("corrupted.md", "expected content")

    assert not destination_path.exists()

    temp_files = [f for f in workspace.root.glob("*") if ".sangam-" in f.name]
    assert temp_files == []


@pytest.mark.parametrize("error_number", [errno.EPERM, errno.ENOTSUP, errno.ENOSYS])
def test_no_overwrite_write_without_hard_links(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, error_number: int
) -> None:
    workspace = DiskWorkspaceFilesystem(tmp_path / "workspace")

    def unsupported(*_args, **_kwargs) -> None:
        raise OSError(error_number, "hard links unsupported")

    monkeypatch.setattr(workspace_module.os, "link", unsupported)
    assert workspace.write_atomic_bytes("new.md", b"new") == hashlib.sha256(b"new").hexdigest()
    assert (workspace.root / "new.md").read_bytes() == b"new"
    assert sorted(path.name for path in workspace.root.iterdir()) == ["new.md"]


def test_no_hard_link_fallback_refuses_file_appearing_before_reservation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    workspace = DiskWorkspaceFilesystem(tmp_path / "workspace")
    target = workspace.root / "occupied.md"

    def arrive(*_args, **_kwargs) -> None:
        target.write_bytes(b"foreign")
        raise OSError(errno.EPERM, "hard links unsupported")

    monkeypatch.setattr(workspace_module.os, "link", arrive)
    with pytest.raises(InvalidPathError):
        workspace.write_atomic_bytes("occupied.md", b"new")
    assert target.read_bytes() == b"foreign"
    assert sorted(path.name for path in workspace.root.iterdir()) == ["occupied.md"]


def test_no_hard_link_fallback_removes_reservation_when_replace_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    workspace = DiskWorkspaceFilesystem(tmp_path / "workspace")

    def unsupported(*_args, **_kwargs) -> None:
        raise OSError(errno.ENOTSUP, "hard links unsupported")

    def fail_replace(*_args, **_kwargs) -> None:
        raise OSError(errno.EIO, "injected replace failure")

    monkeypatch.setattr(workspace_module.os, "link", unsupported)
    monkeypatch.setattr(workspace_module.os, "replace", fail_replace)
    with pytest.raises(OSError, match="injected replace failure"):
        workspace.write_atomic_bytes("new.md", b"new")
    assert list(workspace.root.iterdir()) == []


def test_fallback_failure_does_not_remove_replaced_reservation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    workspace = DiskWorkspaceFilesystem(tmp_path / "workspace")
    target = workspace.root / "new.md"

    def unsupported(*_args, **_kwargs) -> None:
        raise OSError(errno.EPERM, "hard links unsupported")

    def replace_reservation(*_args, **_kwargs) -> None:
        target.unlink()
        target.write_bytes(b"foreign")
        raise OSError(errno.EIO, "injected failure")

    monkeypatch.setattr(workspace_module.os, "link", unsupported)
    monkeypatch.setattr(workspace_module.os, "replace", replace_reservation)
    with pytest.raises(OSError, match="injected failure"):
        workspace.write_atomic_bytes("new.md", b"new")
    assert target.read_bytes() == b"foreign"
    assert sorted(path.name for path in workspace.root.iterdir()) == ["new.md"]


def test_fallback_failure_does_not_remove_modified_reservation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    workspace = DiskWorkspaceFilesystem(tmp_path / "workspace")
    target = workspace.root / "new.md"

    def unsupported(*_args, **_kwargs) -> None:
        raise OSError(errno.EPERM, "hard links unsupported")

    def modify_reservation(*_args, **_kwargs) -> None:
        target.write_bytes(b"foreign")
        raise OSError(errno.EIO, "injected failure")

    monkeypatch.setattr(workspace_module.os, "link", unsupported)
    monkeypatch.setattr(workspace_module.os, "replace", modify_reservation)
    with pytest.raises(OSError, match="injected failure"):
        workspace.write_atomic_bytes("new.md", b"new")
    assert target.read_bytes() == b"foreign"
    assert sorted(path.name for path in workspace.root.iterdir()) == ["new.md"]


def test_no_overwrite_write_does_not_fallback_on_unrelated_link_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    workspace = DiskWorkspaceFilesystem(tmp_path / "workspace")

    def failure(*_args, **_kwargs) -> None:
        raise OSError(errno.EIO, "injected link failure")

    monkeypatch.setattr(workspace_module.os, "link", failure)
    with pytest.raises(OSError, match="injected link failure"):
        workspace.write_atomic_bytes("new.md", b"new")
    assert list(workspace.root.iterdir()) == []


def test_concurrent_write_atomic_does_not_unlink_destination(tmp_path: Path) -> None:
    workspace = DiskWorkspaceFilesystem(tmp_path / "workspace")
    doc_path = "race_write.md"

    errors: list[Exception] = []

    def writer(content: str):
        try:
            for _ in range(30):
                workspace.write_atomic(doc_path, content)
        except Exception as exc:  # noqa: BLE001
            errors.append(exc)

    t1 = threading.Thread(target=writer, args=("content A " * 100,))
    t2 = threading.Thread(target=writer, args=("content B " * 100,))

    t1.start()
    t2.start()
    t1.join()
    t2.join()

    assert not errors, f"Concurrent writes failed with errors: {errors}"
    assert workspace.is_document_file(doc_path)
    final_content = workspace.read_document(doc_path)
    assert final_content in ("content A " * 100, "content B " * 100)

    temp_files = [f for f in workspace.root.rglob("*") if f.is_file() and ".sangam-" in f.name]
    assert temp_files == []


def test_concurrent_move_document_prevents_overwrite_and_prunes_staging(
    tmp_path: Path,
) -> None:
    workspace = DiskWorkspaceFilesystem(tmp_path / "workspace")
    workspace.write_atomic("source1.md", "source 1 content")
    workspace.write_atomic("source2.md", "source 2 content")

    destination_path = "target.md"
    barrier = threading.Barrier(2)
    results: list[tuple[str, Exception | None]] = []
    lock = threading.Lock()

    def mover(src: str):
        barrier.wait()
        try:
            workspace.move_document(src, destination_path)
            with lock:
                results.append((src, None))
        except Exception as exc:  # noqa: BLE001
            with lock:
                results.append((src, exc))

    t1 = threading.Thread(target=mover, args=("source1.md",))
    t2 = threading.Thread(target=mover, args=("source2.md",))

    t1.start()
    t2.start()
    t1.join()
    t2.join()

    successes = [r for r in results if r[1] is None]
    failures = [r for r in results if r[1] is not None]

    assert len(successes) == 1
    assert len(failures) == 1
    assert isinstance(failures[0][1], InvalidPathError)

    winning_source = successes[0][0]
    losing_source = failures[0][0]

    expected_content = "source 1 content" if winning_source == "source1.md" else "source 2 content"
    assert workspace.read_document(destination_path) == expected_content
    assert workspace.is_document_file(losing_source)

    temp_files = [f for f in workspace.root.rglob("*") if f.is_file() and ".sangam-" in f.name]
    assert temp_files == []


def test_concurrent_restore_trash_document_prevents_overwrite_and_prunes_staging(
    tmp_path: Path,
) -> None:
    workspace = DiskWorkspaceFilesystem(tmp_path / "workspace")

    content1 = "trash 1 content"
    content2 = "trash 2 content"
    hash1 = hashlib.sha256(content1.encode("utf-8")).hexdigest()
    hash2 = hashlib.sha256(content2.encode("utf-8")).hexdigest()
    size1 = len(content1.encode("utf-8"))
    size2 = len(content2.encode("utf-8"))

    workspace.write_atomic("temp1.md", content1)
    workspace.write_atomic("temp2.md", content2)
    workspace.trash_document("doc1", "temp1.md", hash1, size1)
    workspace.trash_document("doc2", "temp2.md", hash2, size2)

    destination_path = "restored.md"
    barrier = threading.Barrier(2)
    results: list[tuple[str, Exception | None]] = []
    lock = threading.Lock()

    def restorer(doc_id: str, c_hash: str, size: int):
        barrier.wait()
        try:
            workspace.restore_trash_document(doc_id, destination_path, c_hash, size)
            with lock:
                results.append((doc_id, None))
        except Exception as exc:  # noqa: BLE001
            with lock:
                results.append((doc_id, exc))

    t1 = threading.Thread(target=restorer, args=("doc1", hash1, size1))
    t2 = threading.Thread(target=restorer, args=("doc2", hash2, size2))

    t1.start()
    t2.start()
    t1.join()
    t2.join()

    successes = [r for r in results if r[1] is None]
    failures = [r for r in results if r[1] is not None]

    assert len(successes) == 1
    assert len(failures) == 1
    assert isinstance(failures[0][1], ConflictError)

    temp_files = [f for f in workspace.root.rglob("*") if f.is_file() and ".sangam-" in f.name]
    assert temp_files == []


def test_concurrent_workspace_atomic_writes_and_reads(tmp_path: Path) -> None:
    workspace = DiskWorkspaceFilesystem(tmp_path / "workspace")
    doc_path = "concurrent.md"
    workspace.write_atomic(doc_path, "initial content")

    stop_event = threading.Event()
    read_results: list[str] = []
    read_errors: list[str] = []
    write_lock = threading.Lock()

    def reader():
        while not stop_event.is_set():
            try:
                content = workspace.read_document(doc_path)
                read_results.append(content)
            except Exception as exc:  # noqa: BLE001
                read_errors.append(str(exc))

    def writer(thread_id: int):
        for i in range(20):
            with write_lock:
                workspace.write_atomic(doc_path, f"content from thread {thread_id} iteration {i}")

    reader_threads = [threading.Thread(target=reader) for _ in range(2)]
    writer_threads = [threading.Thread(target=writer, args=(t,)) for t in range(3)]

    for r in reader_threads:
        r.start()
    for t in writer_threads:
        t.start()

    for t in writer_threads:
        t.join()

    stop_event.set()
    for r in reader_threads:
        r.join()

    assert not read_errors
    assert len(read_results) > 0
    for res in read_results:
        assert len(res) > 0
        assert "content" in res

    temp_files = [f for f in workspace.root.rglob("*") if ".sangam-" in f.name]
    assert temp_files == []


def test_directory_fsync_oserror_resilience_during_concurrent_writes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    workspace = DiskWorkspaceFilesystem(tmp_path / "workspace")
    doc_path = "unsupported_fsync/doc.md"
    workspace.write_atomic(doc_path, "initial content")

    original_fsync = os.fsync

    def unsupported_dir_fsync(fd: int) -> None:
        try:
            stat_res = os.fstat(fd)

            if stat.S_ISDIR(stat_res.st_mode):
                raise OSError(22, "Invalid argument: fsync not supported on directory descriptor")
        except OSError as err:
            if err.errno == 22:
                raise
        original_fsync(fd)

    monkeypatch.setattr(os, "fsync", unsupported_dir_fsync)

    stop_event = threading.Event()
    read_results: list[str] = []
    read_errors: list[str] = []
    write_errors: list[str] = []
    write_lock = threading.Lock()

    def reader():
        while not stop_event.is_set():
            try:
                content = workspace.read_document(doc_path)
                read_results.append(content)
            except Exception as exc:  # noqa: BLE001
                read_errors.append(str(exc))

    def writer(thread_id: int):
        for i in range(15):
            with write_lock:
                try:
                    workspace.write_atomic(
                        doc_path, f"unsupported fsync content from thread {thread_id} iteration {i}"
                    )
                except Exception as exc:  # noqa: BLE001
                    write_errors.append(str(exc))

    reader_threads = [threading.Thread(target=reader) for _ in range(2)]
    writer_threads = [threading.Thread(target=writer, args=(t,)) for t in range(3)]

    for r in reader_threads:
        r.start()
    for t in writer_threads:
        t.start()

    for t in writer_threads:
        t.join()

    stop_event.set()
    for r in reader_threads:
        r.join()

    assert not write_errors, (
        f"Atomic writes failed when directory fsync raised OSError: {write_errors}"
    )
    assert not read_errors, f"Reads failed during concurrent writes: {read_errors}"
    assert len(read_results) > 0

    for res in read_results:
        assert len(res) > 0
        assert "content" in res

    temp_files = [f for f in workspace.root.rglob("*") if ".sangam-" in f.name]
    assert temp_files == []


def test_binary_hash_reuses_settled_files_and_notices_same_size_edits(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    disk = DiskWorkspaceFilesystem(tmp_path / "workspace")
    disk.write_atomic_bytes("paper.pdf", b"original")
    hashed: list[Path] = []
    original = workspace_module._hash_file
    monkeypatch.setattr(
        workspace_module, "_hash_file", lambda path: hashed.append(path) or original(path)
    )
    expected = hashlib.sha256(b"original").hexdigest()

    assert [disk.binary_hash("paper.pdf") for _ in range(2)] == [expected] * 2
    assert len(hashed) == 2

    monkeypatch.setattr(workspace_module, "_HASH_REUSE_MIN_AGE_NS", 0)
    assert [disk.binary_hash("paper.pdf") for _ in range(3)] == [expected] * 3
    assert len(hashed) == 3

    path = tmp_path / "workspace" / "paper.pdf"
    before = path.stat()
    path.write_bytes(b"tampered")
    os.utime(path, ns=(before.st_atime_ns, before.st_mtime_ns))
    assert disk.binary_hash("paper.pdf") == hashlib.sha256(b"tampered").hexdigest()
