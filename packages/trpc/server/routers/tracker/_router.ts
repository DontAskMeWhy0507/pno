import { z } from "zod";

import type { Prisma } from "@pno/prisma/client";

import { createTRPCRouter, protectedProcedure } from "../../trpc";

const ZTrackerDataInput = z.object({
  days: z.record(z.unknown()),
  weeklyTemplates: z.array(z.unknown()),
  weeklyProgress: z.record(z.unknown()),
  updatedAt: z.number().optional(),
});

function extractUpdatedAt(obj: unknown): number {
  if (!obj || typeof obj !== "object") return 0;
  const val = (obj as Record<string, unknown>).updatedAt;
  return typeof val === "number" && Number.isFinite(val) ? val : 0;
}

export const trackerRouter = createTRPCRouter({
  get: protectedProcedure.query(async ({ ctx }) => {
    const row = await ctx.prisma.personalTracker.findUnique({
      where: { userId: ctx.session.user.id },
    });
    if (!row) return null;
    return {
      data: row.data,
      updatedAt: row.updatedAt.getTime(),
    };
  }),

  save: protectedProcedure
    .input(
      z.object({
        data: ZTrackerDataInput,
        forceOverwrite: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      const existing = await ctx.prisma.personalTracker.findUnique({
        where: { userId },
      });

      if (!input.forceOverwrite && existing) {
        const existingUpdatedAt = extractUpdatedAt(existing.data);
        const incomingUpdatedAt = extractUpdatedAt(input.data);
        if (
          existingUpdatedAt > 0 &&
          incomingUpdatedAt > 0 &&
          existingUpdatedAt > incomingUpdatedAt
        ) {
          return {
            data: existing.data,
            updatedAt: existing.updatedAt.getTime(),
            skipped: true,
          };
        }
      }

      const saved = await ctx.prisma.personalTracker.upsert({
        where: { userId },
        create: {
          userId,
          data: input.data as Prisma.InputJsonValue,
        },
        update: {
          data: input.data as Prisma.InputJsonValue,
        },
      });

      return {
        data: saved.data,
        updatedAt: saved.updatedAt.getTime(),
        skipped: false,
      };
    }),
});
