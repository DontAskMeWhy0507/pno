import { z } from "zod";

import type { Prisma, PrismaClient } from "@pno/prisma/client";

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
const MAX_LOCK_ATTEMPTS = 5;

export function parseFavoriteItems(raw: unknown): FavoriteItemInput[] {
  let source = raw;
  if (typeof source === "string") {
    try {
      source = JSON.parse(source) as unknown;
    } catch {
      return [];
    }
  }
  if (!Array.isArray(source)) return [];
  const valid: FavoriteItemInput[] = [];
  for (const entry of source) {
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

function isRetryableConcurrencyError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as {
    code?: unknown;
    message?: unknown;
    meta?: { code?: unknown };
  };
  const code = String(e.code ?? "");
  const metaCode = String(e.meta?.code ?? "");
  if (code === "P2034" || code === "1213" || code === "1205") return true;
  if (metaCode === "1213" || metaCode === "1205" || metaCode === "9007") {
    return true;
  }
  const msg = typeof e.message === "string" ? e.message : "";
  return /deadlock|write conflict|try restarting transaction|lock wait timeout/i.test(
    msg,
  );
}

async function mutateUserFavorites(
  prisma: PrismaClient,
  userId: string,
  transform: (current: FavoriteItemInput[]) => FavoriteItemInput[],
): Promise<{ items: unknown; updatedAt: number }> {
  for (let attempt = 0; attempt < MAX_LOCK_ATTEMPTS; attempt++) {
    try {
      // Ensure the row exists before opening the locking transaction so
      // SELECT ... FOR UPDATE acquires a row lock instead of an InnoDB gap lock.
      await prisma.userFavorites.createMany({
        data: [{ userId, items: [] as unknown as Prisma.InputJsonValue }],
        skipDuplicates: true,
      });

      const saved = await prisma.$transaction(
        async (tx) => {
          const lockedRows = await tx.$queryRaw<Array<{ items: unknown }>>`
            SELECT \`items\` FROM \`UserFavorites\` WHERE \`userId\` = ${userId} FOR UPDATE
          `;
          if (lockedRows.length === 0) {
            const missingErr = new Error(
              "UserFavorites row missing inside locking transaction",
            );
            (missingErr as { code?: string }).code = "P2034";
            throw missingErr;
          }

          const current = parseFavoriteItems(lockedRows[0]?.items);
          const next = transform(current);
          return tx.userFavorites.update({
            where: { userId },
            data: {
              items: next as unknown as Prisma.InputJsonValue,
            },
          });
        },
        { timeout: 10_000 },
      );

      return {
        items: saved.items,
        updatedAt: saved.updatedAt.getTime(),
      };
    } catch (err) {
      if (isRetryableConcurrencyError(err) && attempt < MAX_LOCK_ATTEMPTS - 1) {
        await new Promise((resolve) =>
          setTimeout(resolve, 5 + Math.floor(Math.random() * 15)),
        );
        continue;
      }
      throw err;
    }
  }

  throw new Error("Failed to mutate favorites after concurrent retries");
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
    .mutation(async ({ ctx, input }) =>
      mutateUserFavorites(ctx.prisma, ctx.session.user.id, (current) =>
        addFavoriteItem(current, input),
      ),
    ),

  remove: protectedProcedure
    .input(z.object({ id: z.string().min(1).max(255) }))
    .mutation(async ({ ctx, input }) =>
      mutateUserFavorites(ctx.prisma, ctx.session.user.id, (current) =>
        removeFavoriteItem(current, input.id),
      ),
    ),

  save: protectedProcedure
    .input(
      z.object({
        items: z.array(ZFavoriteItem).max(MAX_FAVORITE_ITEMS),
        mode: z.enum(["merge", "replace"]).optional().default("merge"),
      }),
    )
    .mutation(async ({ ctx, input }) =>
      mutateUserFavorites(ctx.prisma, ctx.session.user.id, (current) =>
        input.mode === "replace"
          ? input.items
          : mergeFavoriteItems(current, input.items),
      ),
    ),
});
