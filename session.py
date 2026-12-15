"""Everything the harness remembers about one browser session.

Tools that need it declare a `session` parameter; the harness passes it in, so
the model never has to repeat things we already know (the wardrobe, the last
day plan, uploaded photos).
"""

import copy
from dataclasses import dataclass, field

from tools.catalog import load_demo_wardrobe

DEMO_WARDROBE = load_demo_wardrobe()


@dataclass
class Session:
    messages: list[dict]
    id: str = ""  # so tools can build links like /image/<session id>/<image id>
    wardrobe: dict[str, dict] = field(default_factory=dict)  # item id -> item
    cold_sensitivity: str = "average"  # runs_cold | average | runs_warm
    comfort_offset: float = 0.0  # learned from "I was too cold" feedback (bonus feature)
    images: dict[str, tuple[bytes, str]] = field(default_factory=dict)  # image id -> (bytes, mime type)
    cutouts: dict[str, tuple[bytes, float]] = field(default_factory=dict)  # garment photo id -> PNG, score
    last_plan: dict | None = None  # most recent plan_day_warmth result
    last_outfit: list[str] | None = None  # item ids of the most recent build_outfit pick
    person_photo_id: str | None = None  # the user's full-body photo, for try-on
    setup_done: bool = False  # finished "Build your digital closet" (or chose the demo closet)
    last_pair: dict | None = None  # most recent pair_with piece, so shop_for knows what to match
    shopping: dict = field(default_factory=dict)  # budget_max, size, department, once the user gives them
    profile: dict = field(default_factory=dict)  # About you: undertone, contrast, go-to vibe (tools/profile.py)
    person_photo_original: str | None = None  # the photo as uploaded, before background cleanup
    places: dict = field(default_factory=dict)  # place_vibe results, so a place is looked up once
    shop_products: dict = field(default_factory=dict)  # shop_for results by id, so they can be tried on
    previews: list[str] = field(default_factory=list)  # ids of try-on images, oldest first
    recent_picks: dict[tuple[str, str], list[str]] = field(default_factory=dict)  # (for_whom or
    # "me", day) -> that build_outfit call's top pick's item ids. Lets build_outfit automatically
    # steer a *different* for_whom away from the exact same item on the exact same day (every slot
    # - a single pair of boots is still one physical object), before anyone has actually claimed
    # anything with update_wardrobe, and separately steer the *same* for_whom away from repeating
    # their own top/bottom/dress on a *different* day, for variety. Always keyed by day, so a
    # person's own later-day pick doesn't overwrite and lose their earlier day's entry.

    @classmethod
    def new(cls, system_prompt: str, session_id: str = "") -> "Session":
        return cls(messages=[{"role": "system", "content": system_prompt}], id=session_id, wardrobe=demo_wardrobe())


def demo_wardrobe() -> dict[str, dict]:
    return {item["id"]: {"status": "clean", "wears": 0, "worn_by": None, "worn_for": None,
                          "qty": 1, "qty_in_laundry": 0, "lifetime_wears": 0, **item}
            for item in copy.deepcopy(DEMO_WARDROBE)}


# Pieces every outfit needs; missing ones can be borrowed from the demo closet.
ESSENTIALS = {"top": ("base_top", "one_piece"), "bottom": ("bottom", "one_piece"), "coat": ("outer",), "shoes": ("shoes",)}
BORROW = {"top": "tee-white", "bottom": "jeans-indigo", "coat": "parka-black", "shoes": "boots-leather"}
