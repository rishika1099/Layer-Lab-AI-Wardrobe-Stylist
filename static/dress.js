// The lightweight preview uses elliptical cross sections. Camera pixels are world
// units, with positive Z toward the viewer. MediaPipe uses the opposite Z.
async function clothingMask(THREE) {
    const vision = await import(`${MEDIAPIPE}/vision_bundle.mjs`);
    const files = await vision.FilesetResolver.forVisionTasks(`${MEDIAPIPE}/wasm`);
    const modelAssetPath = "https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/1/selfie_multiclass_256x256.tflite";
    const model = await vision.ImageSegmenter.createFromOptions(files, {
        baseOptions: { modelAssetPath, delegate: "CPU" }, runningMode: "VIDEO",
        outputConfidenceMasks: true, outputCategoryMask: false
    });
    const input = document.createElement("canvas");
    input.width = input.height = 256;
    const ctx = input.getContext("2d");
    const bytes = new Uint8Array(256 * 256);
    const texture = new THREE.DataTexture(bytes, 256, 256, THREE.RedFormat);
    texture.flipY = true;
    texture.minFilter = texture.magFilter = THREE.LinearFilter;
    return {
        texture,
        update(video) {
            ctx.drawImage(video, 0, 0, 256, 256);
            model.segmentForVideo(input, performance.now(), result => {
                // The pinned multiclass model uses class 4 for clothing.
                const mask = result.confidenceMasks[4].getAsFloat32Array();
                for (let i = 0; i < bytes.length; i++) bytes[i] = Math.round(255 * mask[i]);
                texture.needsUpdate = true;
            });
        },
        close() { model.close(); texture.dispose(); }
    };
}

async function createGarment(layer) {
    const THREE = await import("https://cdn.jsdelivr.net/npm/three@0.180.0/build/three.module.min.js");
    const { Vector3, MathUtils: { clamp, lerp } } = THREE;
    const topLayer = isShirt(layer);
    const satin = layer.garment_type === "dress_thin";
    const mini = layer.id === "dress-burgundy";
    const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(0, 1, 1, 0, 1, 20000);
    camera.position.z = 10000;
    const light = new THREE.DirectionalLight(0xfff6ed, 2);
    light.position.set(-1, 1, 1);
    scene.add(light, new THREE.AmbientLight(0xffffff, 1.85));

    // ImageBitmap orientation is fixed during decode. Sample the opaque
    // panel inside the silhouette, leaving straps and armholes to geometry.
    const texture = new THREE.Texture(layer.image);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.needsUpdate = true;
    const material = new THREE.MeshPhongMaterial({
        map: texture, side: topLayer ? THREE.FrontSide : THREE.DoubleSide, shininess: satin ? 34 : 9,
        specular: satin ? 0x323038 : 0x080808
    });
    // Transfer broad shadows and folds without tinting the chosen fabric.
    // A small, blurred luminance sample keeps this local to the video frame.
    const lighting = topLayer ? document.createElement("canvas") : null;
    const shade = lighting && new THREE.CanvasTexture(lighting);
    let mask, closed = false;
    const maskUniform = { value: null }, maskWeight = { value: 0 };
    if (layer.garment_type === "t_shirt") {
        clothingMask(THREE).then(result => {
            if (closed) result.close();
            else {
                mask = result;
                material.userData.matted = true;
            }
        }).catch(() => {}); // The fitted mesh can render independently.
    }
    if (lighting) {
        lighting.width = 384;
        lighting.height = 256;
        material.transparent = true;
        material.onBeforeCompile = shader => {
            shader.vertexShader = "attribute float rear; varying float backPanel;\n" +
                shader.vertexShader.replace("#include <begin_vertex>", `#include <begin_vertex>
                    backPanel = rear;`);
            shader.fragmentShader = "varying float backPanel;\n" + shader.fragmentShader;
            shader.uniforms.lightSample = { value: shade };
            shader.uniforms.fitProjection = { value: camera.projectionMatrix };
            shader.uniforms.clothing = maskUniform;
            shader.uniforms.maskWeight = maskWeight;
            shader.fragmentShader = "uniform sampler2D clothing; uniform float maskWeight; uniform mat4 fitProjection; uniform sampler2D lightSample;\n" + shader.fragmentShader.replace(
                "#include <map_fragment>", `#include <map_fragment>
                // Repeat a side strip, preserving horizontal patterns and
                // excluding the front collar and the center of the print.
                float strip = abs(fract(vMapUv.x * 4.0) - 0.5);
                vec2 backUV = vec2(0.295 + strip * 0.15, vMapUv.y);
                diffuseColor.rgb = mix(diffuseColor.rgb, texture2D(map, backUV).rgb, backPanel);
                vec2 screenUV = (fitProjection * vec4(-vViewPosition, 1.0)).xy * 0.5 + 0.5;
                if (maskWeight > 0.0) {
                    float fabric = texture2D(clothing, screenUV).r;
                    diffuseColor.a *= mix(1.0, smoothstep(0.15, 0.52, fabric), maskWeight);
                    if (diffuseColor.a < 0.01) discard;
                }
                vec3 luma = vec3(0.299, 0.587, 0.114);
                float local = dot(texture2D(lightSample, screenUV).rgb, luma);
                float nearby = dot(texture2D(lightSample, screenUV, 3.0).rgb, luma);
                diffuseColor.rgb *= clamp(0.88 + 1.35 * (local - nearby), 0.63, 1.03);`);
        };
    }
    const parts = [];
    function tube(sides, rows, panelWidth) {
        const geo = new THREE.BufferGeometry();
        const coords = new THREE.BufferAttribute(new Float32Array(sides * rows * 3), 3);
        const uv = new THREE.BufferAttribute(new Float32Array(sides * rows * 2), 2);
        const indices = [];
        for (let r = 0; r < rows; r++) {
            for (let i = 0; i < sides; i++) {
                const a = r * sides + i, b = r * sides + (i + 1) % sides;
                if (r) indices.push(a - sides, a, b, a - sides, b, b - sides);
                uv.setXY(a, 0.5 + panelWidth * Math.sin(i * 2 * Math.PI / sides),
                    lerp(satin ? 0.145 : 0.11, 0.975, r / (rows - 1)));
            }
        }
        geo.setAttribute("position", coords);
        geo.setAttribute("uv", uv);
        geo.setIndex(indices);
        const mesh = new THREE.Mesh(geo, material);
        mesh.frustumCulled = false;
        scene.add(mesh);
        parts.push(mesh);
        return function update(point) {
            mesh.visible = !!point;
            if (!point) return;
            for (let r = 0; r < rows; r++) {
                for (let i = 0; i < sides; i++) {
                    const p = point(r / (rows - 1), i * 2 * Math.PI / sides);
                    coords.setXYZ(r * sides + i, p.x, -p.y, p.z);
                }
            }
            coords.needsUpdate = true;
            geo.computeVertexNormals();
        };
    }
    const rig = topLayer ? rigShirt(THREE, scene, material, layer)
        : layer.id === "dress-slip" ? rigSlip(THREE, scene, material) : null;
    const fabric = topLayer ? null : tube(72, 52, 0.24);
    const arms = topLayer ? [] : [tube(20, 24, 0.06), tube(20, 24, 0.06)];
    const center = (a, b) => a.clone().lerp(b, 0.5);
    // A smooth radius profile from neckline to hem. The skirt hangs from the
    // hip ring even if the camera only shows the upper half of the dress.
    const profile = satin ? [0.47, 0.52, 0.49, 0.44, 0.46, 0.55, 0.59]
        : [0.56, 0.57, 0.52, 0.49, 0.51, 0.56, 0.59];
    function radius(t) {
        if (t >= 1) return 0.59 + (t - 1) * (satin ? 0.15 : 0.065);
        const index = t * 6, i = Math.floor(index);
        return lerp(profile[i], profile[i + 1], THREE.MathUtils.smoothstep(index - i, 0, 1));
    }

    function draw(ctx, pose, video, body) {
        if (!topLayer && (!pose[11].visible || !pose[12].visible)) return false;
        const { width, height } = ctx.canvas;
        if (renderer.domElement.width !== width || renderer.domElement.height !== height) {
            renderer.setSize(width, height, false);
            camera.right = width;
            camera.bottom = -height;
            camera.top = 0;
            camera.updateProjectionMatrix();
        }
        if (rig && body && rig.fit(body, pose)) {
            if (lighting) {
                lighting.getContext("2d").drawImage(video, 0, 0, lighting.width, lighting.height);
                shade.needsUpdate = true;
                if (mask) {
                    try {
                        // In profile the selfie mask can classify large areas
                        // of the shirt as skin. Rely on mesh depth at that angle.
                        const dx = Math.abs(pose[11].x - pose[12].x);
                        const dz = Math.abs(pose[11].z - pose[12].z);
                        maskWeight.value = pose[11].visible && pose[12].visible
                            ? THREE.MathUtils.smoothstep(dx / Math.max(1, dz), 0.12, 0.65) : 0;
                        if (maskWeight.value > 0) {
                            mask.update(video);
                            maskUniform.value = mask.texture;
                        }
                    } catch {
                        mask.close();
                        mask = null;
                        material.userData.matted = false;
                        maskUniform.value = null;
                        maskWeight.value = 0;
                    }
                }
            }
            parts.forEach(mesh => { mesh.visible = false; });
            renderer.render(scene, camera);
            ctx.drawImage(renderer.domElement, 0, 0);
            return true;
        }
        rig?.show(false);
        // A dress approximation has no set-in sleeves. Keep camera pixels
        // visible until a tracked shirt mesh is ready, including on pose loss.
        if (topLayer) return false;
        const p = pose.map(v => new Vector3(v.x, v.y, -v.z));
        const shoulder = center(p[11], p[12]);
        const axis = p[11].clone().sub(p[12]);
        const span = axis.length();
        if (span < 8) return false;
        axis.normalize();
        const pelvis = pose[23].visible && pose[24].visible;
        const hip = pelvis ? center(p[23], p[24]) : shoulder.clone().add(new Vector3(0, 1.42 * span, 0));
        const hipAxis = pelvis ? p[23].clone().sub(p[24]).normalize() : axis;
        const leg = pose[25].visible && pose[26].visible ? center(p[25], p[26]).sub(hip)
            : new Vector3(0, span * 1.25, 0);
        leg.y = clamp(leg.y, span * 0.9, span * 1.55);
        leg.x *= 0.55;
        leg.z *= 0.4;
        const length = mini ? 0.77 : 1.42;
        function ring(t, angle) {
            const s = Math.sin(angle), c = Math.cos(angle);
            const u = Math.min(t, 1);
            const side = axis.clone().lerp(hipAxis, u).normalize();
            const front = new Vector3(-side.z, 0, side.x).normalize();
            const pos = shoulder.clone().lerp(hip, u);
            if (t > 1) pos.addScaledVector(leg, (t - 1) * length);
            const pleat = Math.sin(11 * angle + t * 1.7) + 0.45 * Math.sin(17 * angle - t);
            const folds = pleat * (0.004 + 0.022 * Math.max(t - 1, 0));
            pos.addScaledVector(side, span * s * (radius(t) + folds));
            pos.addScaledVector(front, span * c * (0.64 * radius(t) + folds));
            // Scoop the neckline and shape the hem in three dimensions.
            const neckline = satin ? 0.11 + 0.16 * c * c : -0.19 + 0.1 * Math.pow(c, 10);
            pos.y += span * (neckline * Math.max(0, 1 - t * 3) + folds * 0.45);
            return pos;
        }
        fabric((v, angle) => ring(2 * v, angle));

        for (const i of [0, 1]) {
            const sign = i ? -1 : 1;
            if (satin) {
                const start = ring(0, sign * 1.04);
                const end = ring(0, sign * (Math.PI - 1.04));
                const peak = shoulder.clone().addScaledVector(axis, sign * span * 0.38);
                peak.y -= span * 0.18;
                const curve = new THREE.CatmullRomCurve3([start, peak, end]);
                arms[i]((t, a) => {
                    const v = curve.getPoint(t);
                    v.addScaledVector(axis, Math.cos(a) * span * 0.014);
                    return v.addScaledVector(curve.getTangent(t).cross(axis).normalize(), Math.sin(a) * span * 0.01);
                });
            } else {
                const elbow = 13 + i, wrist = 15 + i;
                if (!pose[elbow].visible) {
                    arms[i](null);
                    continue;
                }
                const top = p[11 + i].clone();
                top.y -= span * 0.18;
                const path = [top, p[elbow]];
                if (pose[wrist].visible) path.push(p[wrist]);
                const curve = new THREE.CatmullRomCurve3(path);
                arms[i]((t, a) => {
                    const tangent = curve.getTangent(t);
                    const across = new Vector3(tangent.y, -tangent.x, 0).normalize();
                    const depth = across.clone().cross(tangent);
                    const cap = 0.25 + 0.75 * Math.sqrt(Math.min(1, t * 8));
                    const size = span * lerp(0.22, 0.095, t) * cap;
                    return curve.getPoint(t).addScaledVector(across, size * Math.sin(a))
                        .addScaledVector(depth, size * Math.cos(a));
                });
            }
        }
        renderer.render(scene, camera);
        ctx.drawImage(renderer.domElement, 0, 0);
        // Restore nearer hands and bare arms from the same camera frame.
        for (const i of [0, 1]) {
            for (const j of (satin ? [11, 13, 15] : [15])) {
                const a = j + i, b = a + (j === 15 ? 4 : 2);
                if (!pose[a].visible || !pose[b].visible) continue;
                if ((p[a].z + p[b].z) / 2 < shoulder.z + span * 0.12) continue;
                const start = p[a].clone().lerp(p[b], j === 11 ? 0.32 : 0);
                const end = p[b];
                const r = span * (j === 11 ? 0.12 : 0.085);
                ctx.save();
                ctx.translate(start.x, start.y);
                ctx.rotate(Math.atan2(end.y - start.y, end.x - start.x));
                ctx.beginPath();
                ctx.roundRect(-r, -r, Math.hypot(end.x - start.x, end.y - start.y) + r * 2, r * 2, r);
                ctx.clip();
                ctx.setTransform(-1, 0, 0, 1, width, 0);
                ctx.drawImage(video, 0, 0, width, height);
                ctx.restore();
            }
        }
        return true;
    }
    return {
        draw,
        close() {
            rig?.close();
            for (const part of parts) part.geometry.dispose();
            closed = true;
            mask?.close();
            shade?.dispose();
            texture.dispose();
            material.dispose();
            renderer.dispose();
            renderer.forceContextLoss();
        }
    };
}
