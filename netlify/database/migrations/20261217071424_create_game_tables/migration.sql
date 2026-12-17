CREATE TABLE "game_rooms" (
	"code" text PRIMARY KEY,
	"pieces" integer NOT NULL,
	"image" text NOT NULL,
	"order_json" text NOT NULL,
	"host_name" text NOT NULL,
	"host_key" text NOT NULL,
	"guest_name" text,
	"guest_key" text,
	"started_at" bigint,
	"host_progress" integer DEFAULT 0 NOT NULL,
	"guest_progress" integer DEFAULT 0 NOT NULL,
	"host_time" bigint,
	"guest_time" bigint,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "games" (
	"id" text PRIMARY KEY,
	"player_name" text NOT NULL,
	"pieces" integer NOT NULL,
	"order_json" text NOT NULL,
	"mode" text NOT NULL,
	"started_at" bigint NOT NULL,
	"done" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "results" (
	"id" serial PRIMARY KEY,
	"player_name" text NOT NULL,
	"pieces" integer NOT NULL,
	"time_ms" bigint NOT NULL,
	"moves" integer NOT NULL,
	"mode" text NOT NULL,
	"room_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "game_rooms_created_at_idx" ON "game_rooms" ("created_at");--> statement-breakpoint
CREATE INDEX "games_started_at_idx" ON "games" ("started_at");--> statement-breakpoint
CREATE INDEX "results_time_idx" ON "results" ("time_ms");--> statement-breakpoint
CREATE INDEX "results_pieces_time_idx" ON "results" ("pieces","time_ms");