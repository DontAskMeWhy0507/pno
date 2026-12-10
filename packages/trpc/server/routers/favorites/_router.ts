import { z } from "zod";

import type { Prisma } from "@pno/prisma/client";

import { createTRPCRouter, protectedProcedure } from "../../trpc";

export const ZFavoriteItem = z.object({
  id: z.string().min(1).max(255),
  kind: z.enum(["quiz", "anki", "folder", "ielts", "course"]),
  title: z.string().min(1).max(500),
  subtitle: z.string().max(500).optional(),
  href: z.string().min(1).max(1000),
  addedAt: z.number(),
});

export type FavoriteItemInput = z.infer<typeof ZFavoriteItem>;

const MAX_FAVORITE_ITEMS = 500;

export function parseFavoriteItems(raw: unknown): FavoriteItemInput[] {
  if (!Array.isArray(raw)) return [];
  const valid: FavoriteItemInput[] = [];
  for (const entry of raw) {
    const parsed = ZFavoriteItem.safeParse(entry);
    if (parsed.success) {
      valid.push(parsed.data);
    }
  }
  return valid;
}

export function mergeFavoriteItems(
  existing: FavoriteItemInput[],
  incoming: FavoriteItemInput[],
): FavoriteItemInput[] {
  const byId = new Map<string, FavoriteItemInput>();
  for (const item of existing) {
    byId.set(item.id, item);
  }
  for (const item of incoming) {
    const prev = byId.get(item.id);
    if (!prev || item.addedAt >= prev.addedAt) {
      byId.set(item.id, item);
    }
  }
  return Array.from(byId.values())
    .sort((a, b) => b.addedAt - a.addedAt)
    .slice(0, MAX_FAVORITE_ITEMS);
}

export function addFavoriteItem(
  existing: FavoriteItemInput[],
  item: FavoriteItemInput,
): FavoriteItemInput[] {
  return [item, ...existing.filter((f) => f.id !== item.id)].slice(
    0,
    MAX_FAVORITE_ITEMS,
  );
}

export function removeFavoriteItem(
  existing: FavoriteItemInput[],
  id: string,
): FavoriteItemInput[] {
  return existing.filter((f) => f.id !== id);
}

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

  add: protectedProcedure
    .input(ZFavoriteItem)
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      const saved = await ctx.prisma.$transaction(async (tx) => {
        const row = await tx.userFavorites.findUnique({
          where: { userId },
        });
        const current = parseFavoriteItems(row?.items);
        const next = addFavoriteItem(current, input);
        return tx.userFavorites.upsert({
          where: { userId },
          create: {
            userId,
            items: next as unknown as Prisma.InputJsonValue,
          },
          update: {
            items: next as unknown as Prisma.InputJsonValue,
          },
        });
      });

      return {
        items: saved.items,
        updatedAt: saved.updatedAt.getTime(),
      };
    }),

  remove: protectedProcedure
    .input(z.object({ id: z.string().min(1).max(255) }))
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      const saved = await ctx.prisma.$transaction(async (tx) => {
        const row = await tx.userFavorites.findUnique({
          where: { userId },
        });
        const current = parseFavoriteItems(row?.items);
        const next = removeFavoriteItem(current, input.id);
        return tx.userFavorites.upsert({
          where: { userId },
          create: {
            userId,
            items: next as unknown as Prisma.InputJsonValue,
          },
          update: {
            items: next as unknown as Prisma.InputJsonValue,
          },
        });
      });

      return {
        items: saved.items,
        updatedAt: saved.updatedAt.getTime(),
      };
    }),

  save: protectedProcedure
    .input(
      z.object({
        items: z.array(ZFavoriteItem).max(MAX_FAVORITE_ITEMS),
        mode: z.enum(["merge", "replace"]).optional().default("merge"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      const saved =
        input.mode === "replace"
          ? await ctx.prisma.userFavorites.upsert({
              where: { userId },
              create: {
                userId,
                items: input.items as unknown as Prisma.InputJsonValue,
              },
              update: {
                items: input.items as unknown as Prisma.InputJsonValue,
              },
            })
          : await ctx.prisma.$transaction(async (tx) => {
              const row = await tx.userFavorites.findUnique({
                where: { userId },
              });
              const current = parseFavoriteItems(row?.items);
              const merged = mergeFavoriteItems(current, input.items);
              return tx.userFavorites.upsert({
                where: { userId },
                create: {
                  userId,
                  items: merged as unknown as Prisma.InputJsonValue,
                },
                update: {
                  items: merged as unknown as Prisma.InputJsonValue,
                },
              });
            });

      return {
        items: saved.items,
        updatedAt: saved.updatedAt.getTime(),
      };
    }),
});
