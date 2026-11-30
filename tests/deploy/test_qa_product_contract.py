from __future__ import annotations

import re
import struct
from pathlib import Path


REPOSITORY_ROOT = Path(__file__).resolve().parents[2]
HANDOFF_PATH = REPOSITORY_ROOT / "docs" / "product-ui" / "penpot-handoff.md"
PRODUCT_UI_README_PATH = REPOSITORY_ROOT / "docs" / "product-ui" / "README.md"
ROOT_README_PATH = REPOSITORY_ROOT / "README.md"
REFERENCE_ROOT = REPOSITORY_ROOT / "docs" / "product-ui" / "reference" / "penpot"
QA_STYLE_PATH = REPOSITORY_ROOT / "web" / "src" / "styles" / "qa.css"

QA_REFERENCES = (
    ("Desktop / QA / Default", "desktop-qa.png", 1440, 1024),
    ("Desktop / QA / Summary running", "desktop-qa-summary.png", 1440, 1024),
    ("Desktop / QA / Delete confirm", "desktop-qa-delete.png", 1440, 1024),
    ("Tablet / QA / Default", "tablet-qa.png", 1024, 768),
    ("Tablet / QA / Sources drawer", "tablet-qa-sources.png", 1024, 768),
    ("Mobile / QA / Default", "mobile-qa.png", 390, 844),
    ("Mobile / QA / Sources sheet", "mobile-qa-sources.png", 390, 844),
    ("Mobile / QA / Failure retry", "mobile-qa-failure.png", 390, 844),
)


def _png_dimensions(path: Path) -> tuple[int, int]:
    payload = path.read_bytes()
    assert payload[:8] == b"\x89PNG\r\n\x1a\n"
    assert payload[12:16] == b"IHDR"
    return struct.unpack(">II", payload[16:24])


def test_qa_penpot_handoff_records_every_responsive_state() -> None:
    handoff = HANDOFF_PATH.read_text(encoding="utf-8")

    assert "## Intelligent QA vertical slice" in handoff
    assert "zero broken component-root links" in handoff
    assert "zero text-bounds overflow" in handoff
    assert "zero actual-bounds overflow" in handoff
    assert "zero mobile targets below 44 × 44" in handoff

    for board_name, filename, _, _ in QA_REFERENCES:
        assert f"`{board_name}`" in handoff
        assert f"reference/penpot/{filename}" in handoff


def test_qa_penpot_exports_are_exact_nonempty_pngs() -> None:
    for _, filename, width, height in QA_REFERENCES:
        path = REFERENCE_ROOT / filename
        assert path.stat().st_size > 1_024
        assert _png_dimensions(path) == (width, height)


def test_qa_supporting_copy_has_readable_contrast_in_both_themes() -> None:
    stylesheet = QA_STYLE_PATH.read_text(encoding="utf-8")
    themes = (QA_STYLE_PATH.parent / "tokens.css").read_text(encoding="utf-8")
    palettes = [
        dict(re.findall(r"--([\w-]+):\s*(#[0-9a-fA-F]{6});", body))
        for body in re.findall(r"\{([^{}]+)\}", themes)
        if "--color-surface:" in body
    ]
    assert len(palettes) == 2

    def luminance(color: str) -> float:
        rgb = [int(color[i:i + 2], 16) / 255 for i in (1, 3, 5)]
        linear = [v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in rgb]
        return sum(v * weight for v, weight in zip(linear, (0.2126, 0.7152, 0.0722)))

    for selector in (".qa-header p", ".qa-muted", ".qa-conversation small", ".qa-sources small"):
        declarations = re.findall(re.escape(selector) + r"\s*\{([^{}]*)\}", stylesheet)
        matches = re.findall(r"\bcolor:\s*var\(--([\w-]+)\)", " ".join(declarations))
        assert matches, selector
        for palette in palettes:
            for surface in ("color-surface", "color-surface-subtle"):
                light, dark = sorted((luminance(palette[matches[-1]]), luminance(palette[surface])), reverse=True)
                assert (light + 0.05) / (dark + 0.05) >= 4.5, (selector, surface)


def test_qa_release_and_evolution_operations_are_documented() -> None:
    product_readme = PRODUCT_UI_README_PATH.read_text(encoding="utf-8")
    root_readme = ROOT_README_PATH.read_text(encoding="utf-8")
    handoff = HANDOFF_PATH.read_text(encoding="utf-8")

    assert "| `/qa` | 真实智能问答" in product_readme
    for required in (
        "QA_ROUTE_ENABLED=false",
        "1500 ms",
        "SSE/WebSocket",
        "分布式用户锁",
        "deploy/backup.sh",
    ):
        assert required in product_readme
    assert "`/documents` 与 `/qa` 是已产品化路由" in root_readme
    assert "### React runtime acceptance" in handoff
    assert "qa-failure-mobile.png" in handoff
