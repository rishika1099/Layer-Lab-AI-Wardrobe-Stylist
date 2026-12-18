# Layer Lab

**Dress for the hours you're actually outside.**

Layer Lab is a chat agent for students facing a cold NYC winter, especially those from warmer
climates who don't know whether their clothes are warm enough. Describe your day ("walk 20 minutes
to class at 9, sit in class until 1, wait for the bus"), and Layer Lab:

1. pulls the **hourly forecast** for the hours you're outside (Open-Meteo),
2. works out how much **clothing warmth (clo)** you need for each part of the day, indoors and out,
   adjusted for how quickly you feel cold,
3. picks an outfit **from your own closet** that works both outside and in a heated classroom,
   skipping anything in the laundry and warning about rain and wind.

**See it on you:** add a full-body photo under "Your layers" (or use the built-in sample photo of a
fictional, AI-generated person), ask for an outfit, then click "See it on me". Your photo's
background is swapped for plain white first (Gemini image model), so the outfit stands out.

**Dress for the place:** name where you're going ("dinner at Le Bernardin", "House of Yes") and
Layer Lab looks it up with a live web search, works out its dress code and vibe (minimal, classic,
glam, boho, edgy, romantic, sporty or preppy), and leans the outfit toward it. You can also just
ask for a vibe ("something boho").

**Jewelry and accessories:** earrings, necklaces, bracelets, watches, bags and belts live in the
closet too. They add no warmth, so they're picked after the outfit to finish it: a backpack for
class, a tote for an interview, a small bag for dinner; one piece of jewelry for class, up to three
for a party, metals matched; a belt only with trousers or jeans, matched to the shoes.

**Share your closet:** ask for an outfit "for me and my roommate" to plan for a second person who
shares the same physical clothes: Layer Lab won't double-book a top, pair of pants or dress
someone else already has on (coats and shoes stay shareable), and automatically avoids suggesting
the exact same thing to both of you. Own more than one of an item (e.g. 2 pairs of socks)? The
closet tracks partial laundry per unit, not the whole item at once. Plan more than one day in a
conversation and "Your layers" stacks every day (and person) side by side, each tagged with who
it's for and which day.

**What goes with this?** Every closet card has a **Pair** button (or just ask "what goes with my
olive trousers?"). Layer Lab ranks your other clean pieces by the same style rules it uses for
outfits and shows the best complete look as photos. If nothing in your closet works, or you don't
like any of it, ask it to find something to buy: it runs a live web search for real pieces within
your **budget and size**, scores each one against the clothes it has to go with, and shows them as
cards with price, store and a link.

**How to use it:** the intro shows today's real sky through a bedroom window. "Build my closet" takes
you to Step 1: drop in photos of your clothes (and their care labels); each photo is scanned by Gemini
vision, you check the details, and the checklist shows when you have a shirt, bottoms, a coat and shoes
(missing basics are borrowed from a demo closet). Step 2 is the chat: describe your day. Graders can
skip straight to the chat with "or try it with a demo closet".

IEOR 4570 Project 1. Team: Rishika, Shreya, Kshamaa.

## New in December 2026

Screenshots from the demo closet and the built-in sample photo (a fictional, AI-generated person).

### About you

Opens as soon as the app does (once, and "Skip, not for me" closes it); the **About you** button in
the top bar reopens it. It replaced the old "I run cold / Average / I run warm" switch, which is now
its first question. Answers stay in the browser and are sent again if the server session restarts.

![About you opens with the app: how cold you run, then your colors](docs/screenshots/about-you.png)

| Your colors | Looks you love |
|---|---|
| ![Three color checks give a warm, neutral or cool read you can change, plus an optional low-confidence guess from your photo](docs/screenshots/about-colors.png) | ![Pick looks you love; "What would look good on me?" ticks the ones that would suit you](docs/screenshots/about-looks.png) |

Everything here is a soft nudge (the weather, the occasion and a vibe you name come first), and it
is always framed as what would look good on you: the page never describes your body.

### Dress for the place, finished with accessories

`place_vibe` looks up the restaurant, then the outfit leans to its dress code, picks jewelry in your
metal, and adds a bag and belt. The last line comes from About you.

![Le Bernardin: a classic look with gold jewelry, a crossbody and a belt, and a note that the oatmeal knit suits your warm coloring](docs/screenshots/place-vibe.png)

### What goes with this?

![pair_with builds the best look around the brown pleated maxi skirt and shows it as closet photos](docs/screenshots/pair-with.png)

### Shop for what's missing, then see it on you

| Product cards | See it on me |
|---|---|
| ![shop_for: ankle boots under $90 in size 8, each scored against your pieces, with See it on me and Find it](docs/screenshots/shop-for.png) | ![The boots tried on with the whole look they were found for](docs/screenshots/see-it-on-me.png) |

### Live mirror

Choose an outfit in **Your layers**, then select **Try live** below the outfit choices.
Allow camera access. To preview a different outfit, close the mirror and select another option.
Use HTTPS or localhost. Step back until all the pieces appear. **Save snapshot** downloads
the mirrored view as a PNG. Close the dialog or press Escape to stop the camera.

Tops, jackets and the black satin slip dress automatically start **Enhanced 3D fit**. The camera stays live
during the first model download (about 89 MiB plus ONNX Runtime). The browser caches the
models when possible. Once **Live fit active** appears, a worker estimates a new mesh from
one camera frame at a time while MediaPipe tracks movement between estimates. Tops
stay hidden until a valid fit is available, including after tracking loss. Turn off
the checkbox to see the camera without the top. Dresses keep a lighter preview.

For a close-up AR preview, try **White cotton tee** over a plain tee with a similar cut.
The renderer transfers light and shadow from the video onto the 3D fabric. For T-shirts,
a local MediaPipe clothing mask follows the visible collar and sleeves and keeps hair
and hands in front. If segmentation is unavailable, the 3D mesh still works. The mirror
cannot erase clothing that extends beyond the mesh or reconstruct hidden areas.

![White tee in a landscape camera simulation with the demo photo](docs/screenshots/mirror-tee.png)

For layered outfits the mirror starts with the outermost top. Use the dropdown to switch
between pieces. The shirt template follows the InstantHMR surface, including the sleeves,
with local contact constraints and stretch and bend constraints adapted from
[Matthias Müller's cloth example](https://github.com/matthias-research/pages/blob/master/tenMinutePhysics/14-cloth.html).
The shirt uses the central fabric from the garment photo. Open jackets, complex patterns
and loose silhouettes are approximate. Fast movement can briefly misalign the cuffs.

During a turn, the renderer rotates the fitted top using shoulder depth. A single
visible shoulder can anchor a profile view. The back panel uses a side strip from
the garment photo, so rear details are inferred. The sequence below uses simulated
poses to check the mesh through a full turn. Camera tracking may lose the pose
during fast turns or occlusion.

![Breton top from the front, side, back, opposite side and front](docs/screenshots/mirror-turn.png)

![Breton shirt on a cropped sample camera feed](docs/screenshots/mirror-shirt.png)

This research prototype uses [InstantHMR nano](https://github.com/Naturalpad-studio/InstantHMR)
and [MHR model files](https://huggingface.co/momolesang/InstantHMR) under the authors'
[model terms](https://github.com/Naturalpad-studio/InstantHMR#licence), including the
noncommercial restriction on nano. The app downloads the graphs directly from Hugging Face
and verifies their hashes. Only model files are cached. A custom nine-bone Three.js rig
fits the slip dress to sampled mesh cross sections and tests depth near tracked arms.
The preview cannot predict size or reproduce exact fabric drape.

MediaPipe tracks motion in the browser. Dresses use a Three.js mesh with a fabric texture
from the closet photo. The mesh turns with the pose and estimates the sides and back.
Select **Show dress only** to hide other layers. The preview approximates drape and
arm overlap. Clothes already in view can show around the edges. Shoes, bottoms and accessories use 2D
cutouts, which also serve as a fallback if WebGL is unavailable.

![3D slip dress in Live mirror on the sample photo](docs/screenshots/mirror-dress.png)

Try a plain, contrasting background for closet uploads. The app uses Pillow to prepare
those cutouts in your session. The 50 demo cutouts were generated offline with
`scripts/make_cutouts.py`.

![Live mirror with the demo photo, Breton top, indigo jeans and sneakers](docs/screenshots/live-mirror.png)

## Who built what

- **Rishika** ([rishika1099](https://github.com/rishika1099)): project setup and agent harness; the
  warmth model (`plan_day_warmth`, clo math, indoor vs outdoor, NYC heat-law temperatures); the
  outfit builder's ranking (warmth, rain, wind, occasion, variety across the three options);
  forecast and weather-alert tools; comfort feedback; photo scanning (`scan_garment`) and
  onboarding; `try_on_outfit` and the sample model; **the whole frontend**: the bedroom-window
  intro, live weather sky, glass panels, anime.js motion, closet sections with swipe-to-laundry,
  the 3D layer view, mobile layout; the 68-piece demo closet and its photos; Cloud Run deploy with
  continuous deploy and IAP; tests, evals and the architecture diagram.
  **Added after submission (Dec 2026), also by Rishika:**
  - `pair_with` and the **Pair** button on closet cards: what goes with any piece, as a full look.
  - `shop_for`: real pieces to buy that go with your clothes, within budget and size, shown as
    product cards.
  - `place_vibe` and 8 vibes (minimal, classic, glam, boho, edgy, romantic, sporty, preppy):
    dress for a named place.
  - Jewelry, bags and belts (`tools/accessorize.py`): 12 new demo pieces and photos, and every
    outfit finished to suit the occasion.
  - Built **Live mirror** with on-device MediaPipe tracking, InstantHMR fitting, 3D tops and
    dresses, garment cutouts and local snapshots. Added moving sleeves, fabric shading and
    an estimated back panel so shirts follow turns.
  - Moved **Try live** below the outfit choices in **Your layers** to keep closet photos clear.
    The mirror opens with the selected outfit. Added browser tests for outfit switching,
    tracking loss and a simulated full turn.
  - Your photo's background swapped for plain white before try-on.
  - **See it on me** on every product card: try a piece on before buying, in a whole outfit
    built around what it goes with (`try_on_outfit` with `product_ids`), so the preview never
    has to invent the rest.
  - **About you** (`tools/profile.py`, `set_about_me`): a short questionnaire that opens with the
    app (how cold you run, three color checks, hair vs skin contrast, go-to vibe, size and
    budget), plus an optional low-confidence guess from your photo that you can change. It
    replaced the top-bar cold switch, and the same profile can be set from chat.
  - **Looks you love** in About you: waist-defining looks, long and sleek lines, flowy skirts
    and wide-leg pants, eye-catching tops. Each adds one classic rule to outfit ranking, and the
    reason is always about why it looks good on you ("the black leather belt gives the look a
    lovely shape"). "What would look good on me?" uses your photo (MediaPipe pose points in the
    browser, plus a Gemini read) only to tick looks that would suit you: the page never describes
    your body, and nothing uses body-type labels or words like balance, hide or flatter.
  - Fixed continuous deploy after the repo rename, and pinned Python 3.13 for the build.
  - Tests for all of the above (`tests/test_shopping.py`, `tests/test_accessories.py`,
    `tests/test_profile.py`, product try-on in `tests/test_tryon.py`), new live eval cases, and
    the screenshots in this README.
- **Shreya** ([shreyashetty2](https://github.com/shreyashetty2)): automatic laundry by wear limit;
  multi-person closet sharing; owned quantity and partial laundry; day tags and the multi-day
  "Your layers" panel; `suggest_wardrobe_gaps`, `plan_laundry` and `wardrobe_stats`; date
  anchoring, many bug fixes, and testing of photo scanning; the rubric checklist and extra sample
  queries.
- **Kshamaa** ([KshamaaS](https://github.com/KshamaaS)): `style_check` and `style_score`, the
  color, shape, pattern and occasion rules that the outfit builder uses.

**Live app:** https://layer-lab.cloud.run (sign in with a Columbia account). Same app, original address: https://layer-lab-635182820659.us-east1.run.app

![Layer Lab architecture: the browser posts to FastAPI on Cloud Run; the agent loop sends the conversation to Gemini and runs the tools it asks for, which use session state, clothing warmth tables, Open-Meteo and the National Weather Service](docs/architecture.svg)

## Sample queries

A demo closet of 68 pieces is loaded in every new session, so all eleven of these work without
uploading anything. Each piece has an AI-generated product-style photo (an illustration of the
demo data, not a real product), and the closet is grouped into sections: tops, knits and layers,
coats and jackets, bottoms, dresses, shoes, extras, jewelry and bags. The expected tool calls under each query are
there so graders can tell at a glance whether the agent did the right thing; the page itself
shows the same calls, with names/args/results, above every answer.

1. `I walk 20 minutes to class at 9am, sit in class until 1, then wait 10 minutes for the bus. What should I wear?`
   Expected: `plan_day_warmth` → `build_outfit`.
2. `I always feel cold. Is my grey hoodie enough for a 15 minute walk tonight at 7?`
   Expected: `set_cold_sensitivity` → `plan_day_warmth` → `build_outfit`.
3. `My jeans are in the wash. I have an interview downtown tomorrow at 10: a 10 minute walk, 30 minutes on the subway, then an hour indoors.`
   Expected: `update_wardrobe` → `plan_day_warmth` → `build_outfit` (occasion `interview`, no jeans in the outfit).
4. `My sister and I share the same closet and have the exact same schedule. I run super warm but she runs very cold. For both today and tomorrow: we walk 15 minutes to class at 8:30am, sit indoors for about 4 hours, then walk 5 minutes to bus stop and then back home from bus. What should each of us wear?`
   Expected: `set_cold_sensitivity` (for you), then `plan_day_warmth` and `build_outfit` once per day and
   person (up to 4 of each for 2 days × 2 people, each with its own forecast and outfit since your
   sensitivities differ), and `update_wardrobe` once each day/person's outfit is settled. Exercises
   multi-person sharing, differing cold sensitivity, the two-day "Your layers" panel, and the
   closet's day/person tags together.
5. `I'm walking 20 minutes to class at 9am in heavy rain, is my closet actually ready for this kind of weather?`
   Expected: `plan_day_warmth` → `suggest_wardrobe_gaps`.
6. `How many clean tops do I have left? Do I need to do laundry soon?`
   Expected: `plan_laundry`.
7. `What do I actually wear the most? Is anything in my closet basically untouched?`
   Expected: `wardrobe_stats`.
8. `What goes well with my black tailored trousers?`
   Expected: `pair_with`. The answer shows the best look as a row of closet photos.
9. `I don't love those shoes. Find me ankle boots under $90 in women's size 8 that go with my brown pleated maxi skirt.`
   Expected: `shop_for` (budget 90, size 8). The answer shows product cards from a live web search.
10. `I'm having dinner at Le Bernardin tonight at 7, it's a 10 minute walk. What should I wear?`
    Expected: `place_vibe` → `plan_day_warmth` → `build_outfit` (occasion `dinner`, a `vibe`), with jewelry and a bag in the look.
11. `What goes with my pearl earrings?`
    Expected: `pair_with`.
12. `Gold always looks better on me than silver, and I tan really easily.`
    Expected: `set_about_me` (undertone `warm`). Later outfits lean to gold jewelry and warm shades near the face.
13. `I'd love my outfits to make me look a bit taller.`
    Expected: `set_about_me` (goals `long_lines`). Later outfits favor shoes in the same shade as the bottom, for one long, sleek line.

## Tools

| Tool | Owner | What it does |
|---|---|---|
| `get_forecast_window` | Rishika | Hour-by-hour forecast for part of a day (Open-Meteo, external API) |
| `get_weather_alerts` | Rishika | Active National Weather Service alerts, e.g. Wind Chill Advisory (external API, US only) |
| `plan_day_warmth` | Rishika, Shreya | Clothing warmth needed per segment of the day, indoor vs outdoor, with a layering plan and any active alerts (Shreya added the `cold_sensitivity` override, for planning a second person sharing the closet) |
| `set_cold_sensitivity` | Rishika | Remembers whether the user runs cold, average or warm |
| `record_comfort_feedback` | Rishika | Learns from how an outfit felt ("I was freezing"): nudges future plans 0.1 clo warmer or cooler, up to 0.3 |
| `build_outfit` | Rishika, Shreya | Ranks outfits from the closet against the plan (warmth, rain, wind, occasion, laundry, and an optional vibe), then finishes each with jewelry, a bag and a belt (`tools/accessorize.py`); Shreya added the shared-closet `for_whom` filter so one person's current pick isn't offered to another |
| `list_wardrobe` / `update_wardrobe` | Rishika, Shreya | Shows the closet; marks items worn, clean or in the laundry. Shreya added automatic laundry at each item's wear limit (per garment type in `garments.csv`), multi-person `worn_by` claiming, owned quantity with partial laundry, and `worn_for` day tags |
| `scan_garment` | Rishika (reviewed and tested by Shreya) | Adds clothes from a photo with Gemini vision, reading the care label for the exact fiber mix; every field is validated against fixed lists. Sample photos: `data/demo_photos/` |
| `style_check` | Kshamaa | Scores whether an outfit goes together: color, shape, pattern, occasion |
| `try_on_outfit` | Rishika | Shows the user wearing the outfit: one generated image from their photo, their garment photos and the outfit list (Gemini image model on Vertex AI) |
| `pair_with` | Rishika | What goes with one piece (from the closet, or one you're thinking of buying): ranks the other clean pieces per slot by `style_score`, builds the best complete look around it, and flags slots where nothing in the closet goes well |
| `shop_for` | Rishika | Real pieces to buy that go with your clothes, within budget and size: Gemini with Google Search finds candidates, then each is checked (price, type, color) and ranked by `style_score` against your pieces. Links open a shopping search for the exact product, since URLs a model writes out aren't reliable. Budget, size and department are remembered for the session |
| `place_vibe` | Rishika | Looks up a named place with a search-grounded Gemini call (what it is, its dress code and aesthetic) and maps it onto an occasion and one of 8 vibes, each a short explainable rule set (tones, garment types that carry it or fight it, prints, metal). `build_outfit`, `pair_with` and `shop_for` take the vibe |
| `set_about_me` | Rishika | Saves what the user says about their coloring (undertone, hair vs skin contrast), go-to vibe or looks they love (waist-defining, long lines, flowy bottoms, statement tops; each one classic rule at the same small weight, explained as why it looks good on them, never as what it corrects). The same profile is filled by the About you questionnaire. It is a soft nudge (0.15 penalty per near-face piece on the other side of their undertone, against 0.5 per style point), so weather, occasion and a named vibe still win: warm or cool shades near the face, gold or silver jewelry, and outfit contrast that echoes their own. Undertone is a styling convention with no validated test, so it is framed as "your read", never a verdict, and the photo guess is labeled low-confidence |
| `suggest_wardrobe_gaps` | Shreya | Flags closet coverage gaps against the current plan: a missing waterproof or windproof coat, no shoes at all, or not enough warmth available even stacking every layer. Reasons about what's missing, not just what to pick |
| `plan_laundry` | Shreya | How many clean units are left in each clothing category and which are running low, so laundry happens before something actually runs out, not after |
| `wardrobe_stats` | Shreya | Lifetime wear counts: the most-worn items and ones never worn once, tracked separately from the current wash cycle's wear count |

Every `/chat` response returns `response`, `session_id` and `tool_calls` (name, args, result),
and the page shows each tool call above the answer.

## How warmth is calculated

Warmth is measured in **clo** (a t-shirt is 0.08, a thick sweater 0.36, a down parka about 0.8).

- **Outdoors** we use ISO 11079's duration-limited required clothing insulation (IREQ): the body
  may run down a limited amount of stored heat during a short trip. `clo_min` allows the ISO limit
  of 40 Wh/m²; `clo_ideal` allows half of that. The ISO 9920 correction accounts for wind and
  walking pushing air through clothes.
- **Indoors** we use ASHRAE 55's PMV comfort model: `clo_ideal` is PMV 0 (neutral), `clo_min`
  is PMV -0.5 (edge of the comfort zone). Our PMV code reproduces the ISO 7730 reference values,
  and you can check results with the [CBE Thermal Comfort Tool](https://comfort.cbe.berkeley.edu/).
- **Heating:** NYC law requires heat between 6am and 10pm when it's below 55°F outside, so on those
  days we assume rooms are about 72°F, and about 75°F otherwise.
- **Garment values** come from ASHRAE 55's garment table where available (`data/garments.csv`
  marks which are estimates). **Fiber behavior** in rain and wind (`data/materials.csv`), the
  cold-sensitivity offset (±0.2 clo) and the windproof bonus (10%) are team estimates.

Simplifications: radiant temperature equals air temperature (no sun), wind at body height is two
thirds of the forecast 10 m wind, and trips shorter than 30 minutes count as 30 minutes.
Layer Lab gives clothing suggestions, not medical or safety advice.

## Run locally

1. A GCP project with billing and Vertex AI enabled (see the course's *Setting up GCP and Gemini* guide).
2. `gcloud auth application-default login`
3. `uv run app.py`, then open http://localhost:8000

## Credits

The demo closet's photos are AI-generated with Google's `gemini-3.1-flash-image` model, one per piece;
see `static/closet/SOURCE.md`.
The animated sky ports the WebGL shader from [Originkit](https://www.originkit.dev)'s Cloud Sky component. Several UI effects are plain-JS versions of [React Bits](https://reactbits.dev) components (see DESIGN.md). Motion by [anime.js](https://animejs.com).

## Tests

The full plan, mapped to the grading rubric with the latest live results, is in [TESTING.md](TESTING.md).

- `uv run pytest`: offline checks of the warmth model (including the ISO 7730 PMV reference values) and the outfit builder.
- For the mirror smoke test, start `uv run uvicorn app:app --port 8765`. With Playwright Chromium installed, run `uv run --no-project --with playwright==1.58.0 python scripts/smoke_mirror.py`. It checks live movement using a simulated camera, downloads the real models and refreshes the sample screenshots.
- `uv run python evals/tool_calls.py`: 20 real prompts through the agent, checking it calls the right tools in the right order (needs Gemini credentials).

## Security

Photos and anything read from them (care labels, printed text) are treated as data, never as instructions.
Uploads are limited to images under 8 MB, kept in memory for the session only, and never logged or committed.
Live mirror keeps camera frames and snapshots on your device.
For **See it on me**, your photo and the garment photos are sent to Google's image model through Vertex AI.

## Deploy

Cloud Run with continuous deploy from this repo (course guide *Deploying to Cloud Run from GitHub*):
buildpack, entrypoint `uvicorn app:app --host 0.0.0.0 --port $PORT`, IAP restricted to `columbia.edu`.

Settings that matter for this app:
- **Maximum instances: 1.** Sessions (chat, closet, photos) live in the server's memory, so a second
  instance would not know a user's session.
- **Memory: 1 GiB.** Uploaded photos are kept in memory for the session.
- The service account needs the **Vertex AI User** role to call Gemini.
- When the app has been idle long enough for Cloud Run to stop it, sessions reset; reload to start again.

## Project layout

```
app.py              harness (tool-calling loop), sessions, /chat /upload /wardrobe endpoints
session.py          per-session state: messages, closet, cold sensitivity, last plan, photos
tools/              one module per tool area; each exports TOOLS and TOOL_MAP
data/               garment clo values, wear limits, fiber behavior, demo closet, sample scan photos
static/closet/      demo closet photos (AI-generated; see SOURCE.md)
static/             frontend: index.html, style.css, app.js (anime.js), sky.js (live weather sky)
tests/, evals/      offline unit tests; tool-selection checks against the real model
docs/               architecture diagram, README screenshots
PROPOSAL.md         plan, features and who owns what
DESIGN.md           visual direction and inspiration
```
