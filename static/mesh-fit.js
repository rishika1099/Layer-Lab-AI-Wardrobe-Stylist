// The preview continues while one crop at a time goes to
// the worker. MediaPipe locates the person, InstantHMR reconstructs the mesh.
function trackMesh(url, onStatus, upperBody) {
    const worker = new Worker(url, { type: "module" });
    const crop = document.createElement("canvas");
    crop.width = crop.height = 288;
    const ctx = crop.getContext("2d", { willReadFrequently: true });
    let ready = false, busy = false, template, latest, pending, epoch = 0;
    let tracked = false, lastStatus;
    function status(s) {
        if (lastStatus !== s) onStatus(s);
        lastStatus = s;
    }
    function fail() {
        worker.terminate();
        ready = false;
        latest = null;
        status("unavailable");
    }
    worker.onerror = fail;
    worker.onmessage = ({ data }) => {
        if (data.error) return fail();
        if (data.faces) {
            template = data;
            ready = true;
            status("waiting");
            return;
        }
        busy = false;
        if (pending.epoch !== epoch || !tracked) return;
        if (!data.camera.every(Number.isFinite) || data.camera[2] <= 0.15 || !data.vertices.every(Number.isFinite) || !data.joints.every(Number.isFinite)) {
            latest = null;
            status("waiting");
            return;
        }
        latest = { ...data, ...pending, ...template, time: performance.now() };
        status("active");
    };
    worker.postMessage({ init: true });
    status("loading");
    function update(video, pose) {
        if (!ready) return null;
        const w = video.videoWidth, h = video.videoHeight;
        // The far shoulder normally disappears in profile. The reconstructed
        // mesh still has both joints, so anchor it with the near one.
        const visible = pose && (upperBody ? pose[11].visible || pose[12].visible
            : [11, 12, 23, 24].every(i => pose[i].visible));
        if (!visible || (latest && (latest.w !== w || latest.h !== h))) {
            if (tracked) epoch++;
            tracked = false;
            latest = null;
            status("waiting");
            return null;
        }
        tracked = true;
        if (!busy) {
            const points = pose.filter(p => p.visible);
            if (points.length < 2) return null;
            const x = points.map(p => p.x), y = points.map(p => p.y);
            const left = Math.min(...x), top = Math.min(...y);
            const right = Math.max(...x), bottom = Math.max(...y);
            const size = Math.max(right - left, bottom - top) * 1.12;
            if (size < 32) return null;
            const cx = (left + right) / 2, cy = (top + bottom) / 2 - size * 0.035;
            const f = 1.05 * Math.hypot(w, h);
            const side = size * 1.2;
            ctx.fillRect(0, 0, 288, 288);
            ctx.drawImage(video, cx - side / 2, cy - side / 2, side, side, 0, 0, 288, 288);
            const pixels = ctx.getImageData(0, 0, 288, 288).data;
            pending = { f, w, h, epoch };
            busy = true;
            worker.postMessage({ pixels, cliff: [Math.atan((cx - w / 2) / f),
                Math.atan((cy - h / 2) / f), size / f] }, [pixels.buffer]);
        }
        if (latest && performance.now() - latest.time < 500) return latest;
        status("waiting");
        return null;
    }
    return { update, close: () => worker.terminate() };
}

// Create a fitted slip with a continuous front and back, two shoulder straps,
// and a flared skirt. Bone weights and UVs are authored once in rest space.
// Recovered vertices are used for cross sections and a depth-only prepass.
function rigSlip(T, scene, material) {
    const { Vector3, MathUtils: { clamp, lerp } } = T;
    const geometry = new T.BufferGeometry();
    const xyz = [], uv = [], indices = [], weights = [], joints = [];
    const bones = Array.from({ length: 9 }, () => new T.Bone());
    const sides = 80, rows = 65;
    function vertex(x, y, z, u, v, bone) {
        xyz.push(x, y, z);
        uv.push(u, v);
        const a = Math.floor(bone), fraction = bone - a;
        joints.push(a, Math.min(a + 1, bones.length - 1), 0, 0);
        weights.push(1 - fraction, fraction, 0, 0);
    }
    for (let r = 0; r < rows; r++) {
        const t = r / (rows - 1);
        for (let i = 0; i < sides; i++) {
            const angle = 2 * Math.PI * i / sides, x = Math.sin(angle), z = Math.cos(angle);
            const fold = (0.009 + 0.055 * Math.max(0, t * 2 - 1)) *
                (Math.sin(12 * angle + t * 1.2) + 0.3 * Math.cos(21 * angle));
            const edge = (0.08 + 0.16 * z * z + 0.07 * x ** 12) * Math.max(0, 1 - 6 * t);
            vertex(x * (1 + fold), -edge + fold * 0.22, z * (1 + fold),
                0.5 + x * (0.30 + t * 0.13), 0.15 + t * 0.82, t * 8);
            const a = r * sides + i, b = r * sides + (i + 1) % sides;
            if (r) indices.push(a - sides, a, b, a - sides, b, b - sides);
        }
    }
    for (const sign of [-1, 1]) {
        for (let i = 0; i <= 24; i++) {
            const a = xyz.length / 3, angle = Math.PI * i / 24;
            for (const edge of [-1, 1]) {
                vertex(sign * (0.81 + edge * 0.026), -0.17 + Math.sin(angle) * 0.395,
                    0.61 * Math.cos(angle), 0.5 + edge * 0.02, 0.17 + i / 200, 0);
            }
            if (i) indices.push(a - 2, a, a + 1, a - 2, a + 1, a - 1);
        }
    }
    geometry.setAttribute("position", new T.Float32BufferAttribute(xyz, 3));
    geometry.setAttribute("uv", new T.Float32BufferAttribute(uv, 2));
    geometry.setAttribute("skinIndex", new T.Uint16BufferAttribute(joints, 4));
    geometry.setAttribute("skinWeight", new T.Float32BufferAttribute(weights, 4));
    geometry.setIndex(indices);
    // Smooth outward normals in the undeformed panel coordinates.
    const normals = xyz.slice();
    for (let i = 0; i < normals.length; i += 3) {
        normals[i + 1] = 0;
        if (i >= sides * rows * 3) continue;
        const angle = 2 * Math.PI * ((i / 3) % sides) / sides;
        const t = Math.floor(i / 3 / sides) / (rows - 1);
        const slope = (0.009 + 0.055 * Math.max(0, t * 2 - 1)) *
            (12 * Math.cos(12 * angle + t * 1.2) - 6.3 * Math.sin(21 * angle));
        normals[i] -= slope * Math.cos(angle);
        normals[i + 2] += slope * Math.sin(angle);
    }
    geometry.setAttribute("normal", new T.Float32BufferAttribute(normals, 3));
    const slip = new T.SkinnedMesh(geometry, material);
    slip.add(...bones);
    slip.bind(new T.Skeleton(bones));
    slip.frustumCulled = false;
    // Limit depth occlusion to the tracked arm and hand regions so an
    // estimated hand extending past the real one cannot reveal the backdrop.
    const segments = Array.from({ length: 6 }, () => new T.Vector4());
    const uniforms = { segments: { value: segments }, span: { value: 0 } };
    const depth = new T.Mesh(new T.BufferGeometry(), new T.ShaderMaterial({
        colorWrite: false, side: T.DoubleSide, uniforms,
        vertexShader: `void main() {
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
        }`,
        fragmentShader: `uniform vec4 segments[6];
            uniform float span;
            void main() {
                bool keep = false;
                for (int i = 0; i < 6; i++) {
                    vec2 delta = segments[i].zw - segments[i].xy;
                    vec2 p = gl_FragCoord.xy - segments[i].xy;
                    float t = clamp(dot(p, delta) / max(1., dot(delta, delta)), 0., 1.);
                    float radius = i < 2 ? 0.11 : (i < 4 ? 0.075 : 0.063);
                    keep = keep || length(p - delta * t) < radius * span;
                }
                if (!keep) discard;
                gl_FragColor = vec4(0.);
            }`
    }));
    depth.renderOrder = -1;
    depth.frustumCulled = false;
    scene.add(depth, slip);
    let previous;
    function show(value) {
        depth.visible = slip.visible = value;
        if (!value) previous = null;
    }
    show(false);

    function fit(frame, pose) {
        const { vertices, joints: raw, faces, camera, f, w, h } = frame;
        const points = depth.geometry;
        if (!points.index) {
            points.setIndex(new T.BufferAttribute(faces, 1));
            points.setAttribute("position", new T.BufferAttribute(new Float32Array(vertices.length), 3));
        }
        // Project the MHR mesh into the same pixel space as the live feed.
        // Compensate for worker latency with the current shoulder midpoint.
        function project(data, i, target) {
            const z = camera[2] + data[i + 2], k = f / Math.max(0.1, z);
            return target.set(w / 2 + k * (data[i] + camera[0]),
                -h / 2 - k * (data[i + 1] + camera[1]), -data[i + 2] * f / camera[2]);
        }
        const joint = i => project(raw, 3 * i, new Vector3());
        const mid = i => joint(i).lerp(joint(i + 1), 0.5);
        const axis = i => joint(i).sub(joint(i + 1)).normalize();
        const top = mid(5), hip = mid(9), knee = mid(11);
        const span = joint(5).distanceTo(joint(6));
        if (!(span > 10 && span < w * 1.6 && hip.y < top.y)) return false;
        uniforms.span.value = span;
        for (const [i, segment] of segments.entries()) {
            const a = pose[11 + i], b = pose[(i < 4 ? 13 : 15) + i];
            // Keep the strap visible where the upper arm joins the shoulder.
            const start = i < 2 ? 0.32 : 0;
            if (a.visible && b.visible) segment.set(lerp(a.x, b.x, start), h - lerp(a.y, b.y, start), b.x, h - b.y);
            else segment.set(-w, -h, -w, -h);
        }
        const dx = (pose[11].x + pose[12].x) / 2 - top.x;
        const dy = -(pose[11].y + pose[12].y) / 2 - top.y;
        // Move the previous reconstruction with the live camera landmarks
        // between inferences. Refit the rig only when another mesh arrives.
        depth.position.set(dx, dy, 0);
        if (previous === frame) {
            for (const bone of bones) bone.position.copy(bone.userData.anchor).add(depth.position);
            return true;
        }
        previous = frame;
        const side = axis(5), pelvis = axis(9);
        const v = new Vector3(), delta = new Vector3();
        const sections = bones.map((_, i) => {
            const t = Math.min(i / 4, 1);
            const right = side.clone().lerp(pelvis, t).normalize();
            const front = new Vector3(-right.z, 0, right.x).normalize();
            const pos = top.clone().lerp(hip, t);
            if (i > 4) {
                const leg = knee.clone().sub(hip);
                leg.y = clamp(leg.y, -1.6 * span, -0.92 * span);
                pos.addScaledVector(leg, (i - 4) * 0.34);
            }
            return { right, front, pos, xs: [], zs: [] };
        });
        const coords = points.attributes.position;
        for (let j = 0; j < vertices.length; j += 3) {
            project(vertices, j, v);
            coords.setXYZ(j / 3, v.x, v.y, v.z);
            const i = Math.round(4 * (top.y - v.y) / (top.y - hip.y));
            if (i < 0 || i > 4) continue;
            const section = sections[i];
            delta.subVectors(v, section.pos);
            const x = Math.abs(delta.dot(section.right)) / span;
            const z = Math.abs(delta.dot(section.front)) / span;
            if (x < 0.54 && z < 0.49) {
                if (z < 0.2) section.xs.push(x);
                if (x < 0.26) section.zs.push(z);
            }
        }
        coords.needsUpdate = true;
        const extent = values => values.sort((a, b) => a - b)[Math.floor(values.length * 0.96)] || 0;
        let width, thickness;
        for (const [i, section] of sections.entries()) {
            const { right, front, pos, xs, zs } = section;
            const bone = bones[i];
            if (i <= 4) {
                const pattern = [0.45, 0.48, 0.41, 0.48, 0.54][i];
                width = clamp(extent(xs) + 0.025, pattern, pattern + 0.045);
                thickness = clamp(extent(zs) + 0.05, 0.34, 0.52);
            } else {
                width += 0.043;
                thickness += 0.025;
            }
            bone.userData.anchor = pos;
            bone.position.copy(pos).add(depth.position);
            bone.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(right,
                front.clone().cross(right).normalize(), front));
            bone.scale.set(span * width, span * 0.55, span * thickness);
        }
        show(true);
        return true;
    }
    return { fit, show, close() {
        geometry.dispose();
        slip.skeleton.dispose();
        depth.geometry.dispose();
        depth.material.dispose();
    } };
}
