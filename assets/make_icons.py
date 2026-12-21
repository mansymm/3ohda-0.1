#!/usr/bin/env python3
"""Generate the 3ohda app icon masters: a custody receipt with a check mark."""
from PIL import Image, ImageDraw

S = 4096          # supersample canvas
TOP = (13, 148, 136)      # teal-500
BOT = (11, 92, 88)        # deeper teal
WHITE = (255, 255, 255)
INK = (13, 122, 114)


def gradient(size, top, bot):
    img = Image.new("RGB", (1, size))
    d = ImageDraw.Draw(img)
    for y in range(size):
        t = y / max(1, size - 1)
        d.point((0, y), fill=(
            int(top[0] + (bot[0] - top[0]) * t),
            int(top[1] + (bot[1] - top[1]) * t),
            int(top[2] + (bot[2] - top[2]) * t),
        ))
    return img.resize((size, size))


def glyph(img, scale=1.0, cx=None, cy=None):
    """Draw the receipt + check glyph onto img (RGBA), centered."""
    w, h = img.size
    d = ImageDraw.Draw(img)
    cx = w / 2 if cx is None else cx
    cy = h / 2 if cy is None else cy

    # document body
    dw, dh = w * 0.40 * scale, h * 0.50 * scale
    x0, y0 = cx - dw / 2, cy - dh / 2 + h * 0.01 * scale
    x1, y1 = x0 + dw, y0 + dh
    r = dw * 0.10
    d.rounded_rectangle([x0, y0, x1, y1], radius=r, fill=WHITE)

    # clip at the top of the document
    cw, ch = dw * 0.34, dh * 0.10
    d.rounded_rectangle(
        [cx - cw / 2, y0 - ch / 2, cx + cw / 2, y0 + ch / 2],
        radius=ch / 2, fill=INK,
    )

    # text lines
    lx0 = x0 + dw * 0.13
    lw = dw * 0.74
    lh = dh * 0.055
    for i, frac in enumerate((0.30, 0.44)):
        yy = y0 + dh * frac
        d.rounded_rectangle([lx0, yy, lx0 + lw * (1.0 if i == 0 else 0.72), yy + lh],
                            radius=lh / 2, fill=INK)

    # check mark inside the lower half of the document
    cxm, cym = cx, y0 + dh * 0.70
    t = max(2.0, dw * 0.115)
    pts = [
        (cxm - dw * 0.20, cym - dh * 0.01),
        (cxm - dw * 0.05, cym + dh * 0.10),
        (cxm + dw * 0.23, cym - dh * 0.13),
    ]
    d.line(pts, fill=INK, width=int(t), joint="curve")
    # round the stroke ends
    for (px, py) in pts:
        d.ellipse([px - t / 2, py - t / 2, px + t / 2, py + t / 2], fill=INK)


def build_icon(size, out, bg=True, scale=1.0):
    if bg:
        base = gradient(size, TOP, BOT).convert("RGBA")
    else:
        base = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    glyph(layer, scale=scale)
    base.alpha_composite(layer)
    base = base.resize((size, size), Image.LANCZOS)
    base.save(out, "PNG", optimize=True)
    print("wrote", out, base.size)


# Full-bleed master (iOS / store / PWA): glyph inside the 66% safe zone.
big = Image.new("RGBA", (S, S), (0, 0, 0, 0))
glyph(big, scale=0.78)
master = gradient(S, TOP, BOT).convert("RGBA")
master.alpha_composite(big)
master.resize((1024, 1024), Image.LANCZOS).save("assets/icon.png", "PNG", optimize=True)
master.resize((512, 512), Image.LANCZOS).save("icon-512.png", "PNG", optimize=True)
master.resize((192, 192), Image.LANCZOS).save("icon-192.png", "PNG", optimize=True)
print("wrote assets/icon.png + icon-512.png + icon-192.png")

# Android adaptive: transparent foreground (glyph at 60% of the 66% safe zone)
fg = Image.new("RGBA", (S, S), (0, 0, 0, 0))
glyph(fg, scale=0.62)
fg.resize((1024, 1024), Image.LANCZOS).save("assets/icon-foreground.png", "PNG", optimize=True)
print("wrote assets/icon-foreground.png")

# Adaptive background: flat brand colour (the gradient reads badly when masked)
bgimg = Image.new("RGB", (1024, 1024), (13, 148, 136))
bgimg.save("assets/icon-background.png", "PNG", optimize=True)
print("wrote assets/icon-background.png")

# Splash: 2732 square, glyph centered on the brand background
sp = gradient(S, TOP, BOT).convert("RGBA")
g2 = Image.new("RGBA", (S, S), (0, 0, 0, 0))
glyph(g2, scale=0.34)
sp.alpha_composite(g2)
sp.resize((2732, 2732), Image.LANCZOS).save("assets/splash.png", "PNG", optimize=True)
print("wrote assets/splash.png")
