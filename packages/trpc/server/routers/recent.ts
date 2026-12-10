import type { SetFolderEntity } from "@pno/interfaces";
import { parseAnkiDeckTemplate } from "@pno/lib/src/anki/presets";
import {
  getAnkiDayKey,
  getAnkiDayStart,
  resolveDeckOptions,
} from "@pno/lib/src/anki/srs";

import { createTRPCRouter, protectedProcedure } from "../trpc";
import {
  fetchUserAnkiSchedulesCoalesced,
  fetchUserRecentReviewLogsCoalesced,
} from "./anki/schedule-coalescer";
import { getBelongingClasses } from "./classes/utils/get-belonging";
import { getRecentFolders } from "./folders/utils/recent";
import { getRecentDrafts, getRecentStudySets } from "./study-sets/utils/recent";

const isAnkiStudySet = (set: { tags: unknown; description: string }) =>
  (Array.isArray(set.tags) && set.tags.includes("anki")) ||
  (typeof set.tags === "string" && set.tags.includes("anki")) ||
  set.description.toLowerCase().includes("anki");

export const recentRouter = createTRPCRouter({
  get: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.session!.user.id;
    const now = new Date();
    const revlogWindowStart = new Date(now.getTime() - 48 * 60 * 60 * 1000);

    const [sets, folders, drafts, allSchedules, recentRevlogs] =
      await Promise.all([
        getRecentStudySets(ctx.prisma, userId),
        getRecentFolders(ctx.prisma, userId),
        getRecentDrafts(ctx.prisma, userId),
        fetchUserAnkiSchedulesCoalesced(ctx.prisma, userId),
        fetchUserRecentReviewLogsCoalesced(
          ctx.prisma,
          userId,
          revlogWindowStart,
        ),
      ]);

    const ankiSets = sets.filter(isAnkiStudySet);
    const ankiSetIdSet = new Set(ankiSets.map((s) => s.id));

    const ankiMetaBySet = new Map<
      string,
      {
        dayStart: Date;
        learnAheadCutoff: Date;
        effectiveNewLimit: number;
        effectiveReviewLimit: number;
      }
    >();

    for (const set of ankiSets) {
      const parsedTemplate = parseAnkiDeckTemplate(set.ankiTemplate);
      const options = resolveDeckOptions(parsedTemplate?.options);
      const dayKey = getAnkiDayKey(now, options.rolloverHour, 0);
      const dayStart = getAnkiDayStart(now, options.rolloverHour, 0);
      const learnAheadCutoff = new Date(
        now.getTime() + options.learnAheadMinutes * 60 * 1000,
      );
      const effectiveNewLimit =
        options.todayOverride?.dayKey === dayKey &&
        typeof options.todayOverride.newCardsPerDay === "number"
          ? options.todayOverride.newCardsPerDay
          : options.newCardsPerDay;
      const effectiveReviewLimit =
        options.todayOverride?.dayKey === dayKey &&
        typeof options.todayOverride.maxReviewsPerDay === "number"
          ? options.todayOverride.maxReviewsPerDay
          : options.maxReviewsPerDay;
      ankiMetaBySet.set(set.id, {
        dayStart,
        learnAheadCutoff,
        effectiveNewLimit,
        effectiveReviewLimit,
      });
    }

    const ankiScheduleBySet = new Map<
      string,
      Array<{
        termId: string;
        queue: string;
        due: Date;
        createdAt: Date;
        lastReviewedAt: Date | null;
      }>
    >();
    const ankiRevlogsBySet = new Map<
      string,
      Array<{ termId: string; reviewedAt: Date }>
    >();

    if (ankiSetIdSet.size > 0) {
      for (const s of allSchedules) {
        if (!ankiSetIdSet.has(s.studySetId)) continue;
        const list = ankiScheduleBySet.get(s.studySetId) ?? [];
        list.push(s);
        ankiScheduleBySet.set(s.studySetId, list);
      }
      for (const r of recentRevlogs) {
        if (!ankiSetIdSet.has(r.studySetId)) continue;
        const list = ankiRevlogsBySet.get(r.studySetId) ?? [];
        list.push(r);
        ankiRevlogsBySet.set(r.studySetId, list);
      }
    }

    const classes: Awaited<ReturnType<typeof getBelongingClasses>> = [];
    const entities = new Array<SetFolderEntity>();

    for (const set of sets) {
      const total = set._count.terms;
      let ankiStats: SetFolderEntity["ankiStats"] | undefined;
      if (isAnkiStudySet(set)) {
        const meta = ankiMetaBySet.get(set.id)!;
        const schedules = ankiScheduleBySet.get(set.id) ?? [];
        const revlogs = ankiRevlogsBySet.get(set.id) ?? [];

        let explicitNewCount = 0;
        let learnCount = 0;
        let reviewDueAllCount = 0;
        let learnedCount = 0;
        let newStudiedToday = 0;
        let reviewsByScheduleToday = 0;

        for (const row of schedules) {
          if (row.createdAt >= meta.dayStart) {
            newStudiedToday += 1;
          } else if (row.lastReviewedAt && row.lastReviewedAt >= meta.dayStart) {
            reviewsByScheduleToday += 1;
          }

          if (row.queue === "Suspended") {
            continue;
          }
          if (row.queue === "New") {
            explicitNewCount += 1;
          } else {
            learnedCount += 1;
            if (row.queue === "Learning") {
              if (row.due <= meta.learnAheadCutoff) {
                learnCount += 1;
              }
            } else if (row.queue === "DayLearn") {
              if (row.due <= now) {
                learnCount += 1;
              }
            } else if (row.queue === "Review" && row.due <= now) {
              reviewDueAllCount += 1;
            }
          }
        }

        const reviewedTodayTermIds = new Set<string>();
        for (const r of revlogs) {
          if (r.reviewedAt >= meta.dayStart) {
            reviewedTodayTermIds.add(r.termId);
          }
        }
        const reviewsStudiedToday = Math.max(
          reviewsByScheduleToday,
          reviewedTodayTermIds.size,
        );

        const unseenNewCount =
          Math.max(0, total - schedules.length) + explicitNewCount;
        const remainingNewQuota = Math.max(
          0,
          meta.effectiveNewLimit - newStudiedToday,
        );
        const remainingReviewQuota = Math.max(
          0,
          meta.effectiveReviewLimit - reviewsStudiedToday,
        );

        const newCount = Math.min(unseenNewCount, remainingNewQuota);
        const dueCount =
          learnCount + Math.min(reviewDueAllCount, remainingReviewQuota);

        ankiStats = {
          total,
          newCount,
          dueCount,
          learnedCount,
        };
      }

      entities.push({
        ...set,
        entityType: "set",
        slug: null,
        numItems: total,
        ankiStats,
      });
    }
    for (const draft of drafts) {
      entities.push({
        ...draft,
        draft: true,
        entityType: "set",
        viewedAt: draft.savedAt,
        slug: null,
        numItems: draft._count.terms,
      });
    }
    for (const folder of folders) {
      entities.push({
        ...folder,
        entityType: "folder",
        numItems: folder._count.studySets,
      });
    }

    return {
      sets,
      folders,
      classes,
      entities: entities
        .sort((a, b) => {
          const tA = new Date(a.viewedAt || a.createdAt).getTime();
          const tB = new Date(b.viewedAt || b.createdAt).getTime();
          return tB - tA;
        })
        .slice(0, 16),
      drafts,
    };
  }),
});
