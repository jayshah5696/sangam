"""Render one PDF page to PNG in a disposable child process.

PDFium is not thread-safe and parses untrusted input, so the server process never loads it.
Each render owns a `pdf_page_renderer` child that a deadline can kill.
"""

from __future__ import annotations

import struct
import subprocess
import sys
from dataclasses import dataclass

from sangam.errors import NotFoundError, ValidationError

EXIT_NOT_FOUND = 3
EXIT_UNRENDERABLE = 4


@dataclass(frozen=True)
class PageImage:
    """One rendered page as PNG bytes and its pixel size."""

    png: bytes
    width: int
    height: int


def render_pdf_page(
    content: bytes, page_number: int, *, max_bytes: int, timeout_seconds: float
) -> PageImage:
    """Render a one-based page, at most `max_bytes` long, or raise a tool-safe error."""
    try:
        child = subprocess.run(
            [sys.executable, "-m", "sangam.pdf_page_renderer", str(page_number), str(max_bytes)],
            input=content,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=timeout_seconds,
            check=False,
        )
    except subprocess.TimeoutExpired as error:
        raise ValidationError("PDF page rendering deadline expired") from error
    if child.returncode == EXIT_NOT_FOUND:
        raise NotFoundError(f"PDF page not found: {page_number}")
    if child.returncode == EXIT_UNRENDERABLE:
        raise ValidationError(child.stdout.decode("utf-8"))
    if child.returncode:
        raise ValidationError("The PDF page could not be rendered")
    width, height = struct.unpack(">II", child.stdout[16:24])
    return PageImage(child.stdout, width, height)
