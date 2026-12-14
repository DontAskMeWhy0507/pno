import type { AnkiConnectCardInfo } from "@pno/lib/src/anki/anki-connect-sync";
import { getReviewsOfCards, resolveAnkiToday } from "../anki-connect";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function makeReviewCard(
  cardId: number,
  due: number,
  overrides: Partial<AnkiConnectCardInfo> = {},
): AnkiConnectCardInfo {
  return {
    cardId,
    note: cardId + 10_000,
    ord: 0,
    deckName: "4000 Essential English Words",
    modelName: "Basic",
    question: `Q${cardId}`,
    answer: `A${cardId}`,
    fields: {},
    queue: 2,
    type: 2,
    due,
    interval: 10,
    factor: 2500,
    reps: 5,
    lapses: 0,
    left: 0,
    mod: 1_700_000_000,
    ...overrides,
  };
}

function mockAnkiConnectFetch(
  handlers: {
    findCards: (query: string) => number[];
    cardsInfo: (cardIds: number[]) => AnkiConnectCardInfo[];
  },
) {
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      action: string;
      params?: Record<string, unknown>;
    };
    try {
      let result: unknown = null;
      if (body.action === "findCards") {
        result = handlers.findCards(String(body.params?.query ?? ""));
      } else if (body.action === "cardsInfo") {
        const ids = Array.isArray(body.params?.cards)
          ? (body.params.cards as number[])
          : [];
        result = handlers.cardsInfo(ids);
      } else {
        throw new Error(`Unexpected action: ${body.action}`);
      }
      return new Response(JSON.stringify({ result, error: null }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    } catch (err) {
      return new Response(
        JSON.stringify({
          result: null,
          error: err instanceof Error ? err.message : String(err),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
  }) as unknown as typeof fetch;
}

describe("resolveAnkiToday", () => {
  it("Stage 1: returns card.due when prop:due=0 finds a valid home review card", async () => {
    const card = makeReviewCard(101, 1500);
    mockAnkiConnectFetch({
      findCards: (q) => {
        if (q === "prop:due=0 is:review -is:suspended -is:buried") return [101];
        return [];
      },
      cardsInfo: (ids) => (ids.includes(101) ? [card] : []),
    });

    const today = await resolveAnkiToday([], { url: "http://127.0.0.1:8765" });
    expect(today).toBe(1500);
  });

  it("Stage 2 (with sampleReviewCards): resolves exact bracket when prop:due=0 throws", async () => {
    const cards = [
      makeReviewCard(1, 1495),
      makeReviewCard(2, 1500),
      makeReviewCard(3, 1501),
      makeReviewCard(4, 1510),
    ];
    mockAnkiConnectFetch({
      findCards: (q) => {
        if (q.includes("prop:due")) {
          throw new Error("prop:due unsupported or invalid");
        }
        if (q === "is:due is:review -is:suspended -is:buried") return [1, 2];
        if (q === "-is:due is:review -is:suspended -is:buried") return [3, 4];
        return [];
      },
      cardsInfo: () => {
        throw new Error("Should not even need extra cardsInfo if sampleReviewCards covers both sides");
      },
    });

    const today = await resolveAnkiToday(cards, { url: "http://127.0.0.1:8765" });
    expect(today).toBe(1500);
  });

  it("Stage 2 (empty sampleReviewCards): fetches cardsInfo for is:due and -is:due when prop:due=0 returns []", async () => {
    const allCards = new Map<number, AnkiConnectCardInfo>([
      [11, makeReviewCard(11, 1498)],
      [12, makeReviewCard(12, 1500)],
      [13, makeReviewCard(13, 1501)],
      [14, makeReviewCard(14, 1505)],
    ]);

    mockAnkiConnectFetch({
      findCards: (q) => {
        if (q === "prop:due=0 is:review -is:suspended -is:buried") return [];
        if (q === "is:due is:review -is:suspended -is:buried") return [11, 12];
        if (q === "-is:due is:review -is:suspended -is:buried") return [13, 14];
        return [];
      },
      cardsInfo: (ids) =>
        ids.map((id) => allCards.get(id)).filter(Boolean) as AnkiConnectCardInfo[],
    });

    const today = await resolveAnkiToday([], { url: "http://127.0.0.1:8765" });
    expect(today).toBe(1500);
  });

  it("Stage 2 (gap bracket + prop:due error): falls back to maxDueInIsDue so is:due/-is:due classification is preserved", async () => {
    const cards = [
      makeReviewCard(21, 1499),
      makeReviewCard(22, 1500),
      makeReviewCard(23, 1503),
      makeReviewCard(24, 1508),
    ];

    mockAnkiConnectFetch({
      findCards: (q) => {
        if (q.includes("prop:due")) {
          throw new Error("prop:due search failed");
        }
        if (q === "is:due is:review -is:suspended -is:buried") return [21, 22];
        if (q === "-is:due is:review -is:suspended -is:buried") return [23, 24];
        return [];
      },
      cardsInfo: (ids) => cards.filter((c) => ids.includes(c.cardId)),
    });

    const today = await resolveAnkiToday(cards, { url: "http://127.0.0.1:8765" });
    expect(today).toBe(1500);
  });

  it("Stage 2 (gap bracket narrowed by prop:due): narrows [1500, 1502] to exact true today=1502", async () => {
    const trueToday = 1502;
    const cards = [
      makeReviewCard(31, 1499),
      makeReviewCard(32, 1500),
      makeReviewCard(33, 1503),
      makeReviewCard(34, 1509),
    ];

    mockAnkiConnectFetch({
      findCards: (q) => {
        if (q === "prop:due=0 is:review -is:suspended -is:buried") return [];
        if (q === "is:due is:review -is:suspended -is:buried") return [31, 32];
        if (q === "-is:due is:review -is:suspended -is:buried") return [33, 34];
        const m = /^cid:(\d+)\s+prop:due<=(-?\d+)$/.exec(q);
        if (m) {
          const cid = Number(m[1]);
          const k = Number(m[2]);
          const card = cards.find((c) => c.cardId === cid);
          if (card && card.due - trueToday <= k) {
            return [cid];
          }
          return [];
        }
        return [];
      },
      cardsInfo: (ids) => cards.filter((c) => ids.includes(c.cardId)),
    });

    const today = await resolveAnkiToday(cards, { url: "http://127.0.0.1:8765" });
    expect(today).toBe(1502);
  });

  it("Stage 3 (binary search fallback): resolves exact ankiToday when -is:due is empty", async () => {
    const trueToday = 1505;
    const cards = [makeReviewCard(41, 1495), makeReviewCard(42, 1500)];

    mockAnkiConnectFetch({
      findCards: (q) => {
        if (q === "prop:due=0 is:review -is:suspended -is:buried") return [];
        if (q === "is:due is:review -is:suspended -is:buried") return [41, 42];
        if (q === "-is:due is:review -is:suspended -is:buried") return [];
        const m = /^cid:(\d+)\s+prop:due<=(-?\d+)$/.exec(q);
        if (m) {
          const cid = Number(m[1]);
          const k = Number(m[2]);
          const card = cards.find((c) => c.cardId === cid);
          if (card && card.due - trueToday <= k) {
            return [cid];
          }
          return [];
        }
        return [];
      },
      cardsInfo: (ids) => cards.filter((c) => ids.includes(c.cardId)),
    });

    const today = await resolveAnkiToday(cards, { url: "http://127.0.0.1:8765" });
    expect(today).toBe(1505);
  });
});

describe("getReviewsOfCards", () => {
  it("chunks cardIds by 250 and merges per-card review histories", async () => {
    const cardIds = Array.from({ length: 300 }, (_, i) => 1000 + i);
    const requestedChunks: number[][] = [];

    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        action: string;
        params?: { cards?: number[] };
      };
      expect(body.action).toBe("getReviewsOfCards");
      const chunk = body.params?.cards ?? [];
      requestedChunks.push(chunk);
      const result: Record<string, unknown[]> = {};
      for (const cid of chunk) {
        result[String(cid)] =
          cid === 1000 || cid === 1299
            ? [{ id: 1700000000000 + cid, usn: 1, ease: 3, ivl: 6, lastIvl: 1, factor: 2500, time: 1200, type: 1 }]
            : [];
      }
      return new Response(JSON.stringify({ result, error: null }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const merged = await getReviewsOfCards(cardIds, { url: "http://127.0.0.1:8765" });
    expect(requestedChunks.length).toBe(2);
    expect(requestedChunks[0]!.length).toBe(250);
    expect(requestedChunks[1]!.length).toBe(50);
    expect(Object.keys(merged).length).toBe(300);
    expect(merged["1000"]?.length).toBe(1);
    expect(merged["1299"]?.length).toBe(1);
    expect(merged["1100"]).toEqual([]);
  });
});
