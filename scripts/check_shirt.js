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
    function simulate(yaw, bend) {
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
            pose[mp] = { visible: true, x: 400 + k * joints[mhr*3],
                y: 320 + k * (joints[mhr*3+1]+1.2) };
        }
        if (!rig.fit({ ...frame, vertices, joints }, pose)) throw Error("No fitted shirt");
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
        return { width: right - left, centers };
    }
    const front = simulate(0, 0);
    const bent = simulate(0, -1.65);
    const turned = simulate(1.1, 0);
    rig.close();
    material.dispose();
    const shift = front.centers.map((v, i) => v.distanceTo(bent.centers[i]));
    if (shift[0] < 100 || shift[1] > 20) throw Error("Sleeves did not move independently");
    if (front.width - turned.width < 100) throw Error("Missing foreshortening on turn");
    return { width: front.width, turned: turned.width, cuffMotion: shift };
}
