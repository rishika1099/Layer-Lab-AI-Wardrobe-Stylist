"""Run against uv run uvicorn app:app --port 8765 with Chromium and network access.

uv run --no-project --with playwright==1.58.0 python scripts/smoke_mirror.py
"""

import base64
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
                        this.hmr = true;
                        this.addEventListener("message", ({data}) => {
                            if (data.neutral) window.testTemplate = data;
                        });
                    }
                }
                postMessage(data, ...args) {
                    if (this.hmr && data.init && window.holdFit) {
                        window.releaseFit = () => super.postMessage(data, ...args);
                    } else super.postMessage(data, ...args);
                }
            };
        """)
        page.on("requestfailed", lambda r: print(r.url, r.failure))
        page.goto(URL, wait_until="domcontentloaded")
        page.wait_for_function("typeof closetItems !== 'undefined' && closetItems.length > 0")
        live = page.get_by_role("button", name="Try live", exact=True)
        expect(live).to_have_count(0)
        expect(page.locator("#closet").get_by_role("button", name="Try live")).to_have_count(0)
        # Exercise the selected outfit, including changes within the carousel.
        page.evaluate("""() => {
            const options = [
                ["tee-breton", "jeans-indigo", "sneakers-white"],
                ["tee-breton", "jeans-indigo"],
                ["dress-slip"],
                ["tee-white", "jeans-indigo"],
                ["dress-slip", "sneakers-white"],
                ["dress-knit", "sneakers-white"],
                ["dress-burgundy", "sneakers-white"]
            ].map(ids => ({
                items: ids.map(id => closetItems.find(item => item.id === id)),
                notes: [], take_off_indoors: [], outdoor_clo: 1, indoor_clo: 1
            }));
            outfitEntries.set("test", {key:"test", day:"today", forWhom:"me", optionIndex:0,
                outfit:{options, targets:{}, skipped_in_laundry:[]}});
            renderOutfit();
        }""")
        expect(live).to_have_count(1)
        expect(page.locator("#outfit .option-detail .outfit-live")).to_be_visible()

        def choose(index):
            page.locator("#outfit .fc-card").nth(index).click()
            live.click()

        writes = []
        page.context.on("request", lambda r: writes.append(r.url) if r.method != "GET" else None)
        # Chromium's test pattern has no pose. Exercise it first, then stream the demo photo.
        live.click()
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
                if (window.blank) return;
                if (window.teeView) ctx.drawImage(img, 142, 118, 460, 259, 0, 0, 960, 540);
                else ctx.drawImage(img, ...crop, window.shiftX || 0, 0, 765, 1024);
            };
            window.teeCamera = () => {
                window.holdFit = window.teeView = true;
                source.width = 960;
                source.height = 540;
                paint();
            };
            setInterval(paint, 80);
            navigator.mediaDevices.getUserMedia = async () => source.captureStream(12);
        }""")
        live.click()
        save = page.locator("#mirror-save")
        expect(save).to_be_enabled(timeout=180000)
        dialog = page.locator("#mirror")
        expect(page.locator("#mirror-title")).to_contain_text("3D top")
        expect(page.locator("#mesh-state")).to_have_text("Live fit active", timeout=180000)
        check = Path(__file__).with_name("check_shirt.js").read_text()
        print("Shirt geometry in pixels", page.evaluate("() => (" + check + ")(window.testTemplate)"))
        Path("docs/screenshots/mirror-turn.png").write_bytes(
            base64.b64decode(page.evaluate("turnSheet").split(",")[1]))
        dialog.screenshot(path="docs/screenshots/live-mirror.png")
        with page.expect_download() as download:
            save.click()
        assert download.value.path().read_bytes().startswith(b"\x89PNG")
        track = page.evaluate_handle("document.querySelector('#mirror video').srcObject.getVideoTracks()[0]")
        page.keyboard.press("Escape")
        page.wait_for_function("track => track.readyState === 'ended'", arg=track)
        choose(1)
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
        # Select the dress and use a moving camera source. At this height the
        # sample background is grey and the flared hem is dark.
        choose(2)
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
        for index, style in enumerate(("slip", "knit", "burgundy"), start=4):
            choose(index)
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
        # Hold initialization while pose tracking runs on a close landscape feed.
        page.evaluate("teeCamera()")
        choose(3)
        state = page.locator("#mesh-state")
        expect(state).to_have_attribute("aria-busy", "true", timeout=30000)
        page.evaluate("""() => {
            window.pixel = (x, y) => document.querySelector("#mirror canvas")
                .getContext("2d").getImageData(x, y, 1, 1).data[0];
        }""")
        page.wait_for_function("document.querySelector('#mirror canvas').width === 960 && pixel(480,465) > 0")
        expect(save).to_be_disabled()
        assert page.evaluate("pixel(480,465)") < 150
        page.evaluate("releaseFit()")
        expect(state).to_have_text("Live fit active", timeout=60000)
        expect(save).to_be_enabled()
        # White fabric at center, original hair visible in front of the tee.
        page.wait_for_function("pixel(480,465) > 170 && pixel(567,421) < 100", timeout=30000)
        dialog.screenshot(path="docs/screenshots/mirror-tee.png")
        page.evaluate("window.blank = true")
        expect(state).to_contain_text("Move into view")
        expect(save).to_be_disabled()
        dialog.get_by_text("Close").click()
        page.wait_for_function("document.querySelector('#mirror video').srcObject === null")
        page.evaluate("""() => { navigator.mediaDevices.getUserMedia = async () => {
            throw new DOMException('Denied', 'NotAllowedError');
        }; }""")
        live.click()
        expect(page.locator("#mirror-status")).to_contain_text("Camera access is off")
        expect(save).to_be_disabled()
        assert not writes, writes
        assert not errors, errors
        browser.close()


if __name__ == "__main__":
    smoke()
