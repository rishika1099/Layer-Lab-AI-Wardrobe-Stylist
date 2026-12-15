"""Run against uv run uvicorn app:app --port 8765 with Chromium and network access.

uv run --no-project --with playwright==1.58.0 python scripts/smoke_mirror.py
"""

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
        page.on("pageerror", lambda e: print(e))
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
        page.on("request", lambda r: writes.append(r.url) if r.method != "GET" else None)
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
            const paint = () => source.getContext("2d").drawImage(img, 0, 0);
            setInterval(paint, 80);
            navigator.mediaDevices.getUserMedia = async () => source.captureStream(12);
        }""")
        page.locator("#mirror-open").click()
        save = page.locator("#mirror-save")
        expect(save).to_be_enabled(timeout=60000)
        dialog = page.locator("#mirror")
        dialog.screenshot(path="docs/screenshots/live-mirror.png")
        with page.expect_download() as download:
            save.click()
        assert download.value.path().read_bytes().startswith(b"\x89PNG")
        track = page.evaluate_handle("document.querySelector('#mirror video').srcObject.getVideoTracks()[0]")
        page.keyboard.press("Escape")
        page.wait_for_function("track => track.readyState === 'ended'", arg=track)
        page.evaluate("""() => { navigator.mediaDevices.getUserMedia = async () => {
            throw new DOMException('Denied', 'NotAllowedError');
        }; }""")
        page.locator("#mirror-open").click()
        expect(page.locator("#mirror-status")).to_contain_text("Camera access is off")
        expect(save).to_be_disabled()
        assert not writes, writes
        browser.close()


if __name__ == "__main__":
    smoke()
