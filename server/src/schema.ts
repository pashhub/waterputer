import { integer, sqliteTable } from "drizzle-orm/sqlite-core";

export const gameProgress = sqliteTable("game_progress", {
  id: integer("id").primaryKey(),
  level: integer("level").notNull().default(1),
  score: integer("score").notNull().default(0),
  highScore: integer("high_score").notNull().default(0),
  bestLevel: integer("best_level").notNull().default(1),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
