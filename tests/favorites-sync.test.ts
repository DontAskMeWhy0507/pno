import {
  type FavoriteItemInput,
  favoritesRouter,
  parseFavoriteItems,
} from "../packages/trpc/server/routers/favorites/_router";

interface StoredFavoritesRow {
  id: string;
  userId: string;
  items: unknown;
  updatedAt: Date;
}

/**
 * Simulates MySQL 8.0 REPEATABLE READ MVCC + InnoDB row locks:
 * - Concurrent `$transaction` calls run in parallel (NOT serialized).
 * - Plain `findUnique` reads a transaction-start snapshot (exposes lost updates if used).
 * - `$queryRaw ... FOR UPDATE` acquires a per-userId row lock and reads the latest committed state.
 */
function createMySqlLikeFavoritesPrisma(options?: {
  initialItems?: FavoriteItemInput[];
  failFirstLockAttemptWithCode?: string;
}) {
  const rows = new Map<string, StoredFavoritesRow>();
  if (options?.initialItems) {
    rows.set("user-1", {
      id: "fav-row-1",
      userId: "user-1",
      items: [...options.initialItems],
      updatedAt: new Date("2026-12-01T00:00:00Z"),
    });
  }

  let tick = 1;
  let injectedFailuresLeft = options?.failFirstLockAttemptWithCode ? 1 : 0;

  // Per-userId row lock queues (released when the owning transaction finishes)
  const lockChains = new Map<string, Promise<void>>();

  async function acquireRowLock(userId: string): Promise<() => void> {
    const prev = lockChains.get(userId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const queued = prev.then(() => next);
    lockChains.set(userId, queued);
    await prev;
    return () => {
      release();
    };
  }

  function cloneRow(row: StoredFavoritesRow): StoredFavoritesRow {
    return {
      ...row,
      items: Array.isArray(row.items) ? [...row.items] : row.items,
    };
  }

  const rootUserFavorites = {
    findUnique: async ({ where }: { where: { userId: string } }) => {
      const row = rows.get(where.userId);
      return row ? cloneRow(row) : null;
    },
    createMany: async ({
      data,
      skipDuplicates,
    }: {
      data: Array<{ userId: string; items: unknown }>;
      skipDuplicates?: boolean;
    }) => {
      await Promise.resolve();
      let count = 0;
      for (const entry of data) {
        if (rows.has(entry.userId)) {
          if (!skipDuplicates) {
            throw new Error("Unique constraint failed on userId");
          }
          continue;
        }
        rows.set(entry.userId, {
          id: "fav-row-1",
          userId: entry.userId,
          items: entry.items,
          updatedAt: new Date(Date.UTC(2026, 11, 1, 0, 0, tick++)),
        });
        count += 1;
      }
      return { count };
    },
  };

  const prisma = {
    userFavorites: rootUserFavorites,
    $transaction: async <T>(
      fn: (tx: {
        userFavorites: {
          findUnique: typeof rootUserFavorites.findUnique;
          update: (args: {
            where: { userId: string };
            data: { items: unknown };
          }) => Promise<StoredFavoritesRow>;
          upsert: (args: {
            where: { userId: string };
            create: { userId: string; items: unknown };
            update: { items: unknown };
          }) => Promise<StoredFavoritesRow>;
        };
        $queryRaw: (
          strings: TemplateStringsArray,
          ...values: unknown[]
        ) => Promise<Array<{ items: unknown }>>;
      }) => Promise<T>,
    ): Promise<T> => {
      // Snapshot taken at tx start (REPEATABLE READ semantics)
      const snapshot = new Map<string, StoredFavoritesRow>();
      for (const [k, v] of rows.entries()) {
        snapshot.set(k, cloneRow(v));
      }

      const heldLocks: Array<() => void> = [];
      const releaseAll = () => {
        while (heldLocks.length > 0) {
          const release = heldLocks.pop();
          release?.();
        }
      };

      const tx = {
        userFavorites: {
          findUnique: async ({ where }: { where: { userId: string } }) => {
            await Promise.resolve();
            const row = snapshot.get(where.userId);
            return row ? cloneRow(row) : null;
          },
          update: async ({
            where,
            data,
          }: {
            where: { userId: string };
            data: { items: unknown };
          }) => {
            await Promise.resolve();
            const existing = rows.get(where.userId);
            if (!existing) {
              throw new Error("Record to update not found");
            }
            const updated: StoredFavoritesRow = {
              id: existing.id,
              userId: where.userId,
              items: data.items,
              updatedAt: new Date(Date.UTC(2026, 11, 1, 0, 0, tick++)),
            };
            rows.set(where.userId, updated);
            return cloneRow(updated);
          },
          upsert: async ({
            where,
            create,
            update,
          }: {
            where: { userId: string };
            create: { userId: string; items: unknown };
            update: { items: unknown };
          }) => {
            await Promise.resolve();
            const existing = rows.get(where.userId);
            const next: StoredFavoritesRow = {
              id: existing?.id ?? "fav-row-1",
              userId: where.userId,
              items: existing ? update.items : create.items,
              updatedAt: new Date(Date.UTC(2026, 11, 1, 0, 0, tick++)),
            };
            rows.set(where.userId, next);
            return cloneRow(next);
          },
        },
        $queryRaw: async (
          strings: TemplateStringsArray,
          ...values: unknown[]
        ): Promise<Array<{ items: unknown }>> => {
          const sql = strings.join("?");
          const userId = String(values[0] ?? "");
          if (/FOR\s+UPDATE/i.test(sql)) {
            const release = await acquireRowLock(userId);
            heldLocks.push(release);
            if (injectedFailuresLeft > 0) {
              injectedFailuresLeft -= 1;
              const conflictErr = new Error(
                "Deadlock found when trying to get lock; try restarting transaction",
              );
              (conflictErr as { code?: string }).code =
                options?.failFirstLockAttemptWithCode;
              throw conflictErr;
            }
            // Locking read always observes the latest committed row
            await Promise.resolve();
            const latest = rows.get(userId);
            return latest ? [{ items: cloneRow(latest).items }] : [];
          }
          const snapRow = snapshot.get(userId);
          return snapRow ? [{ items: cloneRow(snapRow).items }] : [];
        },
      };

      try {
        return await fn(tx);
      } finally {
        releaseAll();
      }
    },
  };

  return prisma;
}

function createCaller(
  prisma: ReturnType<typeof createMySqlLikeFavoritesPrisma>,
) {
  const mockLogger: { with: () => typeof mockLogger; error: () => void } = {
    with: () => mockLogger,
    error: () => undefined,
  };
  return favoritesRouter.createCaller({
    session: { user: { id: "user-1", username: "tester" } },
    req: { log: mockLogger },
    prisma,
  } as never);
}

function makeItem(index: number): FavoriteItemInput {
  return {
    id: `item-${index}`,
    kind: "course",
    title: `Favorite Item ${index}`,
    href: `/courses/item-${index}`,
    addedAt: 1000 + index,
  };
}

const ITEM_A: FavoriteItemInput = {
  id: "course-a",
  kind: "course",
  title: "Python Beginner",
  href: "/courses/python-beginner",
  addedAt: 1000,
};

const ITEM_B: FavoriteItemInput = {
  id: "ielts-b",
  kind: "ielts",
  title: "Cambridge 18 Test 1",
  href: "/ielts/cam18-t1",
  addedAt: 2000,
};

const ITEM_C: FavoriteItemInput = {
  id: "anki-c",
  kind: "anki",
  title: "Core Deck",
  href: "/set-c/anki",
  addedAt: 500,
};

describe("favoritesRouter cross-device & concurrent MySQL sync", () => {
  test("preserves all 8 items when 8 concurrent add() requests run against empty state", async () => {
    const prisma = createMySqlLikeFavoritesPrisma();
    const callers = Array.from({ length: 8 }, () => createCaller(prisma));
    const items = Array.from({ length: 8 }, (_, i) => makeItem(i + 1));

    await Promise.all(callers.map((caller, i) => caller.add(items[i]!)));

    const finalState = await callers[0]!.get();
    const savedIds = parseFavoriteItems(finalState?.items).map((x) => x.id);
    expect(savedIds).toHaveLength(8);
    for (const item of items) {
      expect(savedIds).toContain(item.id);
    }
  });

  test("preserves all 8 items when 8 concurrent save() calls run in merge mode", async () => {
    const prisma = createMySqlLikeFavoritesPrisma();
    const callers = Array.from({ length: 8 }, () => createCaller(prisma));
    const items = Array.from({ length: 8 }, (_, i) => makeItem(i + 1));

    await Promise.all(
      callers.map((caller, i) => caller.save({ items: [items[i]!] })),
    );

    const finalState = await callers[0]!.get();
    const savedIds = parseFavoriteItems(finalState?.items).map((x) => x.id);
    expect(savedIds).toHaveLength(8);
    for (const item of items) {
      expect(savedIds).toContain(item.id);
    }
  });

  test("concurrent add(A) and remove(C) keeps A and does not resurrect C", async () => {
    const prisma = createMySqlLikeFavoritesPrisma({ initialItems: [ITEM_C] });
    const session1 = createCaller(prisma);
    const session2 = createCaller(prisma);

    await Promise.all([
      session1.add(ITEM_A),
      session2.remove({ id: ITEM_C.id }),
    ]);

    const finalState = await session1.get();
    const ids = parseFavoriteItems(finalState?.items).map((x) => x.id);
    expect(ids).toEqual(["course-a"]);
  });

  test("retries automatically on transient P2034 / deadlock error without losing items", async () => {
    const prisma = createMySqlLikeFavoritesPrisma({
      failFirstLockAttemptWithCode: "P2034",
    });
    const session1 = createCaller(prisma);
    const session2 = createCaller(prisma);

    await Promise.all([session1.add(ITEM_A), session2.add(ITEM_B)]);

    const finalState = await session1.get();
    const ids = parseFavoriteItems(finalState?.items).map((x) => x.id);
    expect(ids).toContain("course-a");
    expect(ids).toContain("ielts-b");
    expect(ids).toHaveLength(2);
  });

  test("save with mode='replace' explicitly replaces the full list", async () => {
    const prisma = createMySqlLikeFavoritesPrisma({
      initialItems: [ITEM_A, ITEM_C],
    });
    const caller = createCaller(prisma);

    await caller.save({ items: [ITEM_B], mode: "replace" });

    const finalState = await caller.get();
    const ids = parseFavoriteItems(finalState?.items).map((x) => x.id);
    expect(ids).toEqual(["ielts-b"]);
  });
});
