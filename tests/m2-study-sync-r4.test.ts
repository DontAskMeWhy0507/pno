import { TestQuestionType, type TermWithDistractors, type StudiableTermWithDistractors } from "@pno/interfaces";
import {
  enqueueSerializedAnkiMutation,
  hasPendingAnkiMutations,
  trackPendingAnkiMutation,
  waitForPendingAnkiMutations,
} from "../apps/next/src/lib/anki-pending-mutations";
import { shouldShowTopLoadingBar } from "../apps/next/src/common/top-loading-bar";
import { syncRouter } from "../packages/trpc/server/routers/sync";
import { createTestStore } from "../apps/next/src/stores/use-test-store";
import { createLearnStore } from "../apps/next/src/stores/use-learn-store";
import {
  createCollection,
  deleteCollection,
  deleteExam,
  getAllExams,
  getCustomExams,
  getDeletedExamIds,
  loadFullExam,
  renameCollection,
  replaceLocalExamsAndCollections,
  restoreDefaultExamsAndCollections,
  saveExam,
} from "../apps/next/src/modules/ielts/utils/storage";
import {
  deleteCourseLocal,
  hydrateCoursesFromCloud,
  loadCoursesProgress,
  loadCustomCourses,
  loadDeletedCourseIds,
  saveCustomCourseLocal,
  savePracticeDraft,
  saveQuizState,
  toggleLessonCompleted,
} from "../apps/next/src/modules/courses/utils/storage";
import type { Exam } from "../apps/next/src/modules/ielts/types/exam";
import type { CourseDetail } from "../apps/next/src/modules/courses/types";

function installStorageMock() {
  const store = new Map<string, string>();
  const mockStorage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: mockStorage,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "window", {
    value: { localStorage: mockStorage },
    configurable: true,
    writable: true,
  });
  return store;
}

function makeTerms(count: number): TermWithDistractors[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `term-${i + 1}`,
    word: `Word ${i + 1}`,
    definition: `Definition ${i + 1}`,
    wordRichText: null,
    definitionRichText: null,
    assetUrl: null,
    rank: i + 1,
    studySetId: "set-1",
    ephemeral: false,
    distractors:
      count >= 4
        ? [
            {
              id: `d-${i}-1`,
              termId: `term-${i + 1}`,
              distractingId: `term-${((i + 1) % count) + 1}`,
              type: "Definition",
            },
            {
              id: `d-${i}-2`,
              termId: `term-${i + 1}`,
              distractingId: `term-${((i + 2) % count) + 1}`,
              type: "Definition",
            },
            {
              id: `d-${i}-3`,
              termId: `term-${i + 1}`,
              distractingId: `term-${((i + 3) % count) + 1}`,
              type: "Definition",
            },
          ]
        : [],
  }));
}

function makeStudiableTerms(
  terms: TermWithDistractors[],
): StudiableTermWithDistractors[] {
  return terms.map((t) => ({
    ...t,
    correctness: 0,
    incorrectCount: 0,
    appearedInRound: 0,
  }));
}

describe("anki-pending-mutations", () => {
  test("tracks multi-deck pending mutations, awaits settlement, and cleans up on rejection", async () => {
    let resolveFirst!: () => void;
    let rejectSecond!: (err: Error) => void;
    const p1 = new Promise<void>((res) => {
      resolveFirst = res;
    });
    const p2 = new Promise<void>((_res, rej) => {
      rejectSecond = rej;
    });

    trackPendingAnkiMutation(["parent-deck", "sub-deck"], p1);
    trackPendingAnkiMutation("sub-deck", p2);

    expect(hasPendingAnkiMutations("parent-deck")).toBe(true);
    expect(hasPendingAnkiMutations("sub-deck")).toBe(true);

    let parentDone = false;
    let subDone = false;
    const parentWait = waitForPendingAnkiMutations("parent-deck").then(() => {
      parentDone = true;
    });
    const subWait = waitForPendingAnkiMutations("sub-deck").then(() => {
      subDone = true;
    });

    await Promise.resolve();
    expect(parentDone).toBe(false);
    expect(subDone).toBe(false);

    resolveFirst();
    await parentWait;
    expect(parentDone).toBe(true);
    expect(hasPendingAnkiMutations("parent-deck")).toBe(false);
    expect(subDone).toBe(false);
    expect(hasPendingAnkiMutations("sub-deck")).toBe(true);

    rejectSecond(new Error("network failed"));
    // Absorb original promise rejection while verifying waitForPendingAnkiMutations does not throw
    await expect(p2).rejects.toThrow("network failed");
    await subWait;
    expect(subDone).toBe(true);
    expect(hasPendingAnkiMutations("sub-deck")).toBe(false);
  });

  test("enqueueSerializedAnkiMutation runs same-term mutations sequentially even after failure, while different terms run concurrently", async () => {
    const events: string[] = [];
    let releaseFirst!: () => void;
    let releaseOther!: () => void;

    const first = enqueueSerializedAnkiMutation("deck-1", "term-A", () => {
      events.push("A1:start");
      return new Promise<string>((_res, rej) => {
        releaseFirst = () => {
          events.push("A1:reject");
          rej(new Error("boom"));
        };
      });
    });

    const second = enqueueSerializedAnkiMutation("deck-1", "term-A", async () => {
      events.push("A2:start");
      return "ok-A2";
    });

    const other = enqueueSerializedAnkiMutation("deck-1", "term-B", () => {
      events.push("B1:start");
      return new Promise<string>((res) => {
        releaseOther = () => {
          events.push("B1:end");
          res("ok-B1");
        };
      });
    });

    await new Promise((r) => setTimeout(r, 0));
    expect(events).toEqual(["A1:start", "B1:start"]);

    releaseOther();
    expect(await other).toBe("ok-B1");
    expect(events).toEqual(["A1:start", "B1:start", "B1:end"]);

    releaseFirst();
    await expect(first).rejects.toThrow("boom");
    expect(await second).toBe("ok-A2");
    expect(events).toEqual([
      "A1:start",
      "B1:start",
      "B1:end",
      "A1:reject",
      "A2:start",
    ]);
    await waitForPendingAnkiMutations("deck-1");
    expect(hasPendingAnkiMutations("deck-1")).toBe(false);
  });
});

describe("syncRouter versions", () => {
  test("quizVersion excludes Container.viewedAt and ankiVersion tracks ankiCardSchedule", async () => {
    const containerSelects: unknown[] = [];
    let ankiCount = 10;
    let ankiUpdatedAt = new Date("2026-12-01T00:00:00Z");

    const mockPrisma = {
      studySet: {
        aggregate: async () => ({
          _max: { savedAt: new Date("2026-12-01T00:00:00Z") },
          _count: { _all: 3 },
        }),
      },
      container: {
        aggregate: async (args: unknown) => {
          containerSelects.push(args);
          return {
            _max: { viewedAt: new Date(Date.now() + Math.random() * 100_000) },
            _count: { _all: 4 },
          };
        },
      },
      folder: {
        aggregate: async () => ({
          _max: { createdAt: new Date("2026-12-01T00:00:00Z") },
          _count: { _all: 1 },
        }),
      },
      ankiCardSchedule: {
        aggregate: async () => ({
          _max: { updatedAt: ankiUpdatedAt },
          _count: { _all: ankiCount },
        }),
      },
      ieltsCustomExam: {
        aggregate: async () => ({ _max: { updatedAt: null }, _count: { _all: 0 } }),
      },
      ieltsCollection: {
        aggregate: async () => ({ _max: { updatedAt: null }, _count: { _all: 0 } }),
      },
      ieltsProgress: {
        aggregate: async () => ({ _max: { updatedAt: null }, _count: { _all: 0 } }),
      },
      ieltsAttempt: {
        aggregate: async () => ({ _max: { completedAt: null }, _count: { _all: 0 } }),
      },
      courseCustom: {
        aggregate: async () => ({ _max: { updatedAt: null }, _count: { _all: 0 } }),
      },
      courseProgress: {
        aggregate: async () => ({ _max: { updatedAt: null }, _count: { _all: 0 } }),
      },
      personalTracker: {
        findUnique: async () => null,
      },
      userFavorites: {
        findUnique: async () => null,
      },
    };

    const mockLogger: { with: () => typeof mockLogger; error: () => void } = {
      with: () => mockLogger,
      error: () => undefined,
    };
    const caller = syncRouter.createCaller({
      session: { user: { id: "user-1", username: "tester" } },
      req: { log: mockLogger },
      prisma: mockPrisma,
    } as never);

    const v1 = await caller.versions();
    const v2 = await caller.versions();

    expect(containerSelects[0]).toEqual({
      where: { userId: "user-1" },
      _count: { _all: true },
    });
    expect(v1.quizVersion).toBe(v2.quizVersion);
    expect(v1.ankiVersion).toBe(v2.ankiVersion);
    expect(v1.coursesVersion).toBe(v2.coursesVersion);
    expect(v1.trackerVersion).toBe(v2.trackerVersion);
    expect(v1.favoritesVersion).toBe(v2.favoritesVersion);

    ankiUpdatedAt = new Date("2026-12-02T01:00:00Z");
    ankiCount = 11;
    const v3 = await caller.versions();
    expect(v3.quizVersion).toBe(v1.quizVersion);
    expect(v3.ankiVersion).not.toBe(v1.ankiVersion);
  });
});

describe("shouldShowTopLoadingBar", () => {
  test("matches study, hub, profile, folder, and query routes while ignoring unrelated pages", () => {
    expect(shouldShowTopLoadingBar("/home")).toBe(true);
    expect(shouldShowTopLoadingBar("/cmx4wg6p60001ft0gel0vvfeo")).toBe(true);
    expect(shouldShowTopLoadingBar("/cmx4wg6p60001ft0gel0vvfeo/anki")).toBe(true);
    expect(shouldShowTopLoadingBar("/cmx4wg6p60001ft0gel0vvfeo/learn?round=2")).toBe(true);
    expect(shouldShowTopLoadingBar("/cmx4wg6p60001ft0gel0vvfeo/test#top")).toBe(true);
    expect(shouldShowTopLoadingBar("/@alice")).toBe(true);
    expect(shouldShowTopLoadingBar("/@alice/folders/vocab/flashcards")).toBe(true);
    expect(shouldShowTopLoadingBar("/ielts/collections")).toBe(false);
    expect(shouldShowTopLoadingBar("/courses/python-101")).toBe(false);
  });
});

describe("use-test-store", () => {
  test("updates timeline immutably and tracks answeredCount & allAnswered accurately", () => {
    const terms = makeTerms(4);
    const store = createTestStore();

    store
      .getState()
      .initialize(terms, [], 0, [TestQuestionType.MultipleChoice], false, "Word");
    expect(store.getState().answeredCount).toBe(0);
    expect(store.getState().allAnswered).toBe(true);

    store
      .getState()
      .initialize(
        terms,
        [],
        3,
        [TestQuestionType.MultipleChoice, TestQuestionType.Write],
        false,
        "Definition",
      );

    const initialTimeline = store.getState().timeline;
    expect(initialTimeline.length).toBe(3);
    expect(store.getState().answeredCount).toBe(0);
    expect(store.getState().allAnswered).toBe(false);

    const prevQ0 = initialTimeline[0]!;
    const prevQ0Data = prevQ0.data;
    const prevQ1 = initialTimeline[1]!;

    store.getState().answerQuestion(0, "ans-0", true, true);
    const afterFirst = store.getState();
    expect(afterFirst.timeline[0]).not.toBe(prevQ0);
    expect(afterFirst.timeline[0]!.data).not.toBe(prevQ0Data);
    expect(afterFirst.timeline[1]).toBe(prevQ1);
    expect(afterFirst.answeredCount).toBe(1);
    expect(afterFirst.allAnswered).toBe(false);

    // Re-answering same index should not double-count
    store.getState().answerQuestion(0, "ans-0-updated", true, true);
    expect(store.getState().answeredCount).toBe(1);

    store.getState().answerQuestion(1, "ans-1", true, true);
    store.getState().answerQuestion(2, "ans-2", true, true);
    expect(store.getState().answeredCount).toBe(3);
    expect(store.getState().allAnswered).toBe(true);

    // Clear answer immutably decrements answeredCount
    const q1BeforeClear = store.getState().timeline[1]!;
    store.getState().clearAnswer(1);
    expect(store.getState().timeline[1]).not.toBe(q1BeforeClear);
    expect(store.getState().answeredCount).toBe(2);
    expect(store.getState().allAnswered).toBe(false);

    // Submit grades Write questions without mutating previous WriteData objects
    const writeIdx = store
      .getState()
      .timeline.findIndex((q) => q.type === TestQuestionType.Write);
    if (writeIdx >= 0) {
      const preSubmitWrite = store.getState().timeline[writeIdx]!;
      const preSubmitData = preSubmitWrite.data;
      store.getState().submit([]);
      const postSubmitWrite = store.getState().timeline[writeIdx]!;
      expect(postSubmitWrite).not.toBe(preSubmitWrite);
      expect(postSubmitWrite.data).not.toBe(preSubmitData);
      expect("evaluation" in preSubmitData).toBe(false);
    }

    store.getState().reset();
    expect(store.getState().answeredCount).toBe(0);
    expect(store.getState().allAnswered).toBe(false);
  });
});

describe("use-learn-store", () => {
  test("selects unique distractors for large and small sets and enforces transition guards", () => {
    const largeTerms = makeTerms(500);
    const largeStudiable = makeStudiableTerms(largeTerms);
    const store = createLearnStore();
    store
      .getState()
      .initialize("Learn", "Definition", largeStudiable, largeTerms, 0);

    const timeline = store.getState().roundTimeline;
    expect(timeline.length).toBeGreaterThan(0);
    for (const q of timeline) {
      expect(q.choices.length).toBe(4);
      const ids = new Set(q.choices.map((c) => c.id));
      expect(ids.size).toBe(4);
      expect(ids.has(q.term.id)).toBe(true);
    }

    // Transition guards: acknowledgeIncorrect / overrideCorrect / nextRound no-op when invalid
    const initialCounter = store.getState().roundCounter;
    store.getState().acknowledgeIncorrect();
    expect(store.getState().roundCounter).toBe(initialCounter);
    store.getState().nextRound();
    expect(store.getState().roundCounter).toBe(initialCounter);

    const activeTermId = store.getState().roundTimeline[0]!.term.id;
    store.getState().answerIncorrectly(activeTermId);
    expect(store.getState().status).toBe("incorrect");
    const lenAfterIncorrect = store.getState().roundTimeline.length;

    // Double overrideCorrect should only advance once
    store.getState().overrideCorrect();
    store.getState().overrideCorrect();
    expect(store.getState().roundCounter).toBe(initialCounter + 1);
    expect(store.getState().roundTimeline.length).toBe(lenAfterIncorrect - 1);

    // Small set (<4 terms) stays safe without throwing or duplicating IDs
    const smallTerms = makeTerms(2);
    const smallStore = createLearnStore();
    smallStore
      .getState()
      .initialize(
        "Learn",
        "Definition",
        makeStudiableTerms(smallTerms),
        smallTerms,
        0,
      );
    expect(smallStore.getState().roundTimeline[0]!.choices.length).toBe(2);
  });
});

function spyOnJsonParse() {
  const origParse = JSON.parse;
  let calls = 0;
  JSON.parse = ((...args: Parameters<typeof JSON.parse>) => {
    calls += 1;
    return origParse(...args);
  }) as typeof JSON.parse;
  return {
    getCalls: () => calls,
    mockClear: () => {
      calls = 0;
    },
    mockRestore: () => {
      JSON.parse = origParse;
    },
  };
}

describe("ielts storage cache & AbortSignal", () => {
  test("caches localStorage JSON reads, invalidates on writes and external edits, and passes AbortSignal", async () => {
    const backing = installStorageMock();
    const parseSpy = spyOnJsonParse();

    try {
      const sampleExam: Exam = {
        id: "custom-exam-1",
        title: "Custom Reading 1",
        durationMinutes: 60,
        category: "Academic Reading",
        collection: "My Tests",
        parts: [
          {
            id: "p1",
            partNumber: 1,
            title: "Part 1",
            passage: "Passage",
            questionGroups: [],
          },
        ],
        createdAt: 1,
        updatedAt: 1,
      };

      saveExam(sampleExam);
      parseSpy.mockClear();

      const first = getCustomExams();
      const second = getCustomExams();
      expect(first.length).toBe(1);
      expect(second.length).toBe(1);
      // Repeated reads hit cache without JSON.parse
      expect(parseSpy.getCalls()).toBe(0);

      // Shallow-copy protection
      first.push({ ...sampleExam, id: "mutated" });
      expect(getCustomExams().length).toBe(1);

      // External localStorage mutation invalidates via raw mismatch
      backing.set(
        "ielts_exams_list_v3",
        JSON.stringify([sampleExam, { ...sampleExam, id: "custom-exam-2" }]),
      );
      expect(getCustomExams().length).toBe(2);
      expect(parseSpy.getCalls()).toBe(1);

      createCollection("Test Collection M2");
      renameCollection("Test Collection M2", "Renamed Collection M2");
      deleteCollection("Renamed Collection M2", false);
      deleteExam("custom-exam-1");
      expect(getDeletedExamIds().has("custom-exam-1")).toBe(true);
      restoreDefaultExamsAndCollections();
      expect(getDeletedExamIds().has("custom-exam-1")).toBe(false);

      replaceLocalExamsAndCollections({
        customExams: [sampleExam],
        deletedExamIds: [],
        collections: [{ id: "c1", name: "Col 1" }],
        deletedCollections: [],
      });
      expect(getAllExams().some((e) => e.id === "custom-exam-1")).toBe(true);

      // Verify loadFullExam passes AbortSignal through to fetch
      const originalFetch = globalThis.fetch;
      let capturedSignal: AbortSignal | undefined;
      globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
        capturedSignal = init?.signal ?? undefined;
        return new Response(JSON.stringify(sampleExam), { status: 200 });
      }) as typeof fetch;

      try {
        const controller = new AbortController();
        const loaded = await loadFullExam(
          { ...sampleExam, id: "builtin-fetch-test", parts: [], dataFile: "test.json" },
          { signal: controller.signal },
        );
        expect(loaded?.id).toBe("custom-exam-1");
        expect(capturedSignal).toBe(controller.signal);
      } finally {
        globalThis.fetch = originalFetch;
      }
    } finally {
      parseSpy.mockRestore();
    }
  });
});

describe("courses storage cache", () => {
  test("caches progress/custom/deleted reads and updates immediately on writes and external changes", () => {
    const backing = installStorageMock();
    const parseSpy = spyOnJsonParse();

    try {
      const course: CourseDetail = {
        id: "course-m2-1",
        title: "Course M2",
        track: "Python",
        level: "Beginner",
        description: "Desc",
        estimatedHours: 1,
        chapterCount: 1,
        lessonCount: 1,
        stats: { theory: 1, practice: 0, quiz: 0, quizQuestions: 0 },
        chapters: [
          {
            id: "ch1",
            number: 1,
            title: "Ch1",
            lessons: [
              {
                id: "l1",
                index: 1,
                globalIndex: 1,
                title: "Lesson 1",
                rawTitle: "Lesson 1",
                type: "theory",
              },
            ],
          },
        ],
      };

      saveCustomCourseLocal(course);
      parseSpy.mockClear();

      expect(loadCustomCourses()["course-m2-1"]?.title).toBe("Course M2");
      expect(loadCustomCourses()["course-m2-1"]?.title).toBe("Course M2");
      expect(loadDeletedCourseIds()).toEqual([]);
      expect(parseSpy.getCalls()).toBe(0);

      let prog = loadCoursesProgress();
      prog = toggleLessonCompleted(prog, "course-m2-1", "l1", true);
      prog = saveQuizState(prog, "course-m2-1", "l1", {
        answers: { q1: 0 },
        checked: { q1: true },
      });
      prog = savePracticeDraft(prog, "course-m2-1", "l1", "print(1)");
      expect(loadCoursesProgress().courses["course-m2-1"]?.completedLessons).toEqual(["l1"]);
      expect(loadCoursesProgress().courses["course-m2-1"]?.practiceDrafts["l1"]).toBe("print(1)");
      expect(parseSpy.getCalls()).toBe(0);

      deleteCourseLocal("course-m2-1", true);
      expect(loadDeletedCourseIds()).toEqual(["course-m2-1"]);
      expect(loadCustomCourses()["course-m2-1"]).toBeUndefined();

      backing.set("pno_courses_deleted_v1", JSON.stringify(["ext-course"]));
      expect(loadDeletedCourseIds()).toEqual(["ext-course"]);
      expect(parseSpy.getCalls()).toBe(1);

      const hydrated = hydrateCoursesFromCloud(
        [{ courseId: "course-m2-1", deleted: false, data: course }],
        [
          {
            courseId: "course-m2-1",
            state: {
              completedLessons: ["l1"],
              quizzes: {},
              practiceDrafts: {},
              updatedAt: Date.now() + 10_000,
            },
          },
        ],
      );
      expect(hydrated.custom["course-m2-1"]?.id).toBe("course-m2-1");
      expect(loadCoursesProgress().courses["course-m2-1"]?.completedLessons).toEqual(["l1"]);
    } finally {
      parseSpy.mockRestore();
    }
  });
});
