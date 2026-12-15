// Layer Lab frontend: chat on the left, your day / layers / closet on the right, a live sky behind.
// Motion uses anime.js v4 (window.anime). Effects are plain-JS versions of ideas from
// reactbits.dev and originkit.dev: variable-proximity text, rotating text, blur-in text,
// spotlight + tilt cards, click sparks.

const $ = (sel) => document.querySelector(sel);
const messagesEl = $("#messages");
const inputEl = $("#user-input");
const sendEl = $("#send");
const fileEl = $("#file-input");
const attachmentsEl = $("#attachments");

const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const finePointer = window.matchMedia("(pointer: fine)").matches;
const A = !reduceMotion && window.anime?.animate ? window.anime : null;

let sessionId = null;
let pending = []; // uploaded photos not yet sent: {id, url}
// Every build_outfit result seen this conversation, keyed by `${forWhom}||${day}` so the panel
// can stack one card per day (and, once more than one person is in play, filter by person)
// instead of only ever showing the most recent call.
let outfitEntries = new Map(); // key -> { key, forWhom, day, outfit, optionIndex, shown }
let activePerson = null; // whose day-stack "Your layers" shows, once more than one person is in play
let focusedEntryKey = null; // which entry highlightCloset/#me-try act on: the most recently updated one
let closetItems = [];
let shownPlan = null; // what the panels last animated, so a refresh doesn't replay
let closetShown = false;
let catalog = null; // garment types and fibers for the Add clothes form
let personPhotoId = null;
const photoUrl = (id) => `/image/${encodeURIComponent(sessionId)}/${encodeURIComponent(id)}`;

const LOADING = ["Checking the forecast", "Working out warmth", "Going through your closet", "Layering it up"];
const LOADING_PAIR = ["Pulling out the piece", "Trying it with everything", "Checking colors and shapes", "Picking the look"];
const LOADING_SHOP = ["Searching the shops", "Checking prices", "Matching it to your closet", "Sorting the best ones"];
const LOADING_TRYON = ["Getting your photo", "Dressing you in the outfit", "Painting the preview", "Almost there"];
const PHRASES = ["walk to class.", "bus stop at 6pm.", "three-hour lecture.", "first snow.", "subway platform.", "8am interview."];

// ---------- Small helpers ----------

// "Start a session for someone else" opens /?fresh=1 in a new tab. A plain new tab would share
// this origin's localStorage and so inherit the SAME session id, defeating the point; a tab
// opened this way instead keeps its session id in sessionStorage, which is tab-scoped and never
// touches (or is touched by) the original tab's localStorage entry.
const sessionBackingStore = new URLSearchParams(location.search).has("fresh") ? sessionStorage : localStorage;

function store(key, value) {
    try {
        value === null ? sessionBackingStore.removeItem(key) : sessionBackingStore.setItem(key, value);
    } catch (e) { /* storage can be blocked; the page still works */ }
}
function load(key) {
    try { return sessionBackingStore.getItem(key); } catch (e) { return null; }
}

function escapeHtml(text) {
    return String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

// Just enough markdown for the model's answers: paragraphs, bullet lists, **bold**.
// Headings (#..######), horizontal rules (---), and up to one level of nested bullets (2+ spaces
// of indent), on top of the original flat-bullet/paragraph/bold support. A multi-day or
// multi-person answer naturally wants "Person: intro" as a top-level bullet with that person's
// own details indented under it, and the model's own section headers (e.g. "### Today") need
// somewhere to go other than literal "###" text in the middle of a chat bubble.
function renderMarkdown(text) {
    // Bold first, then italic: by the time the italic pass runs, every ** pair is already
    // consumed into <strong>, so any * left really is a single-asterisk italic marker, not the
    // first half of a ** that got mis-split. Without this, a reply using *italic* (e.g. a quiet
    // aside in parentheses) showed the literal asterisks instead of being styled.
    const inline = (s) => escapeHtml(s)
        .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
        .replace(/\*(.+?)\*/g, "<em>$1</em>");
    const html = [];
    let topItems = null; // open top-level <li> strings for the current list
    let subItems = null; // open nested <li> strings for the current top-level item

    const closeSub = () => {
        if (subItems && topItems && topItems.length) {
            const nested = `<ul>${subItems.join("")}</ul>`;
            topItems[topItems.length - 1] = topItems[topItems.length - 1].replace(/<\/li>$/, `${nested}</li>`);
        }
        subItems = null;
    };
    const closeTop = () => {
        closeSub();
        if (topItems) { html.push(`<ul>${topItems.join("")}</ul>`); topItems = null; }
    };

    for (const raw of (text || "").split("\n")) {
        const indent = (raw.match(/^[ \t]*/)[0] || "").replace(/\t/g, "  ").length;
        const trimmed = raw.trim();
        const heading = trimmed.match(/^(#{1,6})\s+(.*)/);
        const bullet = trimmed.match(/^[-*•]\s+(.*)/);
        const hr = /^(-{3,}|\*{3,}|_{3,})$/.test(trimmed);

        if (heading) {
            closeTop();
            // One consistent heading style regardless of #-depth: a chat bubble is too small for
            // six distinct visual tiers, and the model only ever uses headings as simple section
            // breaks (e.g. "### Today").
            html.push(`<h4>${inline(heading[2])}</h4>`);
            continue;
        }
        if (hr) { closeTop(); html.push("<hr>"); continue; }
        if (bullet) {
            if (indent >= 2 && topItems && topItems.length) {
                subItems = subItems || [];
                subItems.push(`<li>${inline(bullet[1])}</li>`);
            } else {
                closeSub();
                topItems = topItems || [];
                topItems.push(`<li>${inline(bullet[1])}</li>`);
            }
            continue;
        }
        closeTop();
        if (trimmed) html.push(`<p>${inline(trimmed)}</p>`);
    }
    closeTop();
    return html.join("");
}

// Thermal color for a clo need: little clothing needed = warm amber, a lot = cold blue.
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
function hexRgb(h) { return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)); }
function thermal(clo) {
    const stops = [[0, cssVar("--hot")], [0.9, cssVar("--warm")], [1.6, cssVar("--cool")], [2.6, cssVar("--cold")]];
    for (let i = 1; i < stops.length; i++) {
        if (clo <= stops[i][0] || i === stops.length - 1) {
            const [x0, c0] = stops[i - 1], [x1, c1] = stops[i];
            const k = Math.max(0, Math.min(1, (clo - x0) / (x1 - x0)));
            const a = hexRgb(c0), b = hexRgb(c1);
            return `rgb(${a.map((v, j) => Math.round(v + (b[j] - v) * k)).join(",")})`;
        }
    }
}
function textOn(hex) {
    if (!/^#[0-9a-f]{6}$/i.test(hex || "")) return "#fff";
    const [r, g, b] = hexRgb(hex).map((v) => v / 255);
    return 0.299 * r + 0.587 * g + 0.114 * b > 0.62 ? "#0e1a2b" : "#ffffff";
}

// Simple garment silhouettes, filled with the item's color.
const SHAPES = {
    base_top: "M13 8 L6 13 L9 18 L13 16 L13 34 L27 34 L27 16 L31 18 L34 13 L27 8 Q20 12 13 8Z",
    mid_top: "M13 7 L5 14 L8 21 L13 18 L13 35 L27 35 L27 18 L32 21 L35 14 L27 7 Q20 11 13 7Z",
    outer: "M13 5 L5 12 L8 31 L13 29 L13 37 L27 37 L27 29 L32 31 L35 12 L27 5 L20 13Z",
    bottom: "M12 5 L28 5 L30 36 L22 36 L20 15 L18 36 L10 36Z",
    skirt: "M13 6 L27 6 L32 35 L8 35Z",
    one_piece: "M15 4 L25 4 L24 13 L31 36 L9 36 L16 13Z",
    legwear: "M14 5 L26 5 L25 36 L21 36 L20 14 L19 36 L15 36Z",
    socks: "M15 6 L23 6 L23 26 L31 28 L31 34 L15 34Z",
    shoes: "M6 25 L17 25 L19 19 L24 19 L25 25 Q34 26 34 31 L6 31Z",
    head: "M8 25 Q8 9 20 9 Q32 9 32 25Z M7 25 L33 25 L33 31 L7 31Z",
    hands: "M12 36 L12 18 L14 10 L17 10 L17 17 L18 8 L21 8 L21 17 L22 9 L25 9 L25 18 L27 12 L30 13 L28 26 L27 36Z",
    neck: "M8 10 Q20 18 32 10 L32 16 Q20 24 8 16Z M22 18 L27 36 L21 36 L18 20Z",
    jewelry: "M8 7 Q20 31 32 7 L29 7 Q20 26 11 7Z M16 29 A4 4 0 1 0 24 29 A4 4 0 1 0 16 29Z",
    bag: "M8 16 L32 16 L34 35 L6 35Z M14 16 L14 12 Q14 6 20 6 Q26 6 26 12 L26 16 L23 16 L23 12 Q23 9 20 9 Q17 9 17 12 L17 16Z",
    belt: "M3 17 L37 17 L37 23 L3 23Z M15 14 L25 14 L25 26 L15 26Z",
};
function garmentSvg(item) {
    const isSkirt = /skirt/.test(item.garment_type || "");
    const path = SHAPES[isSkirt ? "skirt" : item.slot] || SHAPES.base_top;
    return `<svg viewBox="0 0 40 40" aria-hidden="true"><path d="${path}" fill="${item.color || "#cccccc"}" stroke="currentColor" stroke-opacity="0.25" stroke-width="1"/></svg>`;
}

// ---------- Motion helpers ----------

// Wait for an animation, but never much longer than it should take. Browsers pause animations in
// a background tab; sending a message or leaving the intro must still go through there.
function finish(animation, ms) {
    return Promise.race([animation, new Promise((resolve) => setTimeout(resolve, ms))]);
}

// anime.js v4 animates CSS properties through the native Web Animations API by default.
// Safari's implementation of it is far stricter than Chrome's about malformed keyframe
// values (NaN clo numbers, a stale computed custom property) and throws where Chrome
// silently no-ops. Animation is decoration, not data: never let it take the chat response
// or a render down with it, so every animate call in this file goes through this instead.
function safeAnimate(...args) {
    if (!A) return undefined;
    try {
        return A.animate(...args);
    } catch (e) {
        console.warn("Layer Lab: skipped an animation that the browser rejected:", e.message);
        return undefined;
    }
}

function enter(targets, { delay = 60, y = 12, blur = 0, duration = 620 } = {}) {
    if (!A) return;
    const params = { opacity: { from: 0 }, translateY: { from: y }, duration, delay: A.stagger(delay), ease: "outExpo" };
    if (blur) params.filter = { from: `blur(${blur}px)`, to: "blur(0px)" };
    safeAnimate(targets, params);
}

function countUp(el) {
    const to = parseFloat(el.textContent);
    if (!A || Number.isNaN(to)) return;
    const state = { v: 0 };
    safeAnimate(state, { v: to, duration: 1100, ease: "outExpo", onUpdate: () => { el.textContent = state.v.toFixed(2); } });
}

function splitChars(el, text) {
    el.textContent = "";
    for (const ch of text) {
        const span = document.createElement("span");
        span.className = "ch";
        span.textContent = ch;
        el.appendChild(span);
    }
    return el.querySelectorAll(".ch");
}

// Wrap each word of an element's text in a span, keeping <strong>, lists and paragraphs.
function splitWords(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const node of nodes) {
        const frag = document.createDocumentFragment();
        for (const part of node.textContent.split(/(\s+)/)) {
            if (!part) continue;
            if (/^\s+$/.test(part)) { frag.appendChild(document.createTextNode(part)); continue; }
            const span = document.createElement("span");
            span.className = "w";
            span.textContent = part;
            frag.appendChild(span);
        }
        node.replaceWith(frag);
    }
    return root.querySelectorAll(".w");
}

// Spotlight + tilt: CSS reads --mx/--my (spotlight) and --rx/--ry (tilt).
function attachSpotlight(el, tilt = 0) {
    if (!finePointer || reduceMotion) return;
    el.addEventListener("pointermove", (e) => {
        const r = el.getBoundingClientRect();
        const x = e.clientX - r.left, y = e.clientY - r.top;
        el.style.setProperty("--mx", `${x}px`);
        el.style.setProperty("--my", `${y}px`);
        if (tilt) {
            el.style.setProperty("--ry", `${((x / r.width) - 0.5) * tilt}deg`);
            el.style.setProperty("--rx", `${(0.5 - (y / r.height)) * tilt}deg`);
        }
    });
    el.addEventListener("pointerleave", () => {
        el.style.setProperty("--rx", "0deg");
        el.style.setProperty("--ry", "0deg");
    });
}

// Click spark (reactbits' Click Spark): a burst of short lines from the click point.
function spark(x, y) {
    if (!A) return;
    for (let i = 0; i < 10; i++) {
        const s = document.createElement("span");
        s.className = "spark";
        s.style.left = `${x}px`;
        s.style.top = `${y}px`;
        const angle = (i / 10) * 360;
        s.style.rotate = `${angle}deg`;
        document.body.appendChild(s);
        const rad = (angle - 90) * Math.PI / 180;
        safeAnimate(s, {
            translateX: Math.cos(rad) * 34, translateY: Math.sin(rad) * 34,
            scaleY: { from: 1, to: 0 }, opacity: { from: 1, to: 0 },
            duration: 520, ease: "outQuart", onComplete: () => s.remove(),
        });
    }
}

// ---------- Hero: variable-proximity heading + rotating phrase ----------

let heroReady = false;
function setupHero() {
    if (heroReady) return;
    heroReady = true;
    const pressure = document.querySelector(".pressure");
    const rotator = $("#rotator");
    if (!pressure) return;
    const chars = [...splitChars(pressure, pressure.dataset.text)];
    let phrase = 0;
    splitChars(rotator, PHRASES[0]);

    if (A) {
        safeAnimate(chars, { opacity: { from: 0 }, translateY: { from: "0.4em" }, filter: { from: "blur(10px)", to: "blur(0px)" },
            duration: 900, delay: A.stagger(35), ease: "outExpo" });
        safeAnimate(rotator.querySelectorAll(".ch"), { opacity: { from: 0 }, translateY: { from: "0.5em" },
            duration: 800, delay: A.stagger(25, { start: 420 }), ease: "outExpo" });
        enter(".hero .lede, .hero .prompt", { delay: 70, y: 16, duration: 800 });
        enter(".mark i", { delay: 90, y: 0 });
        safeAnimate(".mark i", { scaleX: { from: 0 }, duration: 900, delay: A.stagger(90), ease: "outExpo" });
    }

    // Letters get heavier and softer as the pointer approaches (Fraunces variable axes).
    if (finePointer && !reduceMotion) {
        let px = -9999, py = -9999, queued = false;
        const update = () => {
            queued = false;
            for (const ch of chars) {
                const r = ch.getBoundingClientRect();
                const d = Math.hypot(px - (r.left + r.width / 2), py - (r.top + r.height / 2));
                const k = Math.max(0, 1 - d / 240);
                ch.style.fontVariationSettings = `"wght" ${Math.round(400 + 500 * k)}, "opsz" 144, "SOFT" ${Math.round(30 + 70 * k)}`;
            }
        };
        const hero = $("#intro");
        hero.addEventListener("pointermove", (e) => {
            px = e.clientX; py = e.clientY;
            if (!queued) { queued = true; requestAnimationFrame(update); }
        });
        hero.addEventListener("pointerleave", () => { px = py = -9999; requestAnimationFrame(update); });
    }

    // Rotating phrase: old letters lift out, new ones rise in.
    setInterval(() => {
        if (!document.body.contains(rotator)) return;
        phrase = (phrase + 1) % PHRASES.length;
        if (!A) { rotator.textContent = PHRASES[phrase]; return; }
        safeAnimate(rotator.querySelectorAll(".ch"), {
            opacity: { to: 0 }, translateY: { to: "-0.45em" }, filter: { to: "blur(6px)" },
            duration: 380, delay: A.stagger(14), ease: "inQuad",
            onComplete: () => {
                const next = splitChars(rotator, PHRASES[phrase]);
                safeAnimate(next, { opacity: { from: 0 }, translateY: { from: "0.5em" }, filter: { from: "blur(6px)", to: "blur(0px)" },
                    duration: 700, delay: A.stagger(20), ease: "outExpo" });
            },
        });
    }, 2800);

    document.querySelectorAll(".prompt").forEach((p) => {
        attachSpotlight(p);
        p.addEventListener("click", () => sendMessage(p.querySelector(".txt").textContent));
    });
}

// ---------- Live conditions -> sky ----------

// The phone's browser bar takes the scene's color: the dark room at the intro, then day or night sky.
function setChromeColor() {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) return;
    meta.content = document.body.classList.contains("at-portal") ? "#1c1814"
        : document.documentElement.dataset.theme === "dark" ? "#0b1424" : "#2f72d6";
}

async function loadConditions() {
    try {
        const res = await fetch("/conditions");
        if (!res.ok) throw new Error();
        const c = await res.json();
        $("#now").textContent = `${c.temp_f}°F in ${c.location} right now · feels ${c.feels_like_f}°F · wind ${c.wind_mph} mph`;
        const portalTemp = $("#portal-temp");
        if (portalTemp) portalTemp.textContent = `${c.temp_f}°F · ${c.location}`;
        const isNight = c.is_day === false;
        document.documentElement.dataset.theme = isNight ? "dark" : "light";
        setChromeColor();
        window.Sky?.set({
            night: isNight,
            mode: c.snow ? "snow" : c.rain ? "rain" : "calm",
            warmth: (c.temp_f - 15) / 65,
            wind: c.wind_mph / 25,
        });
    } catch (e) {
        $("#now").textContent = "New York · live weather unavailable";
    }
}

function skyFromPlan(plan) {
    const s = plan.summary || {};
    window.Sky?.set({
        mode: s.snow_expected ? "snow" : s.rain_expected ? "rain" : "calm",
        warmth: s.outdoor_clo_ideal != null ? 1 - (s.outdoor_clo_ideal - 0.3) / 2.4 : undefined,
        wind: (s.max_wind_mph || 0) / 25,
    });
}

// ---------- Session + closet ----------

async function refresh() {
    const qs = sessionId ? `?session_id=${encodeURIComponent(sessionId)}` : "";
    const res = await fetch(`/wardrobe${qs}`);
    const data = await res.json();
    sessionId = data.session_id;
    store("layerlab-session", sessionId);
    closetItems = data.items;
    renderSensitivity(data.cold_sensitivity);
    renderDay(data.last_plan);
    renderCloset(data.last_outfit || []);
    renderOutfit();
    personPhotoId = data.person_photo_id;
    renderMe();
    renderCoverage();
    return data;
}

// How cold the user runs is set in About you; kept here so the form opens on the current value.
let coldLevel = "average";
function renderSensitivity(level) {
    if (level) coldLevel = level;
}

// The closet in sections, with tabs to jump to one.
const SECTIONS = [
    ["tops", "Tops", ["base_top"]],
    ["layers", "Knits & layers", ["mid_top"]],
    ["outerwear", "Coats & jackets", ["outer"]],
    ["bottoms", "Bottoms", ["bottom"]],
    ["dresses", "Dresses", ["one_piece"]],
    ["shoes", "Shoes", ["shoes"]],
    ["extras", "Extras", ["legwear", "socks", "head", "neck", "hands"]],
    ["accessories", "Jewelry & bags", ["jewelry", "bag", "belt"]],
];
let closetSection = "all";
let lastSelected = [];

function closetCell(item, selectedIds) {
    const cell = document.createElement("div");
    cell.className = "item-cell";
    const btn = document.createElement("button");
    btn.className = `item ${item.status}${selectedIds.includes(item.id) ? " selected" : ""}${item.photo_url ? " has-photo" : ""}`;
    btn.dataset.id = item.id;
    const qty = item.qty ?? 1, dirty = item.qty_in_laundry ?? 0;
    const wearNote = item.wear_limit ? ` · worn ${item.wears}/${item.wear_limit}` : "";
    const wornByNote = item.worn_by ? ` · worn by ${item.worn_by} right now` : "";
    const wornForNote = item.worn_for ? ` for ${item.worn_for}` : "";
    const tapNote = qty > 1 ? ` Tap to send 1 to the laundry.` : ` Tap to toggle laundry.`;
    btn.title = `${item.name}: ${item.status.replace("_", " ")}${wearNote}${wornByNote}${wornForNote}.${tapNote}`;
    const visual = item.photo_url ? `<img class="photo" src="${item.photo_url}" alt="" loading="lazy">` : garmentSvg(item);
    const tags = [];
    if (item.worn_by) tags.push(`<span class="tag tag-person">${escapeHtml(item.worn_by)}</span>`);
    if (item.worn_for) tags.push(`<span class="tag tag-day">${escapeHtml(item.worn_for)}</span>`);
    const tagRow = tags.length ? `<div class="item-tags">${tags.join("")}</div>` : "";
    // Owning more than one: the count sits in a bubble on the corner, and a line under the name
    // says how many are clean once some are in the laundry.
    const qtyBubble = qty > 1 ? `<span class="qty-bubble" aria-label="You own ${qty}">${qty}</span>` : "";
    const qtyBadge = qty > 1 && dirty ? `<span class="qty-note">${qty - dirty} of ${qty} clean</span>` : "";
    btn.innerHTML = `${tagRow}${qtyBubble}${visual}<div>${escapeHtml(item.name)}</div>${qtyBadge}<span class="clo">${item.clo > 0 ? `${item.clo} clo` : "finishing"}</span>`;
    btn.addEventListener("click", () => { if (!btn.dataset.swiped) toggleLaundry(item, btn); });
    attachSwipe(btn, item);
    attachSpotlight(btn, 14);
    cell.appendChild(btn);

    if (qty > 1 && dirty > 0) {
        const undo = document.createElement("button");
        undo.type = "button";
        undo.className = "laundry-undo";
        undo.setAttribute("aria-label", `Take one ${item.name} out of the laundry`);
        undo.textContent = "−";
        undo.addEventListener("click", (e) => { e.stopPropagation(); unlaundry(item); });
        cell.appendChild(undo);
    }

    // Ask the agent what goes with this piece.
    const pair = document.createElement("button");
    pair.type = "button";
    pair.className = "pair-btn";
    pair.title = `What goes with ${item.name}?`;
    pair.setAttribute("aria-label", `What goes with ${item.name}?`);
    pair.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="12" r="5"/><circle cx="15" cy="12" r="5"/></svg><span>Pair</span>`;
    pair.addEventListener("click", (e) => {
        e.stopPropagation();
        document.querySelector(".chat")?.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
        sendMessage(`What goes well with my ${item.name}?`);
    });
    cell.appendChild(pair);

    if (item.user_added) {
        const rm = document.createElement("button");
        rm.className = "rm";
        rm.type = "button";
        rm.setAttribute("aria-label", `Remove ${item.name}`);
        rm.textContent = "×";
        rm.addEventListener("click", () => removeItem(item, cell));
        cell.appendChild(rm);
    }
    if ((item.slot === "one_piece" || isShirt(item)) && item.cutout_url) {
        const live = document.createElement("button");
        live.type = "button";
        live.className = "live-try";
        live.textContent = "Try live";
        live.setAttribute("aria-label", `Try live: ${item.name}`);
        live.addEventListener("click", () => openMirror([item]));
        cell.appendChild(live);
    }
    return cell;
}

function renderCloset(selectedIds) {
    lastSelected = selectedIds;
    const el = $("#closet"), tabs = $("#closet-tabs");
    el.innerHTML = "";
    tabs.innerHTML = "";
    // Your own clothes first within each section, then the demo closet.
    const ordered = [...closetItems].sort((a, b) => (b.user_added ? 1 : 0) - (a.user_added ? 1 : 0));
    const groups = SECTIONS.map(([key, label, slots]) => ({ key, label, items: ordered.filter((i) => slots.includes(i.slot)) }));
    const other = ordered.filter((i) => !SECTIONS.some(([, , slots]) => slots.includes(i.slot)));
    if (other.length) groups[groups.length - 1].items.push(...other);
    const filled = groups.filter((g) => g.items.length);
    if (!filled.some((g) => g.key === closetSection)) closetSection = "all";

    for (const tab of [{ key: "all", label: "All", items: ordered }, ...filled]) {
        if (filled.length < 2 && tab.key !== "all") continue;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.setAttribute("role", "tab");
        btn.setAttribute("aria-selected", String(tab.key === closetSection));
        btn.innerHTML = `${tab.label} <span>${tab.items.length}</span>`;
        btn.addEventListener("click", () => { closetSection = tab.key; renderCloset(lastSelected); });
        tabs.appendChild(btn);
    }
    tabs.hidden = filled.length < 2;

    for (const group of filled) {
        if (closetSection !== "all" && closetSection !== group.key) continue;
        const section = document.createElement("section");
        section.className = "closet-section";
        if (closetSection === "all" && filled.length > 1) {
            const worn = group.items.filter((i) => selectedIds.includes(i.id)).length;
            section.innerHTML = `<h3>${group.label} <span>${group.items.length}${worn ? ` · ${worn} in today's outfit` : ""}</span></h3>`;
        }
        const grid = document.createElement("div");
        grid.className = "closet-grid";
        for (const item of group.items) grid.appendChild(closetCell(item, selectedIds));
        section.appendChild(grid);
        el.appendChild(section);
    }
    if (!closetShown && closetItems.length) {
        closetShown = true;
        if (A) safeAnimate("#closet .item", { opacity: { from: 0 }, scale: { from: 0.85 }, duration: 700,
            delay: A.stagger(22, { grid: [3, Math.ceil(closetItems.length / 3)], from: "first" }), ease: "outExpo" });
    }
}

async function removeItem(item, cell) {
    if (A) await finish(safeAnimate(cell, { opacity: 0, scale: 0.8, duration: 300, ease: "inQuad" }), 500);
    await fetch(`/wardrobe/item?session_id=${encodeURIComponent(sessionId)}&item_id=${encodeURIComponent(item.id)}`, { method: "DELETE" });
    await refresh();
}

// Swipe a closet card left to send it (or one of it) to the laundry, right to bring one back.
// Tapping still works; a swipe just says which way you mean.
const SWIPE_PX = 36;
function attachSwipe(btn, item) {
    let startX = 0, startY = 0, dx = 0, dragging = false;
    const reset = () => { btn.style.translate = ""; btn.style.rotate = ""; btn.classList.remove("swiping"); };
    btn.addEventListener("pointerdown", (e) => {
        if (e.button) return;
        startX = e.clientX; startY = e.clientY; dx = 0; dragging = true;
        delete btn.dataset.swiped;
    });
    btn.addEventListener("pointermove", (e) => {
        if (!dragging) return;
        dx = e.clientX - startX;
        if (Math.abs(dx) < 8 || Math.abs(e.clientY - startY) > Math.abs(dx)) return;  // a tap or a scroll
        btn.setPointerCapture?.(e.pointerId);
        btn.classList.add("swiping");
        const pull = Math.max(-60, Math.min(60, dx));
        btn.style.translate = `${pull}px 0`;
        btn.style.rotate = `${pull / 12}deg`;
        btn.dataset.swipe = dx < 0 ? "laundry" : "back";
    });
    const end = async () => {
        if (!dragging) return;
        dragging = false;
        const swiped = btn.classList.contains("swiping") && Math.abs(dx) >= SWIPE_PX;
        if (btn.classList.contains("swiping")) btn.dataset.swiped = "1";  // the click that follows is not a tap
        reset();
        if (!swiped) return;
        const qty = item.qty ?? 1, dirty = item.qty_in_laundry ?? 0;
        if (dx < 0) {
            if (item.status === "in_laundry") return;  // nothing clean left to send
            await setLaundry(item, "in_laundry");
        } else if (qty > 1 && dirty > 0) {
            await unlaundry(item);
        } else if (item.status === "in_laundry") {
            await setLaundry(item, "clean");
        }
    };
    btn.addEventListener("pointerup", end);
    btn.addEventListener("pointercancel", () => { dragging = false; reset(); });
}

async function setLaundry(item, status) {
    await fetch("/wardrobe/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: sessionId, item_ids: [item.id], status }),
    });
    await refresh();
}

async function toggleLaundry(item, btn) {
    const qty = item.qty ?? 1;
    const status = qty > 1 ? "in_laundry" : (item.status === "in_laundry" ? "clean" : "in_laundry");
    if (A) await finish(safeAnimate(btn, { scale: [1, 0.9, 1], duration: 380, ease: "outQuad" }), 600);
    await fetch("/wardrobe/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: sessionId, item_ids: [item.id], status }),
    });
    await refresh();
}

async function unlaundry(item) {
    await fetch("/wardrobe/unlaundry", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: sessionId, item_id: item.id }),
    });
    await refresh();
}

// ---------- Your day: thermal ribbon ----------

const SETTING = { outdoors: "Outside", indoors: "Indoors", transit: "Subway / bus" };
const ACTIVITY = { sitting: "Sitting", standing: "Standing", walking: "Walking", biking: "Biking" };

function renderDay(plan) {
    const el = $("#day");
    if (!plan) {
        el.className = "empty";
        el.textContent = "Describe your day and it maps out here, coldest stretches in blue.";
        $("#day-meta").textContent = "";
        return;
    }
    el.className = "";
    $("#day-meta").textContent = `${plan.location} · ${plan.date}`;
    const alerts = (plan.active_alerts || []).map((a) =>
        `<div class="alert"><strong>${escapeHtml(a.event)}</strong><span>${escapeHtml(a.headline || "")}</span></div>`).join("");
    const bands = plan.segments.map((s) => `
        <div class="band ${s.setting === "outdoors" ? "" : "inside"}" style="flex:${Math.max(s.minutes, 15)} 1 0;background-color:${thermal(s.clo_ideal)}"
             title="${s.start} · ${SETTING[s.setting]} · needs ${s.clo_min} to ${s.clo_ideal} clo">
            <time>${s.start}</time><span>${s.clo_ideal}</span>
        </div>`).join("");
    const rows = plan.segments.map((s) => {
        const cond = s.setting === "outdoors"
            ? `${s.temp_f}°F, feels ${s.feels_like_f}°F · ${s.wind_mph} mph wind${s.rain ? " · rain" : ""}${s.snow ? " · snow" : ""}`
            : `${s.temp_f}°F · ${s.note || ""}`;
        return `<li><time>${s.start}</time>
            <div><div class="what">${ACTIVITY[s.activity] || s.activity} ${SETTING[s.setting].toLowerCase()} · ${s.minutes} min</div><div class="cond">${escapeHtml(cond)}</div></div>
            <span class="need">${s.clo_min} to ${s.clo_ideal} clo</span></li>`;
    }).join("");
    el.innerHTML = `${alerts}<div class="ribbon">${bands}</div>
        <div class="legend"><span>warm</span><span class="scale"></span><span>cold</span></div>
        <ul class="segs">${rows}</ul>`;

    const key = JSON.stringify(plan);
    if (key !== shownPlan) {
        shownPlan = key;
        skyFromPlan(plan);
        if (A) {
            safeAnimate("#day .ribbon .band", { scaleX: { from: 0 }, opacity: { from: 0 }, duration: 900, delay: A.stagger(110), ease: "outExpo" });
            enter("#day .alert, #day .segs li", { delay: 70, y: 10 });
        }
    }
}

// ---------- Your layers: stack + thermometers ----------

const STACK_ORDER = ["outer", "mid_top", "base_top", "one_piece", "bottom", "legwear", "socks", "shoes"];
const SLOT_LABEL = { outer: "outer", mid_top: "mid", base_top: "base", one_piece: "dress", bottom: "bottom", legwear: "legs", socks: "socks", shoes: "shoes" };

function verdictClass(text) {
    if (/too cold|cool/.test(text)) return "cold";
    if (/too warm/.test(text)) return "warm";
    return "good";
}

function gauge(label, value, target, verdict) {
    const scale = 3;
    const pct = (v) => `${Math.min(100, (v / scale) * 100)}%`;
    return `<div class="gauge">
        <div class="tube"><div class="fill" style="--p:${pct(value)}"></div>${target != null ? `<div class="target" style="--t:${pct(target)}"></div>` : ""}</div>
        <div class="value num">${value}</div>
        <div class="label">${label}${target != null ? `<br>target ${target}` : ""}</div>
        <div class="verdict ${verdictClass(verdict)}">${escapeHtml(verdict)}</div>
    </div>`;
}

// Flex carousel of outfit suggestions (after reactbits' FlexCarousel: preset "liquid",
// intro "rise", squeeze 0.2, gap 12, focusOnClick, captions). Each card's "image" is the
// option's fabric stack in the clothes' real colors. The focused card drives the detail view.
const CAROUSEL = { focusGrow: 2.6, squeeze: 0.2, rise: 36 };

// Options usually share the coat, so lead with what differs: the dress, or top + bottom.
function optionTitle(option) {
    const find = (slot) => option.items.find((i) => i.slot === slot)?.name;
    return find("one_piece") || [find("base_top"), find("bottom")].filter(Boolean).join(" + ");
}
function optionSubtitle(option) {
    const outer = option.items.find((i) => i.slot === "outer")?.name;
    return `${outer ? `under the ${outer.toLowerCase()}` : "no coat"} · ${option.outdoor_clo} clo out`;
}

// One entry's carousel (its own build_outfit options, for one day and one person). Several of
// these can be on screen stacked at once, one per day-section, so everything here is scoped to
// the entry passed in rather than a single module-level "the" outfit.
function carousel(entry) {
    const byId = Object.fromEntries(closetItems.map((i) => [i.id, i]));
    return `<div class="flex-carousel" role="group" aria-label="Outfit suggestions">${entry.outfit.options.map((o, i) => {
        const worn = o.items.filter((x) => STACK_ORDER.includes(x.slot))
            .sort((a, b) => STACK_ORDER.indexOf(a.slot) - STACK_ORDER.indexOf(b.slot));
        const stripes = worn.map((x) => `<i style="background:${byId[x.id]?.color || "#ccc"};flex:${(x.clo + 0.08).toFixed(2)}"></i>`).join("");
        const key = ["outer", "mid_top", "one_piece", "base_top", "bottom", "shoes"]
            .map((sl) => o.items.find((x) => x.slot === sl)).filter(Boolean).slice(0, 4);
        const collage = key.some((x) => byId[x.id]?.photo_url)
            ? `<span class="fc-collage n${key.length}" aria-hidden="true">${key.map((x) => byId[x.id]?.photo_url
                ? `<img src="${byId[x.id].photo_url}" alt="">`
                : `<span style="background:${byId[x.id]?.color || "#ccc"}">${garmentSvg({ ...byId[x.id], slot: x.slot })}</span>`).join("")}</span>`
            : "";
        const on = i === entry.optionIndex;
        return `<button class="fc-card${on ? " is-focus" : ""}" data-i="${i}" aria-pressed="${on}" style="flex-grow:${on ? CAROUSEL.focusGrow : 1}">
            ${collage || `<span class="fc-swatch" aria-hidden="true">${stripes}</span>`}
            <span class="fc-index">${String(i + 1).padStart(2, "0")}</span>
            <span class="fc-caption"><b>${escapeHtml(optionTitle(o))}</b><small>${escapeHtml(optionSubtitle(o))}</small></span>
        </button>`;
    }).join("")}</div>`;
}

function focusCard(entry, index, section) {
    focusedEntryKey = entry.key;
    if (index === entry.optionIndex) {
        highlightCloset();
        return;
    }
    entry.optionIndex = index;
    const cards = [...section.querySelectorAll(".fc-card")];
    cards.forEach((c, i) => {
        const on = i === index;
        c.classList.toggle("is-focus", on);
        c.setAttribute("aria-pressed", String(on));
        if (!A) { c.style.flexGrow = on ? CAROUSEL.focusGrow : 1; return; }
        // "Liquid": a soft spring on the width, with a small squeeze on the others.
        const spring = A.createSpring ? A.createSpring({ stiffness: 140, damping: 13 }) : "outElastic(1, .75)";
        safeAnimate(c, { flexGrow: on ? CAROUSEL.focusGrow : 1, scaleY: on ? 1 : 1 - CAROUSEL.squeeze * 0.25, ease: spring, duration: 900 });
    });
    renderOptionDetail(entry, section, true);
    highlightCloset();
}

// Highlights the closet items for the entry most recently built or focused (not every stacked
// entry at once: with several days/people on screen, highlighting all of them together would
// just make the closet look selected everywhere and mean nothing).
function highlightCloset() {
    const entry = outfitEntries.get(focusedEntryKey) || [...outfitEntries.values()][0];
    const ids = entry?.outfit?.options?.[entry.optionIndex]?.items.map((i) => i.id) || [];
    document.querySelectorAll("#closet .item").forEach((el) => el.classList.toggle("selected", ids.includes(el.dataset.id)));
}

function renderOptionDetail(entry, section, animate) {
    const option = entry.outfit.options[entry.optionIndex];
    const byId = Object.fromEntries(closetItems.map((i) => [i.id, i]));
    const t = entry.outfit.targets;
    const worn = option.items.filter((i) => STACK_ORDER.includes(i.slot))
        .sort((a, b) => STACK_ORDER.indexOf(a.slot) - STACK_ORDER.indexOf(b.slot));
    const extras = option.items.filter((i) => !STACK_ORDER.includes(i.slot));
    const layers = worn.map((i) => {
        const color = byId[i.id]?.color || "#cccccc";
        const thumb = byId[i.id]?.photo_url ? `<img class="lthumb" src="${byId[i.id].photo_url}" alt="">` : "";
        return `<div class="layer" style="--c:${color};--on:${textOn(color)};min-height:${Math.round(26 + i.clo * 46)}px">
            ${thumb}${escapeHtml(i.name)}<span class="slot">${SLOT_LABEL[i.slot]}</span><small>${i.clo}</small></div>`;
    }).join("");

    const detail = section.querySelector(".option-detail");
    detail.innerHTML = `
        ${layers3d(option, byId)}
        <div class="fit-grid">
            <div>
                <div class="stack">${layers}</div>
                ${extras.length ? `<div class="extras">${extras.map((i) => `<span>${byId[i.id]?.photo_url ? `<img src="${byId[i.id].photo_url}" alt="">` : "+ "}${escapeHtml(i.name)}</span>`).join("")}</div>` : ""}
            </div>
            <div class="gauges">
                ${gauge("Outdoors", option.outdoor_clo, t.outdoor_clo_ideal, option.outdoors)}
                ${gauge("Indoors", option.indoor_clo, t.indoor_clo_ideal, option.indoors)}
            </div>
        </div>
        ${option.take_off_indoors.length ? `<p class="takeoff">Take off indoors: <b>${option.take_off_indoors.map(escapeHtml).join(", ")}</b></p>` : ""}
        ${option.notes.length ? `<ul class="notes">${option.notes.map((n) => `<li>${escapeHtml(n)}</li>`).join("")}</ul>` : ""}`;

    attachTurn(detail.querySelector(".l3d"));

    if (animate && A) {
        // Get dressed from the inside out: base layer first, coat last.
        safeAnimate(detail.querySelectorAll(".layer"), { opacity: { from: 0 }, translateY: { from: -18 }, scaleX: { from: 0.92 },
            duration: 700, delay: A.stagger(90, { from: "last" }), ease: "outBack(1.4)" });
        safeAnimate(detail.querySelectorAll(".tube .fill"), { scaleY: { from: 0 }, duration: 1200, delay: 200, ease: "outExpo" });
        detail.querySelectorAll(".num").forEach(countUp);
        enter(detail.querySelectorAll(".extras span, .takeoff, .notes li"), { delay: 50, y: 8 });
    }
}

// ---------- The outfit in 3D: each piece floats at its own depth, skin to coat ----------

// Where a slot sits on the figure: [top px, size px, depth px, sideways px]. Depth is what the
// drag reveals: base layers at the back, coat and scarf at the front.
const L3D = {
    head: [0, 62, 40, 0], neck: [44, 66, 170, 62], outer: [50, 150, 120, 0], mid_top: [56, 134, 60, 0],
    base_top: [62, 120, 0, 0], one_piece: [60, 176, 0, 0], hands: [168, 58, 120, -88],
    bottom: [168, 128, 10, 0], legwear: [176, 108, -40, 0], shoes: [286, 82, 24, 0], socks: [280, 60, -34, 0],
};
// Swiping left takes the outermost layer off, in this order; swiping right puts it back.
// What is left at the end is what you would be wearing indoors with the knit off too.
const PEEL_ORDER = ["neck", "hands", "head", "outer", "mid_top"];

function layers3d(option, byId) {
    const pieces = option.items.filter((i) => L3D[i.slot] && byId[i.id]?.photo_url);
    if (pieces.length < 2) return "";
    const cards = pieces.sort((a, b) => L3D[a.slot][2] - L3D[b.slot][2]).map((i) => {
        const [top, size, depth, side] = L3D[i.slot];
        return `<figure class="l3d-piece" data-name="${escapeHtml(i.name)}" data-slot="${i.slot}"
            style="top:${top}px;width:${size}px;height:${size}px;margin-left:${side - size / 2}px;--z:${depth}px">
            <img src="${byId[i.id].photo_url}" alt="${escapeHtml(i.name)}" draggable="false"></figure>`;
    }).join("");
    return `<div class="l3d" aria-label="The outfit's layers in 3D. Swipe left to take a layer off, right to put it back.">
        <div class="l3d-stage">${cards}</div>
        <button type="button" class="l3d-nav off" aria-label="Take off a layer">‹</button>
        <button type="button" class="l3d-nav on" aria-label="Put a layer back">›</button>
        <p class="l3d-hint"><span></span></p>
    </div>`;
}

function attachTurn(box) {
    if (!box) return;
    const stage = box.querySelector(".l3d-stage"), hint = box.querySelector(".l3d-hint span");
    // The pieces that can come off, outermost first.
    const piecesIn = (slotName) => [...box.querySelectorAll(`.l3d-piece[data-slot="${slotName}"]`)];
    const peelable = PEEL_ORDER.flatMap(piecesIn);
    // Shoes and trousers only come off when there is something underneath to show.
    if (piecesIn("socks").length) peelable.push(...piecesIn("shoes"));
    if (piecesIn("legwear").length) peelable.push(...piecesIn("bottom"));
    let off = 0, startX = null, dx = 0;

    const show = () => {
        peelable.forEach((piece, n) => piece.classList.toggle("off", n < off));
        box.querySelector(".l3d-nav.off").disabled = off >= peelable.length;
        box.querySelector(".l3d-nav.on").disabled = off === 0;
        // Turn a little further with each layer off, so the ones underneath come into view.
        stage.style.transform = `rotateX(-6deg) rotateY(${-34 + off * 9}deg)`;
        hint.textContent = !peelable.length ? "All one layer"
            : off === 0 ? "Swipe left to take off a layer"
            : `Off: ${peelable.slice(0, off).map((p) => p.dataset.name).join(", ")}`;
    };
    const peel = (step) => { off = Math.max(0, Math.min(peelable.length, off + step)); show(); };

    box.addEventListener("pointerdown", (e) => {
        if (e.button || e.target.closest(".l3d-nav")) return;
        startX = e.clientX; dx = 0;
        box.setPointerCapture?.(e.pointerId);
    });
    box.addEventListener("pointermove", (e) => {
        if (startX === null) return;
        dx = e.clientX - startX;
        // The stage leans with the finger so the swipe feels connected.
        stage.style.transform = `rotateX(-6deg) rotateY(${-34 + off * 9 + Math.max(-40, Math.min(40, dx)) * 0.35}deg)`;
        box.classList.add("turning");
    });
    const stop = () => {
        if (startX === null) return;
        startX = null;
        box.classList.remove("turning");
        if (Math.abs(dx) >= SWIPE_PX) peel(dx < 0 ? 1 : -1); else show();
    };
    box.addEventListener("pointerup", stop);
    box.addEventListener("pointercancel", stop);
    box.querySelector(".l3d-nav.off").addEventListener("click", () => peel(1));
    box.querySelector(".l3d-nav.on").addEventListener("click", () => peel(-1));
    show();
}

function dayLabel(day) {
    return day ? `For ${day}` : "";
}

// The side panel: one stacked <section> per day this conversation has planned, in the exact
// same carousel + detail style as before. Once more than one person is in play, a toggle filters
// which person's day-stack is shown (each person keeps their own days and their own focused
// option); with just one person and one day it renders exactly as it always did, just wrapped in
// one inert section.
function renderOutfit() {
    const el = $("#outfit");
    if (!outfitEntries.size) {
        el.className = "empty";
        el.textContent = "Your outfit appears here as a stack of layers, next to how warm it keeps you.";
        $("#outfit-meta").textContent = "";
        return;
    }
    el.className = "";
    const people = [...new Set([...outfitEntries.values()].map((e) => e.forWhom))];
    if (!people.includes(activePerson)) activePerson = people[0];
    const shown = people.length > 1 ? [activePerson] : people;
    const entries = [...outfitEntries.values()].filter((e) => shown.includes(e.forWhom)).sort((a, b) => a.day.localeCompare(b.day));

    const toggle = people.length > 1
        ? `<div class="person-toggle" role="tablist" aria-label="Whose layers to show">${people.map((p) =>
            `<button type="button" role="tab" aria-selected="${p === activePerson}" data-person="${escapeHtml(p)}">${escapeHtml(p)}</button>`).join("")}</div>`
        : "";

    const metaParts = entries.flatMap((e) => {
        const laundryNote = e.outfit.skipped_in_laundry.length ? `Skipped: ${e.outfit.skipped_in_laundry.join(", ")}` : "";
        const claimed = e.outfit.claimed_by_someone_else || [];
        const claimedNote = claimed.length ? `Claimed: ${claimed.join(", ")}` : "";
        return [laundryNote, claimedNote].filter(Boolean);
    });
    $("#outfit-meta").textContent = metaParts.join(" · ");

    const stacked = entries.length > 1;
    el.innerHTML = toggle + entries.map((e) => `
        <section class="day-outfit" data-key="${escapeHtml(e.key)}">
            ${stacked ? `<h4 class="day-outfit-head">${escapeHtml(dayLabel(e.day))}</h4>` : ""}
            ${e.outfit.options.length > 1 ? carousel(e) : ""}
            <div class="option-detail"></div>
        </section>`).join("");

    el.querySelectorAll(".person-toggle button").forEach((btn) => {
        btn.addEventListener("click", () => { activePerson = btn.dataset.person; renderOutfit(); });
    });

    let anyFresh = false;
    el.querySelectorAll(".day-outfit").forEach((section) => {
        const entry = outfitEntries.get(section.dataset.key);
        section.querySelectorAll(".fc-card").forEach((card) => {
            card.addEventListener("click", () => focusCard(entry, Number(card.dataset.i), section));
            attachSpotlight(card);
        });
        const fresh = !entry.shown;
        if (fresh) anyFresh = true;
        renderOptionDetail(entry, section, fresh);
        entry.shown = true;
    });
    highlightCloset();
    renderMe();

    if (anyFresh && A) {
        // "Rise" intro for the suggestions.
        safeAnimate("#outfit .fc-card", { opacity: { from: 0 }, translateY: { from: CAROUSEL.rise }, duration: 900,
            delay: A.stagger(90), ease: "outExpo" });
    }
}

// ---------- Chat ----------

function addUserMessage(text, photos) {
    const div = document.createElement("div");
    div.className = "msg user";
    div.textContent = text;
    for (const p of photos) {
        const img = document.createElement("img");
        img.className = "thumb";
        img.src = p.url;
        img.alt = `Attached photo ${p.id}`;
        div.appendChild(img);
    }
    messagesEl.appendChild(div);
    if (A) safeAnimate(div, { opacity: { from: 0 }, translateX: { from: 24 }, scale: { from: 0.96 }, duration: 600, ease: "outExpo" });
}

// A short label distinguishing one tool call from another of the same name, since a complex
// multi-day/multi-person turn legitimately calls plan_day_warmth/build_outfit/update_wardrobe
// once per day-and-person combo - several identical tool names in a row look like a repeated/
// wasted call at a glance unless each one's summary says which day or person it was actually for.
function toolCallHint(call) {
    const args = call.args || {};
    let result = {};
    try { result = JSON.parse(call.result); } catch (e) { /* not JSON */ }
    if (call.name === "plan_day_warmth") return [args.day, args.cold_sensitivity].filter(Boolean).join(" · ");
    if (call.name === "build_outfit") return [result.for_whom, result.date].filter(Boolean).join(" · ");
    if (call.name === "update_wardrobe") return [args.worn_by, args.worn_for].filter(Boolean).join(" · ");
    return "";
}

function addAssistantMessage(response, toolCalls) {
    // Each piece (the tool-calls box, the response text, any try-on figure) is built in its own
    // try/catch and appended independently: a complex multi-day/multi-person turn has more tool
    // results for any one piece to choke on, and previously the whole div (including the tool-calls
    // box, built first) was only ever appended once, at the very end — so one bad piece silently
    // dropped the entire message, tool-calls box included, replacing it with the generic "something
    // went wrong" from sendMessage's outer catch. Now a failure in one piece can't take the rest down.
    const div = document.createElement("div");
    div.className = "msg assistant";
    if (toolCalls.length) {
        try {
            const tools = document.createElement("div");
            tools.className = "tools";
            for (const call of toolCalls) {
                const details = document.createElement("details");
                let pretty = call.result;
                try { pretty = JSON.stringify(JSON.parse(call.result), null, 2); } catch (e) { /* not JSON */ }
                const hint = toolCallHint(call);
                details.innerHTML = `<summary><b>${escapeHtml(call.name)}</b>${hint ? ` <span class="tool-hint">${escapeHtml(hint)}</span>` : ""}</summary>
                    <pre>${escapeHtml(`args: ${JSON.stringify(call.args, null, 2)}\n\nresult: ${pretty}`)}</pre>`;
                tools.appendChild(details);
            }
            div.appendChild(tools);
        } catch (e) {
            console.warn("Layer Lab: skipped rendering the tool-calls box:", e.message);
        }
    }
    let content;
    try {
        content = document.createElement("div");
        content.className = "content";
        content.innerHTML = renderMarkdown(response);
    } catch (e) {
        console.warn("Layer Lab: markdown rendering failed, showing plain text:", e.message);
        content = document.createElement("div");
        content.className = "content";
        content.textContent = response;
    }
    div.appendChild(content);
    // A try-on preview, if the agent made one.
    for (const call of toolCalls) {
        if (call.name !== "try_on_outfit") continue;
        try {
            let result = {};
            try { result = JSON.parse(call.result); } catch (e) { /* not JSON */ }
            if (!result.image_url) continue;
            const fig = document.createElement("figure");
            fig.className = "tryon";
            const drawn = result.new_pieces?.length ? ` · ${escapeHtml(result.new_pieces.join(", "))} drawn from its description, not the store photo` : "";
            fig.innerHTML = `<img src="${escapeHtml(result.image_url)}" alt="AI preview of you wearing ${escapeHtml((result.items || []).join(", "))}">
                <figcaption>AI preview · colors and fit are approximate${drawn}</figcaption>`;
            fig.querySelector("img").addEventListener("load", () => messagesEl.scrollTo({ top: messagesEl.scrollHeight, behavior: "smooth" }));
            div.appendChild(fig);
            showPreview(result.image_url);
        } catch (e) {
            console.warn("Layer Lab: skipped a try-on preview:", e.message);
        }
    }
    for (const call of toolCalls) {
        try {
            if (call.name === "pair_with") div.appendChild(pairCard(JSON.parse(call.result)));
            if (call.name === "shop_for") div.appendChild(shopCards(JSON.parse(call.result)));
        } catch (e) {
            console.warn(`Layer Lab: skipped the ${call.name} card:`, e.message);
        }
    }
    messagesEl.appendChild(div);

    if (A) {
        try {
            safeAnimate(div.querySelectorAll(".shop-card, .look-row figure"), { opacity: { from: 0 }, translateY: { from: 14 },
                duration: 550, delay: A.stagger(80, { start: 300 }), ease: "outQuad" });
            safeAnimate(div.querySelectorAll(".tools details"), { opacity: { from: 0 }, scale: { from: 0.7 }, duration: 500,
                delay: A.stagger(70), ease: "outBack(1.8)" });
            const words = [...splitWords(content)];
            const start = toolCalls.length * 70 + 150;
            safeAnimate(words, { opacity: { from: 0 }, filter: { from: "blur(8px)", to: "blur(0px)" }, translateY: { from: 6 },
                duration: 600, delay: A.stagger(Math.max(6, Math.min(18, 900 / words.length)), { start }), ease: "outQuad" });
        } catch (e) {
            console.warn("Layer Lab: skipped the message entrance animation:", e.message);
        }
    }
}

// The complete look pair_with built, as a row of closet photos.
function pairCard(result) {
    const wrap = document.createElement("div");
    if (!result.best_look_ids?.length) return wrap;
    const byId = Object.fromEntries(closetItems.map((i) => [i.id, i]));
    const pieces = result.best_look_ids.map((id) => byId[id]).filter(Boolean);
    if (pieces.length < 2) return wrap;
    wrap.className = "look-strip";
    wrap.innerHTML = `<p class="look-head"><span>The look</span>${result.best_look_score != null
        ? `<b>${result.best_look_score}/10</b>` : ""}</p>
        <div class="look-row">${pieces.map((p) => `<figure>${p.photo_url
            ? `<img src="${p.photo_url}" alt="" loading="lazy">`
            : `<span class="look-swatch" style="background:${p.color || "#ccc"}">${garmentSvg(p)}</span>`}
            <figcaption>${escapeHtml(p.name)}</figcaption></figure>`).join("")}</div>`;
    return wrap;
}

// Products shop_for found, as cards that open a shopping search for the exact product.
function shopCards(result) {
    const wrap = document.createElement("div");
    const products = result.products || [];
    if (!products.length) return wrap;
    wrap.className = "shop";
    const limits = [result.budget_max ? `under $${result.budget_max}` : "", result.size ? `size ${escapeHtml(result.size)}` : ""]
        .filter(Boolean).join(" · ");
    wrap.innerHTML = `<p class="look-head"><span>To buy${limits ? ` · ${limits}` : ""}</span></p>
        <div class="shop-row">${products.map((p) => {
            const ok = safeHttps(p.link);
            return `<div class="shop-card">
                <span class="shop-swatch" style="background:${/^#[0-9a-f]{6}$/i.test(p.color) ? p.color : "#999"}"></span>
                <span class="shop-brand">${escapeHtml(p.brand || p.store)}</span>
                <span class="shop-name">${escapeHtml(p.name)}</span>
                <span class="shop-meta"><b>$${Number(p.price_usd).toFixed(2)}</b>${p.store ? ` at ${escapeHtml(p.store)}` : ""}</span>
                ${p.score != null ? `<span class="shop-score">${p.score}/10 with your pieces</span>` : ""}
                <span class="shop-actions">
                    ${p.id ? `<button type="button" class="shop-try" data-name="${escapeHtml(`${p.brand} ${p.name}`.trim())}">See it on me</button>` : ""}
                    ${ok ? `<a class="shop-go" href="${escapeHtml(p.link)}" target="_blank" rel="noopener noreferrer">Find it <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8"/></svg></a>` : ""}
                </span>
            </div>`;
        }).join("")}</div>
        <p class="shop-note">From a live web search: prices and stock change, so check your size on the store page.</p>`;
    wrap.querySelectorAll(".shop-try").forEach((b) => b.addEventListener("click", () => {
        if (!personPhotoId) {  // try-on needs a photo: point at the box for it instead of a failed request
            const slot = $("#me-slot");
            slot.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "center" });
            $("#me-note").textContent = "Add your photo (or use the sample), then tap See it on me again.";
            safeAnimate(slot, { scale: [1, 1.03, 1], duration: 600, ease: "outQuad" });
            return;
        }
        sendMessage(`Show me wearing the ${b.dataset.name}.`);
    }));
    return wrap;
}

function safeHttps(url) {
    try { return new URL(url).protocol === "https:"; } catch (e) { return false; }
}

async function sendMessage(text) {
    text = text.trim();
    if (!text && !pending.length) return;
    await aboutBeforeFirstAsk();
    const intro = $("#intro");
    if (intro) {
        if (A) await finish(safeAnimate(intro, { opacity: 0, translateY: -20, filter: "blur(8px)", duration: 350, ease: "inQuad" }), 600);
        intro.remove();
    }
    const photos = pending;
    pending = [];
    renderAttachments();
    const message = photos.length ? `${text}\n\n[Attached photos: ${photos.map((p) => p.id).join(", ")}]` : text;

    addUserMessage(text, photos);
    inputEl.value = "";
    autosize();
    sendEl.disabled = true;

    const loading = document.createElement("div");
    loading.className = "shimmer";
    let tick = 0;
    const steps = /\b(show me|on me|try (it|this|that)? ?on|wearing|look on)\b/i.test(text) ? LOADING_TRYON
        : /\b(buy|shop|budget|purchase|find me|under \$?\d)/i.test(text) ? LOADING_SHOP
        : /\b(goes? (well )?with|pair|style)\b/i.test(text) ? LOADING_PAIR : LOADING;
    loading.textContent = `${steps[0]}...`;
    const timer = setInterval(() => { loading.textContent = `${steps[Math.min(++tick, steps.length - 1)]}...`; }, steps === LOADING_TRYON ? 3500 : 1800);
    messagesEl.appendChild(loading);
    messagesEl.scrollTop = messagesEl.scrollHeight;

    try {
        const res = await fetch("/chat", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ message, session_id: sessionId }),
        });
        // Anything that isn't our JSON (sign-in page after the session expires, a restart,
        // a server error) would make res.json() throw a cryptic parse error.
        if (!(res.headers.get("content-type") || "").includes("application/json") || !res.ok) {
            throw new Error(res.ok || res.status === 401 || res.status === 403
                ? "your sign-in may have expired. Reload the page and try again."
                : `the server had a problem (${res.status}). Please send that again.`);
        }
        const data = await res.json();
        sessionId = data.session_id;
        // A single answer can plan more than one day, and more than one person, in one go (e.g.
        // "today and tomorrow", or "for me and my roommate"). Each build_outfit result carries its
        // own date and for_whom directly (tools/outfit.py), so every entry is keyed from data the
        // call itself returned — not from tracking the most recent plan_day_warmth call seen so
        // far, which broke if the model ever planned more than one day before building either
        // outfit (every build_outfit would wrongly pair with whichever plan was last, mislabeling
        // earlier days and colliding on the same Map key). Keep every day/person combination seen
        // this conversation, not just the latest.
        for (const call of data.tool_calls) {
            if (call.name !== "build_outfit") continue;
            try {
                const parsed = JSON.parse(call.result);
                if (!parsed.options) continue;
                const forWhom = parsed.for_whom || call.args?.for_whom || "me";
                const day = parsed.date || "today";
                const key = `${forWhom}||${day}`;
                outfitEntries.set(key, { key, forWhom, day, outfit: parsed, optionIndex: 0, shown: false });
                focusedEntryKey = key;
                activePerson = forWhom;
            } catch (e) { /* ignore */ }
        }
        loading.remove();
        addAssistantMessage(data.response, data.tool_calls);
        await refresh();
    } catch (e) {
        loading.remove();
        addAssistantMessage(`Something went wrong: ${e.message}`, []);
    } finally {
        clearInterval(timer);
        sendEl.disabled = false;
        messagesEl.scrollTo({ top: messagesEl.scrollHeight, behavior: reduceMotion ? "auto" : "smooth" });
        inputEl.focus();
    }
}

// ---------- Photo uploads ----------

function renderAttachments() {
    attachmentsEl.hidden = !pending.length;
    attachmentsEl.innerHTML = "";
    pending.forEach((p, i) => {
        const fig = document.createElement("figure");
        fig.innerHTML = `<img src="${p.url}" alt="Photo ${p.id}"><figcaption>${p.id}</figcaption><button type="button" aria-label="Remove">×</button>`;
        fig.querySelector("button").addEventListener("click", () => { pending.splice(i, 1); renderAttachments(); });
        attachmentsEl.appendChild(fig);
    });
    enter("#attachments figure:last-child", { y: 6 });
}

fileEl.addEventListener("change", async () => {
    for (const file of fileEl.files) {
        try {
            const data = await uploadFile(file);
            pending.push({ id: data.image_id, url: data.url });
        } catch (err) {
            alert(err.message);
        }
    }
    fileEl.value = "";
    renderAttachments();
});

// ---------- Add clothes: upload, scan, review, save ----------

const SLOT_NAMES = { base_top: "Tops", mid_top: "Sweaters and mid layers", outer: "Coats and jackets", bottom: "Bottoms",
    one_piece: "Dresses", legwear: "Tights and leggings", socks: "Socks", shoes: "Shoes", head: "Hats", hands: "Gloves", neck: "Scarves" };
let drafts = [];

async function loadCatalog() {
    if (!catalog) catalog = await (await fetch("/catalog")).json();
    return catalog;
}

function typeSelect(selected) {
    const groups = Object.entries(SLOT_NAMES).map(([slot, label]) => {
        const opts = catalog.garments.filter((g) => g.slot === slot)
            .map((g) => `<option value="${g.type}"${g.type === selected ? " selected" : ""}>${escapeHtml(g.label)}</option>`).join("");
        return opts ? `<optgroup label="${label}">${opts}</optgroup>` : "";
    }).join("");
    return `<select class="d-type" aria-label="Garment type"><option value="">What is it?</option>${groups}</select>`;
}

function materialSelect(selected) {
    return `<select class="d-mat" aria-label="Main material">${catalog.materials
        .map((m) => `<option value="${m}"${m === selected ? " selected" : ""}>${m[0].toUpperCase() + m.slice(1)}</option>`).join("")}</select>`;
}

const mainFiber = (mix) => Object.entries(mix || {}).sort((a, b) => b[1] - a[1])[0]?.[0];

async function uploadFile(file) {
    const form = new FormData();
    form.append("session_id", sessionId);
    form.append("file", file);
    const res = await fetch("/upload", { method: "POST", body: form });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || "Upload failed.");
    return data;
}

function setStatus(d, text, kind = "") {
    const el = d.el.querySelector(".d-status");
    el.className = `d-status ${kind}`;
    el.textContent = text;
}

function updateAddButton() {
    const ready = drafts.filter((d) => d.photoId && !d.busy);
    $("#add-all").disabled = !ready.length || drafts.some((d) => d.busy);
    $("#add-all").textContent = ready.length > 1 ? `Add ${ready.length} to closet` : "Add to closet";
}

async function addDraft(file) {
    await loadCatalog();
    const d = { photoId: null, labelId: null, scan: null, busy: true, el: document.createElement("div") };
    d.el.className = "draft";
    d.el.innerHTML = `<img class="d-thumb" alt="">
        <div class="d-fields">
            <input class="d-name" placeholder="Name, e.g. Green wool sweater" maxlength="40" />
            <div class="d-row">${typeSelect("")}${materialSelect("cotton")}</div>
            <div class="d-row d-meta">
                <label class="d-label">+ Care label photo<input type="file" accept="image/*" hidden /></label>
                <span class="d-status"></span>
            </div>
        </div>
        <button class="d-remove" type="button" aria-label="Remove">×</button>`;
    d.el.querySelector(".d-thumb").src = URL.createObjectURL(file);
    d.el.querySelector(".d-remove").addEventListener("click", () => {
        drafts = drafts.filter((x) => x !== d);
        d.el.remove();
        updateAddButton();
    });
    d.el.querySelector(".d-label input").addEventListener("change", async (e) => {
        const f = e.target.files[0];
        if (!f) return;
        d.busy = true;
        updateAddButton();
        try {
            d.labelId = (await uploadFile(f)).image_id;
            d.el.querySelector(".d-label").firstChild.textContent = "✓ Care label added ";
            await scanDraft(d);
        } catch (err) {
            setStatus(d, err.message, "bad");
        }
        d.busy = false;
        updateAddButton();
    });
    drafts.push(d);
    $("#drafts").appendChild(d.el);
    if (A) safeAnimate(d.el, { opacity: { from: 0 }, translateY: { from: 14 }, duration: 500, ease: "outExpo" });
    updateAddButton();

    setStatus(d, "Uploading...", "busy");
    try {
        d.photoId = (await uploadFile(file)).image_id;
        await scanDraft(d);
    } catch (err) {
        setStatus(d, err.message, "bad");
    }
    d.busy = false;
    updateAddButton();
}

async function scanDraft(d) {
    setStatus(d, "Scanning the photo...", "busy");
    const res = await fetch("/wardrobe/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: sessionId, photo_id: d.photoId, label_photo_id: d.labelId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        d.el.classList.add("manual");
        setStatus(d, `${data.detail || "Couldn't scan."} Fill in the details.`, "bad");
        return;
    }
    d.scan = data;
    d.el.classList.remove("manual");
    d.el.querySelector(".d-name").value = data.name;
    d.el.querySelector(".d-type").value = data.garment_type;
    d.el.querySelector(".d-mat").value = mainFiber(data.materials) || "cotton";
    const fibers = Object.entries(data.materials).map(([m, p]) => `${p}% ${m}`).join(", ");
    setStatus(d, data.materials_source === "label" ? `Read from label: ${fibers}` : `Guessed ${fibers}. A care label photo makes it exact.`, "ok");
    if (A) safeAnimate(d.el.querySelectorAll(".d-name, .d-type, .d-mat"), { backgroundColor: { from: "rgba(224,87,47,0.18)" }, duration: 900, ease: "outQuad" });
}

async function saveDrafts() {
    const ready = drafts.filter((d) => d.photoId);
    const missing = ready.filter((d) => !d.el.querySelector(".d-type").value);
    if (missing.length) {
        missing.forEach((d) => setStatus(d, "Pick what kind of item this is.", "bad"));
        return;
    }
    $("#add-all").disabled = true;
    const added = [];
    const saved = new Set();
    for (const d of ready) {
        const type = d.el.querySelector(".d-type").value;
        const mat = d.el.querySelector(".d-mat").value;
        const scan = d.scan || {};
        const item = {
            ...scan,
            name: d.el.querySelector(".d-name").value || undefined,
            garment_type: type,
            materials: mainFiber(scan.materials) === mat ? scan.materials : { [mat]: 100 },
            photo_id: d.photoId,
            label_photo_id: d.labelId,
        };
        const res = await fetch("/wardrobe/item", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ session_id: sessionId, item }),
        });
        if (res.ok) {
            added.push((await res.json()).id);
            saved.add(d);
        } else {
            setStatus(d, ((await res.json().catch(() => ({}))).detail) || "Couldn't save.", "bad");
        }
    }
    saved.forEach((d) => d.el.remove());
    drafts = drafts.filter((d) => !saved.has(d));
    drafts.length ? updateAddButton() : closeAdder();
    await refresh();
    if (A) safeAnimate(added.map((id) => document.querySelector(`#closet .item[data-id="${CSS.escape(id)}"]`)).filter(Boolean),
        { scale: { from: 0.6 }, opacity: { from: 0 }, duration: 800, delay: A.stagger(80), ease: "outBack(1.8)" });
}

function openAdder() {
    const el = $("#adder");
    el.hidden = false;
    $("#add-open").hidden = true;
    loadCatalog();
    if (A) safeAnimate(el, { opacity: { from: 0 }, translateY: { from: -10 }, duration: 450, ease: "outExpo" });
}
function closeAdder() {
    if (document.body.classList.contains("in-setup")) {  // Step 1 keeps the drop zone open
        $("#drafts").innerHTML = "";
        drafts = [];
        updateAddButton();
        return;
    }
    $("#adder").hidden = true;
    $("#add-open").hidden = false;
    $("#drafts").innerHTML = "";
    drafts = [];
    updateAddButton();
}

$("#add-open").addEventListener("click", openAdder);
$("#adder-close").addEventListener("click", closeAdder);
$("#add-all").addEventListener("click", saveDrafts);
$("#adder-input").addEventListener("change", (e) => { [...e.target.files].forEach(addDraft); e.target.value = ""; });
const dropzone = $("#dropzone");
["dragenter", "dragover"].forEach((t) => dropzone.addEventListener(t, (e) => { e.preventDefault(); dropzone.classList.add("over"); }));
["dragleave", "drop"].forEach((t) => dropzone.addEventListener(t, (e) => { e.preventDefault(); dropzone.classList.remove("over"); }));
dropzone.addEventListener("drop", (e) => [...e.dataTransfer.files].filter((f) => f.type.startsWith("image/")).forEach(addDraft));

// ---------- Your photo and try-on ----------

function renderMe() {
    const box = $("#me-photo");
    box.style.backgroundImage = personPhotoId ? `url("${photoUrl(personPhotoId)}")` : "";
    box.classList.toggle("filled", !!personPhotoId);
    $("#me-clear").hidden = !personPhotoId;
    $("#me-sample").hidden = !!personPhotoId;
    const hasOutfit = outfitEntries.size > 0;
    $("#mirror-open").hidden = !hasOutfit;
    $("#me-try").hidden = !(personPhotoId && hasOutfit);
    $("#me-note").textContent = !personPhotoId
        ? "Add a full-body photo, facing the camera, to see outfits on you. It is sent to Google's image model, which swaps the background for plain white and makes the previews; it's kept only for this session."
        : hasOutfit ? "Ready. See the outfit above on you; it takes about 15 seconds."
        : "Saved for this session. Ask for an outfit, then see it on you.";
}

function showPreview(url) {
    const el = $("#tryon-preview");
    el.hidden = false;
    el.innerHTML = `<img src="${escapeHtml(url)}" alt="AI preview of you in the outfit"><span>AI preview</span>`;
    if (A) safeAnimate(el, { opacity: { from: 0 }, scale: { from: 0.94 }, duration: 800, ease: "outExpo" });
}

// "See it on me" always means the primary user's own saved photo, so it should default to the
// primary user's own earliest-day outfit - not focusedEntryKey, which tracks whichever carousel
// card was clicked or build_outfit call landed last (could be a different day or a different
// person entirely in a multi-day/multi-person turn, which looked like random picking).
function meTryEntry() {
    const entries = [...outfitEntries.values()];
    if (!entries.length) return null;
    const mine = entries.filter((e) => (e.forWhom || "me").toLowerCase() === "me");
    const pool = mine.length ? mine : entries;
    return pool.slice().sort((a, b) => a.day.localeCompare(b.day))[0];
}

$("#mirror-open").addEventListener("click", () => {
    const visible = [...outfitEntries.values()].filter(e => e.forWhom === activePerson);
    const entry = visible.find(e => e.key === focusedEntryKey) || visible[0];
    if (!entry) return;
    const option = entry.outfit.options[entry.optionIndex];
    openMirror(option.items.map(piece => closetItems.find(item => item.id === piece.id)).filter(Boolean));
});

$("#me-try").addEventListener("click", () => {
    const entry = meTryEntry();
    if (!entry) return;
    const n = entry.optionIndex + 1;
    const base = entry.outfit.options.length > 1 ? `Show me wearing option ${n}` : "Show me wearing this outfit";
    // With more than one day/person planned, name which one explicitly: the model has more than a
    // single outfit in history to disambiguate between once that's true.
    const multiEntry = outfitEntries.size > 1;
    const who = multiEntry && entry.forWhom && entry.forWhom.toLowerCase() !== "me" ? ` for ${entry.forWhom}` : "";
    const when = multiEntry ? ` on ${entry.day}` : "";
    sendMessage(`${base}${who}${when}.`);
});

async function setMe(imageId, clean = false) {
    const note = $("#me-note"), slot = $("#me-slot");
    if (clean) {
        note.textContent = "Cleaning up the background...";
        slot.classList.add("busy");
    }
    let result = {};
    try {
        const res = await fetch("/me/photo", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ session_id: sessionId, image_id: imageId, clean_background: clean }),
        });
        if (res.ok) result = await res.json();
        personPhotoId = res.ok ? result.person_photo_id : personPhotoId;
    } finally {
        slot.classList.remove("busy");
    }
    renderMe();
    if (clean && personPhotoId) {
        note.textContent = result.cleaned ? "Background swapped for plain white, so outfits stand out."
            : "Saved. The background couldn't be cleaned this time, so it's kept as is.";
    }
    if (A && personPhotoId) safeAnimate("#me-photo", { scale: { from: 0.7 }, duration: 700, ease: "outBack(2)" });
}

$("#me-input").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    e.target.value = "";
    if (!f) return;
    try {
        await setMe((await uploadFile(f)).image_id, true);
    } catch (err) {
        $("#me-note").textContent = err.message;
    }
});
$("#me-clear").addEventListener("click", () => setMe(null));
// For trying it without your own picture: a fictional, AI-generated person.
$("#me-sample").addEventListener("click", async () => {
    try {
        const blob = await (await fetch("/static/sample-person.jpg", { cache: "no-cache" })).blob();
        await setMe((await uploadFile(new File([blob], "sample-person.jpg", { type: "image/jpeg" }))).image_id);
    } catch (err) {
        $("#me-note").textContent = err.message;
    }
});

// ---------- Wiring ----------

function autosize() {
    inputEl.style.height = "auto";
    inputEl.style.height = `${Math.min(inputEl.scrollHeight, 140)}px`;
}

$("#composer").addEventListener("submit", (e) => { e.preventDefault(); sendMessage(inputEl.value); });
sendEl.addEventListener("click", (e) => spark(e.clientX, e.clientY));
inputEl.addEventListener("input", autosize);
inputEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        const r = sendEl.getBoundingClientRect();
        spark(r.left + r.width / 2, r.top + r.height / 2);
        sendMessage(inputEl.value);
    }
});
document.querySelector(".wordmark").addEventListener("click", (e) => {
    // The logo returns to the bedroom-window intro, not just a reload into the same view.
    // Unlike "New session" this keeps the closet and chat history: it only re-shows the portal.
    e.preventDefault();
    forgetPortalSeen();
    location.href = "/";
});
$("#new-day").addEventListener("click", async () => {
    await fetch(`/clear?session_id=${encodeURIComponent(sessionId)}`, { method: "POST" });
    sessionId = null;
    store("layerlab-session", null);
    try { sessionStorage.removeItem("layerlab-portal"); } catch (e) { /* fine */ }  // back to the window
    location.reload();
});
$("#new-person").addEventListener("click", (e) => {
    // A real popup window, not a new tab in the same group: the other person's session
    // should be visible side by side with this one, not just a tab away.
    e.preventDefault();
    window.open(e.currentTarget.href, "_blank", "noopener,width=480,height=860");
});
document.querySelectorAll(".spot").forEach((el) => attachSpotlight(el));

// ---------- Step 1: build your digital closet ----------

const ESSENTIALS = { top: ["base_top", "one_piece"], bottom: ["bottom", "one_piece"], coat: ["outer"], shoes: ["shoes"] };

function renderCoverage() {
    document.querySelectorAll("#coverage li").forEach((li) => {
        const count = closetItems.filter((i) => ESSENTIALS[li.dataset.need].includes(i.slot)).length;
        const wasDone = li.classList.contains("done");
        li.classList.toggle("done", count > 0);
        li.querySelector("b")?.remove();
        if (count) li.insertAdjacentHTML("beforeend", `<b>${count}</b>`);
        if (A && count && !wasDone) safeAnimate(li, { scale: [1, 1.12, 1], duration: 500, ease: "outBack(2)" });
    });
    const missing = [...document.querySelectorAll("#coverage li:not(.done)")].length;
    const own = closetItems.filter((i) => i.user_added).length;
    $("#setup-note").textContent = !own
        ? "Missing a coat or shoes? We'll borrow basics from a demo closet so outfits still work."
        : missing ? `${own} piece${own > 1 ? "s" : ""} added. Anything still missing gets borrowed from a demo closet.`
        : `${own} pieces added. Your closet covers everything, nice.`;
}

function showSetup() {
    document.body.classList.add("in-setup");
    $("#setup").hidden = false;
    $("#intro").hidden = true;
    const adder = $("#adder");
    $("#setup-adder-slot").appendChild(adder);
    adder.hidden = false;
    $("#add-open").hidden = true;
    loadCatalog();
    renderCoverage();
    if (A) enter("#setup > *", { delay: 70, y: 18, duration: 800 });
}

function showChat(note) {
    document.body.classList.remove("in-setup");
    $("#setup").hidden = true;
    const adder = $("#adder");
    $("#closet").before(adder);
    adder.hidden = true;
    $("#add-open").hidden = false;
    const intro = $("#intro");
    if (intro) intro.hidden = false;
    setupHero();
    if (note) {
        const div = document.createElement("div");
        div.className = "chat-note";
        div.textContent = note;
        messagesEl.appendChild(div);
        enter(div, { y: 8 });
    }
}

async function startMode(mode) {
    await fetch("/wardrobe/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: sessionId, mode }),
    });
    closetShown = false;
    await refresh();
}

async function finishSetup() {
    if (drafts.some((d) => d.photoId)) await saveDrafts();  // don't lose pieces still in the list
    const res = await fetch("/wardrobe/finish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: sessionId }),
    });
    const { borrowed } = await res.json();
    await refresh();
    const own = closetItems.filter((i) => i.user_added).length;
    if (A) await finish(safeAnimate("#setup", { opacity: 0, translateY: -16, duration: 350, ease: "inQuad" }), 600);
    showChat(`Closet ready: ${own} of your own piece${own === 1 ? "" : "s"}${borrowed.length ? ` + borrowed ${borrowed.join(", ").toLowerCase()}` : ""}`);
}

$("#setup-done").addEventListener("click", finishSetup);
$("#setup-demo").addEventListener("click", async () => {
    await startMode("demo");
    if (A) await finish(safeAnimate("#setup", { opacity: 0, translateY: -16, duration: 350, ease: "inQuad" }), 600);
    showChat(`Using the demo closet (${closetItems.length} pieces)`);
});

// ---------- Intro: a bedroom window onto today's sky ----------

function portalSeen() {
    try { return sessionStorage.getItem("layerlab-portal") === "1"; } catch (e) { return false; }
}
function markPortalSeen() {
    try { sessionStorage.setItem("layerlab-portal", "1"); } catch (e) { /* fine */ }
}
function forgetPortalSeen() {
    try { sessionStorage.removeItem("layerlab-portal"); } catch (e) { /* fine */ }
}

function enterApp(view) {
    setChromeColor();
    view === "setup" ? showSetup() : showChat();
    if (A) safeAnimate(".topbar, .chat, .panels .panel", { opacity: { from: 0 }, translateY: { from: 40 }, scale: { from: 0.98 },
        duration: 1000, delay: A.stagger(90), ease: "outExpo" });
    // About you opens as soon as the app does, the first time (skippable); the button reopens it.
    if (!savedAbout() && !load("layerlab-about-seen")) setTimeout(() => { if (!$("#about").open) openAbout(); }, A ? 900 : 0);
}

function runPortal(setupDone) {
    const portal = $("#portal");
    if (portalSeen() || !portal) {
        portal?.remove();
        if (setupDone) return enterApp("chat");
        // Mid-setup reload: keep what they already added; otherwise start from an empty closet.
        const started = closetItems.some((i) => i.user_added) ? Promise.resolve() : startMode("own");
        started.then(() => enterApp("setup"));
        return;
    }
    document.body.classList.add("at-portal");
    const scene = $("#scene");
    const curtains = portal.querySelectorAll(".curtain");

    // Curtains draw back to show today's sky, and the copy settles in.
    if (A) {
        safeAnimate(curtains, { scaleX: { from: 1, to: 0.36 }, duration: 2000, delay: 500, ease: "inOutQuart" });
        safeAnimate(".portal-top, .portal-copy > *, .portal-foot", { opacity: { from: 0 }, translateY: { from: 22 },
            duration: 1000, delay: A.stagger(110, { start: 300 }), ease: "outExpo" });
    } else {
        curtains.forEach((c) => c.classList.add("open"));
    }

    const tilt = (e) => {
        const x = e.clientX / window.innerWidth - 0.5, y = e.clientY / window.innerHeight - 0.5;
        scene.style.transform = `perspective(1100px) rotateY(${x * 8}deg) rotateX(${-y * 6}deg)`;
    };
    if (finePointer && !reduceMotion) window.addEventListener("pointermove", tilt);

    let leaving = false;
    const onKey = (e) => { if (e.key === "Escape") go("demo"); };
    async function go(mode) {
        if (leaving) return;
        leaving = true;
        markPortalSeen();
        window.removeEventListener("pointermove", tilt);
        document.removeEventListener("keydown", onKey);
        const ready = startMode(mode);
        if (A) {
            scene.style.transform = "";
            // Step outside: the copy fades, the curtains pull right back, the two sashes swing
            // into the room, and only then do we move through the open window into the sky.
            const copy = portal.querySelectorAll(".portal-top, .portal-copy, .portal-foot, .lamp-light");
            const fittings = portal.querySelectorAll(".frame, .sash, .sill, .curtain, .rod");
            const sashes = portal.querySelectorAll(".sash");
            portal.classList.add("leaving");
            A.utils?.remove?.([...copy, ...curtains]);  // stop the intro's own animations on these
            A.animate(copy, { opacity: 0, duration: 350, ease: "outQuad" });
            A.animate(curtains, { scaleX: 0.14, duration: 800, ease: "inOutCubic" });
            A.animate(sashes[0], { rotateY: -112, duration: 1000, delay: 150, ease: "inOutCubic" });
            A.animate(sashes[1], { rotateY: 112, duration: 1000, delay: 230, ease: "inOutCubic" });

            // Zoom just far enough for the opening to cover the screen, about the window's center.
            const box = portal.querySelector(".window").getBoundingClientRect();
            const cx = box.left + box.width / 2, cy = box.top + box.height / 2;
            const zoom = 1.15 * Math.max(cx, window.innerWidth - cx) / (box.width * 0.42);
            const zoomY = 1.15 * Math.max(cy, window.innerHeight - cy) / (box.height * 0.42);
            A.animate(fittings, { opacity: 0, duration: 500, delay: 1600, ease: "inQuad" });
            await finish(A.animate(scene, { scale: Math.max(zoom, zoomY), duration: 1300, delay: 900, ease: "inOutCubic" }), 3000);
        }
        await ready;
        portal.remove();
        document.body.classList.remove("at-portal");
        enterApp(mode === "own" ? "setup" : "chat");
    }
    $("#enter").addEventListener("click", () => go("own"));
    $("#enter-demo").addEventListener("click", () => go("demo"));
    document.addEventListener("keydown", onKey);
    $("#enter").focus({ preventScroll: true });
}


// ---------- About you ----------
// A short questionnaire (cold sensitivity, colors, go-to vibe, shopping size and budget) that opens
// once before the first suggestion. Answers live in this browser and are re-sent to a new server
// session, so a restart or a new session doesn't lose them.

const ABOUT_KEY = "layerlab-about";
const QUIZ = { metal: { gold: "warm", silver: "cool" }, sun: { tan: "warm", burn: "cool" }, white: { cream: "warm", bright_white: "cool" } };
let undertoneSource = "quiz"; // quiz | chosen | photo
let aboutClosed = null;

function addNote(text) {
    const div = document.createElement("div");
    div.className = "chat-note";
    div.textContent = text;
    messagesEl.appendChild(div);
    messagesEl.scrollTop = messagesEl.scrollHeight;
}

function savedAbout() {
    try { return JSON.parse(load(ABOUT_KEY) || "null"); } catch (e) { return null; }
}

function quizRead(answers) {
    const asked = Object.keys(QUIZ).filter((q) => answers[q]);
    if (!asked.length) return null;
    const votes = asked.map((q) => QUIZ[q][answers[q]]);
    const warm = votes.filter((v) => v === "warm").length, cool = votes.filter((v) => v === "cool").length;
    return warm >= 2 && warm > cool ? "warm" : cool >= 2 && cool > warm ? "cool" : "neutral";  // two of three agreeing
}

function aboutForm() { return $("#about-form"); }
function setRadio(name, value) {
    aboutForm().querySelectorAll(`input[name="${name}"]`).forEach((i) => { i.checked = i.value === (value ?? ""); });
}
function radioValue(name) {
    return aboutForm().querySelector(`input[name="${name}"]:checked`)?.value ?? null;
}

function renderRead() {
    const answers = Object.fromEntries(Object.keys(QUIZ).map((q) => [q, radioValue(q)]));
    if (undertoneSource === "quiz") setRadio("undertone", quizRead(answers));
    const tone = radioValue("undertone");
    const words = { warm: "warm, so gold and cream, camel and olive near your face", cool: "cool, so silver and white, grey and navy near your face",
        neutral: "neutral, so both metals and most shades work" };
    const from = { quiz: "from your answers", chosen: "your pick", photo: "a low-confidence guess from your photo" }[undertoneSource];
    $("#about-read").textContent = tone ? `${words[tone]} (${from})` : "answer to see it";
}

function fillAbout(a) {
    a = a || {};
    setRadio("cold", a.cold_sensitivity || coldLevel);
    for (const q of Object.keys(QUIZ)) setRadio(q, a.answers?.[q]);
    undertoneSource = a.undertone_source && a.undertone_source !== "quiz" ? a.undertone_source : "quiz";
    setRadio("undertone", undertoneSource === "quiz" ? null : a.undertone);
    setRadio("contrast", a.contrast);
    setRadio("vibe", a.vibe || "");
    setGoals(a.goals || []);
    $("#about-shape").hidden = true;
    $("#about-proportions").hidden = !personPhotoId;
    $(".about-fine").hidden = !personPhotoId;
    document.querySelectorAll(".about-photo-hint").forEach((p) => { p.hidden = !!personPhotoId; });
    const f = aboutForm();
    f.size.value = a.size || "";
    f.budget_max.value = a.budget_max || "";
    f.department.value = a.department || "";
    $("#about-guess").hidden = !personPhotoId;
    $("#about-guess-note").textContent = "";
    renderRead();
}

function setGoals(goals) {
    aboutForm().querySelectorAll('input[name="goals"]').forEach((i) => { i.checked = goals.includes(i.value); });
}

// Leg length (hip to ankle) over torso (shoulder to hip), from pose landmarks found in this browser.
// Loaded only when asked: the model and runtime are a few MB. Returns null when the photo isn't a
// clear, full-body, front-facing shot.
const MEDIAPIPE = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.3.0";
const POSE_MODEL = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";
let poseLandmarker = null;
async function createPoseTracker(runningMode) {
    const vision = await import(`${MEDIAPIPE}/vision_bundle.mjs`);
    const files = await vision.FilesetResolver.forVisionTasks(`${MEDIAPIPE}/wasm`);
    return vision.PoseLandmarker.createFromOptions(files, {
        baseOptions: { modelAssetPath: POSE_MODEL, delegate: "CPU" }, runningMode, numPoses: 1 });
}

async function measureLegRatio(url) {
    try {
        if (!poseLandmarker) poseLandmarker = await createPoseTracker("IMAGE");
        const img = new Image();
        img.src = url;
        await img.decode();
        const p = poseLandmarker.detect(img).landmarks?.[0];
        if (!p) return null;
        const need = [11, 12, 23, 24, 27, 28];  // shoulders, hips, ankles
        if (need.some((i) => (p[i].visibility ?? 0) < 0.6)) return null;
        const y = (a, b) => (p[a].y + p[b].y) / 2;
        const torso = y(23, 24) - y(11, 12), leg = y(27, 28) - y(23, 24);
        return torso > 0.05 && leg > 0 ? Math.round((leg / torso) * 100) / 100 : null;
    } catch (e) {
        console.warn("Pose check unavailable:", e.message);
        return null;
    }
}

const GOAL_WORDS = { waist_defining: "waist-defining looks", long_lines: "long, sleek lines",
    flowy_bottoms: "flowy skirts and wide-leg pants", statement_tops: "eye-catching tops" };

function readAbout() {
    const f = aboutForm();
    const answers = Object.fromEntries(Object.keys(QUIZ).map((q) => [q, radioValue(q)]).filter(([, v]) => v));
    const a = { cold_sensitivity: radioValue("cold") || "average", answers, contrast: radioValue("contrast") || "unknown",
        vibe: radioValue("vibe") || "", goals: [...f.querySelectorAll('input[name="goals"]:checked')].map((i) => i.value),
        size: f.size.value.trim(), department: f.department.value,
        budget_max: Number(f.budget_max.value) || 0 };
    if (undertoneSource !== "quiz" && radioValue("undertone")) {
        a.undertone = radioValue("undertone");
        a.undertone_source = undertoneSource;
    }
    return a;
}

async function sendAbout(a) {
    const body = { session_id: sessionId, ...a };
    if (!body.department) delete body.department;
    const res = await fetch("/profile", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return res.ok;
}

function openAbout() {
    fillAbout(savedAbout());
    const dlg = $("#about");
    dlg.showModal();
    dlg.querySelector(".about-card").scrollTop = 0;
    if (A) safeAnimate(".about-card", { opacity: { from: 0 }, translateY: { from: 24 }, duration: 500, ease: "outExpo" });
    return new Promise((resolve) => { aboutClosed = resolve; });
}

// Before the first suggestion: ask once (skippable), then carry on with what they sent.
async function aboutBeforeFirstAsk() {
    if (savedAbout() || load("layerlab-about-seen")) return;
    await openAbout();
}

aboutForm().addEventListener("change", (e) => {
    if (e.target.name === "undertone") undertoneSource = "chosen";
    if (Object.keys(QUIZ).includes(e.target.name) && undertoneSource === "photo") undertoneSource = "quiz";
    renderRead();
});
$("#about").addEventListener("close", async () => {
    const dlg = $("#about");
    store("layerlab-about-seen", "1");
    if (dlg.returnValue === "save") {
        const a = readAbout();
        store(ABOUT_KEY, JSON.stringify(a));
        renderSensitivity(a.cold_sensitivity);
        await sendAbout(a).catch(() => {});
        addNote("Saved About you. Suggestions now lean toward your colors and vibe; change it anytime.");
    }
    dlg.returnValue = "";
    aboutClosed?.();
    aboutClosed = null;
});
$("#about-btn").addEventListener("click", () => openAbout());
$("#about-proportions").addEventListener("click", async (e) => {
    const btn = e.currentTarget, box = $("#about-shape"), text = $("#about-shape-text");
    btn.disabled = true;
    box.hidden = false;
    text.textContent = "Looking at your photo...";
    try {
        const legRatio = await measureLegRatio(photoUrl(personPhotoId));
        const res = await fetch("/profile/proportions", { method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ session_id: sessionId, leg_ratio: legRatio }) });
        const r = await res.json();
        if (!res.ok) throw new Error(r.detail || "The photo read didn't work this time.");
        if (r.suggested_goals.length) setGoals([...new Set([...aboutForm().querySelectorAll('input[name="goals"]:checked')].map((i) => i.value).concat(r.suggested_goals))]);
        const looks = r.suggested_goals.map((g) => GOAL_WORDS[g]);
        const list = looks.length > 1 ? `${looks.slice(0, -1).join(", ")} and ${looks.at(-1)}` : looks[0];
        text.textContent = looks.length
            ? `These would look great on you: ${list}. They're ticked for you; untick anything you don't love.`
            : "Honestly, all of these would suit you. Pick whichever you love.";
    } catch (err) {
        text.textContent = err.message;
    } finally {
        btn.disabled = false;
    }
});
$("#about-guess").addEventListener("click", async (e) => {
    const btn = e.currentTarget, note = $("#about-guess-note");
    btn.disabled = true;
    note.textContent = "Looking at your photo...";
    try {
        const res = await fetch("/profile/guess", { method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ session_id: sessionId }) });
        const g = await res.json();
        if (!res.ok) throw new Error(g.detail || "The guess didn't work this time.");
        if (g.undertone !== "unknown") { undertoneSource = "photo"; setRadio("undertone", g.undertone); }
        if (g.contrast !== "unknown") setRadio("contrast", g.contrast);
        renderRead();
        note.textContent = g.undertone === "unknown" && g.contrast === "unknown"
            ? "Couldn't tell from this photo (lighting changes a lot). Go with your answers."
            : `Low-confidence guess: ${g.why} Change it if it feels off.`;
    } catch (err) {
        note.textContent = err.message;
    } finally {
        btn.disabled = false;
    }
});

(async function init() {
    sessionId = load("layerlab-session");
    loadConditions();
    let data = await refresh();
    // A new server session (restart, or the old one expired) starts blank: send the saved answers again.
    const about = savedAbout(), p = data.profile || {};
    if (about && p.undertone === "unknown" && p.contrast === "unknown" && !p.vibe && !(p.goals || []).length && !Object.keys(p.answers || {}).length) {
        if (await sendAbout(about).catch(() => false)) data = await refresh();
    }
    runPortal(data.setup_done);
})();
