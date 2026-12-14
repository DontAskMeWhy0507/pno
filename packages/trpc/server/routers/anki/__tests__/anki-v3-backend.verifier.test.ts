import { getAnkiDayKey, getAnkiDayStart } from "@pno/lib/src/anki/srs";

// Must be set BEFORE dynamically importing tRPC modules so @pno/env/server skips env validation
process.env.SKIP_ENV_VALIDATION = "true";

// ============================================================================
// Lightweight In-Memory Mock Prisma (NEVER touches live TiDB!)
// ============================================================================

type Row = Record<string, any>;

function matchesValue(actual: any, condition: any): boolean {
  if (condition === undefined) return true;
  if (condition === null) return actual === null || actual === undefined;
  if (condition instanceof Date) {
    return actual instanceof Date
      ? actual.getTime() === condition.getTime()
      : actual === condition;
  }
  if (typeof condition === "object" && !Array.isArray(condition)) {
    if ("in" in condition) {
      return Array.isArray(condition.in) && condition.in.includes(actual);
    }
    if ("notIn" in condition) {
      return Array.isArray(condition.notIn) && !condition.notIn.includes(actual);
    }
    if ("not" in condition) {
      return !matchesValue(actual, condition.not);
    }
    if ("equals" in condition) {
      return matchesValue(actual, condition.equals);
    }
    if ("startsWith" in condition) {
      return typeof actual === "string" && actual.startsWith(condition.startsWith);
    }
    if ("contains" in condition) {
      return typeof actual === "string" && actual.includes(condition.contains);
    }
    if ("gte" in condition || "lte" in condition || "gt" in condition || "lt" in condition) {
      if (actual === null || actual === undefined) return false;
      const a = actual instanceof Date ? actual.getTime() : actual;
      if ("gte" in condition) {
        const b = condition.gte instanceof Date ? condition.gte.getTime() : condition.gte;
        if (!(a >= b)) return false;
      }
      if ("lte" in condition) {
        const b = condition.lte instanceof Date ? condition.lte.getTime() : condition.lte;
        if (!(a <= b)) return false;
      }
      if ("gt" in condition) {
        const b = condition.gt instanceof Date ? condition.gt.getTime() : condition.gt;
        if (!(a > b)) return false;
      }
      if ("lt" in condition) {
        const b = condition.lt instanceof Date ? condition.lt.getTime() : condition.lt;
        if (!(a < b)) return false;
      }
      return true;
    }
  }
  return actual === condition;
}

function matchesWhere(row: Row, where?: Row): boolean {
  if (!where) return true;
  for (const [key, val] of Object.entries(where)) {
    if (val === undefined) continue;
    if (key === "AND") {
      const list = Array.isArray(val) ? val : [val];
      if (!list.every((sub) => matchesWhere(row, sub))) return false;
      continue;
    }
    if (key === "OR") {
      const list = Array.isArray(val) ? val : [val];
      if (!list.some((sub) => matchesWhere(row, sub))) return false;
      continue;
    }
    if (key === "NOT") {
      const list = Array.isArray(val) ? val : [val];
      if (list.some((sub) => matchesWhere(row, sub))) return false;
      continue;
    }
    // Handle Prisma composite unique keys
    if (key === "id_studySetId" && val && typeof val === "object") {
      if (row.id !== val.id || row.studySetId !== val.studySetId) return false;
      continue;
    }
    if (key === "userId_termId" && val && typeof val === "object") {
      if (row.userId !== val.userId || row.termId !== val.termId) return false;
      continue;
    }
    if (key === "userId_name" && val && typeof val === "object") {
      if (row.userId !== val.userId || row.name !== val.name) return false;
      continue;
    }
    if (!matchesValue(row[key], val)) return false;
  }
  return true;
}

function applyOrderBy(rows: Row[], orderBy?: Row | Row[]): Row[] {
  if (!orderBy) return rows;
  const specs = Array.isArray(orderBy) ? orderBy : [orderBy];
  return [...rows].sort((a, b) => {
    for (const spec of specs) {
      for (const [field, dir] of Object.entries(spec)) {
        const av = a[field] instanceof Date ? a[field].getTime() : a[field];
        const bv = b[field] instanceof Date ? b[field].getTime() : b[field];
        if (av === bv) continue;
        if (av == null) return 1;
        if (bv == null) return -1;
        const cmp = av < bv ? -1 : 1;
        return dir === "desc" ? -cmp : cmp;
      }
    }
    return 0;
  });
}

function applyUpdateData(row: Row, data: Row): Row {
  const next = { ...row };
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined) continue;
    next[k] = v;
  }
  next.updatedAt = new Date();
  return next;
}

interface MockDbSeed {
  studySets?: Row[];
  terms?: Row[];
  schedules?: Row[];
  reviewLogs?: Row[];
  presets?: Row[];
}

function createMockPrisma(seed: MockDbSeed = {}) {
  let idSeq = 1;
  const nextId = (prefix: string) => `${prefix}-${idSeq++}`;

  const state: {
    studySets: Row[];
    containers: Row[];
    terms: Row[];
    schedules: Row[];
    reviewLogs: Row[];
    presets: Row[];
  } = {
    studySets: (seed.studySets ?? []).map((r) => ({
      created: true,
      visibility: "Private",
      tags: ["anki"],
      description: "",
      ankiTemplate: null,
      ankiConfigPresetId: null,
      isFilteredDeck: false,
      filteredConfig: null,
      ...r,
    })),
    containers: [] as Row[],
    terms: (seed.terms ?? []).map((r) => ({
      ephemeral: false,
      wordRichText: null,
      assetUrl: null,
      ankiNoteId: null,
      ankiCardOrd: null,
      ankiTags: null,
      ...r,
    })),
    schedules: (seed.schedules ?? []).map((r) => ({
      id: r.id ?? nextId("sched"),
      cardType: r.cardType ?? "New",
      step: 0,
      interval: 0,
      easeFactor: 2500,
      reps: 0,
      lapses: 0,
      due: new Date(),
      lastReviewedAt: null,
      ankiNoteId: null,
      buriedDayKey: null,
      stability: null,
      difficulty: null,
      desiredRetention: null,
      decay: null,
      homeStudySetId: null,
      filteredStudySetId: null,
      filteredPosition: null,
      originalDue: null,
      originalQueue: null,
      createdAt: new Date(Date.now() - 86_400_000),
      updatedAt: new Date(),
      ...r,
    })),
    reviewLogs: (seed.reviewLogs ?? []).map((r) => ({
      id: r.id ?? nextId("log"),
      takenMillis: 1500,
      ...r,
    })),
    presets: (seed.presets ?? []).map((r) => ({
      id: r.id ?? nextId("preset"),
      isDefault: false,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...r,
    })),
  };

  const hydrateStudySet = (row: Row) => ({
    ...row,
    _count: {
      terms: state.terms.filter((t) => t.studySetId === row.id && !t.ephemeral).length,
    },
    ankiConfigPreset: row.ankiConfigPresetId
      ? state.presets.find((p) => p.id === row.ankiConfigPresetId) ?? null
      : null,
  });

  const hydratePreset = (row: Row) => ({
    ...row,
    _count: {
      studySets: state.studySets.filter((s) => s.ankiConfigPresetId === row.id).length,
    },
  });

  const prisma: any = {
    _state: state,
    studySet: {
      findUnique: async ({ where }: any) => {
        const found = state.studySets.find((r) => matchesWhere(r, where));
        return found ? hydrateStudySet(found) : null;
      },
      findFirst: async ({ where }: any) => {
        const found = state.studySets.find((r) => matchesWhere(r, where));
        return found ? hydrateStudySet(found) : null;
      },
      findMany: async ({ where, orderBy }: any = {}) => {
        const list = state.studySets
          .filter((r) => matchesWhere(r, where))
          .map(hydrateStudySet);
        return applyOrderBy(list, orderBy);
      },
      create: async ({ data }: any) => {
        const row = {
          id: data.id ?? nextId("set"),
          created: true,
          visibility: "Private",
          tags: ["anki"],
          description: "",
          ankiTemplate: null,
          ankiConfigPresetId: null,
          isFilteredDeck: false,
          filteredConfig: null,
          ...data,
        };
        state.studySets.push(row);
        return hydrateStudySet(row);
      },
      update: async ({ where, data }: any) => {
        const idx = state.studySets.findIndex((r) => matchesWhere(r, where));
        if (idx === -1) throw new Error("StudySet not found");
        state.studySets[idx] = applyUpdateData(state.studySets[idx]!, data);
        return hydrateStudySet(state.studySets[idx]!);
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        state.studySets = state.studySets.map((r) => {
          if (matchesWhere(r, where)) {
            count++;
            return applyUpdateData(r, data);
          }
          return r;
        });
        return { count };
      },
      delete: async ({ where }: any) => {
        const idx = state.studySets.findIndex((r) => matchesWhere(r, where));
        if (idx === -1) throw new Error("StudySet not found");
        const [removed] = state.studySets.splice(idx, 1);
        return removed;
      },
    },
    container: {
      create: async ({ data }: any) => {
        const row = { id: nextId("cont"), ...data };
        state.containers.push(row);
        return row;
      },
      deleteMany: async ({ where }: any) => {
        const before = state.containers.length;
        state.containers = state.containers.filter((r) => !matchesWhere(r, where));
        return { count: before - state.containers.length };
      },
    },
    term: {
      findUnique: async ({ where }: any) =>
        state.terms.find((r) => matchesWhere(r, where)) ?? null,
      findFirst: async ({ where }: any) =>
        state.terms.find((r) => matchesWhere(r, where)) ?? null,
      findMany: async ({ where, orderBy, take }: any = {}) => {
        const list = applyOrderBy(
          state.terms.filter((r) => matchesWhere(r, where)),
          orderBy,
        );
        return typeof take === "number" ? list.slice(0, take) : list;
      },
      groupBy: async ({ where }: any = {}) => {
        const counts = new Map<string, number>();
        for (const t of state.terms) {
          if (!matchesWhere(t, where)) continue;
          counts.set(t.studySetId, (counts.get(t.studySetId) ?? 0) + 1);
        }
        return Array.from(counts.entries()).map(([studySetId, c]) => ({
          studySetId,
          _count: { _all: c },
        }));
      },
      create: async ({ data }: any) => {
        const row = {
          id: data.id ?? nextId("term"),
          ephemeral: false,
          wordRichText: null,
          assetUrl: null,
          ankiNoteId: null,
          ankiCardOrd: null,
          ankiTags: null,
          ...data,
        };
        state.terms.push(row);
        return row;
      },
      createMany: async ({ data }: any) => {
        const items = Array.isArray(data) ? data : [data];
        for (const item of items) {
          state.terms.push({
            id: item.id ?? nextId("term"),
            ephemeral: false,
            wordRichText: null,
            assetUrl: null,
            ankiNoteId: null,
            ankiCardOrd: null,
            ankiTags: null,
            ...item,
          });
        }
        return { count: items.length };
      },
      update: async ({ where, data }: any) => {
        const idx = state.terms.findIndex((r) => matchesWhere(r, where));
        if (idx === -1) throw new Error("Term not found");
        state.terms[idx] = applyUpdateData(state.terms[idx]!, data);
        return state.terms[idx];
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        state.terms = state.terms.map((r) => {
          if (matchesWhere(r, where)) {
            count++;
            return applyUpdateData(r, data);
          }
          return r;
        });
        return { count };
      },
    },
    ankiCardSchedule: {
      findUnique: async ({ where }: any) =>
        state.schedules.find((r) => matchesWhere(r, where)) ?? null,
      findFirst: async ({ where }: any) =>
        state.schedules.find((r) => matchesWhere(r, where)) ?? null,
      findMany: async ({ where, orderBy, take }: any = {}) => {
        const list = applyOrderBy(
          state.schedules.filter((r) => matchesWhere(r, where)),
          orderBy,
        );
        return typeof take === "number" ? list.slice(0, take) : list;
      },
      create: async ({ data }: any) => {
        const row = {
          id: data.id ?? nextId("sched"),
          cardType: "New",
          step: 0,
          interval: 0,
          easeFactor: 2500,
          reps: 0,
          lapses: 0,
          due: new Date(),
          lastReviewedAt: null,
          ankiNoteId: null,
          buriedDayKey: null,
          stability: null,
          difficulty: null,
          desiredRetention: null,
          decay: null,
          homeStudySetId: null,
          filteredStudySetId: null,
          filteredPosition: null,
          originalDue: null,
          originalQueue: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        state.schedules.push(row);
        return row;
      },
      createMany: async ({ data }: any) => {
        const VALID_SCHEDULE_KEYS = new Set([
          "id",
          "userId",
          "termId",
          "studySetId",
          "queue",
          "cardType",
          "step",
          "interval",
          "easeFactor",
          "reps",
          "lapses",
          "due",
          "lastReviewedAt",
          "ankiNoteId",
          "buriedDayKey",
          "stability",
          "difficulty",
          "desiredRetention",
          "decay",
          "homeStudySetId",
          "filteredStudySetId",
          "filteredPosition",
          "originalDue",
          "originalQueue",
          "createdAt",
          "updatedAt",
        ]);
        const items = Array.isArray(data) ? data : [data];
        for (const item of items) {
          for (const key of Object.keys(item)) {
            if (!VALID_SCHEDULE_KEYS.has(key)) {
              throw new Error(
                `PrismaClientValidationError: Unknown argument \`${key}\`. Available options are marked with ?.`,
              );
            }
          }
          state.schedules.push({
            id: item.id ?? nextId("sched"),
            cardType: "New",
            step: 0,
            interval: 0,
            easeFactor: 2500,
            reps: 0,
            lapses: 0,
            due: new Date(),
            lastReviewedAt: null,
            ankiNoteId: null,
            buriedDayKey: null,
            stability: null,
            difficulty: null,
            desiredRetention: null,
            decay: null,
            homeStudySetId: null,
            filteredStudySetId: null,
            filteredPosition: null,
            originalDue: null,
            originalQueue: null,
            createdAt: new Date(),
            updatedAt: new Date(),
            ...item,
          });
        }
        return { count: items.length };
      },
      update: async ({ where, data }: any) => {
        const idx = state.schedules.findIndex((r) => matchesWhere(r, where));
        if (idx === -1) throw new Error("AnkiCardSchedule not found");
        state.schedules[idx] = applyUpdateData(state.schedules[idx]!, data);
        return state.schedules[idx];
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        state.schedules = state.schedules.map((r) => {
          if (matchesWhere(r, where)) {
            count++;
            return applyUpdateData(r, data);
          }
          return r;
        });
        return { count };
      },
      upsert: async ({ where, create, update }: any) => {
        const idx = state.schedules.findIndex((r) => matchesWhere(r, where));
        if (idx !== -1) {
          state.schedules[idx] = applyUpdateData(state.schedules[idx]!, update);
          return state.schedules[idx];
        }
        return prisma.ankiCardSchedule.create({ data: create });
      },
      deleteMany: async ({ where }: any) => {
        const before = state.schedules.length;
        state.schedules = state.schedules.filter((r) => !matchesWhere(r, where));
        return { count: before - state.schedules.length };
      },
    },
    ankiReviewLog: {
      findMany: async ({ where, orderBy, take }: any = {}) => {
        const list = applyOrderBy(
          state.reviewLogs.filter((r) => matchesWhere(r, where)),
          orderBy,
        );
        return typeof take === "number" ? list.slice(0, take) : list;
      },
      findFirst: async ({ where, orderBy }: any = {}) => {
        const list = applyOrderBy(
          state.reviewLogs.filter((r) => matchesWhere(r, where)),
          orderBy,
        );
        return list[0] ?? null;
      },
      count: async ({ where }: any = {}) =>
        state.reviewLogs.filter((r) => matchesWhere(r, where)).length,
      create: async ({ data }: any) => {
        const row = {
          id: data.id ?? nextId("log"),
          takenMillis: 0,
          reviewedAt: new Date(),
          ...data,
        };
        state.reviewLogs.push(row);
        return row;
      },
      createMany: async ({ data }: any) => {
        const items = Array.isArray(data) ? data : [data];
        for (const item of items) {
          state.reviewLogs.push({
            id: item.id ?? nextId("log"),
            takenMillis: 0,
            reviewedAt: new Date(),
            ...item,
          });
        }
        return { count: items.length };
      },
      deleteMany: async ({ where }: any) => {
        const before = state.reviewLogs.length;
        state.reviewLogs = state.reviewLogs.filter((r) => !matchesWhere(r, where));
        return { count: before - state.reviewLogs.length };
      },
    },
    ankiDeckConfigPreset: {
      findUnique: async ({ where }: any) => {
        const found = state.presets.find((r) => matchesWhere(r, where));
        return found ? hydratePreset(found) : null;
      },
      findFirst: async ({ where }: any) => {
        const found = state.presets.find((r) => matchesWhere(r, where));
        return found ? hydratePreset(found) : null;
      },
      findMany: async ({ where, orderBy }: any = {}) => {
        const list = state.presets
          .filter((r) => matchesWhere(r, where))
          .map(hydratePreset);
        return applyOrderBy(list, orderBy);
      },
      create: async ({ data }: any) => {
        const row = {
          id: data.id ?? nextId("preset"),
          isDefault: false,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        state.presets.push(row);
        return hydratePreset(row);
      },
      update: async ({ where, data }: any) => {
        const idx = state.presets.findIndex((r) => matchesWhere(r, where));
        if (idx === -1) throw new Error("Preset not found");
        state.presets[idx] = applyUpdateData(state.presets[idx]!, data);
        return hydratePreset(state.presets[idx]!);
      },
      upsert: async ({ where, create, update }: any) => {
        const idx = state.presets.findIndex((r) => matchesWhere(r, where));
        if (idx !== -1) {
          state.presets[idx] = applyUpdateData(state.presets[idx]!, update);
          return hydratePreset(state.presets[idx]!);
        }
        return prisma.ankiDeckConfigPreset.create({ data: create });
      },
      delete: async ({ where }: any) => {
        const idx = state.presets.findIndex((r) => matchesWhere(r, where));
        if (idx === -1) throw new Error("Preset not found");
        const [removed] = state.presets.splice(idx, 1);
        return removed;
      },
    },
    $transaction: async (arg: any) => {
      if (typeof arg === "function") {
        return arg(prisma);
      }
      return Promise.all(arg);
    },
  };

  return prisma;
}

function createMockCtx(prisma: any, userId = "user-1"): any {
  return {
    prisma,
    session: {
      user: {
        id: userId,
        username: "tester",
        email: "tester@example.com",
        banned: false,
        type: "Student",
        flags: 0,
      },
    },
    req: {
      log: {
        with: () => ({ error: () => {}, info: () => {} }),
        error: () => {},
        info: () => {},
      },
    },
  };
}

/**
 * Invokes a tRPC router procedure's input schema + resolver directly with mocked `ctx`,
 * bypassing global middleware (`enforceUserIsAuthed`) so live TiDB is NEVER touched.
 */
async function invokeRouterProcedure(
  router: any,
  procedureName: string,
  ctx: any,
  rawInput: any,
) {
  const proc = router?._def?.procedures?.[procedureName];
  if (!proc) {
    throw new Error(`Procedure "${procedureName}" is not registered on ankiRouter`);
  }
  let parsedInput = rawInput;
  const inputParsers = proc._def?.inputs ?? [];
  for (const parser of inputParsers) {
    if (parser && typeof parser.parse === "function") {
      parsedInput = parser.parse(parsedInput);
    }
  }
  return proc._def.resolver({ ctx, input: parsedInput });
}

// Dynamically loaded modules (after SKIP_ENV_VALIDATION is set)
let ankiRouter: any;
let getReviewQueueHandler: any;
let submitReviewHandler: any;
let undoReviewHandler: any;
let pullFromAnkiConnectHandler: any;

beforeAll(async () => {
  const [routerMod, queueMod, submitMod, undoMod, syncMod] = await Promise.all([
    import("../_router"),
    import("../get-review-queue.handler"),
    import("../submit-review.handler"),
    import("../undo-review.handler"),
    import("../sync-anki-connect.handler"),
  ]);
  ankiRouter = routerMod.ankiRouter;
  getReviewQueueHandler = queueMod.getReviewQueueHandler;
  submitReviewHandler = submitMod.submitReviewHandler;
  undoReviewHandler = undoMod.undoReviewHandler;
  pullFromAnkiConnectHandler = syncMod.pullFromAnkiConnectHandler;
}, 30_000);

// ============================================================================
// 1. Queue Handler (getReviewQueueHandler)
// ============================================================================

describe("Anki v3 Queue Handler (getReviewQueueHandler)", () => {
  it("returns interspersed main + intradayLearning queues when newMix === 'mix' (NOT flattened after_reviews)", async () => {
    const now = new Date();
    const pastHour = new Date(now.getTime() - 3600_000);
    const yesterday = new Date(now.getTime() - 86_400_000);

    const terms = [
      { id: "learn-1", studySetId: "deck-1", word: "L1", definition: "D", rank: 0 },
      ...Array.from({ length: 4 }, (_, i) => ({
        id: `rev-${i}`,
        studySetId: "deck-1",
        word: `R${i}`,
        definition: "D",
        rank: 1 + i,
      })),
      ...Array.from({ length: 4 }, (_, i) => ({
        id: `new-${i}`,
        studySetId: "deck-1",
        word: `N${i}`,
        definition: "D",
        rank: 10 + i,
      })),
    ];

    const schedules = [
      {
        userId: "user-1",
        termId: "learn-1",
        studySetId: "deck-1",
        queue: "Learning",
        cardType: "Learning",
        step: 0,
        interval: 0,
        easeFactor: 2500,
        reps: 1,
        lapses: 0,
        due: pastHour,
        createdAt: yesterday,
      },
      ...Array.from({ length: 4 }, (_, i) => ({
        userId: "user-1",
        termId: `rev-${i}`,
        studySetId: "deck-1",
        queue: "Review",
        cardType: "Review",
        step: 0,
        interval: 5 + i,
        easeFactor: 2500,
        reps: 4,
        lapses: 0,
        due: yesterday,
        createdAt: yesterday,
      })),
    ];

    const prisma = createMockPrisma({
      studySets: [
        {
          id: "deck-1",
          userId: "user-1",
          title: "Mix Deck",
          tags: ["anki"],
          ankiTemplate: {
            presetId: "basic",
            fields: ["Front", "Back"],
            qfmt: "{{Front}}",
            afmt: "{{Back}}",
            css: "",
            options: {
              newMix: "mix",
              interdayLearnMix: "mix",
              newCardsPerDay: 20,
              maxReviewsPerDay: 200,
              newCardsIgnoreReviewLimit: true,
            },
          },
        },
      ],
      terms,
      schedules,
    });

    const res = await getReviewQueueHandler({
      ctx: createMockCtx(prisma),
      input: {
        studySetId: "deck-1",
        limit: 50,
        timezoneOffsetMinutes: 0,
        ignoreDailyLimit: false,
        includeCards: true,
      },
    });

    expect(Array.isArray(res.intradayLearning)).toBe(true);
    expect(Array.isArray(res.main)).toBe(true);
    expect(res.intradayLearning.map((c: any) => c.termId)).toEqual(["learn-1"]);
    expect(res.main.length).toBe(8);

    const mainQueues = res.main.map((c: any) => c.queue);
    // Exact Anki intersperse for 4 Reviews + 4 New (ratio = 5/5 = 1.0): R, N, R, N, R, N, R, N
    expect(mainQueues).toEqual([
      "Review",
      "New",
      "Review",
      "New",
      "Review",
      "New",
      "Review",
      "New",
    ]);
  });

  it("returns optionsByDeckId and computes per-subdeck button estimates", async () => {
    const prisma = createMockPrisma({
      studySets: [
        {
          id: "root-deck",
          userId: "user-1",
          title: "Parent",
          tags: ["anki"],
          ankiTemplate: {
            presetId: "basic",
            fields: ["Front", "Back"],
            qfmt: "{{Front}}",
            afmt: "{{Back}}",
            css: "",
            options: {
              learningStepsMinutes: [1, 10],
              graduatingIntervalDays: 1,
              easyIntervalDays: 4,
            },
          },
        },
        {
          id: "sub-deck",
          userId: "user-1",
          title: "Parent::Sub",
          tags: ["anki"],
          ankiTemplate: {
            presetId: "basic",
            fields: ["Front", "Back"],
            qfmt: "{{Front}}",
            afmt: "{{Back}}",
            css: "",
            options: {
              learningStepsMinutes: [5],
              graduatingIntervalDays: 3,
              easyIntervalDays: 10,
            },
          },
        },
      ],
      terms: [
        { id: "root-card", studySetId: "root-deck", word: "R", definition: "D", rank: 0 },
        { id: "sub-card", studySetId: "sub-deck", word: "S", definition: "D", rank: 0 },
      ],
    });

    const res = await getReviewQueueHandler({
      ctx: createMockCtx(prisma),
      input: {
        studySetId: "root-deck",
        limit: 50,
        timezoneOffsetMinutes: 0,
        ignoreDailyLimit: false,
        includeCards: true,
      },
    });

    expect(res.optionsByDeckId).toBeDefined();
    expect(res.optionsByDeckId["root-deck"]?.easyIntervalDays).toBe(4);
    expect(res.optionsByDeckId["sub-deck"]?.easyIntervalDays).toBe(10);
    expect(res.optionsByDeckId["sub-deck"]?.graduatingIntervalDays).toBe(3);

    const allCards = [...(res.intradayLearning ?? []), ...(res.main ?? res.cards ?? [])];
    const rootCard = allCards.find((c: any) => c.termId === "root-card");
    const subCard = allCards.find((c: any) => c.termId === "sub-card");

    expect(rootCard).toBeDefined();
    expect(subCard).toBeDefined();
    // Root card uses root deck options (steps [1, 10] -> Good is ~10m intraday, Easy is ~4d fuzzed 3d-5d)
    expect(rootCard.estimates.good).toMatch(/^< (1[0-3])m$/);
    expect(rootCard.estimates.easy).toMatch(/^[345]d$/);
    // Subdeck card uses subdeck options (single step [5] -> Good graduates ~3d fuzzed 2d-4d, Easy ~10d fuzzed 8d-12d)
    expect(subCard.estimates.good).toMatch(/^[234]d$/);
    expect(subCard.estimates.easy).toMatch(/^([89]|1[0-2])d$/);
  });

  it("filters sibling cards when buryNew / buryReviews / buryInterdayLearning is enabled", async () => {
    const yesterday = new Date(Date.now() - 86_400_000);
    const prisma = createMockPrisma({
      studySets: [
        {
          id: "deck-sib",
          userId: "user-1",
          title: "Sibling Deck",
          tags: ["anki"],
          ankiTemplate: {
            presetId: "basic",
            fields: ["Front", "Back"],
            qfmt: "{{Front}}",
            afmt: "{{Back}}",
            css: "",
            options: {
              buryNew: true,
              buryReviews: true,
              buryInterdayLearning: true,
              newCardsPerDay: 20,
              maxReviewsPerDay: 200,
              newCardsIgnoreReviewLimit: true,
            },
          },
        },
      ],
      terms: [
        // Two New siblings
        { id: "new-sib-1", studySetId: "deck-sib", word: "N1", definition: "D", rank: 0, ankiNoteId: "note-new" },
        { id: "new-sib-2", studySetId: "deck-sib", word: "N2", definition: "D", rank: 1, ankiNoteId: "note-new" },
        // Two Review siblings
        { id: "rev-sib-1", studySetId: "deck-sib", word: "R1", definition: "D", rank: 2, ankiNoteId: "note-rev" },
        { id: "rev-sib-2", studySetId: "deck-sib", word: "R2", definition: "D", rank: 3, ankiNoteId: "note-rev" },
        // DayLearn + Review sibling pair
        { id: "dl-sib-1", studySetId: "deck-sib", word: "DL1", definition: "D", rank: 4, ankiNoteId: "note-dl" },
        { id: "dl-sib-2", studySetId: "deck-sib", word: "DL2", definition: "D", rank: 5, ankiNoteId: "note-dl" },
      ],
      schedules: [
        {
          userId: "user-1",
          termId: "rev-sib-1",
          studySetId: "deck-sib",
          ankiNoteId: "note-rev",
          queue: "Review",
          cardType: "Review",
          interval: 5,
          reps: 3,
          due: yesterday,
          createdAt: yesterday,
        },
        {
          userId: "user-1",
          termId: "rev-sib-2",
          studySetId: "deck-sib",
          ankiNoteId: "note-rev",
          queue: "Review",
          cardType: "Review",
          interval: 6,
          reps: 3,
          due: yesterday,
          createdAt: yesterday,
        },
        {
          userId: "user-1",
          termId: "dl-sib-1",
          studySetId: "deck-sib",
          ankiNoteId: "note-dl",
          queue: "DayLearn",
          cardType: "Learning",
          interval: 0,
          reps: 1,
          due: yesterday,
          createdAt: yesterday,
        },
        {
          userId: "user-1",
          termId: "dl-sib-2",
          studySetId: "deck-sib",
          ankiNoteId: "note-dl",
          queue: "Review",
          cardType: "Review",
          interval: 8,
          reps: 4,
          due: yesterday,
          createdAt: yesterday,
        },
      ],
    });

    const res = await getReviewQueueHandler({
      ctx: createMockCtx(prisma),
      input: {
        studySetId: "deck-sib",
        limit: 50,
        timezoneOffsetMinutes: 0,
        ignoreDailyLimit: false,
        includeCards: true,
      },
    });

    const returnedIds = new Set(
      [...(res.intradayLearning ?? []), ...(res.main ?? res.cards ?? [])].map(
        (c: any) => c.termId,
      ),
    );

    // Exactly 1 of the New siblings, 1 of the Review siblings, and DayLearn wins over Review sibling
    const newReturned = ["new-sib-1", "new-sib-2"].filter((id) => returnedIds.has(id));
    const revReturned = ["rev-sib-1", "rev-sib-2"].filter((id) => returnedIds.has(id));
    expect(newReturned.length).toBe(1);
    expect(revReturned.length).toBe(1);
    expect(returnedIds.has("dl-sib-1")).toBe(true);
    expect(returnedIds.has("dl-sib-2")).toBe(false);
  });

  it("skips today's UserBuried/SchedBuried cards and auto-unburies cards with stale buriedDayKey", async () => {
    const now = new Date();
    const todayDayKey = getAnkiDayKey(now, 4, 0);
    const yesterday = new Date(now.getTime() - 86_400_000);
    const fiveMinAgo = new Date(now.getTime() - 5 * 60_000);

    const prisma = createMockPrisma({
      studySets: [
        {
          id: "deck-bury",
          userId: "user-1",
          title: "Bury Deck",
          tags: ["anki"],
          ankiTemplate: {
            presetId: "basic",
            fields: ["Front", "Back"],
            qfmt: "{{Front}}",
            afmt: "{{Back}}",
            css: "",
            options: { rolloverHour: 4 },
          },
        },
      ],
      terms: [
        { id: "buried-today-user", studySetId: "deck-bury", word: "U", definition: "D", rank: 0 },
        { id: "buried-today-sched", studySetId: "deck-bury", word: "S", definition: "D", rank: 1 },
        { id: "buried-stale-rev", studySetId: "deck-bury", word: "SR", definition: "D", rank: 2 },
        { id: "buried-stale-learn", studySetId: "deck-bury", word: "SL", definition: "D", rank: 3 },
      ],
      schedules: [
        {
          userId: "user-1",
          termId: "buried-today-user",
          studySetId: "deck-bury",
          queue: "UserBuried",
          cardType: "Review",
          buriedDayKey: todayDayKey,
          interval: 10,
          reps: 4,
          due: yesterday,
          createdAt: yesterday,
        },
        {
          userId: "user-1",
          termId: "buried-today-sched",
          studySetId: "deck-bury",
          queue: "SchedBuried",
          cardType: "New",
          buriedDayKey: todayDayKey,
          interval: 0,
          reps: 0,
          due: yesterday,
          createdAt: yesterday,
        },
        {
          userId: "user-1",
          termId: "buried-stale-rev",
          studySetId: "deck-bury",
          queue: "SchedBuried",
          cardType: "Review",
          buriedDayKey: "2020-01-01",
          interval: 12,
          reps: 5,
          due: yesterday,
          createdAt: yesterday,
        },
        {
          userId: "user-1",
          termId: "buried-stale-learn",
          studySetId: "deck-bury",
          queue: "UserBuried",
          cardType: "Learning",
          buriedDayKey: "2020-01-01",
          interval: 0,
          reps: 1,
          due: fiveMinAgo,
          createdAt: yesterday,
        },
      ],
    });

    const res = await getReviewQueueHandler({
      ctx: createMockCtx(prisma),
      input: {
        studySetId: "deck-bury",
        limit: 50,
        timezoneOffsetMinutes: 0,
        ignoreDailyLimit: false,
        includeCards: true,
      },
    });

    const returnedCards = [...(res.intradayLearning ?? []), ...(res.main ?? res.cards ?? [])];
    const returnedIds = returnedCards.map((c: any) => c.termId);

    // Today's buried cards must be skipped
    expect(returnedIds).not.toContain("buried-today-user");
    expect(returnedIds).not.toContain("buried-today-sched");

    // Stale buried cards must be auto-unburied and appear in queue
    expect(returnedIds).toContain("buried-stale-rev");
    expect(returnedIds).toContain("buried-stale-learn");

    // Verify persisted state in mock DB was updated
    const staleRevRow = prisma._state.schedules.find(
      (s: any) => s.termId === "buried-stale-rev",
    );
    const staleLearnRow = prisma._state.schedules.find(
      (s: any) => s.termId === "buried-stale-learn",
    );
    expect(staleRevRow.queue).toBe("Review");
    expect(staleRevRow.buriedDayKey).toBeNull();
    expect(staleLearnRow.queue).toBe("Learning");
    expect(staleLearnRow.buriedDayKey).toBeNull();
  });

  it("tie-breaks same-day Review cards in 'due_asc' mode by fnvhashI64(ankiCardId, ankiMod), NOT fnv1a64(termId, updatedAt)", async () => {
    const dueSameDay = new Date(Date.now() - 5 * 86_400_000);
    // tA / tB are chosen so fnv1a64(term-bizarre, tB) < fnv1a64(term-rival, tA),
    // while fnvhashI64(1559931011133, 1794042004) < fnvhashI64(1559931012841, 1795360832)
    const updatedA = new Date(1797200000 * 1000);
    const updatedB = new Date(1797200100 * 1000);

    const prisma = createMockPrisma({
      studySets: [
        {
          id: "deck-tie",
          userId: "user-1",
          title: "Tie Break Deck",
          tags: ["anki"],
          ankiTemplate: {
            presetId: "basic",
            fields: ["Front", "Back"],
            qfmt: "{{Front}}",
            afmt: "{{Back}}",
            css: "",
            options: {
              reviewSortOrder: "due_asc",
              maxReviewsPerDay: 200,
            },
          },
        },
      ],
      terms: [
        {
          id: "term-bizarre",
          studySetId: "deck-tie",
          word: "bizarre",
          definition: "D2",
          rank: 0,
          wordRichText: { ankiCardId: 1559931012841, ankiMod: 1795360832 },
        },
        {
          id: "term-rival",
          studySetId: "deck-tie",
          word: "rival",
          definition: "D1",
          rank: 1,
          wordRichText: { ankiCardId: 1559931011133, ankiMod: 1794042004 },
        },
      ],
      schedules: [
        {
          userId: "user-1",
          termId: "term-bizarre",
          studySetId: "deck-tie",
          queue: "Review",
          cardType: "Review",
          interval: 11,
          reps: 14,
          due: dueSameDay,
          updatedAt: updatedB,
          lastReviewedAt: updatedB,
          createdAt: dueSameDay,
        },
        {
          userId: "user-1",
          termId: "term-rival",
          studySetId: "deck-tie",
          queue: "Review",
          cardType: "Review",
          interval: 26,
          reps: 12,
          due: dueSameDay,
          updatedAt: updatedA,
          lastReviewedAt: updatedA,
          createdAt: dueSameDay,
        },
      ],
    });

    // Enforce Prisma `select` projection on term.findMany so missing `wordRichText`
    // in the query actually strips `wordRichText` just like real Prisma.
    const origFindMany = prisma.term.findMany;
    prisma.term.findMany = async (args: any = {}) => {
      const rows = await origFindMany(args);
      if (!args.select) return rows;
      return rows.map((row: Record<string, any>) => {
        const projected: Record<string, any> = {};
        for (const [key, enabled] of Object.entries(args.select)) {
          if (enabled) projected[key] = row[key];
        }
        return projected;
      });
    };

    const res = await getReviewQueueHandler({
      ctx: createMockCtx(prisma),
      input: {
        studySetId: "deck-tie",
        limit: 50,
        timezoneOffsetMinutes: 0,
        ignoreDailyLimit: false,
        includeCards: true,
      },
    });

    const mainIds = (res.main ?? []).map((c: any) => c.termId);
    expect(mainIds).toEqual(["term-rival", "term-bizarre"]);
  });
});

// ============================================================================
// 2. Submit & Undo Handlers (submitReviewHandler, undoReviewHandler)
// ============================================================================

describe("Anki v3 Submit & Undo Handlers", () => {
  it("persists cardType and FSRS (stability, difficulty, desiredRetention, decay) on submitReview", async () => {
    const prisma = createMockPrisma({
      studySets: [
        {
          id: "fsrs-deck",
          userId: "user-1",
          title: "FSRS Deck",
          tags: ["anki"],
          ankiTemplate: {
            presetId: "basic",
            fields: ["Front", "Back"],
            qfmt: "{{Front}}",
            afmt: "{{Back}}",
            css: "",
            options: {
              schedulerAlgorithm: "fsrs",
              fsrsDesiredRetention: 0.9,
              learningStepsMinutes: [],
            },
          },
        },
      ],
      terms: [
        {
          id: "term-fsrs-1",
          studySetId: "fsrs-deck",
          word: "Hello",
          definition: "World",
          rank: 0,
        },
      ],
    });

    const res = await submitReviewHandler({
      ctx: createMockCtx(prisma),
      input: {
        studySetId: "fsrs-deck",
        termId: "term-fsrs-1",
        rating: 3,
        takenMillis: 2500,
        timezoneOffsetMinutes: 0,
      },
    });

    expect(res.success).toBe(true);
    const saved = prisma._state.schedules.find((s: any) => s.termId === "term-fsrs-1");
    expect(saved).toBeDefined();
    expect(["Review", "Learning"]).toContain(saved.cardType);
    expect(typeof saved.stability).toBe("number");
    expect(saved.stability).toBeGreaterThan(0);
    expect(typeof saved.difficulty).toBe("number");
    expect(saved.difficulty).toBeGreaterThanOrEqual(1);
    expect(saved.difficulty).toBeLessThanOrEqual(10);
    expect(saved.desiredRetention).toBeCloseTo(0.9, 4);
    expect(typeof saved.decay).toBe("number");
    expect(saved.decay).toBeGreaterThan(0);
  });

  it("writes 'leech' tag to Term.ankiTags on leech threshold for BOTH suspend and tag_only", async () => {
    for (const leechAction of ["suspend", "tag_only"] as const) {
      const yesterday = new Date(Date.now() - 86_400_000);
      const prisma = createMockPrisma({
        studySets: [
          {
            id: "leech-deck",
            userId: "user-1",
            title: "Leech Deck",
            tags: ["anki"],
            ankiTemplate: {
              presetId: "basic",
              fields: ["Front", "Back"],
              qfmt: "{{Front}}",
              afmt: "{{Back}}",
              css: "",
              options: {
                leechThreshold: 8,
                leechAction,
                relearningStepsMinutes: [10],
              },
            },
          },
        ],
        terms: [
          {
            id: "leech-term",
            studySetId: "leech-deck",
            word: "Hard word",
            definition: "Def",
            rank: 0,
            ankiNoteId: "note-leech-1",
            ankiTags: ["vocab"],
          },
        ],
        schedules: [
          {
            userId: "user-1",
            termId: "leech-term",
            studySetId: "leech-deck",
            ankiNoteId: "note-leech-1",
            queue: "Review",
            cardType: "Review",
            interval: 20,
            easeFactor: 2500,
            reps: 15,
            lapses: 7, // Next Again -> lapses = 8 === leechThreshold
            due: yesterday,
            createdAt: yesterday,
          },
        ],
      });

      const res = await submitReviewHandler({
        ctx: createMockCtx(prisma),
        input: {
          studySetId: "leech-deck",
          termId: "leech-term",
          rating: 1,
          takenMillis: 3000,
          timezoneOffsetMinutes: 0,
        },
      });

      const savedSched = prisma._state.schedules.find(
        (s: any) => s.termId === "leech-term",
      );
      const savedTerm = prisma._state.terms.find((t: any) => t.id === "leech-term");

      if (leechAction === "suspend") {
        expect(savedSched.queue).toBe("Suspended");
      } else {
        expect(savedSched.queue).not.toBe("Suspended");
      }

      // "leech" tag MUST be persisted to Term.ankiTags in BOTH modes (preserving existing tags)
      expect(Array.isArray(savedTerm.ankiTags)).toBe(true);
      expect(savedTerm.ankiTags).toContain("leech");
      expect(savedTerm.ankiTags).toContain("vocab");
      expect(res.undoData?.leechTagAdded).toBeTruthy();
    }
  });

  it("buries eligible siblings to SchedBuried on submitReview, returns undoData.buriedSiblings, and undoReviewHandler restores schedule + FSRS + tags + siblings", async () => {
    const yesterday = new Date(Date.now() - 86_400_000);
    const prisma = createMockPrisma({
      studySets: [
        {
          id: "sib-deck",
          userId: "user-1",
          title: "Sibling Bury Deck",
          tags: ["anki"],
          ankiTemplate: {
            presetId: "basic",
            fields: ["Front", "Back"],
            qfmt: "{{Front}}",
            afmt: "{{Back}}",
            css: "",
            options: {
              schedulerAlgorithm: "fsrs",
              fsrsDesiredRetention: 0.9,
              buryNew: true,
              buryReviews: true,
              buryInterdayLearning: true,
              leechThreshold: 8,
              leechAction: "tag_only",
              relearningStepsMinutes: [10],
            },
          },
        },
      ],
      terms: [
        {
          id: "sib-main",
          studySetId: "sib-deck",
          word: "Card 1",
          definition: "D",
          rank: 0,
          ankiNoteId: "note-shared",
          ankiTags: ["vocab"],
        },
        {
          id: "sib-review",
          studySetId: "sib-deck",
          word: "Card 2",
          definition: "D",
          rank: 1,
          ankiNoteId: "note-shared",
          ankiTags: ["vocab"],
        },
        {
          id: "sib-new",
          studySetId: "sib-deck",
          word: "Card 3",
          definition: "D",
          rank: 2,
          ankiNoteId: "note-shared",
          ankiTags: ["vocab"],
        },
        {
          id: "sib-suspended",
          studySetId: "sib-deck",
          word: "Card 4",
          definition: "D",
          rank: 3,
          ankiNoteId: "note-shared",
          ankiTags: ["vocab"],
        },
        {
          id: "sib-user-buried",
          studySetId: "sib-deck",
          word: "Card 5",
          definition: "D",
          rank: 4,
          ankiNoteId: "note-shared",
          ankiTags: ["vocab"],
        },
      ],
      schedules: [
        {
          userId: "user-1",
          termId: "sib-main",
          studySetId: "sib-deck",
          ankiNoteId: "note-shared",
          queue: "Review",
          cardType: "Review",
          interval: 15,
          easeFactor: 2500,
          reps: 10,
          lapses: 7, // Triggers leech on Again!
          stability: 14.2,
          difficulty: 5.4,
          desiredRetention: 0.9,
          decay: 0.1542,
          due: yesterday,
          lastReviewedAt: yesterday,
          createdAt: yesterday,
        },
        {
          userId: "user-1",
          termId: "sib-review",
          studySetId: "sib-deck",
          ankiNoteId: "note-shared",
          queue: "Review",
          cardType: "Review",
          interval: 10,
          easeFactor: 2500,
          reps: 4,
          lapses: 0,
          due: yesterday,
          createdAt: yesterday,
        },
        {
          userId: "user-1",
          termId: "sib-suspended",
          studySetId: "sib-deck",
          ankiNoteId: "note-shared",
          queue: "Suspended",
          cardType: "Review",
          interval: 10,
          reps: 4,
          due: yesterday,
          createdAt: yesterday,
        },
        {
          userId: "user-1",
          termId: "sib-user-buried",
          studySetId: "sib-deck",
          ankiNoteId: "note-shared",
          queue: "UserBuried",
          cardType: "Review",
          buriedDayKey: getAnkiDayKey(new Date(), 4, 0),
          interval: 10,
          reps: 4,
          due: yesterday,
          createdAt: yesterday,
        },
      ],
    });

    const ctx = createMockCtx(prisma);
    const submitRes = await submitReviewHandler({
      ctx,
      input: {
        studySetId: "sib-deck",
        termId: "sib-main",
        rating: 1, // Again -> triggers leech + sibling burying
        takenMillis: 4000,
        timezoneOffsetMinutes: 0,
      },
    });

    // Sibling Review & Untouched New must now be SchedBuried
    const sibRevAfter = prisma._state.schedules.find((s: any) => s.termId === "sib-review");
    const sibNewAfter = prisma._state.schedules.find((s: any) => s.termId === "sib-new");
    const sibSuspAfter = prisma._state.schedules.find((s: any) => s.termId === "sib-suspended");
    const sibUserBuriedAfter = prisma._state.schedules.find(
      (s: any) => s.termId === "sib-user-buried",
    );

    expect(sibRevAfter?.queue).toBe("SchedBuried");
    expect(typeof sibRevAfter?.buriedDayKey).toBe("string");
    expect(sibNewAfter?.queue).toBe("SchedBuried");
    expect(sibNewAfter?.cardType).toBe("New");
    // Suspended & UserBuried siblings must NOT be overwritten
    expect(sibSuspAfter?.queue).toBe("Suspended");
    expect(sibUserBuriedAfter?.queue).toBe("UserBuried");

    // undoData must capture buriedSiblings, FSRS fields, and leechTagAdded
    expect(Array.isArray(submitRes.undoData.buriedSiblings)).toBe(true);
    const buriedIds = submitRes.undoData.buriedSiblings.map((b: any) => b.termId);
    expect(buriedIds).toContain("sib-review");
    expect(buriedIds).toContain("sib-new");
    expect(buriedIds).not.toContain("sib-suspended");
    expect(buriedIds).not.toContain("sib-user-buried");

    // Now invoke undoReviewHandler with submitRes.undoData
    const undoRes = await undoReviewHandler({
      ctx,
      input: submitRes.undoData,
    });
    expect(undoRes.success).toBe(true);

    // 1. Main card schedule & FSRS memory state restored
    const mainRestored = prisma._state.schedules.find((s: any) => s.termId === "sib-main");
    expect(mainRestored.queue).toBe("Review");
    expect(mainRestored.cardType).toBe("Review");
    expect(mainRestored.lapses).toBe(7);
    expect(mainRestored.stability).toBeCloseTo(14.2, 4);
    expect(mainRestored.difficulty).toBeCloseTo(5.4, 4);
    expect(mainRestored.desiredRetention).toBeCloseTo(0.9, 4);
    expect(mainRestored.decay).toBeCloseTo(0.1542, 4);

    // 2. Leech tag removed from Term.ankiTags while preserving "vocab"
    const mainTermRestored = prisma._state.terms.find((t: any) => t.id === "sib-main");
    expect(mainTermRestored.ankiTags ?? []).not.toContain("leech");
    expect(mainTermRestored.ankiTags ?? []).toContain("vocab");

    // 3. Buried siblings restored (existing back to Review, newly created SchedBuried removed)
    const sibRevRestored = prisma._state.schedules.find((s: any) => s.termId === "sib-review");
    const sibNewRestored = prisma._state.schedules.find((s: any) => s.termId === "sib-new");
    expect(sibRevRestored?.queue).toBe("Review");
    expect(sibRevRestored?.buriedDayKey).toBeNull();
    expect(sibNewRestored).toBeUndefined();

    // 4. Review log deleted
    expect(prisma._state.reviewLogs.length).toBe(0);
  });
});

// ============================================================================
// 3. Bury / Unbury / Filtered Decks / Presets / FSRS Optimizer & Rescheduler
// ============================================================================

describe("Anki v3 Router Procedures (Bury, Filtered Decks, Presets, FSRS)", () => {
  it("exposes all required v3 procedures on ankiRouter", () => {
    const procedures = ankiRouter._def.procedures as Record<string, unknown>;
    const required = [
      "buryCards",
      "unburyDeck",
      "createFilteredDeck",
      "rebuildFilteredDeck",
      "emptyFilteredDeck",
      "listPresets",
      "upsertPreset",
      "deletePreset",
      "rescheduleFsrs",
      "optimizeFsrs",
      "evaluateFsrs",
    ];

    for (const name of required) {
      expect(procedures[name]).toBeDefined();
    }
  });

  it("emptyFilteredDeck restores homeStudySetId, originalQueue, and originalDue for all cards in the filtered deck", async () => {
    const origDue1 = new Date("2025-05-01T04:00:00.000Z");
    const origDue2 = new Date("2025-05-03T04:00:00.000Z");
    const now = new Date("2025-05-10T10:00:00.000Z");

    const prisma = createMockPrisma({
      studySets: [
        {
          id: "home-deck-1",
          userId: "user-1",
          title: "Home Deck",
          tags: ["anki"],
          isFilteredDeck: false,
        },
        {
          id: "filtered-1",
          userId: "user-1",
          title: "Custom Study Session",
          tags: ["anki", "anki-filtered"],
          isFilteredDeck: true,
          filteredConfig: {
            isFiltered: true,
            searchTerms: [{ search: "deck:Home", limit: 20, order: "due" }],
            reschedule: false,
          },
        },
      ],
      terms: [
        { id: "f-term-1", studySetId: "home-deck-1", word: "A", definition: "1", rank: 0 },
        { id: "f-term-2", studySetId: "home-deck-1", word: "B", definition: "2", rank: 1 },
      ],
      schedules: [
        {
          userId: "user-1",
          termId: "f-term-1",
          studySetId: "filtered-1",
          homeStudySetId: "home-deck-1",
          filteredStudySetId: "filtered-1",
          filteredPosition: -100000,
          queue: "PreviewRepeat",
          cardType: "Review",
          originalQueue: "Review",
          originalDue: origDue1,
          due: now,
          interval: 12,
          reps: 4,
        },
        {
          userId: "user-1",
          termId: "f-term-2",
          studySetId: "filtered-1",
          homeStudySetId: "home-deck-1",
          filteredStudySetId: "filtered-1",
          filteredPosition: -99999,
          queue: "Review",
          cardType: "New",
          originalQueue: "New",
          originalDue: origDue2,
          due: now,
          interval: 0,
          reps: 0,
        },
      ],
    });

    await invokeRouterProcedure(ankiRouter, "emptyFilteredDeck", createMockCtx(prisma), {
      studySetId: "filtered-1",
    });

    const s1 = prisma._state.schedules.find((s: any) => s.termId === "f-term-1");
    const s2 = prisma._state.schedules.find((s: any) => s.termId === "f-term-2");

    expect(s1.studySetId).toBe("home-deck-1");
    expect(s1.queue).toBe("Review");
    expect(s1.due.getTime()).toBe(origDue1.getTime());
    expect(s1.filteredStudySetId).toBeNull();
    expect(s1.originalQueue).toBeNull();
    expect(s1.originalDue).toBeNull();

    expect(s2.studySetId).toBe("home-deck-1");
    expect(s2.queue).toBe("New");
    expect(s2.due.getTime()).toBe(origDue2.getTime());
    expect(s2.filteredStudySetId).toBeNull();
    expect(s2.originalQueue).toBeNull();
    expect(s2.originalDue).toBeNull();
  });

  it("evaluateFsrs and optimizeFsrs run cleanly on mocked revlogs and return valid metrics & 21 bounded weights", async () => {
    const DAY_MS = 86_400_000;
    const baseMs = Date.UTC(2025, 0, 1, 10, 0, 0);
    const reviewLogs: Row[] = [];
    const terms: Row[] = [];

    // Generate 40 cards x 5 reviews = 200 synthetic realistic revlogs
    for (let c = 0; c < 40; c++) {
      const termId = `opt-term-${c}`;
      terms.push({
        id: termId,
        studySetId: "fsrs-opt-deck",
        word: `W${c}`,
        definition: `D${c}`,
        rank: c,
      });

      const dayOffsets = [0, 1, 4, 12, 30];
      const ratings = [
        c % 5 === 0 ? 1 : 3,
        c % 7 === 0 ? 2 : 3,
        c % 6 === 0 ? 1 : 3,
        c % 8 === 0 ? 4 : 3,
        c % 9 === 0 ? 1 : 3,
      ];
      for (let r = 0; r < dayOffsets.length; r++) {
        reviewLogs.push({
          id: `log-${c}-${r}`,
          userId: "user-1",
          termId,
          studySetId: "fsrs-opt-deck",
          rating: ratings[r]!,
          kind: r === 0 ? "Learning" : "Review",
          interval: r === 0 ? 1 : dayOffsets[r]! - dayOffsets[r - 1]!,
          lastInterval: r === 0 ? 0 : dayOffsets[r - 1]!,
          easeFactor: 2500,
          takenMillis: 3000,
          reviewedAt: new Date(baseMs + dayOffsets[r]! * DAY_MS + c * 60_000),
        });
      }
    }

    const prisma = createMockPrisma({
      studySets: [
        {
          id: "fsrs-opt-deck",
          userId: "user-1",
          title: "FSRS Optimize Deck",
          tags: ["anki"],
          ankiTemplate: {
            presetId: "basic",
            fields: ["Front", "Back"],
            qfmt: "{{Front}}",
            afmt: "{{Back}}",
            css: "",
            options: {
              schedulerAlgorithm: "fsrs",
              fsrsDesiredRetention: 0.9,
            },
          },
        },
      ],
      terms,
      reviewLogs,
    });

    const ctx = createMockCtx(prisma);

    const evalRes = await invokeRouterProcedure(ankiRouter, "evaluateFsrs", ctx, {
      studySetId: "fsrs-opt-deck",
    });
    expect(typeof evalRes.logLoss).toBe("number");
    expect(Number.isFinite(evalRes.logLoss)).toBe(true);
    expect(evalRes.logLoss).toBeGreaterThan(0);
    expect(typeof evalRes.rmseBins).toBe("number");
    expect(Number.isFinite(evalRes.rmseBins)).toBe(true);
    expect(evalRes.rmseBins).toBeGreaterThanOrEqual(0);

    const optRes = await invokeRouterProcedure(ankiRouter, "optimizeFsrs", ctx, {
      studySetId: "fsrs-opt-deck",
    });
    expect(Array.isArray(optRes.weights)).toBe(true);
    expect(optRes.weights.length).toBe(21);
    expect(optRes.weights.every((w: number) => typeof w === "number" && Number.isFinite(w))).toBe(
      true,
    );
    expect(typeof optRes.logLoss).toBe("number");
    expect(typeof optRes.defaultLogLoss).toBe("number");
    expect(optRes.logLoss).toBeLessThanOrEqual(optRes.defaultLogLoss + 1e-6);
    expect(optRes.reviewCount).toBeGreaterThan(0);
  });

  it("buryCards (note scope) buries non-suspended siblings and unburyDeck restores them", async () => {
    const yesterday = new Date(Date.now() - 86_400_000);
    const prisma = createMockPrisma({
      studySets: [
        {
          id: "deck-man-bury",
          userId: "user-1",
          title: "Manual Bury",
          tags: ["anki"],
          ankiTemplate: null,
        },
      ],
      terms: [
        { id: "mb-1", studySetId: "deck-man-bury", word: "1", definition: "1", rank: 0, ankiNoteId: "n-1" },
        { id: "mb-2", studySetId: "deck-man-bury", word: "2", definition: "2", rank: 1, ankiNoteId: "n-1" },
      ],
      schedules: [
        {
          userId: "user-1",
          termId: "mb-1",
          studySetId: "deck-man-bury",
          ankiNoteId: "n-1",
          queue: "Review",
          cardType: "Review",
          interval: 5,
          reps: 2,
          due: yesterday,
        },
      ],
    });

    const ctx = createMockCtx(prisma);
    await invokeRouterProcedure(ankiRouter, "buryCards", ctx, {
      studySetId: "deck-man-bury",
      termId: "mb-1",
      scope: "note",
      timezoneOffsetMinutes: 0,
    });

    const b1 = prisma._state.schedules.find((s: any) => s.termId === "mb-1");
    const b2 = prisma._state.schedules.find((s: any) => s.termId === "mb-2");
    expect(b1?.queue).toBe("UserBuried");
    expect(b2?.queue).toBe("UserBuried");

    await invokeRouterProcedure(ankiRouter, "unburyDeck", ctx, {
      studySetId: "deck-man-bury",
      mode: "all",
      timezoneOffsetMinutes: 0,
    });

    const u1 = prisma._state.schedules.find((s: any) => s.termId === "mb-1");
    const u2 = prisma._state.schedules.find((s: any) => s.termId === "mb-2");
    expect(u1?.queue).toBe("Review");
    expect(u1?.buriedDayKey).toBeNull();
    expect(u2?.queue).toBe("New");
    expect(u2?.buriedDayKey).toBeNull();
  });
});

// ============================================================================
// 4. AnkiConnect Multi-Card Note Matching (pullFromAnkiConnectHandler)
// ============================================================================

describe("AnkiConnect Multi-Card Note Matching (sync-anki-connect.handler.ts)", () => {
  it("creates a 2nd distinct Term when pulling card ord:1 for a note whose card ord:0 already exists (no collision on ankiNoteId)", async () => {
    const prisma = createMockPrisma({
      studySets: [
        {
          id: "ac-deck",
          userId: "user-1",
          title: "Reversed Deck",
          tags: ["anki"],
        },
      ],
      terms: [
        {
          id: "term-ord-0",
          studySetId: "ac-deck",
          word: "Front A",
          definition: "Back A",
          rank: 0,
          ankiNoteId: "ac:9001",
          ankiCardOrd: 0,
          wordRichText: {
            ankiFields: { Front: "Front A", Back: "Back A" },
            ankiCardId: 1001,
            ankiNoteId: 9001,
            ankiCardOrd: 0,
          },
        },
      ],
    });

    // Pull ONLY sibling card ord:1 (same ankiNoteId: 9001, different ankiCardId: 1002)
    const res = await pullFromAnkiConnectHandler({
      ctx: createMockCtx(prisma),
      input: {
        deckName: "Reversed Deck",
        timezoneOffsetMinutes: 0,
        syncProgress: false,
        forceOverwriteProgress: false,
        cards: [
          {
            ankiCardId: 1002,
            ankiNoteId: 9001,
            ord: 1,
            front: "Back A",
            back: "Front A",
            fields: { Front: "Front A", Back: "Back A" },
            queue: 0,
            type: 0,
            interval: 0,
            easeFactor: 2500,
            reps: 0,
            lapses: 0,
            due: 0,
            mod: 1700000000,
          },
        ],
      },
    });

    // Must create a NEW Term for ord:1 instead of overwriting term-ord-0!
    expect(res.createdCount).toBe(1);
    expect(res.updatedCount).toBe(0);
    expect(prisma._state.terms.length).toBe(2);

    const card0 = prisma._state.terms.find((t: any) => t.id === "term-ord-0");
    const card1 = prisma._state.terms.find((t: any) => t.id !== "term-ord-0");
    expect(card0.word).toBe("Front A");
    expect(card1.word).toBe("Back A");
    expect(card1.wordRichText.ankiCardId).toBe(1002);
    expect(card1.ankiCardOrd).toBe(1);
  });

  it("creates and subsequently matches 2 distinct Terms for a 2-card note (ord:0 & ord:1) without colliding", async () => {
    const prisma = createMockPrisma({
      studySets: [
        {
          id: "ac-deck-2",
          userId: "user-1",
          title: "Cloze Deck",
          tags: ["anki"],
        },
      ],
    });

    const ctx = createMockCtx(prisma);
    const card0Payload = {
      ankiCardId: 2001,
      ankiNoteId: 9002,
      ord: 0,
      front: "Capital of [...] is Paris",
      back: "Capital of France is Paris",
      fields: { Text: "Capital of {{c1::France}} is {{c2::Paris}}" },
      queue: 0,
      type: 0,
      interval: 0,
      easeFactor: 2500,
      reps: 0,
      lapses: 0,
      due: 0,
      mod: 1700000000,
    };
    const card1Payload = {
      ankiCardId: 2002,
      ankiNoteId: 9002,
      ord: 1,
      front: "Capital of France is [...]",
      back: "Capital of France is Paris",
      fields: { Text: "Capital of {{c1::France}} is {{c2::Paris}}" },
      queue: 0,
      type: 0,
      interval: 0,
      easeFactor: 2500,
      reps: 0,
      lapses: 0,
      due: 0,
      mod: 1700000000,
    };

    // First pull: creates 2 distinct Terms
    const pull1 = await pullFromAnkiConnectHandler({
      ctx,
      input: {
        deckName: "Cloze Deck",
        timezoneOffsetMinutes: 0,
        syncProgress: false,
        forceOverwriteProgress: false,
        cards: [card0Payload, card1Payload],
      },
    });
    expect(pull1.createdCount).toBe(2);
    expect(prisma._state.terms.length).toBe(2);

    const t0 = prisma._state.terms.find((t: any) => t.wordRichText?.ankiCardId === 2001);
    const t1 = prisma._state.terms.find((t: any) => t.wordRichText?.ankiCardId === 2002);
    expect(t0).toBeDefined();
    expect(t1).toBeDefined();
    expect(t0.id).not.toBe(t1.id);
    expect(t0.ankiCardOrd).toBe(0);
    expect(t1.ankiCardOrd).toBe(1);
    expect(t0.ankiNoteId).toBe(t1.ankiNoteId);
    expect(t0.ankiNoteId).toBeTruthy();

    // Second pull in reversed order (without ankiCardId on DB rows -> must match by composite (ankiNoteId, ord))
    t0.wordRichText = { ...t0.wordRichText, ankiCardId: undefined };
    t1.wordRichText = { ...t1.wordRichText, ankiCardId: undefined };

    const pull2 = await pullFromAnkiConnectHandler({
      ctx,
      input: {
        deckName: "Cloze Deck",
        timezoneOffsetMinutes: 0,
        syncProgress: false,
        forceOverwriteProgress: false,
        cards: [
          { ...card1Payload, front: "Updated Cloze 2" },
          { ...card0Payload, front: "Updated Cloze 1" },
        ],
      },
    });

    expect(pull2.createdCount).toBe(0);
    expect(pull2.updatedCount).toBe(2);
    expect(prisma._state.terms.length).toBe(2);

    const t0Updated = prisma._state.terms.find((t: any) => t.id === t0.id);
    const t1Updated = prisma._state.terms.find((t: any) => t.id === t1.id);
    expect(t0Updated.word).toBe("Updated Cloze 1");
    expect(t1Updated.word).toBe("Updated Cloze 2");
  });

  it("pulls schedules with syncProgress: true without passing unknown Prisma fields (e.g. newPosition) and respects forceOverwriteProgress", async () => {
    const prisma = createMockPrisma({
      users: [{ id: "user-1" }],
      studySets: [],
      terms: [],
      schedules: [],
      reviewLogs: [],
      presets: [],
    });

    const ctx = createMockCtx(prisma);
    const res = await pullFromAnkiConnectHandler({
      ctx,
      input: {
        deckName: "4000 Essential English Words",
        ankiToday: 500,
        timezoneOffsetMinutes: 0,
        syncProgress: true,
        forceOverwriteProgress: true,
        deckOptions: {
          newCardsPerDay: 40,
          maxReviewsPerDay: 9999,
        },
        cards: [
          {
            ankiCardId: 3001,
            ankiNoteId: 7001,
            ord: 0,
            front: "New Word",
            back: "Meaning",
            fields: { Word: "New Word", Meaning: "Meaning" },
            queue: 0,
            type: 0,
            interval: 0,
            easeFactor: 0,
            reps: 0,
            lapses: 0,
            due: 42,
            mod: 1700000000,
          },
          {
            ankiCardId: 3002,
            ankiNoteId: 7002,
            ord: 0,
            front: "Due Review Word",
            back: "Meaning 2",
            fields: { Word: "Due Review Word", Meaning: "Meaning 2" },
            queue: 2,
            type: 2,
            interval: 12,
            easeFactor: 2500,
            reps: 6,
            lapses: 1,
            due: 500,
            mod: 1700000000,
          },
        ],
      },
    });

    expect(res.createdCount).toBe(2);
    expect(res.schedulesUpdated).toBe(1);
    expect(prisma._state.schedules.length).toBe(1);
    expect(prisma._state.schedules[0].queue).toBe("Review");
    expect(prisma._state.schedules[0].interval).toBe(12);
    expect((prisma._state.schedules[0] as any).newPosition).toBeUndefined();
  });

  it("anchors Review due to rollover dayStartMs when ankiToday is non-null, persists ankiCrtDayOffset, and excludes due === ankiToday + 1 from today's queue", async () => {
    const prisma = createMockPrisma({
      users: [{ id: "user-1" }],
      studySets: [],
      terms: [],
      schedules: [],
      reviewLogs: [],
      presets: [],
    });

    const ctx = createMockCtx(prisma);
    const timezoneOffsetMinutes = -420; // Asia/Ho_Chi_Minh (UTC+7)
    const ankiToday = 1500;
    // Evening card.mod (e.g. 22:00 UTC+7 = 15:00Z); without ankiToday anchoring,
    // card.mod + ivl * DAY_MS would spill past rollover (21:00Z)!
    const eveningModSec = Math.floor(Date.now() / 1000) - 86_400;

    const res = await pullFromAnkiConnectHandler({
      ctx,
      input: {
        deckName: "Rollover Anchor Deck",
        ankiToday,
        timezoneOffsetMinutes,
        syncProgress: true,
        forceOverwriteProgress: true,
        deckOptions: {
          newCardsPerDay: 40,
          maxReviewsPerDay: 9999,
        },
        cards: [
          {
            ankiCardId: 4001,
            ankiNoteId: 8001,
            ord: 0,
            front: "Overdue Card",
            back: "B1",
            fields: { Front: "Overdue Card", Back: "B1" },
            queue: 2,
            type: 2,
            interval: 10,
            easeFactor: 2500,
            reps: 5,
            lapses: 0,
            due: ankiToday - 2,
            mod: eveningModSec,
          },
          {
            ankiCardId: 4002,
            ankiNoteId: 8002,
            ord: 0,
            front: "Due Today Card",
            back: "B2",
            fields: { Front: "Due Today Card", Back: "B2" },
            queue: 2,
            type: 2,
            interval: 4,
            easeFactor: 2500,
            reps: 4,
            lapses: 0,
            due: ankiToday,
            mod: eveningModSec,
          },
          {
            ankiCardId: 4003,
            ankiNoteId: 8003,
            ord: 0,
            front: "Due Tomorrow Card",
            back: "B3",
            fields: { Front: "Due Tomorrow Card", Back: "B3" },
            queue: 2,
            type: 2,
            interval: 4,
            easeFactor: 2500,
            reps: 4,
            lapses: 0,
            due: ankiToday + 1,
            mod: eveningModSec,
          },
        ],
      },
    });

    expect(res.createdCount).toBe(3);
    expect(res.schedulesUpdated).toBe(3);

    const savedSet = prisma._state.studySets.find(
      (s: any) => s.title === "Rollover Anchor Deck",
    );
    expect(savedSet).toBeDefined();
    expect(typeof savedSet.ankiTemplate?.ankiCrtDayOffset).toBe("number");

    const dayStartMs = getAnkiDayStart(new Date(), 4, timezoneOffsetMinutes).getTime();
    const nextDayStartMs = dayStartMs + 86_400_000;

    const schedOverdue = prisma._state.schedules.find(
      (s: any) => s.ankiNoteId === "ac:8001",
    );
    const schedDueToday = prisma._state.schedules.find(
      (s: any) => s.ankiNoteId === "ac:8002",
    );
    const schedTomorrow = prisma._state.schedules.find(
      (s: any) => s.ankiNoteId === "ac:8003",
    );

    expect(schedOverdue.due.getTime()).toBe(dayStartMs - 2 * 86_400_000);
    expect(schedDueToday.due.getTime()).toBe(dayStartMs);
    expect(schedTomorrow.due.getTime()).toBe(nextDayStartMs);

    expect(schedOverdue.due.getTime() < nextDayStartMs).toBe(true);
    expect(schedDueToday.due.getTime() < nextDayStartMs).toBe(true);
    expect(schedTomorrow.due.getTime() < nextDayStartMs).toBe(false);

    const queueRes = await getReviewQueueHandler({
      ctx,
      input: {
        studySetId: savedSet.id,
        limit: 50,
        timezoneOffsetMinutes,
        ignoreDailyLimit: false,
        includeCards: true,
      },
    });

    const returnedIds = [
      ...(queueRes.intradayLearning ?? []),
      ...(queueRes.main ?? queueRes.cards ?? []),
    ].map((c: any) => c.term?.word ?? c.word);
    expect(returnedIds).toContain("Overdue Card");
    expect(returnedIds).toContain("Due Today Card");
    expect(returnedIds).not.toContain("Due Tomorrow Card");
    expect(queueRes.counts.review).toBe(2);
  });
});
