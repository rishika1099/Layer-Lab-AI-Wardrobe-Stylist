"""Does the model call the right tools? Runs real prompts through the harness.

Needs Gemini credentials (gcloud auth application-default login). Each case gets a
fresh session. Run: uv run python evals/tool_calls.py
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))

from app import get_session, run_agent  # noqa: E402


def names(calls):
    return [c["name"] for c in calls]


def before(calls, first, second):
    n = names(calls)
    return first in n and second in n and n.index(first) < n.index(second)


def segment_has(calls, key, value):
    return any(
        isinstance(seg, dict) and seg.get(key) == value
        for c in calls if c["name"] == "plan_day_warmth"
        for seg in c["args"].get("segments", [])
    )


CASES = [
    ("I walk 20 minutes to class at 9am, sit in class until 1, then wait 10 minutes for the bus. What should I wear?",
     lambda c: before(c, "plan_day_warmth", "build_outfit") and segment_has(c, "setting", "indoors")),
    ("I always feel cold. Is my grey hoodie enough for a 15 minute walk tonight at 7?",
     lambda c: before(c, "set_cold_sensitivity", "plan_day_warmth")),
    ("My jeans are in the wash. What should I wear for a 10 minute walk to class at 10am?",
     lambda c: before(c, "update_wardrobe", "build_outfit")),
    ("Are there any weather warnings in New York right now?",
     lambda c: "get_weather_alerts" in names(c) and "build_outfit" not in names(c)),
    ("Will it rain tomorrow afternoon in New York?",
     lambda c: "get_forecast_window" in names(c) and "build_outfit" not in names(c)),
    ("What coats do I have?",
     lambda c: "list_wardrobe" in names(c)),
    ("Does my red plaid flannel go with the brown maxi skirt?",
     lambda c: "style_check" in names(c)),
    ("Hi! What can you do?",
     lambda c: names(c) == []),
    ("What should I wear for a 15 minute walk to dinner in Boston tonight at 7?",
     lambda c: any("boston" in str(x["args"].get("location", "")).lower() for x in c if x["name"] == "plan_day_warmth")),
    ("I wore what you suggested yesterday and I was freezing the whole walk.",
     lambda c: any(x["name"] == "record_comfort_feedback" and x["args"].get("feeling") == "too_cold" for x in c)),
    ("I'm biking to work tomorrow at 8am, about 25 minutes. What should I wear?",
     lambda c: segment_has(c, "activity", "biking")),
    ("I'm walking 20 minutes to class at 9am in heavy rain. Is my closet actually ready for this kind of weather?",
     lambda c: before(c, "plan_day_warmth", "suggest_wardrobe_gaps")),
    ("How many clean tops do I have left? Do I need to do laundry soon?",
     lambda c: "plan_laundry" in names(c)),
    ("What do I actually wear the most? Is anything in my closet basically untouched?",
     lambda c: "wardrobe_stats" in names(c)),
    ("What goes well with my black tailored trousers?",
     lambda c: "pair_with" in names(c)),
    ("Find me ankle boots under $90 in women's size 8 that go with my brown pleated maxi skirt.",
     lambda c: any(x["name"] == "shop_for" and x["args"].get("budget_max") == 90 and str(x["args"].get("size")) == "8"
                   for x in c)),
    ("I'm having dinner at Le Bernardin tonight at 7, it's a 10 minute walk. What should I wear?",
     lambda c: before(c, "place_vibe", "build_outfit")
     and any(x["name"] == "build_outfit" and x["args"].get("vibe") for x in c)),
    ("What goes with my pearl earrings?",
     lambda c: "pair_with" in names(c)),
    ("Gold always looks better on me than silver, and I tan really easily.",
     lambda c: any(x["name"] == "set_about_me" and x["args"].get("undertone") == "warm" for x in c)),
    ("I'd love my outfits to make me look a bit taller.",
     lambda c: any(x["name"] == "set_about_me" and "long_lines" in (x["args"].get("goals") or []) for x in c)),
]


def main():
    passed = 0
    for prompt, check in CASES:
        _, session = get_session(None)
        session.messages.append({"role": "user", "content": prompt})
        try:
            _, calls = run_agent(session)
            ok = check(calls)
        except Exception as e:
            calls, ok = [], False
            print(f"  error: {type(e).__name__}: {str(e)[:120]}")
        passed += ok
        print(f"{'PASS' if ok else 'FAIL'}  {prompt[:70]:<70}  {' > '.join(names(calls)) or '(no tools)'}")
    print(f"\n{passed}/{len(CASES)} passed")
    sys.exit(0 if passed == len(CASES) else 1)


if __name__ == "__main__":
    main()
