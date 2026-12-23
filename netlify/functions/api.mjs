import { getStore } from "@netlify/blobs";
import { createHash, randomInt } from "node:crypto";

// ===== DANH SÁCH NGƯỜI CHƠI (không đổi thứ tự sau khi đã có người bốc) =====
const PLAYERS = [
  "Nguyễn Chí Thanh",
  "Nguyễn Khắc Nhật Huy",
  "Ngô Nguyên Lộc",
  "Phạm Thị Kiều Oanh",
  "Trần Thị Kim Tiền",
  "Tô Quang Trung",
  "Nguyễn Thị Thúy Hương",
  "Lê Hoàng Long",
  "Nguyễn Trần Khánh Linh",
  "Nguyễn Thị Hoàng Thơ",
  "Hoàng Khánh Huyền",
  "Trần Hà Mai Trúc",
  "Vũ Anh Thư",
];
// =============================================================================

export const config = { path: "/api/*" };

const N = PLAYERS.length;
const PLAYERS_BODY = JSON.stringify({ players: PLAYERS });

// Cơ chế: mỗi người bốc thăm để biết MÌNH SẼ NHẬN QUÀ TỪ AI.
// Dữ liệu: draws[người bốc] = chỉ số của người sẽ tặng quà cho họ.
// Dùng khóa mới "state-v2" để không lẫn với dữ liệu cũ (danh sách tên và ý nghĩa đã đổi).
const KEY = "state-v2";

// Đọc mã quản trị: thử process.env trước, rồi tới Netlify.env
const adminKey = () => {
  let k = process.env.ADMIN_KEY;
  if (!k && typeof Netlify !== "undefined" && Netlify.env) { try { k = Netlify.env.get("ADMIN_KEY"); } catch (e) {} }
  return String(k || "").trim();
};

const store = getStore({ name: "santa", consistency: "strong" });

// ---------- Tiện ích ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NO_STORE = { "Cache-Control": "no-store" };
// Bảng tiến độ: cho CDN của Netlify giữ vài giây để giảm tải khi nhiều người mở cùng lúc
const CDN_SHORT = {
  "Cache-Control": "public, max-age=0, must-revalidate",
  "Netlify-CDN-Cache-Control": "public, s-maxage=4, stale-while-revalidate=10",
};
// Danh sách tên gần như không đổi: CDN giữ lâu hơn (mỗi lần deploy Netlify tự xóa bộ nhớ đệm)
const CDN_LONG = {
  "Cache-Control": "public, max-age=0, must-revalidate",
  "Netlify-CDN-Cache-Control": "public, s-maxage=300, stale-while-revalidate=600",
};
const json = (o, s = 200, h = NO_STORE) => Response.json(o, { status: s, headers: h });

// Thử lại khi Blobs gặp lỗi tạm thời (mạng, quá tải)
async function withRetry(fn, n = 3) {
  let last;
  for (let i = 0; i < n; i++) {
    try { return await fn(); }
    catch (e) { last = e; await sleep(120 * (i + 1) + Math.random() * 180); }
  }
  throw last;
}

// Mã quản trị lưu dưới dạng băm SHA-256. Biến ADMIN_KEY của Netlify, nếu có, vẫn dùng được.
const ADMIN_HASH = "32d6ef105063103c4487a53bc7b6f18e7b37b43deacf2457e5e4faa745341f7d";
const sha256 = (t) => createHash("sha256").update(String(t)).digest("hex");
function adminDenied(k) {
  const key = adminKey(), given = String(k || "").trim();
  if (!key && !ADMIN_HASH) return json({ error: "no_key" }, 503);
  if ((key && given === key) || (ADMIN_HASH && sha256(given) === ADMIN_HASH)) return null;
  return json({ error: "forbidden" }, 403);
}
const okIdx = (p) => Number.isInteger(p) && p >= 0 && p < N;

function normalize(st) {
  const s = st && typeof st === "object" ? st : {};
  if (!s.draws || typeof s.draws !== "object") s.draws = {};
  return s;
}

// Đọc-sửa-ghi an toàn khi nhiều người bấm cùng lúc:
// - ghi có điều kiện (etag): nếu có người ghi trước thì đọc lại và làm lại, không bao giờ ghi đè mất dữ liệu của người khác
// - chờ ngẫu nhiên giữa các lần thử để mọi người không đụng nhau liên tục
// - nếu không có gì thay đổi thì không ghi (giảm tranh chấp)
// - dừng trước khi Netlify cắt hàm (10 giây) để trả lỗi "busy" gọn gàng, trình duyệt sẽ tự thử lại
// LƯU Ý: cần @netlify/blobs >= 10 (bản 8.x bỏ qua onlyIfMatch/onlyIfNew nên ghi đè lẫn nhau => mất lượt bốc).
const MAX_TRIES = 60, DEADLINE_MS = 8000;
async function update(fn) {
  const t0 = Date.now();
  for (let i = 0; i < MAX_TRIES && Date.now() - t0 < DEADLINE_MS; i++) {
    const r = await withRetry(() => store.getWithMetadata(KEY, { type: "json" }));
    const st = normalize(r ? r.data : null);
    const out = fn(st);
    if (out.error) return out;
    if (out.skip) { delete out.skip; return out; }
    const opts = r && r.etag ? { onlyIfMatch: r.etag } : { onlyIfNew: true };
    const w = await withRetry(() => store.setJSON(KEY, st, opts));
    if (w && w.modified === true) return out;      // ghi thành công, chắc chắn không đè ai
    if (w && w.modified === false) {                // có người ghi trước mình: đọc lại và làm lại
      await sleep(10 + Math.random() * Math.min(60 * (i + 1), 450));
      continue;
    }
    // Thư viện không trả về "modified" => bản cũ, không có ghi có điều kiện. Dừng để khỏi mất dữ liệu âm thầm.
    console.error("@netlify/blobs quá cũ: setJSON không hỗ trợ onlyIfMatch/onlyIfNew. Hãy dùng bản >= 10.");
    return { error: "no_cas" };
  }
  return { error: "busy" };
}
async function read() {
  return normalize(await withRetry(() => store.get(KEY, { type: "json" })));
}

// Chọn người sẽ tặng quà cho `me`: không phải chính mình, chưa tặng cho ai khác.
// Tránh kẹt: không để người bốc cuối cùng chỉ còn lại đúng tên của chính mình.
function pickGiver(st, me) {
  const used = new Set(Object.values(st.draws));
  const free = [], waiting = [];
  for (let i = 0; i < N; i++) {
    if (!used.has(i)) free.push(i);
    if (i !== me && st.draws[i] === undefined) waiting.push(i);
  }
  const cand = free.filter((g) => {
    if (g === me) return false;
    if (waiting.length === 1 && free.length === 2) {
      const left = free[0] === g ? free[1] : free[0];
      if (left === waiting[0]) return false;
    }
    return true;
  });
  return cand.length ? cand[randomInt(cand.length)] : -1;
}

export default async (req) => {
  const url = new URL(req.url);
  const route = url.pathname.replace(/^\/api\//, "");
  try {
    // Kiểm tra nhanh máy chủ. Thêm ?deep=1 để kiểm tra luôn kho dữ liệu.
    if (route === "health") {
      const out = { adminKeySet: !!adminKey(), adminHashSet: !!ADMIN_HASH, players: N };
      if (url.searchParams.get("deep")) {
        const t0 = Date.now();
        const st = await read();
        out.store = "ok";
        out.drawCount = Object.keys(st.draws).length;
        out.ms = Date.now() - t0;
        // Tự kiểm tra ghi có điều kiện: casOk phải là true thì mới an toàn khi nhiều người bốc cùng lúc
        await store.delete("cas-test");
        const a = await store.setJSON("cas-test", { x: 1 }, { onlyIfNew: true });
        const b = await store.setJSON("cas-test", { x: 2 }, { onlyIfNew: true });
        out.casOk = a?.modified === true && b?.modified === false;
        await store.delete("cas-test");
      }
      return json(out);
    }

    if (route === "players") {
      return new Response(PLAYERS_BODY, { headers: { "Content-Type": "application/json", ...CDN_LONG } });
    }

    // Kết quả của một người: mình sẽ nhận quà từ ai
    if (route === "me") {
      const p = parseInt(url.searchParams.get("p"), 10);
      if (!okIdx(p)) return json({ error: "bad" }, 400);
      const st = await read();
      return json({
        drawn: st.draws[p] !== undefined,
        from: st.draws[p] ?? null,
        drawCount: Object.keys(st.draws).length,
      });
    }

    // Bảng trạng thái: chỉ cho biết ai đã/chưa bốc, KHÔNG gửi tên người tặng ra ngoài
    if (route === "status") {
      const st = await read();
      return json({ list: PLAYERS.map((name, i) => ({ name, drawn: st.draws[i] !== undefined })) }, 200, CDN_SHORT);
    }

    if (req.method !== "POST") return json({ error: "method" }, 405);
    const body = await req.json().catch(() => ({}));

    if (route === "draw") {
      const me = body.p;
      if (!okIdx(me)) return json({ error: "bad" }, 400);
      const r = await update((st) => {
        // Đã bốc rồi thì trả đúng kết quả cũ, không ghi gì thêm (bấm nhiều lần vẫn an toàn)
        if (st.draws[me] !== undefined) {
          return { from: st.draws[me], fresh: false, drawCount: Object.keys(st.draws).length, skip: true };
        }
        const from = pickGiver(st, me);
        if (from < 0) return { error: "none" };
        st.draws[me] = from;
        return { from, fresh: true, drawCount: Object.keys(st.draws).length };
      });
      return json(r, r.error ? 503 : 200);
    }

    if (route === "results") {
      const denied = adminDenied(body.key);
      if (denied) return denied;
      const st = await read();
      return json({ ok: true, list: PLAYERS.map((name, i) => ({
        name, from: st.draws[i] !== undefined ? PLAYERS[st.draws[i]] : null,
      })) });
    }

    if (route === "reset") {
      const denied = adminDenied(body.key);
      if (denied) return denied;
      // Lưu bản sao dữ liệu hiện tại trước khi xóa, phòng bấm nhầm
      const cur = await withRetry(() => store.get(KEY, { type: "json" }));
      if (cur) await withRetry(() => store.setJSON("backup-last", { savedAt: new Date().toISOString(), state: cur }));
      await withRetry(() => store.setJSON(KEY, { draws: {} }));
      return json({ ok: true });
    }
    return json({ error: "notfound" }, 404);
  } catch (e) {
    // Ghi lỗi thật vào Function log của Netlify, trả về "detail" để dễ tìm nguyên nhân
    const detail = String((e && e.message) || e);
    console.error("api error on route '" + route + "':", e);
    return json({ error: "server", detail }, 500);
  }
};
