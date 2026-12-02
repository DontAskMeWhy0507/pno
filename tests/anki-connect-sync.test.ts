import {
  computeDueDaysFromNow,
  extractMediaFilenamesFromHtml,
  mapAnkiConnectCardToSchedule,
  normalizeFrontMatchKey,
  shouldPullAnkiSchedule,
  shouldPushPnoSchedule,
} from "../packages/lib/src/anki/anki-connect-sync";

const DAY_MS = 86_400_000;

describe("AnkiConnect sync helpers", () => {
  test("mapAnkiConnectCardToSchedule maps New, Learning, Review, DayLearn, and Suspended queues", () => {
    const nowMs = Date.UTC(2026, 5, 1, 12, 0, 0);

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
      nowMs,
    );
    expect(newCard.queue).toBe("New");
    expect(newCard.easeFactor).toBe(2500);
    expect(newCard.lastReviewedAt).toBeNull();
    expect(newCard.due.getTime()).toBe(nowMs);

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
      nowMs,
    );
    expect(learningCard.queue).toBe("Learning");
    expect(learningCard.due.getTime()).toBe(learningDueSec * 1000);
    expect(learningCard.lastReviewedAt?.getTime()).toBe(nowMs);

    const modSec = Math.floor(Date.UTC(2026, 4, 20, 8, 0, 0) / 1000);
    const reviewCard = mapAnkiConnectCardToSchedule(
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
      nowMs,
    );
    expect(reviewCard.queue).toBe("Review");
    expect(reviewCard.interval).toBe(14);
    expect(reviewCard.easeFactor).toBe(2650);
    expect(reviewCard.due.getTime()).toBe(modSec * 1000 + 14 * DAY_MS);

    const dayLearnCard = mapAnkiConnectCardToSchedule(
      {
        queue: 3,
        type: 1,
        interval: 1,
        factor: 2300,
        reps: 2,
        lapses: 0,
        due: 3,
        mod: modSec,
      },
      nowMs,
    );
    expect(dayLearnCard.queue).toBe("DayLearn");
    expect(dayLearnCard.due.getTime()).toBe(nowMs);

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
      nowMs,
    );
    expect(suspendedCard.queue).toBe("Suspended");
    expect(suspendedCard.easeFactor).toBe(5000);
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

  test("normalizeFrontMatchKey strips HTML, sound tags, styles, and decodes entities", () => {
    const html =
      "<style>.card{color:red;}</style><div><b>Suede</b>&nbsp;&amp;&nbsp;&#39;Soft&#39; [sound:suede.mp3]</div>";
    expect(normalizeFrontMatchKey(html)).toBe("suede & 'soft'");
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

    // PNO has more reps -> push, do not pull unless forced
    expect(
      shouldPullAnkiSchedule(
        { reps: 5, lastReviewedAt: new Date(t1Sec * 1000) },
        { reps: 3, mod: t2Sec },
      ),
    ).toBe(false);
    expect(
      shouldPullAnkiSchedule(
        { reps: 5, lastReviewedAt: new Date(t1Sec * 1000) },
        { reps: 3, mod: t2Sec },
        true,
      ),
    ).toBe(true);
    expect(
      shouldPushPnoSchedule(
        { reps: 5, lastReviewedAt: new Date(t1Sec * 1000), queue: "Review" },
        { reps: 3, mod: t2Sec, queue: 2 },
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
});
