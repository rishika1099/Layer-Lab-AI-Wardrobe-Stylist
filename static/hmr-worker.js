// InstantHMR nano, pinned to the research checkpoint. Only model assets
// cross the network. Camera crops are transferred from the UI thread.
const revision = "fcde80ffe1181c946ef99251484c80083e8faede";
const base = "https://huggingface.co/momolesang/InstantHMR/resolve/" + revision + "/";
const runtime = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.24.3/dist/";
let ort, network, body;

async function graph(name, hash) {
    const url = base + name + ".onnx";
    let cache;
    try {
        cache = await caches.open("layer-lab-hmr-" + revision);
    } catch {
        // Private browsing can disable Cache Storage. Inference still works.
    }
    const stored = await cache?.match(url);
    const response = stored || await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer" });
    if (!response.ok) throw new Error("Download failed");
    const bytes = await response.arrayBuffer();
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    if (Array.from(digest, v => v.toString(16).padStart(2, "0")).join("") !== hash) {
        await cache?.delete(url);
        throw new Error("Unexpected model checksum");
    }
    if (cache && !stored) await cache.put(url, new Response(bytes)).catch(() => {});
    return new Uint8Array(bytes);
}

async function init() {
    ort = await import(runtime + "ort.wasm.min.mjs");
    ort.env.wasm.wasmPaths = runtime;
    ort.env.wasm.numThreads = 1;
    const options = { executionProviders: ["wasm"] };
    const net = await graph("instanthmr-nano", "a9e78fb89649d59bc8df294c6d23cd460168003b6419386bb053d353c3f85a69");
    network = await ort.InferenceSession.create(net, options);
    const mesh = await graph("mhr-body", "eca2224d724f91b9e4f4bd7c86f6eafc74ab59ff0494bfb462e375cd04dac0fb");
    // ORT Web does not expose custom metadata. The pinned MHR graph ends
    // with mesh_faces (base64 little-endian int32 triangle indices).
    const metadata = new TextDecoder().decode(mesh.subarray(-600000));
    const encoded = metadata.split("mesh_faces").pop().match(/[A-Za-z0-9+/=]+$/)[0];
    const faces = new Uint32Array(Uint8Array.from(atob(encoded), c => c.charCodeAt(0)).buffer);
    if (!faces.length || faces.length % 3 || faces.some(v => v >= 18439)) throw new Error("Invalid topology");
    body = await ort.InferenceSession.create(mesh, options);
    // The neutral A-pose supplies stable garment coordinates without
    // distributing model-derived geometry in the app.
    const rest = await body.run({
        mhr_params: new ort.Tensor("float32", new Float32Array(204), [1, 204]),
        shape_params: new ort.Tensor("float32", new Float32Array(45), [1, 45])
    });
    const neutral = rest.vertices.data, restJoints = rest.joints_3d.data;
    postMessage({ faces, neutral, restJoints }, [faces.buffer, neutral.buffer, restJoints.buffer]);
}

async function predict({ pixels, cliff }) {
    const size = 288 * 288;
    const input = new Float32Array(3 * size);
    const means = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
    for (let c = 0; c < 3; c++) {
        for (let i = 0; i < size; i++) {
            input[c * size + i] = (pixels[i * 4 + c] / 255 - means[c]) / std[c];
        }
    }
    const result = await network.run({
        image: new ort.Tensor("float32", input, [1, 3, 288, 288]),
        cliff_cond: new ort.Tensor("float32", Float32Array.from(cliff), [1, 3])
    });
    const { mhr_params, shape_params } = result;
    const mesh = await body.run({ mhr_params, shape_params });
    const vertices = mesh.vertices.data, joints = mesh.joints_3d.data;
    const camera = result.cam_trans.data;
    postMessage({ vertices, joints, camera }, [vertices.buffer, joints.buffer, camera.buffer]);
}
onmessage = async ({ data }) => {
    try {
        if (data.init) await init();
        else await predict(data);
    } catch (e) {
        postMessage({ error: e.message });
    }
};
