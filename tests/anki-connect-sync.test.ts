import * as syncMod from "../packages/lib/src/anki/anki-connect-sync";
import {
  computeDueDaysFromNow,
  extractMediaFilenamesFromHtml,
  extractPrimaryFieldKey,
  mapAnkiConnectCardToSchedule,
  mapAnkiConnectDeckConfigToOptions,
  normalizeFrontMatchKey,
  shouldPullAnkiSchedule,
  shouldPushPnoSchedule,
  stripAnkiPlayPlaceholders,
} from "../packages/lib/src/anki/anki-connect-sync";
import { gatherNewCards } from "../packages/lib/src/anki/queue";

const DAY_MS = 86_400_000;

describe("AnkiConnect sync helpers", () => {
  test("mapAnkiConnectCardToSchedule maps New, Learning, Review, DayLearn, Suspended, and Buried queues", () => {
    const dayStartMs = Date.UTC(2026, 5, 1, 0, 0, 0);
    const nowMs = dayStartMs + 12 * 3600_000;

    const newCard = mapAnkiConnectCardToSchedule(
      {
        queue: 0,
        type: 0,
        interval: 0,
        factor: 0,
        reps: 0,
        lapses: 0,
        due: 12,
        mod: 0,
      },
      { nowMs, dayStartMs },
    );
    expect(newCard.queue).toBe("New");
    expect(newCard.easeFactor).toBe(2500);
    expect(newCard.lastReviewedAt).toBeNull();
    expect(newCard.due.getTime()).toBe(nowMs);
    expect(newCard.createdAt.getTime()).toBe(dayStartMs - DAY_MS);

    const learningDueSec = Math.floor((nowMs + 600_000) / 1000);
    const learningCard = mapAnkiConnectCardToSchedule(
      {
        queue: 1,
        type: 1,
        interval: 0,
        factor: 2500,
        reps: 1,
        lapses: 0,
        due: learningDueSec,
        mod: Math.floor(nowMs / 1000),
      },
      { nowMs, dayStartMs, introducedToday: true },
    );
    expect(learningCard.queue).toBe("Learning");
    expect(learningCard.due.getTime()).toBe(learningDueSec * 1000);
    expect(learningCard.createdAt.getTime()).toBe(nowMs);
    expect(learningCard.lastReviewedAt?.getTime()).toBe(nowMs);

    const modSec = Math.floor(Date.UTC(2026, 4, 20, 8, 0, 0) / 1000);
    const reviewCardFallback = mapAnkiConnectCardToSchedule(
      {
        queue: 2,
        type: 2,
        interval: 14,
        factor: 2650,
        reps: 7,
        lapses: 1,
        due: 500,
        mod: modSec,
      },
      { nowMs, dayStartMs },
    );
    expect(reviewCardFallback.queue).toBe("Review");
    expect(reviewCardFallback.interval).toBe(14);
    expect(reviewCardFallback.easeFactor).toBe(2650);
    expect(reviewCardFallback.due.getTime()).toBe(modSec * 1000 + 14 * DAY_MS);

    const suspendedCard = mapAnkiConnectCardToSchedule(
      {
        queue: -1,
        type: 2,
        interval: 5,
        factor: 8000,
        reps: 3,
        lapses: 2,
        due: 100,
        mod: modSec,
      },
      { nowMs, dayStartMs },
    );
    expect(suspendedCard.queue).toBe("Suspended");
    expect(suspendedCard.easeFactor).toBe(5000);

    const buriedReview = mapAnkiConnectCardToSchedule(
      {
        queue: -2,
        type: 2,
        interval: 10,
        factor: 2500,
        reps: 4,
        lapses: 0,
        due: 100,
        mod: modSec,
      },
      { nowMs, dayStartMs, ankiToday: 105 },
    );
    expect(buriedReview.queue).toBe("SchedBuried");
    expect(buriedReview.due.getTime()).toBe(dayStartMs - 5 * DAY_MS);

    const autoBuriedLearning = mapAnkiConnectCardToSchedule(
      {
        queue: -3,
        type: 1,
        interval: 0,
        factor: 2500,
        reps: 1,
        lapses: 0,
        due: learningDueSec,
        mod: modSec,
      },
      { nowMs, dayStartMs, ankiToday: 105 },
    );
    expect(autoBuriedLearning.queue).toBe("UserBuried");
    expect(autoBuriedLearning.due.getTime()).toBe(learningDueSec * 1000);
  });

  test("mapAnkiConnectCardToSchedule computes exact ankiToday due dates and today review guards", () => {
    const dayStartMs = Date.UTC(2026, 5, 1, 0, 0, 0);
    const nowMs = dayStartMs + 10 * 3600_000;
    const ankiToday = 500;
    const editedTodayModSec = Math.floor((dayStartMs + 3600_000) / 1000);

    // Overdue review card preserves negative daysFromToday (not clamped to dayStartMs)
    const overdue = mapAnkiConnectCardToSchedule(
      {
        queue: 2,
        type: 2,
        interval: 10,
        factor: 2500,
        reps: 5,
        lapses: 0,
        due: 495,
        mod: editedTodayModSec,
      },
      { nowMs, dayStartMs, ankiToday, ratedToday: false },
    );
    expect(overdue.due.getTime()).toBe(dayStartMs - 5 * DAY_MS);
    expect(overdue.createdAt.getTime()).toBe(dayStartMs - DAY_MS);
    expect(overdue.lastReviewedAt!.getTime()).toBeLessThan(dayStartMs);

    // Due in +7 days
    const futureReview = mapAnkiConnectCardToSchedule(
      {
        queue: 2,
        type: 2,
        interval: 21,
        factor: 2500,
        reps: 8,
        lapses: 0,
        due: 507,
        mod: editedTodayModSec,
      },
      { nowMs, dayStartMs, ankiToday, ratedToday: true },
    );
    expect(futureReview.due.getTime()).toBe(dayStartMs + 7 * DAY_MS);
    expect(futureReview.lastReviewedAt!.getTime()).toBe(nowMs);

    // DayLearn due today
    const dayLearnToday = mapAnkiConnectCardToSchedule(
      {
        queue: 3,
        type: 1,
        interval: 1,
        factor: 2500,
        reps: 2,
        lapses: 0,
        due: 500,
        mod: editedTodayModSec,
      },
      { nowMs, dayStartMs, ankiToday, ratedToday: false },
    );
    expect(dayLearnToday.queue).toBe("DayLearn");
    expect(dayLearnToday.due.getTime()).toBe(dayStartMs);
  });

  test("mapAnkiConnectDeckConfigToOptions maps limits, steps, and intervals cleanly", () => {
    const mapped = mapAnkiConnectDeckConfigToOptions({
      new: {
        perDay: 35,
        delays: [1, 10, 60],
        ints: [2, 5],
        initialFactor: 2600,
      },
      rev: {
        perDay: 300,
        maxIvl: 18250,
        ivlFct: 1.1,
        ease4: 1.4,
        hardFactor: 1.25,
      },
      lapse: {
        delays: [15],
        mult: 0.25,
        minInt: 2,
        leechFails: 6,
        leechAction: 1,
      },
    });

    expect(mapped).toEqual({
      newCardsPerDay: 35,
      learningStepsMinutes: [1, 10, 60],
      graduatingIntervalDays: 2,
      easyIntervalDays: 5,
      startingEaseFactor: 2600,
      maxReviewsPerDay: 300,
      maxIntervalDays: 18250,
      intervalModifier: 1.1,
      easyIntervalBonus: 1.4,
      hardIntervalMultiplier: 1.25,
      relearningStepsMinutes: [15],
      lapseNewIntervalMultiplier: 0.25,
      minimumLapseIntervalDays: 2,
      leechThreshold: 6,
      leechAction: "tag_only",
    });
  });

  test("computeDueDaysFromNow clamps past due dates to 0 and rounds future days", () => {
    const nowMs = Date.UTC(2026, 5, 1, 0, 0, 0);
    expect(computeDueDaysFromNow(new Date(nowMs - 2 * DAY_MS), nowMs)).toBe(0);
    expect(
      computeDueDaysFromNow(new Date(nowMs + 5 * DAY_MS + 3600_000), nowMs),
    ).toBe(5);
    expect(
      computeDueDaysFromNow(new Date(nowMs + 3 * DAY_MS).toISOString(), nowMs),
    ).toBe(3);
  });

  test("extractMediaFilenamesFromHtml finds sound and img filenames and excludes external URLs", () => {
    const html = `
      <div>word [sound:audio_1.mp3] [sound:audio_1.mp3]</div>
      <img src="pic.png" />
      <img src='another.webp'>
      <img src="https://cdn.example.com/remote.jpg" />
      <img src="data:image/png;base64,AAA" />
      <img src="/api/anki/media/already.jpg" />
      [sound:https://cdn.example.com/audio.mp3]
    `;
    expect(extractMediaFilenamesFromHtml(html)).toEqual([
      "audio_1.mp3",
      "pic.png",
      "another.webp",
    ]);
  });

  test("normalizeFrontMatchKey strips HTML, sound tags, anki:play tokens, styles, and decodes entities", () => {
    const html =
      "<style>.card{color:red;}</style><div><b>Suede</b>&nbsp;&amp;&nbsp;&#39;Soft&#39; [sound:suede.mp3] [anki:play:q:0]</div>";
    expect(normalizeFrontMatchKey(html)).toBe("suede & 'soft'");
    expect(
      stripAnkiPlayPlaceholders("<div>agree [anki:play:q:0]</div>[anki:play:a:1]"),
    ).toBe("<div>agree </div>");
  });

  test("extractPrimaryFieldKey prioritizes Word/Front/Expression and ignores empty or media-only fields", () => {
    expect(
      extractPrimaryFieldKey({
        Sound: "[sound:01_0001.mp3]",
        Image: '<img src="01_0001.jpg" />',
        Example: "The students agree.",
        Word: "<b>Agree</b>",
      }),
    ).toBe("agree");

    expect(
      extractPrimaryFieldKey({
        Audio: "[anki:play:q:0]",
        Prompt: "hello &amp; world",
      }),
    ).toBe("hello & world");
  });

  test("shouldPullAnkiSchedule and shouldPushPnoSchedule resolve progress conflicts cleanly", () => {
    const t1Sec = Math.floor(Date.UTC(2026, 5, 1, 10, 0, 0) / 1000);
    const t2Sec = t1Sec + 3600;

    // Null existing -> pull
    expect(shouldPullAnkiSchedule(null, { reps: 0, mod: 0 })).toBe(true);
    // Anki has more reps -> pull, do not push
    expect(
      shouldPullAnkiSchedule(
        { reps: 2, lastReviewedAt: new Date(t1Sec * 1000) },
        { reps: 4, mod: t1Sec },
      ),
    ).toBe(true);
    expect(
      shouldPushPnoSchedule(
        { reps: 2, lastReviewedAt: new Date(t1Sec * 1000), queue: "Review" },
        { reps: 4, mod: t1Sec, queue: 2 },
      ),
    ).toBe(false);

    // Newer mod on Anki must NOT overwrite PNO progress when Anki has fewer reps (prevents ping-pong data loss)
    expect(
      shouldPullAnkiSchedule(
        { reps: 5, lastReviewedAt: new Date(t1Sec * 1000) },
        { reps: 3, mod: t2Sec },
      ),
    ).toBe(false);
    // Older mod and fewer reps on Anki does not pull unless forced
    expect(
      shouldPullAnkiSchedule(
        { reps: 5, lastReviewedAt: new Date(t2Sec * 1000) },
        { reps: 3, mod: t1Sec },
      ),
    ).toBe(false);
    expect(
      shouldPullAnkiSchedule(
        { reps: 5, lastReviewedAt: new Date(t2Sec * 1000) },
        { reps: 3, mod: t1Sec },
        true,
      ),
    ).toBe(true);

    // Equal reps -> newer timestamp wins
    expect(
      shouldPushPnoSchedule(
        { reps: 3, lastReviewedAt: new Date(t2Sec * 1000), queue: "Review" },
        { reps: 3, mod: t1Sec, queue: 2 },
      ),
    ).toBe(true);
    expect(
      shouldPullAnkiSchedule(
        { reps: 3, lastReviewedAt: new Date(t1Sec * 1000) },
        { reps: 3, mod: t2Sec },
      ),
    ).toBe(true);

    // Suspended state mismatch triggers push
    expect(
      shouldPushPnoSchedule(
        { reps: 1, lastReviewedAt: new Date(t1Sec * 1000), queue: "Suspended" },
        { reps: 1, mod: t1Sec, queue: 2 },
      ),
    ).toBe(true);
  });

  test("maps New card due position to newPosition so gatherNewCards preserves Anki New # order", () => {
    const dayStartMs = Date.UTC(2026, 5, 1, 4, 0, 0);
    const nowMs = dayStartMs + 6 * 3600_000;
    const rawNewCards = [
      { id: "c1", due: 500 },
      { id: "c2", due: 10 },
      { id: "c3", due: 250 },
    ];

    const candidates = rawNewCards.map((c) => {
      const mapped = mapAnkiConnectCardToSchedule(
        {
          queue: 0,
          type: 0,
          interval: 0,
          factor: 0,
          reps: 0,
          lapses: 0,
          due: c.due,
          mod: 0,
        },
        { nowMs, dayStartMs },
      ) as unknown as { newPosition?: number | null };
      return {
        termId: c.id,
        noteId: c.id,
        deckId: "d1",
        deckTreeIdx: 0,
        rank: mapped.newPosition ?? -1,
        templateIndex: 0,
      };
    });

    expect(candidates.map((c) => c.rank)).toEqual([500, 10, 250]);
    const gathered = gatherNewCards(candidates, "deck", 0);
    expect(gathered.map((c) => c.termId)).toEqual(["c2", "c3", "c1"]);

    const reviewMapped = mapAnkiConnectCardToSchedule(
      {
        queue: 2,
        type: 2,
        interval: 10,
        factor: 2500,
        reps: 5,
        lapses: 0,
        due: 505,
        mod: 0,
      },
      { nowMs, dayStartMs, ankiToday: 500 },
    ) as unknown as { newPosition?: number | null };
    expect(reviewMapped.newPosition).toBeNull();
  });

  test("computeDueDaysFromNow anchors to dayStartMs so post-4PM syncs do not shift tomorrow due dates to 0", () => {
    const dayStartMs = Date.UTC(2026, 5, 1, 4, 0, 0);
    const nowLateMs = dayStartMs + 16 * 3600_000; // 20:00 (only 8h before next rollover)
    const tomorrowDue = new Date(dayStartMs + DAY_MS);
    const computeWithOpts = computeDueDaysFromNow as unknown as (
      d: Date | string,
      nowMs?: number,
      opts?: { dayStartMs?: number },
    ) => number;
    expect(computeWithOpts(tomorrowDue, nowLateMs, { dayStartMs })).toBe(1);
  });

  test("buildAnkiConnectDueSpec avoids destroying Review intervals and avoids setDueDate('0') on Learning/DayLearn", () => {
    const buildDueSpec = (
      syncMod as unknown as {
        buildAnkiConnectDueSpec?: (
          queue: string,
          days: number,
          interval: number,
        ) => string | null;
      }
    ).buildAnkiConnectDueSpec;
    expect(typeof buildDueSpec).toBe("function");
    // Overdue Review card (days=0, interval=30): MUST NOT emit "0!" (would wipe ivl to 0)
    expect(buildDueSpec!("Review", 0, 30)).toBe("0");
    // Mid-interval Review card (days=20, interval=30): MUST NOT emit "20!"
    expect(buildDueSpec!("Review", 20, 30)).toBe("20");
    // Freshly reviewed matching interval (days=14, interval=14): safe to emit "14!"
    expect(buildDueSpec!("Review", 14, 14)).toBe("14!");
    // Learning / DayLearn cards: MUST NOT call setDueDate("0")
    expect(buildDueSpec!("Learning", 0, 0)).toBeNull();
    expect(buildDueSpec!("DayLearn", 0, 1)).toBeNull();
  });

  test("hasExternalMediaReference ignores plain hyperlinks and only flags actual media URLs", () => {
    const hasExt = (
      syncMod as unknown as {
        hasExternalMediaReference?: (
          word: string,
          definition: string,
          assetUrl: string | null,
        ) => boolean;
      }
    ).hasExternalMediaReference;
    expect(typeof hasExt).toBe("function");
    expect(
      hasExt!(
        'See <a href="https://example.com/docs">reference</a>',
        "Plain text https://example.com",
        null,
      ),
    ).toBe(false);
    expect(
      hasExt!(
        '<img src="https://cdn.example.com/pic.png" />',
        "Meaning",
        null,
      ),
    ).toBe(true);
    expect(
      hasExt!(
        "Word",
        '<span data-anki-sound="https://cdn.example.com/a.mp3"></span>',
        null,
      ),
    ).toBe(true);
    expect(hasExt!("Word", "Meaning", "https://cdn.example.com/img.jpg")).toBe(
      true,
    );
  });

  test("shouldPullAnkiSchedule does not clobber PNO Suspended/UserBuried card when Anki reps did not advance", () => {
    const t1Sec = Math.floor(Date.UTC(2026, 5, 1, 10, 0, 0) / 1000);
    const t2Sec = t1Sec + 3600;
    expect(
      shouldPullAnkiSchedule(
        {
          reps: 2,
          lastReviewedAt: null,
          queue: "Suspended",
        } as unknown as Parameters<typeof shouldPullAnkiSchedule>[0],
        { reps: 2, mod: t2Sec, queue: 2 } as unknown as Parameters<
          typeof shouldPullAnkiSchedule
        >[1],
      ),
    ).toBe(false);
    expect(
      shouldPullAnkiSchedule(
        {
          reps: 2,
          lastReviewedAt: null,
          queue: "UserBuried",
        } as unknown as Parameters<typeof shouldPullAnkiSchedule>[0],
        { reps: 2, mod: t2Sec, queue: 2 } as unknown as Parameters<
          typeof shouldPullAnkiSchedule
        >[1],
      ),
    ).toBe(false);
  });

  test("mapAnkiConnectCardToSchedule maps Anki left field to Learning/Relearning step index", () => {
    const baseCard = {
      interval: 0,
      factor: 2500,
      reps: 1,
      lapses: 0,
      due: Math.floor(Date.UTC(2026, 5, 1, 10, 10, 0) / 1000),
      mod: Math.floor(Date.UTC(2026, 5, 1, 10, 0, 0) / 1000),
    };
    const nowMs = Date.UTC(2026, 5, 1, 10, 0, 0);

    // 2 learning steps [1, 10]: left=2002 -> step 0, left=1001 -> step 1
    expect(
      mapAnkiConnectCardToSchedule(
        { ...baseCard, queue: 1, type: 1, left: 2002 },
        { nowMs, learningStepsCount: 2 },
      ).step,
    ).toBe(0);
    expect(
      mapAnkiConnectCardToSchedule(
        { ...baseCard, queue: 1, type: 1, left: 1001 },
        { nowMs, learningStepsCount: 2 },
      ).step,
    ).toBe(1);

    // 3 learning steps [1, 10, 1440]: remaining=2 -> step 1
    expect(
      mapAnkiConnectCardToSchedule(
        { ...baseCard, queue: 1, type: 1, left: 2002 },
        { nowMs, learningStepsCount: 3 },
      ).step,
    ).toBe(1);

    // Relearning 2 steps [10, 60]: remaining=1 -> step 1
    expect(
      mapAnkiConnectCardToSchedule(
        { ...baseCard, queue: 1, type: 3, interval: 14, left: 1001 },
        { nowMs, relearningStepsCount: 2 },
      ).step,
    ).toBe(1);

    // Fallback when step counts are omitted (default [1, 10] learning, [10] relearning)
    expect(
      mapAnkiConnectCardToSchedule(
        { ...baseCard, queue: 1, type: 1, left: 1001 },
        { nowMs },
      ).step,
    ).toBe(1);
    expect(
      mapAnkiConnectCardToSchedule(
        { ...baseCard, queue: 1, type: 3, interval: 14, left: 1001 },
        { nowMs },
      ).step,
    ).toBe(0);
  });
});
