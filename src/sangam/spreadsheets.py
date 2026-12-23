"""Excel in and out.

A sheet is a CSV document inside Sangam, so it has revisions, diffs, and search. Formulas
arrive as their last calculated values, without formatting. On export, cell text that
`_NUMBER` matches becomes a number. "007" and "1e5" stay text, because they are often codes.
"""

from __future__ import annotations

import csv
import io
import re
import zipfile
from datetime import date, datetime

from openpyxl import Workbook, load_workbook
from openpyxl.utils.exceptions import InvalidFileException

from sangam.errors import ValidationError

XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
MAX_WORKBOOK_BYTES = 20_000_000
_MAX_UNPACKED_BYTES = 200_000_000
_MAX_CELLS = 2_000_000
_NUMBER = re.compile(r"-?(0|[1-9]\d{0,14})(\.\d{1,14})?")


def _filled_width(row: list[str]) -> int:
    return max((index + 1 for index, value in enumerate(row) if value != ""), default=0)


def workbook_tables(content: bytes) -> list[tuple[str, str]]:
    """Each non-empty sheet as its name and CSV text."""
    try:
        with zipfile.ZipFile(io.BytesIO(content)) as archive:
            if sum(item.file_size for item in archive.infolist()) > _MAX_UNPACKED_BYTES:
                raise ValidationError("The workbook is too large when unpacked")
        workbook = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
    except (zipfile.BadZipFile, InvalidFileException, KeyError, ValueError, OSError) as error:
        raise ValidationError("The file is not a readable .xlsx workbook") from error
    tables = []
    cells = 0
    try:
        for sheet in workbook.worksheets:
            rows = []
            for row in sheet.iter_rows(values_only=True):
                cells += len(row)
                if cells > _MAX_CELLS:
                    raise ValidationError(f"The workbook has more than {_MAX_CELLS} cells")
                rows.append([_cell_text(value) for value in row])
            while rows and not any(rows[-1]):
                rows.pop()
            if not rows:
                continue
            width = max(_filled_width(row) for row in rows)
            buffer = io.StringIO()
            csv.writer(buffer, lineterminator="\n").writerows(row[:width] for row in rows)
            tables.append((sheet.title, buffer.getvalue()))
    finally:
        workbook.close()
    if not tables:
        raise ValidationError("The workbook has no cells with values")
    return tables


def _cell_text(value: object) -> str:
    if value is None:
        return ""
    if isinstance(value, datetime):
        return value.date().isoformat() if value.time().isoformat() == "00:00:00" else str(value)
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value)


def tables_workbook(tables: list[tuple[str, str]]) -> bytes:
    """An .xlsx file with one sheet per CSV document. Text never becomes a formula."""
    workbook = Workbook()
    workbook.remove(workbook.worksheets[0])
    used: set[str] = set()
    for name, text in tables:
        sheet = workbook.create_sheet(_sheet_name(name, used))
        for row_number, row in enumerate(csv.reader(io.StringIO(text)), start=1):
            for column, value in enumerate(row, start=1):
                if value == "":
                    continue
                cell = sheet.cell(row=row_number, column=column)
                if _NUMBER.fullmatch(value):
                    cell.value = float(value) if "." in value else int(value)
                else:
                    cell.value = value
                    cell.data_type = "s"
        sheet.freeze_panes = "A2"
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def _sheet_name(name: str, used: set[str]) -> str:
    base = re.sub(r"[\[\]:*?/\\]", " ", name).strip(" '")[:31] or "Sheet"
    candidate = base
    number = 2
    while candidate.casefold() in used:
        suffix = f" {number}"
        candidate = base[: 31 - len(suffix)] + suffix
        number += 1
    used.add(candidate.casefold())
    return candidate
