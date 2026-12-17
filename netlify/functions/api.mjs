/* =====================================================================
   API ของเกมจิ๊กซอว์  (ทำงานบนเซิร์ฟเวอร์ของ Netlify)
   - เบราว์เซอร์ส่ง SQL เองไม่ได้ เรียกได้เฉพาะ "คำสั่ง" ที่เขียนไว้ในไฟล์นี้
   ===================================================================== */
import { randomInt, randomUUID } from 'node:crypto';
import { MissingDatabaseConnectionError } from '@netlify/database';
import { and, eq, getColumns, gt, isNull, lt } from 'drizzle-orm';
import { getDb } from '../../db/index.js';
import { gameRooms, games, results } from '../../db/schema.js';

const SIZES = [9, 16, 25, 36, 49, 64];
const MAX_BODY = 400_000;      // ตัวอักษร
const MAX_IMAGE = 300_000;
const MAX_MOVES = 5000;
const DAY = 86_400_000;

class ApiError extends Error {
  constructor(message, status = 400){ super(message); this.status = status; }
}
const check = (ok, message, status) => { if (!ok) throw new ApiError(message, status); };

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

const addResult = (db, name, pieces, time, moves, mode, room) =>
  db.insert(results).values({ player_name: name, pieces, time_ms: time, moves, mode, room_code: room });

const { image: roomImage, ...roomSeatColumns } = getColumns(gameRooms);

// หาห้อง และตรวจว่าผู้เรียกเป็น host หรือ guest ของห้องนั้นจริง
async function seat(db, body){
  const [room] = await db.select(roomSeatColumns).from(gameRooms).where(eq(gameRooms.code, String(body.code)));
  const key = String(body.key || '');
  const me = !room ? null : key === room.host_key ? 'host' : key === room.guest_key ? 'guest' : null;
  check(me, 'ไม่มีสิทธิ์ในห้องนี้', 403);
  return { room, me, opp: me === 'host' ? 'guest' : 'host' };   // ชื่อคอลัมน์มาได้แค่ 2 ค่านี้
}

/* ---------- คำสั่งที่เบราว์เซอร์เรียกได้ ---------- */
const actions = {
  async board(db, { pieces }){
    const filter = pieces ? eq(results.pieces, cleanPieces(pieces)) : undefined;
    const rows = await db.select({
      player_name: results.player_name, pieces: results.pieces, time_ms: results.time_ms,
      moves: results.moves, mode: results.mode, created_at: results.created_at
    }).from(results).where(filter).orderBy(results.time_ms).limit(20);
    return { rows };
  },

  // โหมดคนเดียว / ผลัดกัน : เซิร์ฟเวอร์เป็นคนสลับชิ้นและเริ่มจับเวลา
  async startGame(db, { name, pieces, mode, sameAs }){
    check(mode === 'solo' || mode === 'turn', 'โหมดไม่ถูกต้อง');
    const player = cleanName(name);
    let n, orderJson;
    if (sameAs){     // คนที่ 2 ของโหมดผลัดกัน ได้ชิ้นสลับเหมือนคนแรก
      const [g] = await db.select({ pieces: games.pieces, order_json: games.order_json }).from(games)
        .where(and(eq(games.id, String(sameAs)), eq(games.mode, 'turn')));
      check(g, 'ไม่พบเกมก่อนหน้า', 404);
      n = g.pieces; orderJson = g.order_json;
    } else {
      n = cleanPieces(pieces); orderJson = JSON.stringify(shuffle(n));
    }
    const id = randomUUID(), startsIn = 3000;
    await db.delete(games).where(lt(games.started_at, Date.now() - DAY));
    await db.insert(games).values({
      id, player_name: player, pieces: n, order_json: orderJson, mode, started_at: Date.now() + startsIn
    });
    return { gameId: id, order: JSON.parse(orderJson), startsIn };
  },

  async finishGame(db, { gameId, swaps, timeMs }){
    const [g] = await db.select().from(games).where(eq(games.id, String(gameId)));
    check(g, 'ไม่พบเกมนี้', 404);
    const moves = replay(g.order_json, swaps);
    const time = officialTime(g.started_at, timeMs);
    await db.transaction(async transaction => {
      const [updated] = await transaction.update(games).set({ done: true })
        .where(and(eq(games.id, g.id), eq(games.done, false))).returning({ id: games.id });
      check(updated, 'เกมนี้บันทึกผลไปแล้ว', 409);
      await addResult(transaction, g.player_name, g.pieces, time, moves, g.mode, null);
    });
    return { time_ms: time, moves };
  },

  async createRoom(db, { name, pieces, image }){
    const player = cleanName(name), n = cleanPieces(pieces);
    check(typeof image === 'string' && image.length <= MAX_IMAGE
      && /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(image), 'รูปภาพไม่ถูกต้องหรือใหญ่เกินไป');
    await db.delete(gameRooms).where(lt(gameRooms.created_at, Date.now() - DAY));
    const key = randomUUID(), order = shuffle(n), orderJson = JSON.stringify(order);
    for (let attempt = 0; attempt < 5; attempt++){
      const code = String(randomInt(100000, 1000000));
      const [room] = await db.insert(gameRooms).values({
        code, pieces: n, image, order_json: orderJson, host_name: player, host_key: key, created_at: Date.now()
      }).onConflictDoNothing({ target: gameRooms.code }).returning({ code: gameRooms.code });
      if (room) return { code, key, order };
    }
    throw new ApiError('สร้างห้องไม่ได้ ลองใหม่อีกครั้ง', 503);
  },

  async joinRoom(db, { name, code }){
    const player = cleanName(name), key = randomUUID();
    check(typeof code === 'string' && /^\d{6}$/.test(code), 'รหัสห้องต้องเป็นตัวเลข 6 หลัก');
    const [r] = await db.update(gameRooms).set({ guest_name: player, guest_key: key })
      .where(and(eq(gameRooms.code, code), isNull(gameRooms.guest_key), isNull(gameRooms.started_at),
        gt(gameRooms.created_at, Date.now() - 3_600_000)))
      .returning({ pieces: gameRooms.pieces, image: roomImage, order_json: gameRooms.order_json, host_name: gameRooms.host_name });
    check(r, 'ไม่พบห้องนี้ หรือห้องเต็ม/หมดอายุแล้ว', 404);
    return { key, pieces: r.pieces, image: r.image, order: JSON.parse(r.order_json), hostName: r.host_name };
  },

  async startRoom(db, body){
    const { room, me } = await seat(db, body);
    check(me === 'host', 'เฉพาะเจ้าของห้องที่กดเริ่มได้', 403);
    check(room.guest_name, 'ยังไม่มีผู้เล่นคนที่ 2');
    const fields = { started_at: gameRooms.started_at };
    const match = eq(gameRooms.code, room.code);
    const [started] = await db.update(gameRooms).set({ started_at: Date.now() + 4000 })
      .where(and(match, isNull(gameRooms.started_at))).returning(fields);
    const [current] = started ? [started] : await db.select(fields).from(gameRooms).where(match);
    check(current, 'ไม่พบห้องนี้', 404);
    return { startsIn: current.started_at - Date.now() };
  },

  async roomState(db, body){
    const { room, opp } = await seat(db, body);
    return {
      guestName: room.guest_name,
      startsIn: room.started_at === null ? null : room.started_at - Date.now(),
      oppProgress: room[`${opp}_progress`],
      oppTime: room[`${opp}_time`]
    };
  },

  async progress(db, body){
    const { room, me } = await seat(db, body);
    check(Number.isInteger(body.value) && body.value >= 0 && body.value <= 100, 'ค่าไม่ถูกต้อง');
    await db.update(gameRooms).set({ [`${me}_progress`]: body.value })
      .where(and(eq(gameRooms.code, room.code), isNull(gameRooms[`${me}_time`])));
    return {};
  },

  async finishRoom(db, body){
    const { room, me } = await seat(db, body);
    check(room.started_at !== null, 'เกมยังไม่เริ่ม');
    let time = -1, moves = 0;                        // -1 = ยอมแพ้
    if (!body.giveUp){
      moves = replay(room.order_json, body.swaps);
      time = officialTime(room.started_at, body.timeMs);
    }
    const timeField = `${me}_time`;
    const fields = { time_ms: gameRooms[timeField] };
    const match = eq(gameRooms.code, room.code);
    const updates = time < 0 ? { [timeField]: time } : { [timeField]: time, [`${me}_progress`]: 100 };
    return db.transaction(async transaction => {
      const [updated] = await transaction.update(gameRooms).set(updates)
        .where(and(match, isNull(gameRooms[timeField]))).returning(fields);
      if (!updated){
        const [current] = await transaction.select(fields).from(gameRooms).where(match);
        check(current, 'ไม่พบห้องนี้', 404);
        return { time_ms: current.time_ms, moves };
      }
      if (time >= 0) await addResult(transaction, room[`${me}_name`], room.pieces, time, moves, 'online', room.code);
      return { time_ms: updated.time_ms, moves };
    });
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

    return json(await actions[body.action](getDb(), body));
  } catch (e){
    if (e instanceof ApiError) return json({ error: e.message }, e.status);
    if (e instanceof MissingDatabaseConnectionError) return json({ error: 'เซิร์ฟเวอร์ยังไม่ได้ตั้งค่าฐานข้อมูล' }, 503);
    console.error('Puzzle API request failed');
    return json({ error: 'เซิร์ฟเวอร์ขัดข้อง ลองใหม่อีกครั้ง' }, 500);
  }
};

// จำกัดจำนวนคำขอต่อ IP (ตั้งไว้สูงพอสำหรับทั้งห้องเรียนที่ใช้อินเทอร์เน็ตร่วมกัน)
export const config = {
  path: '/api',
  rateLimit: { windowLimit: 1200, windowSize: 60, aggregateBy: ['ip', 'domain'] }
};
