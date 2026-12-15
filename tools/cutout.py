"""Garment cutouts for the live mirror: the photo with its plain background made transparent.

Owner: Rishika (added Dec 2026).

Closet photos are product shots on a plain backdrop. The backdrop color is read from the photo's
border, and every pixel close to it that is connected to the border becomes transparent (a flood
fill, so a cream sweater on a cream backdrop keeps its inside as long as its outline differs).
The result is cropped to the garment and returned as a PNG. Pillow only, no model call, so it is
fast and the same photo always gives the same cutout.

A photo with a busy background (a phone picture of a shirt on a bed) won't cut out cleanly;
`clean` in the result estimates backdrop confidence, so the page can warn about it.
"""

import io

from tools.photos import open_image

from PIL import Image, ImageChops, ImageDraw, ImageFilter

MAX_SIDE = 640
NEAR = 26          # max channel difference from the backdrop that still counts as backdrop
SEED_STEP = 6      # flood fill starts from every 6th border pixel that looks like backdrop
FILLED = 128


class CutoutError(Exception):
    pass


def _backdrop(img: Image.Image) -> tuple[int, int, int]:
    """Median color of the border pixels."""
    w, h = img.size
    px = img.load()
    border = [px[x, y] for x in range(0, w, 4) for y in (0, 1, h - 2, h - 1)]
    border += [px[x, y] for y in range(0, h, 4) for x in (0, 1, w - 2, w - 1)]
    return tuple(sorted(p[c] for p in border)[len(border) // 2] for c in range(3))


def cutout(photo: bytes) -> tuple[bytes, float]:
    """(PNG bytes with a transparent background, border confidence, discounted for low contrast)."""
    try:
        img = open_image(photo)
    except Exception as e:
        raise CutoutError("That photo couldn't be read.") from e
    img.thumbnail((MAX_SIDE, MAX_SIDE))
    w, h = img.size
    if min(w, h) < 4:
        raise CutoutError("That garment photo is too small.")
    bg = _backdrop(img)

    # Per pixel, the largest channel difference from the backdrop (catches white on cream, which
    # differs mostly in the blue channel), then "near the backdrop" as 255.
    diff = ImageChops.difference(img, Image.new("RGB", img.size, bg))
    r, g, b = diff.split()
    far = ImageChops.lighter(ImageChops.lighter(r, g), b)
    # If most of the photo matches the border, try a tighter color key.
    low_contrast = sum(far.histogram()[NEAR:]) < w * h * 0.10
    threshold = 8 if low_contrast else NEAR
    near = far.point(lambda d: 255 if d < threshold else 0)

    # Flood the backdrop in from the border; only connected backdrop is removed.
    edge = [(x, y) for x in range(0, w, SEED_STEP) for y in (0, h - 1)]
    edge += [(x, y) for y in range(0, h, SEED_STEP) for x in (0, w - 1)]
    plain = 0
    for xy in edge:
        value = near.getpixel(xy)
        if value != 0:
            plain += 1
        if value == 255:
            ImageDraw.floodfill(near, xy, FILLED)
    clean = plain / len(edge)
    if low_contrast:
        clean *= 0.7

    alpha = near.point(lambda v: 0 if v == FILLED else 255)
    alpha = alpha.filter(ImageFilter.MinFilter(3)).filter(ImageFilter.GaussianBlur(0.8))  # trim the halo, soften
    box = alpha.point(lambda v: 255 if v > 40 else 0).getbbox()
    if not box:
        raise CutoutError("No garment found in that photo.")
    out = img.convert("RGBA")
    out.putalpha(alpha)
    out = out.crop(box)
    buf = io.BytesIO()
    out.save(buf, format="PNG", optimize=True)
    return buf.getvalue(), round(clean, 2)
