"""Make the live mirror's garment cutouts for the demo closet (run once; the results are committed).

    uv run --no-project --python 3.12 --with rembg --with onnxruntime --with pillow \
        python scripts/make_cutouts.py

Uses rembg's isnet-general-use model (downloaded on first run, about 180 MB) to remove the cream
backdrop, which a plain color key can't do for white and cream clothes. Holes inside the garment's
outline are filled (the model sometimes leaves a white placket half transparent), then each cutout
is cropped and saved as WebP with transparency in static/closet/cutout/. Clothes users add at
runtime are cut out by tools/cutout.py instead, which needs no model.
"""

import csv
import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter
from rembg import new_session, remove

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "static" / "closet" / "cutout"
MAX_SIDE = 480
# Slots the mirror draws on the body (jewelry, bags, socks and gloves are too small to read live).
MIRROR_SLOTS = {"base_top", "mid_top", "outer", "bottom", "one_piece", "shoes", "neck", "head"}


def slots() -> dict[str, str]:
    with open(ROOT / "data" / "garments.csv") as f:
        return {row["garment_type"]: row["slot"] for row in csv.DictReader(f)}


def fill_holes(alpha: Image.Image) -> Image.Image:
    """Make everything inside the outline opaque (and thin gaps that reach it); keep the soft edge."""
    solid = alpha.point(lambda v: 255 if v > 60 else 0)
    # Close thin gaps first: white stripes that run to the edge (a Breton top) aren't holes yet.
    solid = solid.filter(ImageFilter.MaxFilter(13)).filter(ImageFilter.MinFilter(13))
    w, h = solid.size
    for xy in [(x, y) for x in range(0, w, 8) for y in (0, h - 1)] + [(x, y) for y in range(0, h, 8) for x in (0, w - 1)]:
        if solid.getpixel(xy) == 0:
            ImageDraw.floodfill(solid, xy, 128)
    inside = solid.point(lambda v: 0 if v == 128 else 255).filter(ImageFilter.MinFilter(5))
    return Image.composite(Image.new("L", alpha.size, 255), alpha, inside)


def main():
    OUT.mkdir(exist_ok=True)
    session = new_session("isnet-general-use")
    slot_of = slots()
    items = json.loads((ROOT / "data" / "demo_wardrobe.json").read_text())
    done = 0
    for item in items:
        if slot_of[item["garment_type"]] not in MIRROR_SLOTS or not item.get("photo"):
            continue
        src = ROOT / "static" / item["photo"]
        # Keep the original colors even where rembg erased a white stripe.
        img = Image.open(src).convert("RGB")
        img.putalpha(fill_holes(remove(img, session=session, only_mask=True)))
        img = img.crop(img.getchannel("A").point(lambda v: 255 if v > 30 else 0).getbbox())
        img.thumbnail((MAX_SIDE, MAX_SIDE))
        img.save(OUT / f"{item['id']}.webp", "WEBP", quality=82, method=6)
        done += 1
        print(f"{item['id']}: {img.size[0]}x{img.size[1]}")
    print(f"{done} cutouts in {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
