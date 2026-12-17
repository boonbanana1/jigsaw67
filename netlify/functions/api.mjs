/* =====================================================================
   API ของเกมจิ๊กซอว์  (ทำงานบนเซิร์ฟเวอร์ของ Netlify)
   - Token ของ Turso อ่านจาก Environment variables เท่านั้น ไม่เคยส่งให้เบราว์เซอร์
   - เบราว์เซอร์ส่ง SQL เองไม่ได้ เรียกได้เฉพาะ "คำสั่ง" ที่เขียนไว้ในไฟล์นี้
   ===================================================================== */
import { randomInt, randomUUID } from 'node:crypto';

const SIZES = [9, 16, 25, 36, 49, 64];
const MAX_BODY = 400_000;      // ตัวอักษร
const MAX_IMAGE = 300_000;
const MAX_MOVES = 5000;
const DAY = 86_400_000;

class ApiError extends Error {
  constructor(message, status = 400){ super(message); this.status = status; }
}
const check = (ok, message, status) => { if (!ok) throw new ApiError(message, status); };

/* ---------- คุยกับ Turso ---------- */
function toArg(v){
  if (v === null || v === undefined) return { type: 'null' };
  if (typeof v === 'number') return { type: 'integer', value: String(Math.trunc(v)) };
  return { type: 'text', value: String(v) };
}

async function sql(query, params = []){
  const base = process.env.TURSO_DATABASE_URL, token = process.env.TURSO_AUTH_TOKEN;
  check(base && token, 'เซิร์ฟเวอร์ยังไม่ได้ตั้งค่าฐานข้อมูล', 503);
  const url = base.trim().replace(/^libsql:\/\//, 'https://').replace(/\/$/, '') + '/v2/pipeline';
  const res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token.trim(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ requests: [
      { type: 'execute', stmt: { sql: query, args: params.map(toArg) } },
      { type: 'close' }
    ]})
  });
  if (!res.ok) throw new Error('Turso HTTP ' + res.status);
  const r = (await res.json()).results[0];
  if (r.type === 'error') throw new Error(r.error.message);
  const { cols, rows, affected_row_count } = r.response.result;
  const out = rows.map(row => Object.fromEntries(row.map((c, i) =>
    [cols[i].name, c.type === 'null' ? null : c.type === 'integer' ? Number(c.value) : c.value])));
  out.affected = affected_row_count;
  return out;
}

let tablesReady = null;
function initTables(){
  tablesReady ??= (async () => {
    await sql(`CREATE TABLE IF NOT EXISTS results (
      id INTEGER PRIMARY KEY AUTOINCREMENT, player_name TEXT NOT NULL, pieces INTEGER NOT NULL,
      time_ms INTEGER NOT NULL, moves INTEGER NOT NULL, mode TEXT NOT NULL,
      room_code TEXT, created_at TEXT NOT NULL)`);
    await sql(`CREATE TABLE IF NOT EXISTS games (
      id TEXT PRIMARY KEY, player_name TEXT NOT NULL, pieces INTEGER NOT NULL,
      order_json TEXT NOT NULL, mode TEXT NOT NULL, started_at INTEGER NOT NULL,
      done INTEGER NOT NULL DEFAULT 0)`);
    await sql(`CREATE TABLE IF NOT EXISTS game_rooms (
      code TEXT PRIMARY KEY, pieces INTEGER NOT NULL, image TEXT NOT NULL, order_json TEXT NOT NULL,
      host_name TEXT NOT NULL, host_key TEXT NOT NULL, guest_name TEXT, guest_key TEXT,
      started_at INTEGER, host_progress INTEGER NOT NULL DEFAULT 0,
      guest_progress INTEGER NOT NULL DEFAULT 0, host_time INTEGER, guest_time INTEGER,
      created_at INTEGER NOT NULL)`);
  })().catch(e => { tablesReady = null; throw e; });
  return tablesReady;
}

/* ---------- ตรวจข้อมูลที่รับเข้ามา ---------- */
function cleanName(v){
  const name = typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').trim() : '';
  check(name && name.length <= 30, 'ชื่อผู้เล่นต้องยาว 1–30 ตัวอักษร');
  return name;
}
function cleanPieces(v){
  check(SIZES.includes(v), 'จำนวนชิ้นไม่ถูกต้อง');
  return v;
}

function shuffle(total){
  const a = [...Array(total).keys()];
  do {
    for (let i = a.length - 1; i > 0; i--){
      const j = randomInt(i + 1);
      [a[i], a[j]] = [a[j], a[i]];
    }
  } while (a.every((v, i) => v === i));
  return a;
}

// เล่นซ้ำการสลับทุกครั้งบนเซิร์ฟเวอร์ เพื่อยืนยันว่าต่อเสร็จจริง
function replay(orderJson, swaps){
  const order = JSON.parse(orderJson);
  check(Array.isArray(swaps) && swaps.length > 0 && swaps.length <= MAX_MOVES, 'ข้อมูลการเล่นไม่ถูกต้อง');
  for (const s of swaps){
    check(Array.isArray(s) && s.length === 2 && s[0] !== s[1]
      && s.every(p => Number.isInteger(p) && p >= 0 && p < order.length), 'ข้อมูลการเล่นไม่ถูกต้อง');
    [order[s[0]], order[s[1]]] = [order[s[1]], order[s[0]]];
  }
  check(order.every((v, i) => v === i), 'ภาพยังต่อไม่เสร็จ');
  return swaps.length;
}

// เชื่อเวลาจากเครื่องผู้เล่นเฉพาะเมื่อใกล้เคียงกับเวลาที่เซิร์ฟเวอร์จับได้
function officialTime(startedAt, clientMs){
  const elapsed = Date.now() - startedAt;
  check(elapsed > 0, 'เกมยังไม่เริ่ม');
  const ok = Number.isInteger(clientMs) && clientMs > 0
          && clientMs >= elapsed - 2000 && clientMs <= elapsed + 500;
  return ok ? clientMs : elapsed;
}

const addResult = (name, pieces, time, moves, mode, room) =>
  sql(`INSERT INTO results (player_name, pieces, time_ms, moves, mode, room_code, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`, [name, pieces, time, moves, mode, room, new Date().toISOString()]);

// หาห้อง และตรวจว่าผู้เรียกเป็น host หรือ guest ของห้องนั้นจริง
async function seat(body){
  const [room] = await sql(`SELECT code, pieces, order_json, host_name, host_key, guest_name, guest_key,
      started_at, host_progress, guest_progress, host_time, guest_time
      FROM game_rooms WHERE code = ?`, [String(body.code)]);
  const key = String(body.key || '');
  const me = !room ? null : key === room.host_key ? 'host' : key === room.guest_key ? 'guest' : null;
  check(me, 'ไม่มีสิทธิ์ในห้องนี้', 403);
  return { room, me, opp: me === 'host' ? 'guest' : 'host' };   // ชื่อคอลัมน์มาได้แค่ 2 ค่านี้
}

/* ---------- คำสั่งที่เบราว์เซอร์เรียกได้ ---------- */
const actions = {
  async board({ pieces }){
    const p = pieces ? cleanPieces(pieces) : null;
    const rows = await sql(`SELECT player_name, pieces, time_ms, moves, mode, created_at FROM results
      ${p ? 'WHERE pieces = ?' : ''} ORDER BY time_ms ASC LIMIT 20`, p ? [p] : []);
    return { rows };
  },

  // โหมดคนเดียว / ผลัดกัน : เซิร์ฟเวอร์เป็นคนสลับชิ้นและเริ่มจับเวลา
  async startGame({ name, pieces, mode, sameAs }){
    check(mode === 'solo' || mode === 'turn', 'โหมดไม่ถูกต้อง');
    const player = cleanName(name);
    let n, orderJson;
    if (sameAs){     // คนที่ 2 ของโหมดผลัดกัน ได้ชิ้นสลับเหมือนคนแรก
      const [g] = await sql(`SELECT pieces, order_json FROM games WHERE id = ? AND mode = 'turn'`, [String(sameAs)]);
      check(g, 'ไม่พบเกมก่อนหน้า', 404);
      n = g.pieces; orderJson = g.order_json;
    } else {
      n = cleanPieces(pieces); orderJson = JSON.stringify(shuffle(n));
    }
    const id = randomUUID(), startsIn = 3000;
    await sql('DELETE FROM games WHERE started_at < ?', [Date.now() - DAY]);
    await sql(`INSERT INTO games (id, player_name, pieces, order_json, mode, started_at) VALUES (?, ?, ?, ?, ?, ?)`,
      [id, player, n, orderJson, mode, Date.now() + startsIn]);
    return { gameId: id, order: JSON.parse(orderJson), startsIn };
  },

  async finishGame({ gameId, swaps, timeMs }){
    const [g] = await sql('SELECT * FROM games WHERE id = ?', [String(gameId)]);
    check(g, 'ไม่พบเกมนี้', 404);
    const moves = replay(g.order_json, swaps);
    const time = officialTime(g.started_at, timeMs);
    const upd = await sql('UPDATE games SET done = 1 WHERE id = ? AND done = 0', [g.id]);
    check(upd.affected, 'เกมนี้บันทึกผลไปแล้ว', 409);
    await addResult(g.player_name, g.pieces, time, moves, g.mode, null);
    return { time_ms: time, moves };
  },

  async createRoom({ name, pieces, image }){
    const player = cleanName(name), n = cleanPieces(pieces);
    check(typeof image === 'string' && image.length <= MAX_IMAGE
      && /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(image), 'รูปภาพไม่ถูกต้องหรือใหญ่เกินไป');
    await sql('DELETE FROM game_rooms WHERE created_at < ?', [Date.now() - DAY]);
    const key = randomUUID(), order = shuffle(n);
    for (let i = 0; ; i++){
      const code = String(randomInt(100000, 1000000));
      try {
        await sql(`INSERT INTO game_rooms (code, pieces, image, order_json, host_name, host_key, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`, [code, n, image, JSON.stringify(order), player, key, Date.now()]);
        return { code, key, order };
      } catch (e){
        if (i >= 4 || !/UNIQUE|constraint/i.test(e.message)) throw e;
      }
    }
  },

  async joinRoom({ name, code }){
    const player = cleanName(name), key = randomUUID();
    check(/^\d{6}$/.test(code), 'รหัสห้องต้องเป็นตัวเลข 6 หลัก');
    const upd = await sql(`UPDATE game_rooms SET guest_name = ?, guest_key = ?
      WHERE code = ? AND guest_key IS NULL AND started_at IS NULL AND created_at > ?`,
      [player, key, code, Date.now() - 3_600_000]);
    check(upd.affected, 'ไม่พบห้องนี้ หรือห้องเต็ม/หมดอายุแล้ว', 404);
    const [r] = await sql('SELECT pieces, image, order_json, host_name FROM game_rooms WHERE code = ?', [code]);
    return { key, pieces: r.pieces, image: r.image, order: JSON.parse(r.order_json), hostName: r.host_name };
  },

  async startRoom(body){
    const { room, me } = await seat(body);
    check(me === 'host', 'เฉพาะเจ้าของห้องที่กดเริ่มได้', 403);
    check(room.guest_name, 'ยังไม่มีผู้เล่นคนที่ 2');
    await sql('UPDATE game_rooms SET started_at = ? WHERE code = ? AND started_at IS NULL', [Date.now() + 4000, room.code]);
    const [r] = await sql('SELECT started_at FROM game_rooms WHERE code = ?', [room.code]);
    return { startsIn: r.started_at - Date.now() };
  },

  async roomState(body){
    const { room, opp } = await seat(body);
    return {
      guestName: room.guest_name,
      startsIn: room.started_at === null ? null : room.started_at - Date.now(),
      oppProgress: room[`${opp}_progress`],
      oppTime: room[`${opp}_time`]
    };
  },

  async progress(body){
    const { room, me } = await seat(body);
    check(Number.isInteger(body.value) && body.value >= 0 && body.value <= 100, 'ค่าไม่ถูกต้อง');
    await sql(`UPDATE game_rooms SET ${me}_progress = ? WHERE code = ? AND ${me}_time IS NULL`, [body.value, room.code]);
    return {};
  },

  async finishRoom(body){
    const { room, me } = await seat(body);
    check(room.started_at !== null, 'เกมยังไม่เริ่ม');
    let time = -1, moves = 0;                        // -1 = ยอมแพ้
    if (!body.giveUp){
      moves = replay(room.order_json, body.swaps);
      time = officialTime(room.started_at, body.timeMs);
    }
    const upd = await sql(`UPDATE game_rooms SET ${me}_time = ?, ${me}_progress = ?
      WHERE code = ? AND ${me}_time IS NULL`, [time, time < 0 ? room[`${me}_progress`] : 100, room.code]);
    if (!upd.affected) return { time_ms: room[`${me}_time`], moves };   // ส่งซ้ำ: ไม่บันทึกเพิ่ม
    if (time >= 0) await addResult(room[`${me}_name`], room.pieces, time, moves, 'online', room.code);
    return { time_ms: time, moves };
  }
};

const json = (data, status = 200) =>
  Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

export default async req => {
  try {
    check(req.method === 'POST', 'Method not allowed', 405);
    // บังคับ JSON และต้นทางเดียวกัน กันเว็บอื่นยิงคำขอผ่านเบราว์เซอร์ของผู้เล่น
    check((req.headers.get('content-type') || '').startsWith('application/json'), 'รูปแบบคำขอไม่ถูกต้อง', 415);
    const origin = req.headers.get('origin');
    check(!origin || origin === new URL(req.url).origin, 'ไม่อนุญาตให้เรียกจากเว็บอื่น', 403);

    const text = await req.text();
    check(text.length <= MAX_BODY, 'ข้อมูลใหญ่เกินไป', 413);
    let body;
    try { body = JSON.parse(text); } catch { throw new ApiError('รูปแบบคำขอไม่ถูกต้อง'); }
    check(body && Object.hasOwn(actions, body.action), 'ไม่รู้จักคำสั่งนี้');

    await initTables();
    return json(await actions[body.action](body));
  } catch (e){
    if (e instanceof ApiError) return json({ error: e.message }, e.status);
    console.error(e);      // รายละเอียดดูได้ใน Netlify > Logs ไม่ส่งให้ผู้เล่น
    return json({ error: 'เซิร์ฟเวอร์ขัดข้อง ลองใหม่อีกครั้ง' }, 500);
  }
};

// จำกัดจำนวนคำขอต่อ IP (ตั้งไว้สูงพอสำหรับทั้งห้องเรียนที่ใช้อินเทอร์เน็ตร่วมกัน)
export const config = {
  path: '/api',
  rateLimit: { windowLimit: 1200, windowSize: 60, aggregateBy: ['ip', 'domain'] }
};
