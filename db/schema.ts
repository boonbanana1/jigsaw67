import { bigint, boolean, index, integer, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core';

export const results = pgTable('results', {
  id: serial().primaryKey(),
  player_name: text().notNull(),
  pieces: integer().notNull(),
  time_ms: bigint({ mode: 'number' }).notNull(),
  moves: integer().notNull(),
  mode: text().notNull(),
  room_code: text(),
  created_at: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, table => [
  index('results_time_idx').on(table.time_ms),
  index('results_pieces_time_idx').on(table.pieces, table.time_ms),
]);

export const games = pgTable('games', {
  id: text().primaryKey(),
  player_name: text().notNull(),
  pieces: integer().notNull(),
  order_json: text().notNull(),
  mode: text().notNull(),
  started_at: bigint({ mode: 'number' }).notNull(),
  done: boolean().notNull().default(false),
}, table => [index('games_started_at_idx').on(table.started_at)]);

export const gameRooms = pgTable('game_rooms', {
  code: text().primaryKey(),
  pieces: integer().notNull(),
  image: text().notNull(),
  order_json: text().notNull(),
  host_name: text().notNull(),
  host_key: text().notNull(),
  guest_name: text(),
  guest_key: text(),
  started_at: bigint({ mode: 'number' }),
  host_progress: integer().notNull().default(0),
  guest_progress: integer().notNull().default(0),
  host_time: bigint({ mode: 'number' }),
  guest_time: bigint({ mode: 'number' }),
  created_at: bigint({ mode: 'number' }).notNull(),
}, table => [index('game_rooms_created_at_idx').on(table.created_at)]);
