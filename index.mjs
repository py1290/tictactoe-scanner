// سرویس اسکن عکس (مدل 640) — جدا از سرور بازی، با رم و CPU خودش.
//   POST /scan   هدر X-Key = SCANNER_KEY   بدنه: { items: [{ id, d }] }  (d = JPEG به‌صورت base64)
//   پاسخ: { scores: [{ id, s }] }   (s = بیشینه‌ی امتیاز بخش‌های EXPOSED، ۰ تا ۱؛ null = عکس خراب)
//   GET /health
// ENV: SCANNER_KEY (حداقل ۱۶ حرف، اجباری)  PORT  SCAN_SIZE=320  SCAN_IDLE_MS=120000  SCAN_MODEL=مسیر مدل
import http from "node:http";
import fs from "node:fs";
import crypto from "node:crypto";

const EXPOSED = [2, 3, 4, 6, 14];
const COVERED = [0, 16, 17];   // بخش‌های پوشیده، با وزن کمتر (NSFW_COVERED_W، پیش‌فرض ۰.۵)
const COVERED_W = process.env.NSFW_COVERED_W !== undefined && Number.isFinite(Number(process.env.NSFW_COVERED_W)) ? Number(process.env.NSFW_COVERED_W) : 0.5;
const SIZE = Number(process.env.SCAN_SIZE) || 320;
const IDLE = Number(process.env.SCAN_IDLE_MS) || 120000;
const mb = () => Math.round(process.memoryUsage().rss / 1048576) + "MB";
const modelPath = process.env.SCAN_MODEL || ["./models/640m_int8.onnx", "./640m_int8.onnx"].map((p) => new URL(p, import.meta.url).pathname).find((p) => fs.existsSync(p)) || new URL("./models/640m_int8.onnx", import.meta.url).pathname;   // پوشه‌ی models یا کنار همین فایل

let lib = null, sess = null, idleT = null;
async function getSession() {
    if (!lib) { const ort = await import("onnxruntime-node"); lib = { ort: ort.default || ort, jpeg: (await import("jpeg-js")).default }; }
    if (!sess) {
        sess = await lib.ort.InferenceSession.create(modelPath, { executionProviders: ["cpu"], graphOptimizationLevel: "basic", enableCpuMemArena: false, enableMemPattern: false, intraOpNumThreads: 2, interOpNumThreads: 1 });
        console.log("[scanner] مدل لود شد | رم:", mb());
    }
    clearTimeout(idleT);
    idleT = setTimeout(async () => { const s = sess; sess = null; try { await s?.release?.(); } catch {} console.log("[scanner] مدل آزاد شد | رم:", mb()); }, IDLE);
    idleT.unref?.();
    return sess;
}
function tensor(b64) {
    const img = lib.jpeg.decode(Buffer.from(b64, "base64"), { useTArray: true, formatAsRGBA: true });
    const out = new Float32Array(3 * SIZE * SIZE), P = SIZE * SIZE;
    for (let y = 0; y < SIZE; y++) {
        const sy = Math.min(img.height - 1, Math.floor((y + 0.5) * img.height / SIZE));
        for (let x = 0; x < SIZE; x++) {
            const sx = Math.min(img.width - 1, Math.floor((x + 0.5) * img.width / SIZE));
            const i = (sy * img.width + sx) * 4, o = y * SIZE + x;
            out[o] = img.data[i] / 255; out[P + o] = img.data[i + 1] / 255; out[2 * P + o] = img.data[i + 2] / 255;
        }
    }
    return new lib.ort.Tensor("float32", out, [1, 3, SIZE, SIZE]);
}
async function realScore(b64) {
    const s = await getSession();
    const res = await s.run({ [s.inputNames[0]]: tensor(b64) });
    const t = res[s.outputNames[0]];
    const [, a, b] = t.dims, chFirst = a < b, C = chFirst ? a : b, N = chFirst ? b : a;
    let best = 0, cov = 0;
    for (let n = 0; n < N; n++) for (const c of [...EXPOSED, ...COVERED]) {
        if (4 + c >= C) continue;
        const v = chFirst ? t.data[(4 + c) * N + n] : t.data[n * C + 4 + c];
        if (EXPOSED.includes(c)) { if (v > best) best = v; }
        else if (v > cov) cov = v;
    }
    return Math.max(best, cov * COVERED_W);
}

export function createScanner({ key, score = realScore, maxItems = 30 }) {
    let busy = Promise.resolve();                         // درخواست‌ها یکی‌یکی (رم کم)
    const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
    return http.createServer(async (q, r) => {
        const send = (c, o) => { r.writeHead(c, { "Content-Type": "application/json" }); r.end(JSON.stringify(o)); };
        try {
            if (q.url === "/health") return send(200, { ok: 1 });
            if (q.method !== "POST" || q.url !== "/scan") return send(404, { e: "nf" });
            if (!key || key.length < 16 || !same(q.headers["x-key"] || "", key)) return send(401, { e: "auth" });
            const chunks = []; let n = 0;
            for await (const c of q) { n += c.length; if (n > 2e6) return send(413, { e: "big" }); chunks.push(c); }
            const items = (JSON.parse(Buffer.concat(chunks).toString() || "{}").items || []).slice(0, maxItems);
            const job = busy.then(async () => {
                const scores = [];
                for (const it of items) {
                    let s = null;
                    try { if (typeof it.d === "string" && /^[A-Za-z0-9+/]+={0,2}$/.test(it.d)) s = await score(it.d); } catch (e) { console.log("[scanner] خطا:", String(e.message || e).slice(0, 80)); }
                    scores.push({ id: it.id, s });
                }
                return scores;
            });
            busy = job.then(() => {}, () => {});
            send(200, { scores: await job });
        } catch (e) { send(400, { e: "bad" }); }
    });
}

if (process.argv[1] && new URL(import.meta.url).pathname === fs.realpathSync(process.argv[1])) {
    const key = process.env.SCANNER_KEY || "";
    if (key.length < 16) { console.log("[scanner] SCANNER_KEY باید حداقل ۱۶ حرف باشه"); process.exit(1); }
    if (!fs.existsSync(modelPath)) console.log("[scanner] هشدار: فایل مدل نیست:", modelPath);
    createScanner({ key }).listen(Number(process.env.PORT) || 8080, () => console.log("[scanner] آماده | رم:", mb()));
}
