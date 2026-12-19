import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { eq } from "drizzle-orm";
import * as schema from "./schema";

const progressShape = z.object({
  level: z.number().int().min(1).max(999),
  score: z.number().int().min(0).max(100_000_000),
  highScore: z.number().int().min(0).max(100_000_000),
  bestLevel: z.number().int().min(1).max(999),
});

export const Actions = {
  getProgress: defineAction({
    description: "Returns the saved Waterputer progress: current level, score, high score, and best level reached.",
    request: z.object({}),
    response: z.object({ progress: progressShape.nullable() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.gameProgress)
        .where(eq(schema.gameProgress.id, 1))
        .limit(1);
      const row = rows[0];
      if (!row) return { progress: null };
      return {
        progress: {
          level: row.level,
          score: row.score,
          highScore: row.highScore,
          bestLevel: row.bestLevel,
        },
      };
    },
  }),

  saveProgress: defineAction({
    description: "Saves Waterputer progress (level, score, high score, best level) so the game resumes where the player left off.",
    request: progressShape,
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const values = { id: 1, ...args, updatedAt: new Date() };
      await db
        .insert(schema.gameProgress)
        .values(values)
        .onConflictDoUpdate({ target: schema.gameProgress.id, set: values });
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  resetProgress: defineAction({
    description: "Clears saved Waterputer progress back to level 1 with no score.",
    request: z.object({}),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.gameProgress).where(eq(schema.gameProgress.id, 1));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
