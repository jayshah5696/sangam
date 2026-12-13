from __future__ import annotations

import re

from markdownify import markdownify


def html_to_markdown(html: str) -> str:
    """Convert HTML to Markdown after dropping script, style, and noscript blocks."""
    cleaned = re.sub(
        r"<(script|style|noscript)\b[^>]*>.*?</\1\s*>",
        "",
        html,
        flags=re.IGNORECASE | re.DOTALL,
    )
    return markdownify(cleaned, heading_style="ATX", bullets="-")
