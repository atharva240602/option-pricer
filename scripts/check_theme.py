#!/usr/bin/env python3
"""Check the light and dark themes: same variables in both, readable contrast,
and no colours hard-coded outside the theme blocks of web/styles.css."""
import re
import sys
from pathlib import Path

WEB = Path(__file__).resolve().parent.parent / "web"
TEXT = ["--ink", "--muted", "--dim", "--teal", "--rose", "--violet"]  # used for text
MIN_CONTRAST = 4.5  # WCAG AA for normal text


def luminance(hex_colour):
    rgb = [int(hex_colour[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    r, g, b = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in rgb]
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast(a, b):
    hi, lo = sorted((luminance(a), luminance(b)), reverse=True)
    return (hi + 0.05) / (lo + 0.05)


css = (WEB / "styles.css").read_text(encoding="utf-8")
errors, themes = [], {}
for name in ("light", "dark"):
    block = re.search(r'\[data-theme="%s"\] \{(.*?)\}' % name, css, re.S)
    themes[name] = dict(re.findall(r"(--[\w-]+): (#[0-9a-f]{6});", block.group(1)))
    css = css.replace(block.group(0), "")

if themes["light"].keys() != themes["dark"].keys():
    errors.append(f"themes define different variables: {themes['light'].keys() ^ themes['dark'].keys()}")
for name, t in themes.items():
    pairs = [(v, bg) for v in TEXT for bg in ("--bg", "--card2")] + [("--on-accent", "--accent")]
    for fg, bg in pairs:
        ratio = contrast(t[fg], t[bg])
        if ratio < MIN_CONTRAST:
            errors.append(f"{name}: {fg} on {bg} has contrast {ratio:.2f}, needs {MIN_CONTRAST}")

HARD = re.compile(r"#[0-9a-fA-F]{6}\b|rgba?\(")
sources = {"styles.css": css, **{p: (WEB / p).read_text(encoding="utf-8")
           for p in ("app.js", "charts.js", "engine.js", "market.js", "verify.js")}}
for path, text in sources.items():
    errors += [f"{path}: hard-coded colour in: {line.strip()[:90]}" for line in text.splitlines() if HARD.search(line)]

print("\n".join(errors) or "Theme check passed: light and dark match, all text readable, no stray colours.")
sys.exit(bool(errors))
