/*
Adapted stretch and bending distance constraints from Matthias Müller's
https://github.com/matthias-research/pages/blob/master/tenMinutePhysics/14-cloth.html
Copyright 2022 Matthias Müller - Ten Minute Physics,
https://www.youtube.com/channel/UCTG_vrRdKYfrpqCv_WV4eyA
www.matthiasMueller.info/tenMinutePhysics

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
*/

// Work in InstantHMR's local coordinates (metres). Rest edges preserve
// fabric length and opposite vertices of adjacent triangles resist bending.
function shirtCloth(rest, indices) {
    const edges = new Map(), links = [];
    function link(i, j, compliance) {
        const length = Math.hypot(rest[i] - rest[j], rest[i+1] - rest[j+1], rest[i+2] - rest[j+2]);
        links.push(i, j, length, compliance);
    }
    for (let t = 0; t < indices.length; t += 3) {
        for (let k = 0; k < 3; k++) {
            const i = 3 * indices[t + k], j = 3 * indices[t + (k + 1) % 3];
            const other = 3 * indices[t + (k + 2) % 3];
            const key = Math.min(i, j) * rest.length + Math.max(i, j);
            if (edges.has(key)) link(other, edges.get(key), 0.001);
            else {
                edges.set(key, other);
                link(i, j, 0.00004);
            }
        }
    }
    const pos = rest.slice(), old = rest.slice(), anchor = rest.slice();
    let time = 0;
    return function solve(target, normals, clearance, now) {
        // Transport particles with the tracked surface. Reset on reacquisition.
        const reset = !time || now - time > 350;
        const dt = Math.min(0.1, Math.max(0.016, (now - time) / 1000)) / 4;
        time = now;
        if (reset) {
            old.set(target);
            pos.set(target);
        } else {
            for (let i = 0; i < pos.length; i++) {
                const move = target[i] - anchor[i];
                pos[i] += move * 0.9;
                old[i] += move;
            }
        }
        anchor.set(target);
        for (let step = 0; step < 4; step++) {
            for (let i = 0; i < pos.length; i++) {
                const p = pos[i];
                pos[i] += 0.66 * (p - old[i]) + (i % 3 === 1 ? 9.81 * dt * dt : 0);
                old[i] = p;
            }
            for (let k = 0; k < links.length; k += 4) {
                const i = links[k], j = links[k+1];
                const x = pos[i] - pos[j], y = pos[i+1] - pos[j+1], z = pos[i+2] - pos[j+2];
                const length = Math.sqrt(x*x + y*y + z*z);
                if (length < 1e-7) continue;
                const alpha = links[k+3] / (dt * dt);
                const s = (links[k+2] / length - 1) / (2 + alpha);
                pos[i] += s*x; pos[i+1] += s*y; pos[i+2] += s*z;
                pos[j] -= s*x; pos[j+1] -= s*y; pos[j+2] -= s*z;
            }
            // Local tangent-plane collision plus a bounded attachment spring.
            for (let i = 0; i < pos.length; i += 3) {
                const x = pos[i]-target[i], y = pos[i+1]-target[i+1], z = pos[i+2]-target[i+2];
                const blend = Math.min(0.84, 0.034 / (Math.sqrt(x*x+y*y+z*z) + 1e-6));
                const dot = x*normals[i] + y*normals[i+1] + z*normals[i+2];
                const lift = Math.max(0, 0.007 - clearance - blend * dot);
                for (let d = i; d < i + 3; d++) {
                    pos[d] = target[d] + (pos[d]-target[d]) * blend + normals[d] * lift;
                }
            }
        }
        return pos;
    };
}

function sleeveLength(type) {
    if (["tank_top", "sweater_vest"].includes(type)) return 0;
    if (["t_shirt", "short_sleeve_shirt"].includes(type)) return 0.52;
    return 1.96;
}

// Relax the irregular cut edge along its boundary and smooth the surface
// with its direct neighbours. Apply the same mapping to UVs to keep stripes
// continuous across the shoulder seam and around the elbow.
function panelSmoother(count, cloth) {
    const oneRing = Array.from({ length: count }, () => new Set());
    const boundary = oneRing.map(() => new Set());
    for (let i = 0; i < cloth.length; i += 3) {
        for (let n = 0; n < 3; n++) {
            const a = cloth[i+n], b = cloth[i+(n+1)%3];
            for (const [u, v] of [[a,b], [b,a]]) {
                oneRing[u].add(v);
                if (!boundary[u].delete(v)) boundary[u].add(v);
            }
        }
    }
    const links = oneRing.map((ring, i) => Array.from(boundary[i].size ? boundary[i] : ring));
    const scratch = new Float32Array(count * 3);
    return (data, stride, passes) => {
        for (let step = 0; step < passes; step++) {
            scratch.set(data);
            for (let i = 0; i < count; i++) {
                const neighbors = links[i];
                if (!neighbors.length) continue;
                for (let c = 0; c < stride; c++) {
                    let sum = 0;
                    for (const j of neighbors) sum += scratch[j*stride+c];
                    const a = i*stride+c;
                    data[a] = 0.45 * scratch[a] + 0.55 * sum / neighbors.length;
                }
            }
        }
    };
}

// MHR has fixed vertex correspondence. Cut the pattern ONCE in its neutral
// A-pose. Each vertex then follows the same surface point through every pose.
function shirtPattern(T, frame, layer) {
    const { neutral, restJoints, faces } = frame;
    const sleeves = sleeveLength(layer.garment_type);
    const shortSleeves = sleeves > 0 && sleeves < 1;
    const coat = ["down_parka", "wool_coat"].includes(layer.garment_type);
    const hem = coat ? -0.75 : layer.id === "croptop-black" ? -1.12 : -0.91;
    const points = [], map = new Map(), uv = [], skin = [], cloth = [], rest = [];
    const joint = i => new T.Vector3().fromArray(restJoints, 3*i);
    const upper = joint(7).sub(joint(5)), lower = joint(62).sub(joint(7));
    const shoulder = joint(5), elbow = joint(7);
    for (let id = 0; id < neutral.length / 3; id++) {
        const v = new T.Vector3().fromArray(neutral, id*3);
        const x = Math.abs(v.x), y = v.y;
        if (y < -1.51 || y > hem + 0.04) continue;
        const p = new T.Vector3(x, y, v.z);
        const a = p.clone().sub(shoulder).dot(upper) / upper.lengthSq();
        const b = p.clone().sub(elbow).dot(lower) / lower.lengthSq();
        const arm = x > 0.19 && x > 0.17 + Math.max(0, y + 1.33) * 0.32;
        const along = arm ? Math.max(0, T.MathUtils.lerp(a, 1 + b, T.MathUtils.smoothstep(a, 0.75, 1.25))) : 0;
        const neck = -1.49 + Math.max(0, 1 - (x / 0.095) ** 2) * (v.z < 0 ? (shortSleeves ? 0.005 : 0.067) : 0.032);
        const inside = y >= neck && (arm ? sleeves > 0 && along <= sleeves : y <= hem);
        const shoulderEase = shortSleeves
            ? T.MathUtils.smoothstep(x, 0.105, 0.235) * (1 - T.MathUtils.smoothstep(along, 0.50, 0.75))
            : 0;
        const point = { id, v, inside, arm, along, shoulderEase, side: v.x > 0 ? 0 : 1 };
        map.set(id, points.length);
        points.push(point);
        rest.push(v.x, v.y, v.z);
        // The central fabric panel supplies the pattern. Sleeves run from
        // shoulder to cuff, so the stripes bend with the elbow.
        const torsoV = (y + 1.49) / (hem + 1.49);
        const vertical = arm ? T.MathUtils.lerp(torsoV, 0.1 + 0.45 * along,
            T.MathUtils.smoothstep(x, 0.185, 0.32)) : torsoV;
        const u = arm ? 0.5 + Math.sign(v.x) * 0.19 + v.z * 0.35 : 0.5 + v.x * 1.18;
        uv.push(T.MathUtils.clamp(u, 0.27, 0.73), 0.075 + 0.88*T.MathUtils.clamp(vertical, 0, 1));
    }
    for (let i = 0; i < faces.length; i += 3) {
        const a = map.get(faces[i]), b = map.get(faces[i+1]), c = map.get(faces[i+2]);
        if (a == null || b == null || c == null) continue;
        const triangle = [points[a], points[b], points[c]];
        if (triangle.filter(p => p.inside).length >= 2) cloth.push(a, b, c);
        else if (triangle.every(p => p.arm)) skin.push(a, b, c);
    }
    const coords = new T.BufferAttribute(new Float32Array(rest), 3);
    const geo = new T.BufferGeometry();
    geo.setIndex(cloth);
    geo.setAttribute("position", coords);
    geo.setAttribute("uv", new T.Float32BufferAttribute(uv, 2));
    const hands = new T.BufferGeometry();
    hands.setIndex(skin);
    hands.setAttribute("position", new T.BufferAttribute(new Float32Array(rest), 3));
    // Identify the rear panel in the neutral pose so its fabric travels
    // with the mesh through a turn. Avoid copying front graphics onto it.
    geo.computeVertexNormals();
    const rear = points.map((p, i) => p.arm ? 0 :
        T.MathUtils.smoothstep(geo.attributes.normal.getZ(i), -0.1, 0.55));
    const smooth = panelSmoother(points.length, cloth);
    smooth(rear, 1, 4);
    geo.setAttribute("rear", new T.Float32BufferAttribute(rear, 1));
    smooth(geo.attributes.uv.array, 2, 5);
    return { geo, hands, points, smooth, solve: shirtCloth(coords.array, cloth), target: new Float32Array(rest.length) };
}

function rigShirt(T, scene, material, layer) {
    let pattern, shirt, bare, previous, solved;
    const clearance = layer.slot === "outer" ? 0.052 : layer.slot === "mid_top" ? 0.041 : 0.032;
    function show(value) {
        if (shirt) shirt.visible = bare.visible = value;
        if (!value) previous = null;
    }
    function fit(frame, pose) {
        const { vertices, joints, camera, w, h, f } = frame;
        if (!(camera[2] > 0.15)) return false;
        if (!pattern) {
            pattern = shirtPattern(T, frame, layer);
            shirt = new T.Mesh(pattern.geo, material);
            bare = new T.Mesh(pattern.hands, new T.MeshBasicMaterial({ colorWrite: false, side: T.DoubleSide }));
            bare.renderOrder = -1;
            shirt.frustumCulled = bare.frustumCulled = false;
            scene.add(shirt, bare);
        }
        const { geo, points, solve, target, hands } = pattern;
        const coords = geo.attributes.position;
        if (frame !== previous) {
            previous = frame;
            for (let k = 0; k < points.length; k++) {
                const i = points[k].id * 3;
                coords.setXYZ(k, vertices[i], vertices[i+1], vertices[i+2]);
            }
            geo.computeVertexNormals();
            const normals = geo.attributes.normal.array;
            pattern.smooth(normals, 3, 5);
            for (let i = 0; i < target.length; i++) {
                const point = points[Math.floor(i / 3)];
                const ease = clearance + point.shoulderEase * 0.051;
                target[i] = coords.array[i] + ease * normals[i];
            }
            solved = solve(target, normals, clearance, performance.now()).slice();
            pattern.smooth(solved, 3, 6);
        }
        // Correct inference lag per joint, including during turns when the
        // screen-space shoulder span alone is a poor estimate of size.
        // Rotate the whole solved surface around the shoulder midpoint
        // before correcting joints. Otherwise a stale front estimate can
        // fold inside out when left and right swap on screen.
        const pivotX = (joints[15] + joints[18]) / 2;
        const pivotZ = (joints[17] + joints[20]) / 2;
        // MediaPipe's relative depth can greatly exceed the projected
        // span. Bound its influence with the fitted metric shoulder length.
        const dxPose = pose[11].x - pose[12].x;
        const span = f * Math.hypot(joints[15]-joints[18], joints[17]-joints[20]) / camera[2];
        const dzPose = T.MathUtils.clamp(pose[11].z - pose[12].z, -span, span);
        let yaw = 0;
        const profile = Math.abs(dzPose) > 2 * Math.abs(dxPose);
        if ((profile || (pose[11].visible && pose[12].visible)) && Math.hypot(dxPose, dzPose) > 15) {
            const delta = Math.atan2(dzPose, dxPose) - Math.atan2(joints[17] - joints[20], joints[15] - joints[18]);
            // Keep the reconstruction for small depth disagreements to limit jitter.
            yaw = Math.atan2(Math.sin(delta), Math.cos(delta));
            yaw *= T.MathUtils.smoothstep(Math.abs(yaw), 0.12, 0.55);
        }
        const c = Math.cos(yaw), s = Math.sin(yaw);
        const turnX = (p, j) => pivotX + c*(p[j]-pivotX) - s*(p[j+2]-pivotZ);
        const turnZ = (p, j) => pivotZ + s*(p[j]-pivotX) + c*(p[j+2]-pivotZ);
        const offsets = [];
        for (const [mhr, mp] of [[5,11],[6,12],[7,13],[8,14],[62,15],[41,16],[9,23],[10,24]]) {
            const j = mhr * 3, k = f / Math.max(0.1, camera[2] + turnZ(joints, j));
            const dx = pose[mp].x - w/2 - k * (turnX(joints, j)+camera[0]);
            const dy = pose[mp].y - h/2 - k * (joints[j+1]+camera[1]);
            offsets.push(new T.Vector2(dx, dy));
        }
        const center = !pose[11].visible ? offsets[1].clone() : !pose[12].visible ? offsets[0].clone()
            : offsets[0].clone().lerp(offsets[1], 0.5);
        for (const [i, key] of [11,12,13,14,15,16,23,24].entries()) {
            if (!pose[key].visible) offsets[i].copy(center);
        }
        const correction = new T.Vector2(), opposite = new T.Vector2();
        for (let k = 0; k < points.length; k++) {
            const { id, side, along, arm, v } = points[k];
            if (arm) {
                const a = (along > 1 ? 2 : 0) + side;
                correction.copy(offsets[a]).lerp(offsets[a+2], Math.min(along, 2) - (a >= 2 ? 1 : 0));
            } else {
                const t = T.MathUtils.clamp((v.y + 1.42) / 0.515, 0, 1);
                correction.copy(offsets[side]).lerp(offsets[6+side], t);
                opposite.copy(offsets[1-side]).lerp(offsets[7-side], t);
                correction.lerp(opposite, 0.5 * (1 - Math.min(Math.abs(v.x) / 0.18, 1)));
            }
            const i = k * 3, j = id * 3;
            const clothZ = turnZ(solved, i), skinZ = turnZ(vertices, j);
            const scale = f / Math.max(0.1, camera[2] + clothZ);
            // Leave a little overlap for the video matte at the collar and cuffs.
            if (layer.garment_type === "t_shirt" && material.userData.matted) {
                const neck = (1 - T.MathUtils.smoothstep(Math.abs(v.x), 0.055, 0.14))
                    * (1 - T.MathUtils.smoothstep(v.y, -1.47, -1.36));
                correction.y -= scale * 0.025 * neck;
                if (arm) correction.x += Math.sign(v.x) * scale * 0.02 * Math.min(1, along * 2);
            }
            coords.setXYZ(k, w/2 + correction.x + scale*(turnX(solved, i)+camera[0]),
                -h/2 - correction.y - scale*(solved[i+1]+camera[1]), -clothZ*f/camera[2]);
            const skin = f / Math.max(0.1, camera[2] + skinZ);
            hands.attributes.position.setXYZ(k, w/2 + correction.x + skin*(turnX(vertices, j)+camera[0]),
                -h/2 - correction.y - skin*(vertices[j+1]+camera[1]), -skinZ*f/camera[2]);
        }
        coords.needsUpdate = hands.attributes.position.needsUpdate = true;
        geo.computeVertexNormals();
        show(true);
        return true;
    }
    return { fit, show, close() {
        shirt?.geometry.dispose();
        bare?.geometry.dispose();
        bare?.material.dispose();
    } };
}
