-- =========================================================
-- ฐานข้อมูลเกมต่อจิ๊กซอว์ (Turso / SQLite)
-- เซิร์ฟเวอร์ (api.mjs) จะสร้างตารางเหล่านี้ให้อัตโนมัติ
-- ไฟล์นี้มีไว้ให้นักเรียนศึกษาโครงสร้าง หรือรันเองใน Turso Shell
-- =========================================================

-- ตารางที่ 1 : บันทึกผลการเล่นทุกครั้ง
CREATE TABLE IF NOT EXISTS results (
  id          INTEGER PRIMARY KEY AUTOINCREMENT, -- รหัสอัตโนมัติ
  player_name TEXT    NOT NULL,                  -- ชื่อผู้เล่น
  pieces      INTEGER NOT NULL,                  -- จำนวนชิ้น (9, 16, 25, ...)
  time_ms     INTEGER NOT NULL,                  -- เวลาที่ใช้ (มิลลิวินาที)
  moves       INTEGER NOT NULL,                  -- จำนวนครั้งที่สลับชิ้น
  mode        TEXT    NOT NULL,                  -- solo / turn / online
  room_code   TEXT,                              -- รหัสห้อง (เฉพาะโหมด online)
  created_at  TEXT    NOT NULL                   -- วันเวลาที่เล่น (ISO 8601)
);

-- ตารางที่ 2 : เกมที่กำลังเล่น (โหมดคนเดียว / ผลัดกัน) ใช้ตรวจผลก่อนบันทึก
CREATE TABLE IF NOT EXISTS games (
  id          TEXT PRIMARY KEY,                  -- รหัสเกมแบบสุ่ม (UUID)
  player_name TEXT    NOT NULL,
  pieces      INTEGER NOT NULL,
  order_json  TEXT    NOT NULL,                  -- ลำดับชิ้นที่เซิร์ฟเวอร์สลับให้
  mode        TEXT    NOT NULL,                  -- solo / turn
  started_at  INTEGER NOT NULL,                  -- เวลาเริ่ม (epoch ms) ตามนาฬิกาเซิร์ฟเวอร์
  done        INTEGER NOT NULL DEFAULT 0         -- 1 = บันทึกผลแล้ว ส่งซ้ำไม่ได้
);

-- ตารางที่ 3 : ห้องแข่งแบบ 2 เครื่อง
CREATE TABLE IF NOT EXISTS game_rooms (
  code           TEXT PRIMARY KEY,               -- รหัสห้อง 6 หลัก
  pieces         INTEGER NOT NULL,
  image          TEXT    NOT NULL,               -- รูปภาพแบบ base64 (data URL)
  order_json     TEXT    NOT NULL,
  host_name      TEXT    NOT NULL,
  host_key       TEXT    NOT NULL,               -- กุญแจลับประจำตัว host
  guest_name     TEXT,
  guest_key      TEXT,                           -- กุญแจลับประจำตัว guest
  started_at     INTEGER,                        -- NULL = ยังรออยู่
  host_progress  INTEGER NOT NULL DEFAULT 0,
  guest_progress INTEGER NOT NULL DEFAULT 0,
  host_time      INTEGER,                        -- -1 = ยอมแพ้
  guest_time     INTEGER,
  created_at     INTEGER NOT NULL
);

-- ---------- ตัวอย่างคำสั่ง SQL ให้นักเรียนฝึก ----------

-- 10 อันดับเร็วที่สุดของ 16 ชิ้น
SELECT player_name, time_ms / 1000.0 AS seconds, moves
FROM results WHERE pieces = 16
ORDER BY time_ms LIMIT 10;

-- เวลาเฉลี่ยและสถิติของแต่ละคน
SELECT player_name, COUNT(*) AS games,
       ROUND(AVG(time_ms) / 1000.0, 1) AS avg_sec,
       MIN(time_ms) / 1000.0 AS best_sec
FROM results GROUP BY player_name ORDER BY best_sec;

-- ล้างห้องแข่งที่เก่ากว่า 1 วัน (เซิร์ฟเวอร์ทำให้อัตโนมัติเมื่อมีคนสร้างห้องใหม่)
DELETE FROM game_rooms WHERE created_at < (strftime('%s','now') - 86400) * 1000;

-- ลบตารางห้องของเวอร์ชันเก่าที่ไม่ใช้แล้ว (ตาราง results เดิมยังใช้ต่อได้)
-- DROP TABLE IF EXISTS rooms;
