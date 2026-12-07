from __future__ import annotations

import math
from typing import NoReturn

from sangam.errors import ValidationError


def reject_json_constant(value: str) -> NoReturn:
    raise ValidationError("JSON contains a non-standard numeric constant")


def parse_finite_json_float(value: str) -> float:
    number = float(value)
    if not math.isfinite(number):
        raise ValidationError("JSON contains a non-finite number")
    return number
