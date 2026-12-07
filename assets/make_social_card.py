"""Renders a GitHub social card (1280 x 640 px) in the fixed repo-card layout, then checks the safe area.

Usage (needs PySide6; any Python 3.10+):
  python make_social_card.py --name PhotoTidy --tagline "Every photo, in date order." \
      --subline "Windows · macOS · Linux" --icon assets/icon/phototidy.svg --out assets/social-card.png \
      --bg "#0f0f10" --title "#ededed" --tagline-color "#a1a1a6" --subline-color "#6e6e73" \
      --guides "<scratchpad>/social-card-guides.png"

Layout (from GitHub's repo card template): full-bleed background, everything at least 80 px inside each edge.
Icon and name side by side, centred, at the top; tagline and subline centred below. Without --icon, the name
is centred on its own. Text that is too wide shrinks until it fits. Exits with code 1 if anything is outside
the safe area.
"""

import argparse
import sys
from pathlib import Path

from PySide6.QtCore import QByteArray, QPointF, QRectF
from PySide6.QtGui import (
    QColor,
    QFont,
    QFontDatabase,
    QFontMetrics,
    QGuiApplication,
    QImage,
    QPainter,
    QPen,
)
from PySide6.QtSvg import QSvgRenderer

# Fixed layout. Change these only to change the template for every project.
WIDTH, HEIGHT = 1280, 640
SAFE = 80  # GitHub's recommended border around anything important.
ICON_SIZE, ICON_TOP, ICON_GAP = 168, 150, 40
NAME_PX, NAME_SPACING = 112, 98  # Name font size; letter spacing in percent.
TAGLINE_PX, TAGLINE_BASELINE = 34, 420
SUBLINE_PX, SUBLINE_BASELINE = 24, 476
SANS = ["Segoe UI", "Inter", "SF Pro Display", "Helvetica Neue", "Arial"]
MONO = ["Cascadia Mono", "Consolas", "SF Mono", "Menlo", "DejaVu Sans Mono"]


def font(families: list[str], pixel_size: int, weight: QFont.Weight) -> QFont:
    available = set(QFontDatabase.families())
    result = QFont()
    result.setFamilies([f for f in families if f in available] or families)
    result.setPixelSize(pixel_size)
    result.setWeight(weight)
    return result


def fit(base: QFont, text: str, max_width: float) -> QFont:
    """Shrink the font 2 px at a time until the text, ink included, fits max_width."""
    result = QFont(base)

    def width(f: QFont) -> int:
        metrics = QFontMetrics(f)
        ink = metrics.tightBoundingRect(text)
        return max(metrics.horizontalAdvance(text), ink.right()) - min(0, ink.left())

    while width(result) > max_width - 8 and result.pixelSize() > 12:
        result.setPixelSize(result.pixelSize() - 2)
    if result.pixelSize() < base.pixelSize():
        print(
            f'Warning: "{text}" shrank from {base.pixelSize()} to {result.pixelSize()} px to fit. '
            "A shorter text looks better."
        )
    return result


def draw_icon(painter: QPainter, icon: Path, rect: QRectF) -> None:
    if icon.suffix.lower() == ".svg":
        renderer = QSvgRenderer(QByteArray(icon.read_bytes()))
        if not renderer.isValid():
            sys.exit(f"Cannot read the SVG icon: {icon}")
        renderer.render(painter, rect)
    else:
        image = QImage(str(icon))
        if image.isNull():
            sys.exit(f"Cannot read the icon image: {icon}")
        painter.drawImage(rect, image)


def render(args: argparse.Namespace) -> QImage:
    image = QImage(WIDTH, HEIGHT, QImage.Format.Format_ARGB32)
    image.fill(
        QColor(args.bg)
    )  # Full bleed: GitHub and social sites crop and round the card themselves.
    painter = QPainter(image)
    painter.setRenderHint(QPainter.RenderHint.Antialiasing)
    painter.setRenderHint(QPainter.RenderHint.TextAntialiasing)
    safe_width = WIDTH - 2 * SAFE

    name_font = font(args.title_font or SANS, NAME_PX, QFont.Weight.DemiBold)
    name_font.setLetterSpacing(QFont.SpacingType.PercentageSpacing, NAME_SPACING)
    icon_part = ICON_SIZE + ICON_GAP if args.icon else 0
    name_font = fit(name_font, args.name, safe_width - icon_part)
    name_width = QFontMetrics(name_font).horizontalAdvance(args.name)
    left = (WIDTH - (icon_part + name_width)) / 2
    if args.icon:
        draw_icon(
            painter, Path(args.icon), QRectF(left, ICON_TOP, ICON_SIZE, ICON_SIZE)
        )
    # Centre the name's cap height on the icon row.
    cap = QFontMetrics(name_font).capHeight()
    baseline = ICON_TOP + ICON_SIZE / 2 + cap / 2
    painter.setFont(name_font)
    painter.setPen(QColor(args.title))
    # With an icon, pull the name left by its side bearing so the gap to the icon looks even.
    nudge = name_font.pixelSize() * 0.035 if args.icon else 0
    painter.drawText(QPointF(left + icon_part - nudge, baseline), args.name)

    def centred(text: str, families: list[str], px: int, color: str, y: float) -> None:
        text_font = fit(font(families, px, QFont.Weight.Normal), text, safe_width)
        painter.setFont(text_font)
        painter.setPen(QColor(color))
        painter.drawText(
            QPointF((WIDTH - QFontMetrics(text_font).horizontalAdvance(text)) / 2, y),
            text,
        )

    mono = args.tagline_font or MONO
    if args.tagline:
        centred(args.tagline, mono, TAGLINE_PX, args.tagline_color, TAGLINE_BASELINE)
    if args.subline:
        centred(args.subline, mono, SUBLINE_PX, args.subline_color, SUBLINE_BASELINE)
    painter.end()
    return image


def content_bounds(
    image: QImage, background: QColor
) -> tuple[int, int, int, int] | None:
    xs, ys = [], []
    for y in range(image.height()):
        for x in range(image.width()):
            if image.pixelColor(x, y) != background:
                xs.append(x)
                ys.append(y)
    return (min(xs), min(ys), max(xs), max(ys)) if xs else None


def main() -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument(
        "--name", required=True, help="Project name, as written in the app."
    )
    parser.add_argument("--tagline", default="", help="One short line under the name.")
    parser.add_argument(
        "--subline", default="", help="Optional small line, for example the platforms."
    )
    parser.add_argument("--icon", help="App icon, SVG preferred (PNG works). Square.")
    parser.add_argument("--out", required=True, help="Output PNG path.")
    parser.add_argument("--bg", default="#0f0f10")
    parser.add_argument("--title", default="#ededed", help="Name colour.")
    parser.add_argument("--tagline-color", default="#a1a1a6")
    parser.add_argument("--subline-color", default="#6e6e73")
    parser.add_argument(
        "--title-font", nargs="+", help="Font families for the name, first match wins."
    )
    parser.add_argument(
        "--tagline-font", nargs="+", help="Font families for the tagline and subline."
    )
    parser.add_argument(
        "--guides",
        help="Also write a copy with the 80 px safe area drawn on, for checking.",
    )
    args = parser.parse_args()

    app = QGuiApplication(sys.argv[:1])  # noqa: F841 - Qt needs an application object for fonts.
    image = render(args)
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    image.save(str(out))

    bounds = content_bounds(image, QColor(args.bg))
    print(f"Wrote {out} ({WIDTH} x {HEIGHT} px, {out.stat().st_size // 1024} KB)")
    if args.guides:
        guides = image.copy()
        painter = QPainter(guides)
        painter.setPen(QPen(QColor("#d1242f"), 2))
        painter.drawRect(SAFE, SAFE, WIDTH - 2 * SAFE, HEIGHT - 2 * SAFE)
        painter.end()
        guides.save(args.guides)
        print(f"Wrote {args.guides} (safe area drawn in red)")
    if bounds is None:
        print("Card is empty")
        return 1
    x0, y0, x1, y1 = bounds
    print(
        f"Content: x {x0}-{x1}, y {y0}-{y1}. Safe area: x {SAFE}-{WIDTH - SAFE}, y {SAFE}-{HEIGHT - SAFE}"
    )
    if x0 < SAFE or y0 < SAFE or x1 > WIDTH - SAFE or y1 > HEIGHT - SAFE:
        print("Content is outside the safe area")
        return 1
    print("Safe area check passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
