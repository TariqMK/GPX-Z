"""Builds GPX-Z's brand images from the masters in assets/icon/.

Writes:
  assets/icon/gpx-z.png    1024 x 1024 icon (Linux, window icon, docs)
  assets/icon/gpx-z.ico    Windows icon, 16 to 256 px, PNG-encoded
  assets/icon/gpx-z.icns   macOS icon, 16 to 1024 px including Retina sizes
  assets/banner.png        README banner, 1280 x 320 px drawn at 2x
  assets/social-card.png   GitHub social preview, 1280 x 640 px (layout from make_social_card.py)
  assets/brand-board.png   Brand board from assets/brand.json (layout from make_brand_board.py)

Icon sizes up to 32 px are drawn from gpx-z-small.svg; larger ones from gpx-z.svg.
Colours are the app's dark theme in src/styles.css. Text uses each system's UI font, as the app does,
so images made on another system can differ slightly in type.

Run from the repository root with Python 3.10 or later and PySide6:
  python assets/make_assets.py
"""

from __future__ import annotations

import argparse
import struct
import sys
from pathlib import Path

from PySide6.QtCore import QBuffer, QByteArray, QIODevice, QPointF, QRectF, Qt
from PySide6.QtGui import QColor, QFont, QFontMetricsF, QGuiApplication, QImage, QPainter, QPen
from PySide6.QtSvg import QSvgRenderer

ASSETS = Path(__file__).resolve().parent
sys.path.insert(0, str(ASSETS))
import make_social_card  # noqa: E402 (the standard card layout, kept unchanged beside this script)

# ---- Brand -----------------------------------------------------------------------------------
NAME = "GPX-Z"
TAGLINE = "All your GPX tracks. One view."
SUBLINE = "Windows · macOS · Linux"
BG = "#14191c"         # --bg (dark)
BORDER = "#2b3338"     # --line (dark)
TEXT = "#e7e3da"       # --ink (dark)
SECONDARY = "#97a1a5"  # --muted (dark); the app has two text roles, so this is also the muted text
UI_FONTS = [".AppleSystemUIFont", "SF Pro Display", "Segoe UI", "Ubuntu", "Helvetica Neue", "Arial"]
MONO_FONTS = make_social_card.MONO
# -----------------------------------------------------------------------------------------------
ICON_DIR = ASSETS / "icon"
FULL_MASTER = ICON_DIR / "gpx-z.svg"
SMALL_MASTER = ICON_DIR / "gpx-z-small.svg"
SMALL_MAX = 32  # Pixel sizes up to this use the simplified master.

ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256]
# ICNS entry type -> pixel size. ic11 to ic14 are the Retina (@2x) versions of 16, 32, 128 and 256.
ICNS_ENTRIES = [
    (b"icp4", 16), (b"icp5", 32), (b"ic07", 128), (b"ic08", 256),
    (b"ic09", 512), (b"ic10", 1024), (b"ic11", 32), (b"ic12", 64), (b"ic13", 256), (b"ic14", 512),
]


def render(svg: Path, size: int) -> QImage:
    renderer = QSvgRenderer(str(svg))
    if not renderer.isValid():
        sys.exit(f"Can't read {svg}")
    image = QImage(size, size, QImage.Format_ARGB32)
    image.fill(Qt.transparent)
    painter = QPainter(image)
    painter.setRenderHint(QPainter.Antialiasing)
    painter.setRenderHint(QPainter.SmoothPixmapTransform)
    renderer.render(painter, QRectF(0, 0, size, size))
    painter.end()
    return image


def icon_png(size: int, retina_of: int | None = None) -> bytes:
    """PNG bytes of the icon at `size` px. `retina_of` is the point size a @2x image stands in for."""
    shown_at = retina_of or size
    master = SMALL_MASTER if shown_at <= SMALL_MAX else FULL_MASTER
    data = QByteArray()
    buffer = QBuffer(data)
    buffer.open(QIODevice.WriteOnly)
    render(master, size).save(buffer, "PNG")
    return bytes(data)


def write_ico(path: Path) -> None:
    images = [icon_png(s) for s in ICO_SIZES]
    header = struct.pack("<HHH", 0, 1, len(images))
    offset = len(header) + 16 * len(images)
    entries, blobs = b"", b""
    for size, png in zip(ICO_SIZES, images):
        dim = 0 if size >= 256 else size  # 0 means 256 in the ICO format.
        entries += struct.pack("<BBBBHHII", dim, dim, 0, 0, 1, 32, len(png), offset)
        blobs += png
        offset += len(png)
    path.write_bytes(header + entries + blobs)


def write_icns(path: Path) -> None:
    retina = {b"ic11": 16, b"ic12": 32, b"ic13": 128, b"ic14": 256, b"ic10": 512}
    body = b""
    for kind, size in ICNS_ENTRIES:
        png = icon_png(size, retina.get(kind))
        body += kind + struct.pack(">I", 8 + len(png)) + png
    path.write_bytes(b"icns" + struct.pack(">I", 8 + len(body)) + body)


def write_banner(path: Path) -> None:
    """Rounded dark panel; icon on the left, name and tagline to its right, centred as one group."""
    scale, w, h = 2, 1280, 320
    image = QImage(w * scale, h * scale, QImage.Format_ARGB32)
    image.fill(Qt.transparent)
    p = QPainter(image)
    p.setRenderHint(QPainter.Antialiasing)
    p.setRenderHint(QPainter.TextAntialiasing)
    p.scale(scale, scale)

    p.setPen(QPen(QColor(BORDER), 1))
    p.setBrush(QColor(BG))
    p.drawRoundedRect(QRectF(0.5, 0.5, w - 1, h - 1), 24, 24)

    icon, gap = 176, 40
    name_font = make_social_card.font(UI_FONTS, 96, QFont.Weight.DemiBold)
    tag_font = make_social_card.font(MONO_FONTS, 24, QFont.Weight.Normal)
    nm, tm = QFontMetricsF(name_font), QFontMetricsF(tag_font)
    line_gap = 30  # From the name's baseline to the top of the tagline's capitals.
    text_w = max(nm.horizontalAdvance(NAME), tm.horizontalAdvance(TAGLINE))
    left = (w - (icon + gap + text_w)) / 2
    QSvgRenderer(str(FULL_MASTER)).render(p, QRectF(left, (h - icon) / 2, icon, icon))

    # The text block runs from the top of the name's capitals to the tagline's baseline.
    block = nm.capHeight() + line_gap + tm.capHeight()
    name_base = (h - block) / 2 + nm.capHeight()
    x = left + icon + gap
    p.setFont(name_font)
    p.setPen(QColor(TEXT))
    p.drawText(QPointF(x - name_font.pixelSize() * 0.035, name_base), NAME)
    p.setFont(tag_font)
    p.setPen(QColor(SECONDARY))
    p.drawText(QPointF(x, name_base + line_gap + tm.capHeight()), TAGLINE)
    p.end()
    image.save(str(path))


def write_social_card(path: Path) -> None:
    args = argparse.Namespace(
        name=NAME, tagline=TAGLINE, subline=SUBLINE, icon=str(FULL_MASTER), bg=BG, title=TEXT,
        tagline_color=SECONDARY, subline_color=SECONDARY, title_font=UI_FONTS, tagline_font=MONO_FONTS,
    )
    image = make_social_card.render(args)
    image.save(str(path))
    bounds = make_social_card.content_bounds(image, QColor(BG))
    safe, cw, ch = make_social_card.SAFE, make_social_card.WIDTH, make_social_card.HEIGHT
    if not bounds or bounds[0] < safe or bounds[1] < safe or bounds[2] > cw - safe or bounds[3] > ch - safe:
        sys.exit(f"Social card content {bounds} is outside the {safe} px safe area")


def write_brand_board(path: Path) -> None:
    """Runs the standard brand board script on brand.json. Keep brand.json in step with src/styles.css."""
    import subprocess

    script = ASSETS / "make_brand_board.py"
    subprocess.run([sys.executable, str(script), str(ASSETS / "brand.json"), "--out", str(path)], check=True)


def main() -> None:
    app = QGuiApplication.instance() or QGuiApplication(sys.argv[:1])  # noqa: F841 (Qt needs it alive)
    outputs = {
        ICON_DIR / "gpx-z.png": lambda p: p.write_bytes(icon_png(1024)),
        ICON_DIR / "gpx-z.ico": write_ico,
        ICON_DIR / "gpx-z.icns": write_icns,
        ASSETS / "banner.png": write_banner,
        ASSETS / "social-card.png": write_social_card,
        ASSETS / "brand-board.png": write_brand_board,
    }
    for path, make in outputs.items():
        make(path)
        print(f"wrote {path.relative_to(ASSETS.parent)} ({path.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
