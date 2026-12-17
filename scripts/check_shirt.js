// Run inside the smoke test using the actual worker's neutral reference.
// Rotate the reference and bend one sleeve independently. This checks the
// geometry separately from the webcam detector, including a partial view.
async ({ neutral, restJoints, faces }) => {
    const T = await import("https://cdn.jsdelivr.net/npm/three@0.180.0/build/three.module.min.js");
    const layer = closetItems.find(item => item.id === "tee-breton");
    const scene = new T.Scene();
    const material = new T.MeshBasicMaterial();
    const rig = rigShirt(T, scene, material, layer);
    const frame = { neutral, restJoints, faces, w: 800, h: 640, f: 900, camera: [0, 1.2, 1.65] };
    const cuffs = [[], []];
    function simulate(yaw, bend, stale = false) {
        const rotate = data => {
            const result = data.slice();
            for (let i = 0; i < data.length; i += 3) {
                const v = new T.Vector3().fromArray(data, i);
                const elbow = new T.Vector3().fromArray(restJoints, 7*3);
                const t = T.MathUtils.smoothstep(v.x, elbow.x - 0.04, elbow.x + 0.04);
                v.sub(elbow).applyAxisAngle(new T.Vector3(0,0,1), bend*t).add(elbow);
                v.applyAxisAngle(new T.Vector3(0,1,0), yaw).toArray(result, i);
            }
            return result;
        };
        const vertices = rotate(neutral), joints = rotate(restJoints);
        const pose = Array.from({ length: 33 }, () => ({ visible: false, x: 0, y: 0 }));
        for (const [mp, mhr] of [[11,5],[12,6],[13,7],[14,8],[15,62],[16,41]]) {
            const k = frame.f / (frame.camera[2] + joints[mhr*3+2]);
            pose[mp] = { visible: true, z: k * joints[mhr*3+2], x: 400 + k * joints[mhr*3],
                y: 320 + k * (joints[mhr*3+1]+1.2) };
        }
        if (Math.abs(Math.cos(yaw)) < 0.01) pose[yaw > Math.PI ? 11 : 12].visible = false;
        const body = stale ? { ...frame, vertices: neutral, joints: restJoints } : { ...frame, vertices, joints };
        if (!rig.fit(body, pose)) throw Error("No fitted shirt");
        const geo = scene.children[0].geometry;
        const pos = geo.attributes.position;
        if (!pos.array.every(Number.isFinite)) throw Error("Invalid cloth coordinates");
        const used = new Set(geo.index.array);
        let distance = Infinity, left = Infinity, right = -Infinity;
        for (const i of used) {
            const x = pos.getX(i), y = -pos.getY(i);
            distance = Math.min(distance, Math.hypot(x - pose[15].x, y - pose[15].y));
            left = Math.min(left, x);
            right = Math.max(right, x);
        }
        if (!cuffs[0].length) {
            for (const i of used) {
                for (const s of [0, 1]) {
                    if (Math.hypot(pos.getX(i) - pose[15+s].x, -pos.getY(i) - pose[15+s].y) < 48)
                        cuffs[s].push(i);
                }
            }
        }
        const centers = cuffs.map((ids, s) => {
            if (ids.length < 3) throw Error("Missing sleeve");
            const center = new T.Vector2();
            for (const id of ids) center.add(new T.Vector2(pos.getX(id), -pos.getY(id)));
            center.divideScalar(ids.length);
            if (center.distanceTo(new T.Vector2(pose[15+s].x, pose[15+s].y)) > 60)
                throw Error("Cuff detached from wrist");
            return center;
        });
        if (distance > 35) throw Error("Sleeve missed wrist by " + distance);
        return { width: right - left, centers, body, pose };
    }
    const landmarks = sign => Array.from({ length: 33 }, (_, i) => ({
        x: 0.5 + (i === 11 ? sign : -sign) * 0.1, y: 0.5, z: 0, visibility: 1
    }));
    let tracked = smoothPose(landmarks(1), null, 800, 640);
    tracked = smoothPose(landmarks(-1), tracked, 800, 640);
    if (tracked[11].x < tracked[12].x) throw Error("Transient label swap flipped the shirt");
    for (let i = 0; i < 2; i++) tracked = smoothPose(landmarks(-1), tracked, 800, 640);
    if (tracked[11].x > tracked[12].x) throw Error("Turn filter stuck on front");
    const front = simulate(0, 0);
    const bent = simulate(0, -1.65);
    const turned = simulate(1.1, 0);
    // Render a full turn, including profile with one hidden shoulder.
    const garment = await loadLayer(layer);
    const renderer = await createGarment(garment);
    const canvas = document.createElement("canvas");
    canvas.width = 800;
    canvas.height = 640;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const sheet = document.createElement("canvas");
    sheet.width = 1250;
    sheet.height = 200;
    const output = sheet.getContext("2d");
    for (let step = 0; step <= 8; step++) {
        const { body, pose, width } = simulate(step * Math.PI / 4, 0);
        ctx.clearRect(0, 0, 800, 640);
        if (!renderer.draw(ctx, pose, canvas, body)) throw Error("Missing shirt at step " + step);
        const center = ctx.getImageData(370, 290, 60, 60).data;
        const coverage = center.filter((v, i) => i % 4 === 3 && v > 200).length;
        if (coverage < 3200) throw Error("Hole in shirt at step " + step + ": " + coverage);
        if (step % 4 === 0 && width < front.width * 0.8) throw Error("Collapsed torso");
        if (step % 2 === 0) output.drawImage(canvas, 125 * step, 0, 250, 200);
    }
    // Force a front-facing worker estimate while the pose faces away.
    const staleBack = simulate(Math.PI, 0, true);
    if (staleBack.width < front.width * 0.8) throw Error("Stale fit collapsed during turn");
    window.turnSheet = sheet.toDataURL();
    renderer.close();
    garment.image.close();
    rig.close();
    material.dispose();
    const shift = front.centers.map((v, i) => v.distanceTo(bent.centers[i]));
    if (shift[0] < 100 || shift[1] > 20) throw Error("Sleeves did not move independently");
    if (front.width - turned.width < 100) throw Error("Missing foreshortening on turn");
    return { width: front.width, turned: turned.width, cuffMotion: shift };
}
