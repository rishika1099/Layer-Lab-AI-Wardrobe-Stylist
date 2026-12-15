import io

import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

import app
from tools.cutout import CutoutError, cutout


def photo(color="navy"):
    image = Image.new("RGB", (120, 120), "#f3efe6")
    ImageDraw.Draw(image).ellipse((15, 10, 105, 110), fill=color)
    buf = io.BytesIO()
    image.save(buf, "PNG")
    return buf.getvalue()


@pytest.mark.parametrize("color", ["navy", "white"])
def test_plain_backdrop(color):
    png, confidence = cutout(photo(color))
    image = Image.open(io.BytesIO(png))
    assert image.format == "PNG"
    alpha = image.getchannel("A")
    assert alpha.getpixel((0, 0)) == 0
    assert alpha.getpixel((image.width // 2, image.height // 2)) == 255
    assert confidence == (1 if color == "navy" else 0.7)


def test_invalid_photo():
    with pytest.raises(CutoutError):
        cutout(b"bad bytes")


def test_demo_layers():
    client = TestClient(app.app)
    items = client.get("/wardrobe").json()["items"]
    for item in items:
        url = item["cutout_url"]
        if item["slot"] in app.MIRROR_SLOTS and item["photo_url"]:
            assert url.startswith(f"/static/closet/cutout/{item['id']}.webp?v=")
            with Image.open(io.BytesIO(client.get(url).content)) as image:
                assert image.mode == "RGBA"
                image.load()
        else:
            assert url is None


def test_upload_requires_garment_and_matching_session(monkeypatch):
    client = TestClient(app.app)
    sid = client.get("/wardrobe").json()["session_id"]
    uploaded = client.post("/upload", data={"session_id": sid}, files={
        "file": ("shirt.png", photo(), "image/png")
    }).json()
    pid = uploaded["image_id"]
    url = f"/cutout/{sid}/{pid}"
    assert client.get(url).status_code == 404
    item = client.post("/wardrobe/item", json={
        "session_id": sid, "item": {"garment_type": "t_shirt", "photo_id": pid}
    }).json()
    assert item["cutout_url"] == url
    assert client.get(f"/cutout/other/{pid}").status_code == 404
    response = client.get(url)
    assert response.headers["content-type"] == "image/png"
    assert response.headers["x-cutout-confidence"] == "1.0"
    assert "no-store" in response.headers["cache-control"]
    monkeypatch.setattr(app, "cutout", lambda _: pytest.fail("expected a cache hit"))
    assert client.get(url).content == response.content
    client.delete("/wardrobe/item", params={"session_id": sid, "item_id": item["id"]})
    assert client.get(url).status_code == 404
