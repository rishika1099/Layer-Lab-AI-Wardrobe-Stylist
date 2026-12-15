"""Run against uv run uvicorn app:app --port 8765 with Chromium and network access.

uv run --no-project --with playwright==1.58.0 python scripts/smoke_mirror.py
"""

from pathlib import Path

from playwright.sync_api import expect, sync_playwright

URL = "http://127.0.0.1:8765"


def smoke():
    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"])
        page = browser.new_page(permissions=["camera"], reduced_motion="reduce",
                                viewport={"width": 1280, "height": 960})
        sid = page.request.get(URL + "/wardrobe").json()["session_id"]
        page.request.post(URL + "/wardrobe/start", data={"session_id": sid, "mode": "demo"})
        page.add_init_script(f"""
            sessionStorage.setItem("layerlab-portal", "1");
            localStorage.setItem("layerlab-about-seen", "1");
            localStorage.setItem("layerlab-session", "{sid}");
        """)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.add_init_script("""
            window.Worker = class extends Worker {
                constructor(...args) {
                    super(...args);
                    if (String(args[0]).includes("hmr-worker")) {
                        this.addEventListener("message", ({data}) => {
                            if (data.neutral) window.testTemplate = data;
                        });
                    }
                }
            };
        """)
        page.on("requestfailed", lambda r: print(r.url, r.failure))
        page.goto(URL, wait_until="domcontentloaded")
        page.wait_for_function("typeof closetItems !== 'undefined' && closetItems.length > 0")
        # Seed a known outfit without making a live agent call.
        page.evaluate("""() => {
            const items = ["tee-breton", "jeans-indigo", "sneakers-white"].map(
                id => closetItems.find(item => item.id === id));
            const option = {items, notes: [], take_off_indoors: [], outdoor_clo: 1, indoor_clo: 1};
            outfitEntries.set("test", {key:"test", day:"today", forWhom:"me", optionIndex:0,
                outfit:{options:[option], targets:{}, skipped_in_laundry:[]}});
            renderOutfit();
        }""")
        writes = []
        page.context.on("request", lambda r: writes.append(r.url) if r.method != "GET" else None)
        # Chromium's test pattern has no pose. Exercise it first, then stream the demo photo.
        page.locator("#mirror-open").click()
        expect(page.locator("#mirror canvas")).to_be_visible(timeout=60000)
        expect(page.locator("#mirror-save")).to_be_disabled()
        camera = page.evaluate_handle("document.querySelector('#mirror video').srcObject.getVideoTracks()[0]")
        page.keyboard.press("Escape")
        page.wait_for_function("track => track.readyState === 'ended'", arg=camera)
        page.evaluate("""async () => {
            const img = new Image();
            img.src = '/static/sample-person.jpg';
            await img.decode();
            const source = document.createElement("canvas");
            source.width = 765;
            source.height = 1024;
            const paint = () => {
                const crop = window.closeView ? [185, 70, 395, 530] : [0, 0, 765, 1024];
                const ctx = source.getContext("2d");
                ctx.fillStyle = "#ccc";
                ctx.fillRect(0, 0, source.width, source.height);
                ctx.drawImage(img, ...crop, window.shiftX || 0, 0, 765, 1024);
            };
            setInterval(paint, 80);
            navigator.mediaDevices.getUserMedia = async () => source.captureStream(12);
        }""")
        page.locator("#mirror-open").click()
        save = page.locator("#mirror-save")
        expect(save).to_be_enabled(timeout=60000)
        dialog = page.locator("#mirror")
        expect(page.locator("#mirror-title")).to_contain_text("3D top")
        expect(page.locator("#mesh-state")).to_have_text("Live fit active", timeout=180000)
        check = Path(__file__).with_name("check_shirt.js").read_text()
        print("Shirt geometry in pixels", page.evaluate("() => (" + check + ")(window.testTemplate)"))
        dialog.screenshot(path="docs/screenshots/live-mirror.png")
        with page.expect_download() as download:
            save.click()
        assert download.value.path().read_bytes().startswith(b"\x89PNG")
        track = page.evaluate_handle("document.querySelector('#mirror video').srcObject.getVideoTracks()[0]")
        page.keyboard.press("Escape")
        page.wait_for_function("track => track.readyState === 'ended'", arg=track)
        page.get_by_role("button", name="Try live: Breton striped long-sleeve").click()
        expect(page.locator("#mesh-state")).to_have_text("Live fit active", timeout=60000)
        page.evaluate("window.closeView = true")
        # A strip outside the full view should now contain the dark stripes.
        page.wait_for_function("""() => {
            const c = document.querySelector("#mirror canvas");
            const column = c.getContext("2d").getImageData(210, 525, 1, 210).data;
            let transitions = 0;
            for (let i=4; i<column.length; i+=4) {
                if (column[i-4] > 120 && column[i] <= 120) transitions++;
            }
            return transitions >= 3;
        }""", timeout=10000)
        expect(page.locator("#mesh-state")).to_have_text("Live fit active")
        # Wait for the hem to follow the camera zoom too, beyond the old silhouette.
        page.wait_for_function("""() => {
            const c = document.querySelector("#mirror canvas");
            const strip = c.getContext("2d").getImageData(378, 868, 1, 44).data;
            return strip.some((value, i) => i % 4 === 0 && value > 180);
        }""", timeout=10000)
        dialog.screenshot(path="docs/screenshots/mirror-shirt.png")
        page.evaluate("window.closeView = false")
        dialog.get_by_text("Close").click()
        page.wait_for_function("document.querySelector('#mirror video').srcObject === null")
        # Use the closet button and a moving camera source. At this height the
        # sample background is grey and the flared hem is dark.
        page.get_by_role("button", name="Try live: Black satin slip dress").click()
        expect(save).to_be_enabled(timeout=30000)
        expect(page.locator("#mesh-state")).to_have_text("Live fit active", timeout=180000)
        page.evaluate("""() => {
            window.hem = () => {
                const c = document.querySelector("#mirror canvas");
                return c.getContext("2d").getImageData(220, 775, 1, 1).data[0];
            };
        }""")
        page.wait_for_function("hem() > 125")
        dialog.screenshot(path="docs/screenshots/mirror-dress.png")
        page.evaluate("window.shiftX = 110")
        page.wait_for_function("hem() < 85", timeout=5000)
        expect(page.locator("#mesh-state")).to_have_text("Live fit active")
        page.evaluate("window.shiftX = 0")
        page.wait_for_function("hem() > 125", timeout=5000)
        dialog.get_by_text("Close").click()
        page.wait_for_function("document.querySelector('#mirror video').srcObject === null")
        for style in ("slip", "knit", "burgundy"):
            page.evaluate("""style => {
                const dress = closetItems.find(item => item.id === "dress-" + style);
                const shoes = closetItems.find(item => item.id === "sneakers-white");
                openMirror([dress, shoes]);
            }""", style)
            expect(page.locator("#mirror-title")).to_contain_text("3D dress", timeout=30000)
            page.locator("#mirror-solo input").check()
            expect(save).to_be_enabled(timeout=30000)
            expect(page.locator("#mirror-status")).to_contain_text("dress")
            if style == "slip":
                page.locator("#mesh-fit").uncheck()
                page.evaluate("window.closeView = true")
                page.wait_for_function("""() => {
                    const c = document.querySelector('#mirror canvas');
                    // Check a point outside the full-length silhouette and inside the cropped dress.
                    return c.getContext('2d').getImageData(c.width * 0.36, c.height * 0.82, 1, 1).data[0] < 95;
                }""")
                expect(save).to_be_enabled()
                page.evaluate("window.closeView = false")
            dialog.get_by_text("Close").click()
            page.wait_for_function("document.querySelector('#mirror video').srcObject === null")
        page.evaluate("""() => { navigator.mediaDevices.getUserMedia = async () => {
            throw new DOMException('Denied', 'NotAllowedError');
        }; }""")
        page.locator("#mirror-open").click()
        expect(page.locator("#mirror-status")).to_contain_text("Camera access is off")
        expect(save).to_be_disabled()
        assert not writes, writes
        assert not errors, errors
        browser.close()


if __name__ == "__main__":
    smoke()
