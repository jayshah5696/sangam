"""Verify canonical Markdown links, Mermaid fences, repo paths, and just recipes."""

from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[1]
LINK = re.compile(r"!?\[[^\]]*]\(([^)\s]+)(?:\s+['\"].*?['\"])?\)")
EXTERNAL_PREFIXES = ("http://", "https://", "mailto:", "sangam://")
DEVELOPER_HOME_PATH = re.compile(r"(?:/Users/[A-Za-z0-9._-]+/|/home/[A-Za-z0-9._-]+/)")
REPO_PATH = re.compile(
    r"`((?:src/sangam|frontend/(?:src|e2e|scripts|tools|public|patches)"
    r"|scripts|tests|docs/(?:adr|api|operations|assets)"
    r"|\.agents/skills|\.github/workflows)/[A-Za-z0-9_./\-]+)`"
)
DOC_PATH = re.compile(r"`(docs/[A-Za-z0-9_./\-]+\.md)`")
JUST_COMMAND = re.compile(r"`just\s+([a-z][a-z0-9_-]+)(?:\s[^`]*)?`")
JUST_RECIPE = re.compile(r"^([a-zA-Z0-9][a-zA-Z0-9_-]*)(?:\s+[^:]*)?:(?!=)")
FORBIDDEN_HYGIENE_PREFIXES = (
    "docs/pr-evidence/",
    ".audit/",
    ".agents/diagrams/",
    ".jules/",
    ".Jules/",
)
FORBIDDEN_HYGIENE_FILES = {"AUDIT.md"}
CANONICAL_DOC_ASSET_RE = re.compile(
    r"^docs/assets/(?:crisp-[a-z0-9-]+\.png|chat-capability-lifecycle\.(?:html|png)"
    r"|assignment-and-chat-architecture\.png)$"
)
AD_HOC_DOC_ASSET_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp", ".html"}
ADR_FILE_RE = re.compile(r"^\d{4}-[a-z0-9-]+\.md$")


def load_just_recipes(root: Path = ROOT) -> set[str]:
    """Return every recipe name defined in the root justfile."""
    justfile = root / "justfile"
    if not justfile.exists():
        return set()
    recipes: set[str] = set()
    for line in justfile.read_text(encoding="utf-8").splitlines():
        match = JUST_RECIPE.match(line)
        if match:
            recipes.add(match.group(1))
    return recipes


def canonical_markdown_files(root: Path = ROOT) -> list[Path]:
    """Return all tracked canonical Markdown files checked for stale references."""
    top_level = [
        root / name
        for name in ("README.md", "AGENTS.md", "DESIGN.md", "PRODUCT.md", "SECURITY.md")
        if (root / name).exists()
    ]
    docs_files = sorted((root / "docs").rglob("*.md")) if (root / "docs").exists() else []
    skill_files = (
        sorted((root / ".agents" / "skills").rglob("*.md"))
        if (root / ".agents" / "skills").exists()
        else []
    )
    return [*top_level, *docs_files, *skill_files]


def verify_file(
    path: Path,
    *,
    root: Path = ROOT,
    recipes: set[str] | None = None,
) -> list[str]:
    """Return every broken link, stale reference, home path, or invalid Mermaid fence in a file."""
    errors: list[str] = []
    content = path.read_text(encoding="utf-8")
    relative = path.relative_to(root)
    rel_posix = relative.as_posix()
    known_recipes = load_just_recipes(root) if recipes is None else recipes

    for match in LINK.finditer(content):
        target = unquote(match.group(1))
        if target.startswith(EXTERNAL_PREFIXES) or target.startswith("#"):
            continue
        local_path = target.split("#", 1)[0].split("?", 1)[0]
        if not local_path:
            continue
        resolved = (path.parent / local_path).resolve(strict=False)
        if not resolved.is_relative_to(root.resolve()) or not resolved.exists():
            line = content.count("\n", 0, match.start()) + 1
            errors.append(f"{relative}:{line}: broken local link: {target}")

    in_mermaid = False
    mermaid_start = 0
    mermaid_lines: list[str] = []
    for line_number, line in enumerate(content.splitlines(), start=1):
        if not in_mermaid and line.strip() == "```mermaid":
            in_mermaid = True
            mermaid_start = line_number
            mermaid_lines = []
        elif in_mermaid and line.strip() == "```":
            if not any(item.strip() for item in mermaid_lines):
                errors.append(f"{relative}:{mermaid_start}: empty Mermaid diagram")
            in_mermaid = False
        elif in_mermaid:
            mermaid_lines.append(line)

        if DEVELOPER_HOME_PATH.search(line):
            errors.append(
                f"{relative}:{line_number}: hardcoded developer home path; "
                "use a portable placeholder"
            )

        for match in REPO_PATH.finditer(line):
            candidate = match.group(1).rstrip(".,:)")
            if any(char in candidate for char in ("*", "<", ">", "{", "}")) or candidate.endswith(
                "/"
            ):
                continue
            if not (root / candidate).exists():
                errors.append(
                    f"{relative}:{line_number}: missing repository path reference: `{candidate}`"
                )

        if not rel_posix.startswith(".agents/skills/verify-sangam/features/"):
            for match in DOC_PATH.finditer(line):
                candidate = match.group(1)
                if "*" not in candidate and not (root / candidate).exists():
                    errors.append(
                        f"{relative}:{line_number}: missing documentation path "
                        f"reference: `{candidate}`"
                    )

        if known_recipes:
            for match in JUST_COMMAND.finditer(line):
                recipe = match.group(1)
                if recipe not in known_recipes:
                    errors.append(
                        f"{relative}:{line_number}: unknown just recipe reference: `just {recipe}`"
                    )

    if in_mermaid:
        errors.append(f"{relative}:{mermaid_start}: unclosed Mermaid fence")
    return errors


def check_adr_index(root: Path = ROOT) -> list[str]:
    """Ensure every numbered ADR file is listed in docs/adr/README.md when the index exists."""
    adr_dir = root / "docs" / "adr"
    index = adr_dir / "README.md"
    if not index.exists():
        return []
    index_text = index.read_text(encoding="utf-8")
    errors: list[str] = []
    for path in sorted(adr_dir.glob("*.md")):
        if path.name == "README.md" or not ADR_FILE_RE.match(path.name):
            continue
        if path.name not in index_text:
            errors.append(f"docs/adr/README.md:1: missing index link for {path.name}")
    return errors


def check_repo_hygiene(root: Path = ROOT, tracked_paths: list[str] | None = None) -> list[str]:
    """Reject ad-hoc PR screenshots, audit scratch files, and case-colliding paths."""
    paths = tracked_paths
    if paths is None:
        result = subprocess.run(
            ["git", "ls-files"],
            cwd=root,
            capture_output=True,
            text=True,
            check=False,
        )
        if result.returncode == 0:
            paths = [line for line in result.stdout.splitlines() if line]
        else:
            paths = [
                path.relative_to(root).as_posix()
                for path in sorted(root.rglob("*"))
                if path.is_file() and ".git" not in path.parts
            ]

    errors: list[str] = []
    seen_lower: dict[str, str] = {}
    for rel in paths:
        lower = rel.lower()
        prior = seen_lower.get(lower)
        if prior is not None and prior != rel:
            errors.append(f"{rel}: case-insensitive path collision with {prior}")
        else:
            seen_lower[lower] = rel

        if rel in FORBIDDEN_HYGIENE_FILES or rel.startswith(FORBIDDEN_HYGIENE_PREFIXES):
            errors.append(
                f"{rel}: forbidden ad-hoc audit, PR evidence, or placeholder artifact in repository"
            )
            continue

        suffix = Path(rel).suffix.lower()
        if (
            rel.startswith("docs/")
            and suffix in AD_HOC_DOC_ASSET_SUFFIXES
            and not CANONICAL_DOC_ASSET_RE.match(rel)
        ):
            errors.append(
                f"{rel}: non-canonical image or HTML artifact under docs/; "
                "write test captures to Playwright outputPath"
            )
    return errors


def main() -> int:
    """Validate all canonical Markdown documentation files and repository hygiene."""
    files = canonical_markdown_files(ROOT)
    recipes = load_just_recipes(ROOT)
    errors: list[str] = []
    for path in files:
        errors.extend(verify_file(path, root=ROOT, recipes=recipes))
    errors.extend(check_adr_index(ROOT))
    errors.extend(check_repo_hygiene(ROOT))
    if errors:
        print("\n".join(errors), file=sys.stderr)
        return 1
    print(
        f"Verified {len(files)} Markdown files: local links, repo references, "
        "just recipes, Mermaid fences, ADR index, and repository hygiene are valid."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
