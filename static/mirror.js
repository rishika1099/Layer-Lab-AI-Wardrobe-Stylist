// All camera pixels stay in this canvas. Only closet images and pose assets are fetched.
const mirrorOrder = ["bottom", "shoes", "base_top", "mid_top", "one_piece", "neck", "outer", "head"];

function isShirt(item) {
    return ["base_top", "mid_top", "outer"].includes(item.slot);
}

async function loadLayer(item, signal) {
    const response = await fetch(item.cutout_url, { signal });
    if (!response.ok) throw new Error("Missing layer");
    const image = await createImageBitmap(await response.blob());
    return { ...item, image, uncertain: Number(response.headers.get("X-Cutout-Confidence") ?? 1) < 0.85 };
}

function smoothPose(raw, last, width, height) {
    // A one-frame left/right label swap mid-turn would put the front
    // panel on the back. Require confirmation for an abrupt reversal.
    if (raw && last && (last.reversals || 0) < 2) {
        const x = last[11].x - last[12].x, z = last[11].z - last[12].z;
        const u = raw[11].x - raw[12].x, v = raw[11].z - raw[12].z;
        if (x*u + z*v < -0.25 * Math.hypot(x, z) * Math.hypot(u, v)) {
            const held = last.slice();
            held.reversals = (last.reversals || 0) + 1;
            return held;
        }
    }
    return raw?.map(({ x, y, z, visibility }, i) => {
        const old = last?.[i];
        // Smooth small jitter but catch up promptly when the camera distance changes.
        const moving = old?.visible && Math.hypot(x * width - old.x, y * height - old.y) > height * 0.045;
        const gain = moving ? 0.87 : 0.42;
        const blend = (value, key) => old?.visible ? gain * value + (1 - gain) * old[key] : value;
        return { x: blend(x * width, "x"), y: blend(y * height, "y"),
            z: blend(z * width, "z"), visible: visibility >= 0.5 };
    });
}

function drawLayer(ctx, pose, { image, slot, garment_type: type }) {
    // Work in camera pixels before reflecting the whole composite. Sort each pair
    // left to right so the garment remains upright even when facing away.
    function pair(index) {
        let a = pose[index], b = pose[index + 1];
        if (!a.visible || !b.visible) return null;
        if (a.x > b.x) [a, b] = [b, a];
        const span = Math.hypot(b.x - a.x, b.y - a.y);
        if (span < 2) return null;
        return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, span,
            angle: Math.atan2(b.y - a.y, b.x - a.x),
            turn: Math.max(-0.18, Math.min(0.18, (b.z - a.z) / span * 0.15)) };
    }
    // Align the top edge to the anchor pair and shear toward the hem.
    function place(anchor, width, offset, height, end) {
        if (!(height > 0)) return false;
        ctx.save();
        ctx.translate(anchor.x, anchor.y);
        ctx.rotate(anchor.angle);
        const lean = end ? (end.x - anchor.x) / height + Math.sin(anchor.angle) : 0;
        ctx.transform(1, 0, lean + anchor.turn, 1, 0, 0);
        ctx.drawImage(image, -width / 2, offset, width, height);
        ctx.restore();
        return true;
    }

    if (slot === "head") {
        const ears = pair(7);
        if (!ears || !pose[0].visible) return false;
        return place(ears, ears.span * 1.45, -ears.span * 1.35, ears.span * 1.1);
    }
    const hips = pair(23);
    if (slot === "shoes") {
        if (!hips) return false;
        const width = hips.span * 0.56;
        const height = Math.min(width * 2 * image.height / image.width, width * 3);
        let drawn = false;
        const feet = [27, 28].sort((a, b) => pose[a].x - pose[b].x);
        for (const [side, index] of feet.entries()) {
            const foot = pose[index], toe = pose[index + 4];
            if (!foot.visible) continue;
            const half = image.width / 2;
            ctx.drawImage(image, half * side, 0, half, image.height,
                (toe.visible ? toe.x : foot.x) - width / 2,
                (toe.visible ? toe.y + width * 0.14 : foot.y + width) - height, width, height);
            drawn = true;
        }
        return drawn;
    }
    if (slot === "bottom") {
        const short = ["shorts", "skirt_thin", "skirt_thick"].includes(type);
        const hem = pair(short ? 25 : 27);
        if (!hips || !hem) return false;
        const rise = hips.span * 0.5;
        const length = (hem.y - hips.y) * (type === "shorts" ? 0.72 : 1);
        return place(hips, hips.span * (type.includes("skirt") ? 2 : 1.65), -rise, length + rise, hem);
    }
    const shoulders = pair(11);
    if (!shoulders) return false;
    const span = shoulders.span;
    if (slot === "neck") return place(shoulders, span * 0.88, -span * 0.32, span * 0.68);
    if (!hips) return false;
    const dress = slot === "one_piece";
    const end = dress ? pair(25) : hips;
    if (!end) return false;
    const extra = ["wool_coat", "down_parka"].includes(type) ? 0.65 : 0.22;
    return place(shoulders, span * (dress ? 1.25 : slot === "outer" ? 1.8 : 1.62),
        -span * 0.23, end.y - shoulders.y + span * (extra + 0.09), end);
}

async function openMirror(items) {
    const dialog = document.querySelector("#mirror");
    const video = dialog.querySelector("video");
    const canvas = dialog.querySelector("canvas");
    const ctx = canvas.getContext("2d");
    const status = dialog.querySelector("#mirror-status");
    const warning = dialog.querySelector("#mirror-warning");
    const controls = dialog.querySelector("#mesh-controls");
    const enhanced = controls.querySelector("input");
    const state = controls.querySelector("span");
    const fitMessages = {
        idle: "Turn on 3D fit to preview a top.",
        loading: "Preparing 3D fit (89 MiB on first use)...",
        waiting: "Move into view for live tracking.",
        active: "Live fit active",
        unavailable: "Couldn't load the fit model. Check your connection and turn 3D fit back on to retry."
    };
    controls.hidden = true;
    enhanced.checked = false;
    state.textContent = fitMessages.idle;
    const tops = dialog.querySelector("#mirror-tops");
    const picker = tops.querySelector("select");
    tops.hidden = true;
    picker.replaceChildren();
    const solo = dialog.querySelector("#mirror-solo");
    const onlyDress = solo.querySelector("input");
    onlyDress.checked = false;
    solo.hidden = true;
    const save = dialog.querySelector("#mirror-save");
    const controller = new AbortController();
    const { signal } = controller;
    const selected = items.filter(item => item.cutout_url)
        .sort((a, b) => mirrorOrder.indexOf(a.slot) - mirrorOrder.indexOf(b.slot));
    let meshTracker, dress, shirt, topLayer, tracker, frame, pose, lastTime = -1, layers = [];

    enhanced.addEventListener("change", () => {
        meshTracker?.close();
        meshTracker = null;
        state.removeAttribute("aria-busy");
        state.textContent = topLayer ? fitMessages.idle : "Standard dress preview";
        if (enhanced.checked) {
            try {
                meshTracker = trackMesh(controls.dataset.worker, key => {
                    state.setAttribute("aria-busy", String(key === "loading"));
                    state.textContent = fitMessages[key];
                    if (key === "unavailable") enhanced.checked = false;
                }, !!topLayer);
            } catch {
                enhanced.checked = false;
                state.textContent = fitMessages.unavailable;
            }
        }
    }, { signal });

    function stop() {
        meshTracker?.close();
        meshTracker = null;
        controller.abort();
        cancelAnimationFrame(frame);
        video.srcObject?.getTracks().forEach(track => track.stop());
        video.srcObject = null;
        video.hidden = true;
        tracker?.close();
        tracker = null;
        shirt?.close();
        shirt = null;
        dress?.close();
        dress = null;
        layers.forEach(layer => layer.image.close());
        layers = [];
        canvas.width = 0;
        canvas.hidden = true;
        save.disabled = true;
    }
    function fail(message) {
        if (signal.aborted) return;
        stop();
        status.textContent = message;
    }
    function render(now) {
        if (signal.aborted || !dialog.open) return;
        frame = requestAnimationFrame(render);
        if (video.readyState < 2 || video.currentTime === lastTime) return;
        lastTime = video.currentTime;
        let detection;
        try {
            const w = video.videoWidth, h = video.videoHeight;
            if (canvas.width !== w || canvas.height !== h) {
                canvas.width = w;
                canvas.height = h;
                pose = null;
            }
            detection = tracker.detectForVideo(video, now);
            const raw = detection.landmarks[0];
            pose = smoothPose(raw, pose, w, h);
            ctx.setTransform(-1, 0, 0, 1, w, 0);
            ctx.drawImage(video, 0, 0, w, h);
            const body = meshTracker?.update(video, pose);
            let count = 0, topDrawn = false;
            const active = layers.filter(layer => onlyDress.checked
                ? layer.slot === "one_piece" : !isShirt(layer) || layer === topLayer);
            if (pose) for (const layer of active) {
                if (layer === topLayer && !shirt) continue;
                const renderer = layer === topLayer ? shirt : layer.slot === "one_piece" ? dress : null;
                const drawn = renderer ? renderer.draw(ctx, pose, video, body) : drawLayer(ctx, pose, layer);
                if (drawn) count++;
                if (layer === topLayer) topDrawn = drawn;
            }
            video.hidden = true;
            canvas.hidden = false;
            const waitingForTop = topLayer && !onlyDress.checked && !topDrawn;
            save.disabled = !count || !!waitingForTop;
            const message = waitingForTop ? topLayer.name
                : count === active.length ? active.map(layer => layer.name).join(" · ")
                : shirt && !onlyDress.checked && pose?.[11].visible && pose?.[12].visible
                    ? topLayer.name + " · Step back to see the remaining pieces."
                : "Step back and face the camera to bring all the layers into view.";
            if (status.textContent !== message) status.textContent = message;
        } catch {
            fail("Tracking stopped. Close the mirror and try again.");
        } finally {
            detection?.close?.();
        }
    }

    dialog.querySelector("h2").textContent = "Live mirror";
    dialog.showModal();
    dialog.addEventListener("close", stop, { once: true });
    window.addEventListener("pagehide", () => {
        stop();
        dialog.close();
    }, { signal });
    save.addEventListener("click", () => {
        const link = document.createElement("a");
        link.download = "layer-lab.png";
        link.href = canvas.toDataURL("image/png");
        link.click();
    }, { signal });
    warning.hidden = true;
    if (!selected.length) return fail("Choose an outfit with garment photos to use Live mirror.");
    if (!navigator.mediaDevices?.getUserMedia) return fail("Open Layer Lab over HTTPS or on localhost to use your camera.");
    status.textContent = "Allow camera access to start the mirror.";
    let stream;
    try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" }, audio: false });
    } catch (error) {
        return fail(error.name === "NotAllowedError"
            ? "Camera access is off. Allow it in your browser settings, then reopen Live mirror."
            : "Camera unavailable. Check that it is connected and free, then try again.");
    }
    if (signal.aborted || !dialog.open) return stream.getTracks().forEach(track => track.stop());
    stream.getVideoTracks()[0].addEventListener("ended", () => fail("Camera disconnected. Reopen Live mirror to try again."), { signal });
    video.srcObject = stream;
    status.textContent = "Loading your layers and pose tracker...";
    try {
        await video.play();
        if (signal.aborted) return;
        video.hidden = false;
        const loaded = await Promise.all(selected.map(item => loadLayer(item, signal).catch(() => null)));
        if (signal.aborted) return loaded.forEach(layer => layer?.image.close());
        layers = loaded.filter(Boolean);
        if (!layers.length) return fail("No usable garment photos. Try a plain, contrasting backdrop.");
        if (layers.length < selected.length || layers.some(layer => layer.uncertain)) {
            warning.hidden = false;
            warning.textContent = "Some layers may be missing or uneven. Try photos on a plain, contrasting backdrop.";
        }
        const garment = layers.find(layer => layer.slot === "one_piece");
        if (garment) {
            const mesh = await createGarment(garment).catch(() => null);
            if (signal.aborted) return mesh?.close();
            dress = mesh;
            controls.hidden = !mesh || garment.id !== "dress-slip";
            solo.hidden = layers.length === 1;
            if (!mesh) {
                warning.hidden = false;
                warning.textContent = "3D unavailable. Showing the 2D preview.";
            }
        }
        const choices = layers.filter(isShirt);
        if (choices.length) {
            for (const layer of choices) picker.add(new Option(layer.name, layer.id));
            picker.selectedIndex = choices.length - 1;
            tops.hidden = choices.length < 2;
            async function changeTop() {
                const choice = choices[picker.selectedIndex];
                const next = await createGarment(choice).catch(() => null);
                if (signal.aborted || picker.value !== choice.id) return next?.close();
                shirt?.close();
                topLayer = choice;
                shirt = next;
                if (!shirt) {
                    warning.hidden = false;
                    warning.textContent = "This top needs WebGL. Try another browser with graphics acceleration enabled.";
                }
            }
            picker.addEventListener("change", changeTop, { signal });
            await changeTop();
            if (signal.aborted) return;
            controls.hidden = !shirt && controls.hidden;
        }
        dialog.querySelector("h2").textContent = shirt ? "Live mirror · 3D top" : dress ? "Live mirror · 3D dress" : "Live mirror";
        const model = await createPoseTracker("VIDEO");
        if (signal.aborted) return model.close();
        tracker = model;
        if (!controls.hidden) {
            enhanced.checked = true;
            enhanced.dispatchEvent(new Event("change"));
        }
        frame = requestAnimationFrame(render);
    } catch {
        fail("The mirror couldn't load. Check your connection and reopen it.");
    }
}
