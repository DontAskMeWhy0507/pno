import {
  type FavoriteItemInput,
  favoritesRouter,
} from "../packages/trpc/server/routers/favorites/_router";

interface StoredFavoritesRow {
  id: string;
  userId: string;
  items: unknown;
  updatedAt: Date;
}

function createMockFavoritesPrisma(initialItems?: FavoriteItemInput[]) {
  const rows = new Map<string, StoredFavoritesRow>();
  if (initialItems) {
    rows.set("user-1", {
      id: "fav-row-1",
      userId: "user-1",
      items: initialItems,
      updatedAt: new Date("2026-12-01T00:00:00Z"),
    });
  }

  let tick = 1;
  const userFavorites = {
    findUnique: async ({ where }: { where: { userId: string } }) => {
      const row = rows.get(where.userId);
      if (!row) return null;
      return {
        ...row,
        items: Array.isArray(row.items) ? [...row.items] : row.items,
      };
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
      const existing = rows.get(where.userId);
      const next: StoredFavoritesRow = {
        id: existing?.id ?? "fav-row-1",
        userId: where.userId,
        items: existing ? update.items : create.items,
        updatedAt: new Date(Date.UTC(2026, 11, 1, 0, 0, tick++)),
      };
      rows.set(where.userId, next);
      return next;
    },
  };

  let txChain = Promise.resolve();
  const prisma = {
    userFavorites,
    $transaction: async <T>(
      fn: (tx: { userFavorites: typeof userFavorites }) => Promise<T>,
    ): Promise<T> => {
      const run = txChain.then(() => fn({ userFavorites }));
      txChain = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
  };

  return prisma;
}

function createCaller(prisma: ReturnType<typeof createMockFavoritesPrisma>) {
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

describe("favoritesRouter cross-device sync", () => {
  test("preserves both items when two sessions read empty and save A then B", async () => {
    const prisma = createMockFavoritesPrisma();
    const session1 = createCaller(prisma);
    const session2 = createCaller(prisma);

    // Both sessions initially read empty
    expect(await session1.get()).toBeNull();
    expect(await session2.get()).toBeNull();

    // Session 1 saves [A], Session 2 saves [B]
    await session1.save({ items: [ITEM_A] });
    await session2.save({ items: [ITEM_B] });

    const finalState = await session1.get();
    const ids = (finalState?.items as FavoriteItemInput[]).map((x) => x.id);
    expect(ids).toContain("course-a");
    expect(ids).toContain("ielts-b");
    expect(ids).toHaveLength(2);
  });

  test("preserves both items when two sessions concurrently call add(A) and add(B)", async () => {
    const prisma = createMockFavoritesPrisma();
    const session1 = createCaller(prisma);
    const session2 = createCaller(prisma);

    await Promise.all([session1.add(ITEM_A), session2.add(ITEM_B)]);

    const finalState = await session1.get();
    const ids = (finalState?.items as FavoriteItemInput[]).map((x) => x.id);
    expect(ids).toContain("course-a");
    expect(ids).toContain("ielts-b");
    expect(ids).toHaveLength(2);
  });

  test("concurrent add(A) and remove(C) keeps A and does not resurrect C", async () => {
    const prisma = createMockFavoritesPrisma([ITEM_C]);
    const session1 = createCaller(prisma);
    const session2 = createCaller(prisma);

    await Promise.all([
      session1.add(ITEM_A),
      session2.remove({ id: ITEM_C.id }),
    ]);

    const finalState = await session1.get();
    const ids = (finalState?.items as FavoriteItemInput[]).map((x) => x.id);
    expect(ids).toEqual(["course-a"]);
  });

  test("save with mode='replace' explicitly replaces the full list", async () => {
    const prisma = createMockFavoritesPrisma([ITEM_A, ITEM_C]);
    const caller = createCaller(prisma);

    await caller.save({ items: [ITEM_B], mode: "replace" });

    const finalState = await caller.get();
    const ids = (finalState?.items as FavoriteItemInput[]).map((x) => x.id);
    expect(ids).toEqual(["ielts-b"]);
  });
});
