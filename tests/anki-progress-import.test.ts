import fs from "fs";
import path from "path";
import JSZip from "jszip";
import initSqlJs from "sql.js";
import { parseAnkiPackage } from "../packages/lib/src/anki/parser";
import {
  mapAnkiCardToSchedule,
  mapAnkiRevlogToRecord,
  summarizeRevlogsByCard,
} from "../packages/lib/src/anki/progress";
import { isRelearningCard } from "../packages/lib/src/anki/srs";
import { computeAnkiDeckStats } from "../packages/lib/src/anki/stats";

const DAY_SEC = 86_400;
const DAY_MS = 86_400_000;

async function loadTestSql() {
  const wasmPath = path.resolve(
    __dirname,
    "../node_modules/sql.js/dist/sql-wasm.wasm",
  );
  const wasmBinary = new Uint8Array(fs.readFileSync(wasmPath));
  return initSqlJs({ wasmBinary });
}

async function buildLegacyApkgBuffer(params: {
  crtSec: number;
  nowMs: number;
}): Promise<Buffer> {
  const SQL = await loadTestSql();
  const db = new SQL.Database();

  db.exec(`
    CREATE TABLE col (
      id integer primary key,
      crt integer not null,
      mod integer not null,
      scm integer not null,
      ver integer not null,
      dty integer not null,
      usn integer not null,
      ls integer not null,
      conf text not null,
      models text not null,
      decks text not null,
      dconf text not null,
      tags text not null
    );
    CREATE TABLE notes (
      id integer primary key,
      guid text not null,
      mid integer not null,
      mod integer not null,
      usn integer not null,
      tags text not null,
      flds text not null,
      sfld integer not null,
      csum integer not null,
      flags integer not null,
      data text not null
    );
    CREATE TABLE cards (
      id integer primary key,
      nid integer not null,
      did integer not null,
      ord integer not null,
      mod integer not null,
      usn integer not null,
      type integer not null,
      queue integer not null,
      due integer not null,
      ivl integer not null,
      factor integer not null,
      reps integer not null,
      lapses integer not null,
      left integer not null,
      odue integer not null,
      odid integer not null,
      flags integer not null,
      data text not null
    );
    CREATE TABLE revlog (
      id integer primary key,
      cid integer not null,
      usn integer not null,
      ease integer not null,
      ivl integer not null,
      lastIvl integer not null,
      factor integer not null,
      time integer not null,
      type integer not null
    );
  `);

  const models = {
    "1001": {
      name: "Basic",
      css: ".card { font-size: 20px; }",
      flds: [{ name: "Front" }, { name: "Back" }],
      tmpls: [{ ord: 0, name: "Card 1", qfmt: "{{Front}}", afmt: "{{Back}}" }],
    },
  };
  const decks = {
    "1": { name: "Default" },
    "2001": { name: "Imported Progress Deck" },
  };

  const insertCol = db.prepare(
    "INSERT INTO col VALUES (1, ?, ?, 0, 11, 0, 0, 0, '{}', ?, ?, '{}', '{}')",
  );
  insertCol.run([
    params.crtSec,
    Math.floor(params.nowMs / 1000),
    JSON.stringify(models),
    JSON.stringify(decks),
  ]);
  insertCol.free();

  const insertNote = db.prepare(
    "INSERT INTO notes VALUES (?, ?, 1001, ?, 0, '', ?, 0, 0, 0, '')",
  );
  const insertCard = db.prepare(
    "INSERT INTO cards VALUES (?, ?, 2001, 0, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, '')",
  );

  const modSec = Math.floor((params.nowMs - 3600_000) / 1000);
  const learnDueSec = Math.floor((params.nowMs + 600_000) / 1000);
  const dueDayOffsetToday = Math.floor((params.nowMs - params.crtSec * 1000) / DAY_MS);

  const cardsSpec = [
    // 1: Untouched New
    { id: 101, front: "Word 1", back: "Def 1", type: 0, queue: 0, due: 1, ivl: 0, factor: 0, reps: 0, lapses: 0, left: 0 },
    // 2: Learning step 1
    { id: 102, front: "Word 2", back: "Def 2", type: 1, queue: 1, due: learnDueSec, ivl: 0, factor: 2500, reps: 1, lapses: 0, left: 2002 },
    // 3: Learning step 2
    { id: 103, front: "Word 3", back: "Def 3", type: 1, queue: 1, due: learnDueSec, ivl: 0, factor: 2500, reps: 2, lapses: 0, left: 1001 },
    // 4: Relearning (type=3, ivl=14)
    { id: 104, front: "Word 4", back: "Def 4", type: 3, queue: 1, due: learnDueSec, ivl: 14, factor: 2100, reps: 9, lapses: 2, left: 1001 },
    // 5: DayLearn
    { id: 105, front: "Word 5", back: "Def 5", type: 1, queue: 3, due: dueDayOffsetToday + 1, ivl: 0, factor: 2500, reps: 2, lapses: 0, left: 1001 },
    // 6: Young Review (SM-2)
    { id: 106, front: "Word 6", back: "Def 6", type: 2, queue: 2, due: dueDayOffsetToday + 5, ivl: 8, factor: 2500, reps: 4, lapses: 0, left: 0 },
    // 7: Mature Review (FSRS factor=0 -> normalized to 2500)
    { id: 107, front: "Word 7", back: "Def 7", type: 2, queue: 2, due: dueDayOffsetToday + 30, ivl: 60, factor: 0, reps: 10, lapses: 1, left: 0 },
    // 8: Suspended Review (Leech)
    { id: 108, front: "Word 8", back: "Def 8", type: 2, queue: -1, due: dueDayOffsetToday - 2, ivl: 25, factor: 1450, reps: 20, lapses: 8, left: 0 },
    // 9: Buried Review (-2)
    { id: 109, front: "Word 9", back: "Def 9", type: 2, queue: -2, due: dueDayOffsetToday + 2, ivl: 12, factor: 2400, reps: 5, lapses: 0, left: 0 },
  ];

  for (const c of cardsSpec) {
    insertNote.run([c.id, `g-${c.id}`, modSec, `${c.front}\x1f${c.back}`]);
    insertCard.run([
      c.id,
      c.id,
      modSec,
      c.type,
      c.queue,
      c.due,
      c.ivl,
      c.factor,
      c.reps,
      c.lapses,
      c.left,
    ]);
  }
  insertNote.free();
  insertCard.free();

  const insertRevlog = db.prepare(
    "INSERT INTO revlog VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?)",
  );

  // Earliest revlog: 149 days ago on card 107 (Mature)
  const day149Ms = params.nowMs - 149 * DAY_MS;
  const day10Ms = params.nowMs - 10 * DAY_MS;
  const todayRevMs = params.nowMs - 60_000;
  const manualLaterMs = params.nowMs - 10_000;

  // Card 107: initial learning 149d ago, review 10d ago, manual reschedule later
  insertRevlog.run([day149Ms, 107, 3, -600, 0, 2500, 5200, 0]);
  insertRevlog.run([day10Ms, 107, 3, 60, 25, 2500, 3800, 1]);
  insertRevlog.run([manualLaterMs, 107, 0, 60, 60, 0, 0, 4]); // Manual type=4

  // Card 106: young review today
  insertRevlog.run([todayRevMs - 120_000, 106, 3, 8, 4, 2500, 4000, 1]);

  // Card 104: relearning today
  insertRevlog.run([todayRevMs, 104, 1, -600, 14, 2100, 7500, 2]);

  // Deleted card revlog (cid = 99999 does not exist in cards)
  insertRevlog.run([day10Ms + 5000, 99999, 3, 15, 7, 2500, 3000, 1]);

  insertRevlog.free();

  const sqliteBytes = db.export();
  db.close();

  const zip = new JSZip();
  zip.file("collection.anki21", sqliteBytes);
  zip.file("media", "{}");
  return zip.generateAsync({ type: "nodebuffer" });
}

describe("Anki Progress Import & Stats Integration", () => {
  const now = new Date("2026-10-15T12:00:00.000Z");
  const crtSec = Math.floor(
    new Date("2026-04-01T04:00:00.000Z").getTime() / 1000,
  );

  test("extracts col.crt, cards.left/mod, and revlog and maps all card states accurately", async () => {
    const apkgBuf = await buildLegacyApkgBuffer({
      crtSec,
      nowMs: now.getTime(),
    });

    const parsed = await parseAnkiPackage(apkgBuf, { includeRevlog: true });
    expect(parsed.collectionCreatedAt).toBe(crtSec);
    expect(parsed.decks).toHaveLength(1);
    const deck = parsed.decks[0]!;
    expect(deck.cards).toHaveLength(9);
    expect(parsed.revlogs).toHaveLength(6);

    const summaryMap = summarizeRevlogsByCard(parsed.revlogs);
    // Card 107 has a Manual (type=4) entry later than its real Review (type=1);
    // lastReviewMs must ignore the Manual entry when real reviews exist.
    expect(summaryMap.get("107")?.firstReviewMs).toBe(
      now.getTime() - 149 * DAY_MS,
    );
    expect(summaryMap.get("107")?.lastReviewMs).toBe(
      now.getTime() - 10 * DAY_MS,
    );

    const byId = new Map(deck.cards.map((c) => [c.id, c]));

    // 1. Untouched New -> null
    expect(
      mapAnkiCardToSchedule({
        srs: byId.get("101")?.srs,
        collectionCreatedAt: parsed.collectionCreatedAt,
        now,
      }),
    ).toBeNull();

    // 2. Learning step 1
    const s102 = mapAnkiCardToSchedule({
      srs: byId.get("102")?.srs,
      collectionCreatedAt: parsed.collectionCreatedAt,
      now,
    })!;
    expect(s102.queue).toBe("Learning");
    expect(s102.step).toBe(0);
    expect(s102.interval).toBe(0);
    expect(isRelearningCard(s102)).toBe(false);
    // Without revlog, createdAt is backfilled < now - 24h so today's new quota isn't exhausted
    expect(s102.createdAt.getTime()).toBeLessThan(now.getTime() - DAY_MS + 1);

    // 3. Learning step 2 (left % 1000 === 1)
    const s103 = mapAnkiCardToSchedule({
      srs: byId.get("103")?.srs,
      collectionCreatedAt: parsed.collectionCreatedAt,
      now,
    })!;
    expect(s103.queue).toBe("Learning");
    expect(s103.step).toBe(1);

    // 4. Relearning (interval preserved >= 1 so isRelearningCard returns true)
    const s104 = mapAnkiCardToSchedule({
      srs: byId.get("104")?.srs,
      collectionCreatedAt: parsed.collectionCreatedAt,
      revlogSummary: summaryMap.get("104"),
      now,
    })!;
    expect(s104.queue).toBe("Learning");
    expect(s104.interval).toBe(14);
    expect(isRelearningCard(s104)).toBe(true);
    expect(s104.lastReviewedAt?.getTime()).toBe(now.getTime() - 60_000);

    // 5. DayLearn
    const s105 = mapAnkiCardToSchedule({
      srs: byId.get("105")?.srs,
      collectionCreatedAt: parsed.collectionCreatedAt,
      now,
    })!;
    expect(s105.queue).toBe("DayLearn");
    expect(s105.due.getTime()).toBeGreaterThan(now.getTime());

    // 6. Young Review
    const s106 = mapAnkiCardToSchedule({
      srs: byId.get("106")?.srs,
      collectionCreatedAt: parsed.collectionCreatedAt,
      revlogSummary: summaryMap.get("106"),
      now,
    })!;
    expect(s106.queue).toBe("Review");
    expect(s106.interval).toBe(8);
    expect(s106.easeFactor).toBe(2500);

    // 7. Mature Review with FSRS factor=0
    const s107 = mapAnkiCardToSchedule({
      srs: byId.get("107")?.srs,
      collectionCreatedAt: parsed.collectionCreatedAt,
      revlogSummary: summaryMap.get("107"),
      now,
    })!;
    expect(s107.queue).toBe("Review");
    expect(s107.interval).toBe(60);
    expect(s107.easeFactor).toBe(2500);
    expect(s107.createdAt.getTime()).toBe(now.getTime() - 149 * DAY_MS);

    // 8. Suspended Review
    const s108 = mapAnkiCardToSchedule({
      srs: byId.get("108")?.srs,
      collectionCreatedAt: parsed.collectionCreatedAt,
      now,
    })!;
    expect(s108.queue).toBe("Suspended");
    expect(s108.lapses).toBe(8);
    expect(s108.due.getTime()).toBeLessThan(now.getTime());

    // 9. Buried Review (-2) -> SchedBuried (v3 preserves buried queue)
    const s109 = mapAnkiCardToSchedule({
      srs: byId.get("109")?.srs,
      collectionCreatedAt: parsed.collectionCreatedAt,
      now,
    })!;
    expect(s109.queue).toBe("SchedBuried");
    expect(s109.interval).toBe(12);

    // Feed mapped schedules and revlogs into computeAnkiDeckStats(all time)
    const statsCards = deck.cards.map((c) => {
      const mapped = mapAnkiCardToSchedule({
        srs: c.srs,
        collectionCreatedAt: parsed.collectionCreatedAt,
        revlogSummary: summaryMap.get(c.id),
        now,
      });
      return {
        termId: c.id,
        queue: mapped?.queue ?? ("New" as const),
        step: mapped?.step ?? 0,
        interval: mapped?.interval ?? 0,
        easeFactor: mapped?.easeFactor ?? 2500,
        reps: mapped?.reps ?? 0,
        lapses: mapped?.lapses ?? 0,
        due: mapped?.due ?? now,
        lastReviewedAt: mapped?.lastReviewedAt ?? null,
      };
    });

    const statsRevlogs = parsed.revlogs
      .filter((r) => byId.has(r.cardId))
      .map((r) => {
        const mapped = mapAnkiRevlogToRecord(r)!;
        return {
          termId: r.cardId,
          ...mapped,
        };
      });

    // Deleted card 99999 revlog must be filtered out
    expect(statsRevlogs).toHaveLength(5);

    const stats = computeAnkiDeckStats({
      cards: statsCards,
      revlogs: statsRevlogs,
      rangeDays: 0, // All time
      rolloverHour: 4,
      timezoneOffsetMinutes: 0,
      now,
    });

    expect(stats.cardCounts).toEqual({
      newCards: 1,
      learn: 3, // 102, 103, 105
      relearn: 1, // 104
      young: 1, // 106 (8d); 109 is SchedBuried
      mature: 1, // 107 (60d)
      suspended: 1, // 108
      total: 9,
    });
    expect(stats.today.answerCount).toBe(2);
    expect(stats.today.reviewCount).toBe(1);
    expect(stats.today.relearnCount).toBe(1);
    // All-time Reviews span must dynamically expand past 90d to cover 149d history
    expect(stats.reviews.days.length).toBeGreaterThanOrEqual(149);
    expect(stats.reviews.totalReviews).toBe(4); // excludes Manual
    expect(stats.trueRetention.allTime.maturePct).toBe(100);
    // Card 106 (lastIvl=4, Good) passed + Card 104 (lastIvl=14, Again) failed => 1/2 = 50%
    expect(stats.trueRetention.allTime.youngPct).toBe(50);
  });

  test("includeRevlog: false skips reading revlog rows", async () => {
    const apkgBuf = await buildLegacyApkgBuffer({
      crtSec,
      nowMs: now.getTime(),
    });
    const parsed = await parseAnkiPackage(apkgBuf, { includeRevlog: false });
    expect(parsed.decks[0]?.cards).toHaveLength(9);
    expect(parsed.revlogs).toHaveLength(0);
  });
});
