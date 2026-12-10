import { z } from "zod";

import type { Prisma } from "@pno/prisma/client";

import { createTRPCRouter, protectedProcedure } from "../../trpc";

const ZFavoriteItem = z.object({
  id: z.string().min(1).max(255),
  kind: z.enum(["quiz", "anki", "folder", "ielts", "course"]),
  title: z.string().min(1).max(500),
  subtitle: z.string().max(500).optional(),
  href: z.string().min(1).max(1000),
  addedAt: z.number(),
});

export const favoritesRouter = createTRPCRouter({
  get: protectedProcedure.query(async ({ ctx }) => {
    const row = await ctx.prisma.userFavorites.findUnique({
      where: { userId: ctx.session.user.id },
    });
    if (!row) return null;
    return {
      items: row.items,
      updatedAt: row.updatedAt.getTime(),
    };
  }),

  save: protectedProcedure
    .input(
      z.object({
        items: z.array(ZFavoriteItem).max(500),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      const saved = await ctx.prisma.userFavorites.upsert({
        where: { userId },
        create: {
          userId,
          items: input.items as unknown as Prisma.InputJsonValue,
        },
        update: {
          items: input.items as unknown as Prisma.InputJsonValue,
        },
      });

      return {
        items: saved.items,
        updatedAt: saved.updatedAt.getTime(),
      };
    }),
});
