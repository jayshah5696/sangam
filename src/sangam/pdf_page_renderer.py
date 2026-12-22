"""Child process of `pdf_page_image`: PDF bytes on stdin, one page as PNG on stdout.

PNG keeps thin figure lines and small text sharp, and the standard library can encode it.
"""

from __future__ import annotations

import struct
import sys
import zlib
from contextlib import closing

import pypdfium2
import pypdfium2.raw

from sangam.pdf_page_image import EXIT_NOT_FOUND, EXIT_UNRENDERABLE

_LONGEST_SIDES = (1600, 1200, 900, 640)
_MAX_PAGE_POINTS = 14_400


class _UnrenderableError(Exception):
    """A page the child can explain to the caller."""


def _png_chunk(kind: bytes, body: bytes) -> bytes:
    return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))


def _encode_png(bitmap: pypdfium2.PdfBitmap) -> bytes:
    """Encode an 8-bit RGB bitmap without row filters."""
    pixels = bytes(bitmap.buffer)
    row = bitmap.width * 3
    scanlines = b"".join(
        b"\x00" + pixels[start : start + row]
        for start in range(0, bitmap.stride * bitmap.height, bitmap.stride)
    )
    header = struct.pack(">IIBBBBB", bitmap.width, bitmap.height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", header)
        + _png_chunk(b"IDAT", zlib.compress(scanlines))
        + _png_chunk(b"IEND", b"")
    )


def _render(content: bytes, page_number: int, max_bytes: int) -> bytes | None:
    """Return the PNG, or None when the document has no such page."""
    with closing(pypdfium2.PdfDocument(content)) as document:
        if page_number > len(document):
            return None
        document.init_forms()
        with closing(document[page_number - 1]) as page:
            longest = max(page.get_size())
            if not 1 <= longest <= _MAX_PAGE_POINTS:
                raise _UnrenderableError("The PDF page dimensions are outside the supported range")
            for side in _LONGEST_SIDES:
                with closing(
                    page.render(scale=(side - 0.5) / longest, rev_byteorder=True)
                ) as bitmap:
                    png = _encode_png(bitmap)
                if len(png) <= max_bytes:
                    return png
    raise _UnrenderableError("The PDF page image is too large to send")


def main() -> None:
    page_number, max_bytes = int(sys.argv[1]), int(sys.argv[2])
    try:
        png = _render(sys.stdin.buffer.read(), page_number, max_bytes)
    except pypdfium2.PdfiumError as error:
        locked = error.err_code == pypdfium2.raw.FPDF_ERR_PASSWORD
        reason = "is password protected" if locked else "is damaged and cannot be rendered"
        sys.stdout.write(f"The PDF {reason}")
        raise SystemExit(EXIT_UNRENDERABLE) from error
    except _UnrenderableError as error:
        sys.stdout.write(str(error))
        raise SystemExit(EXIT_UNRENDERABLE) from error
    if png is None:
        raise SystemExit(EXIT_NOT_FOUND)
    sys.stdout.buffer.write(png)


if __name__ == "__main__":
    main()
