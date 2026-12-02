import type { PrismaClient } from "@prisma/client";

export interface CoalescedAnkiScheduleRow {
  studySetId: string;
  termId: string;
  queue: string;
  step: number;
  interval: number;
  easeFactor: number;
  reps: number;
  lapses: number;
  due: Date;
  createdAt: Date;
  lastReviewedAt: Date | null;
}

export interface CoalescedAnkiRevlogRow {
  studySetId: string;
  termId: string;
  kind: string;
  reviewedAt: Date;
}

const inFlightSchedules = new Map<string, Promise<CoalescedAnkiScheduleRow[]>>();
const inFlightRevlogs = new Map<string, Promise<CoalescedAnkiRevlogRow[]>>();

/**
 * Pure in-flight coalescer: if two concurrent requests for the same user
 * (e.g. `/home` calling `recent.get` and `anki.getDeckTree` simultaneously)
 * query all user Anki schedules at the exact same time, they share one DB query
 * instead of saturating the Prisma connection pool with duplicate 3,600-row scans.
 */
export function fetchUserAnkiSchedulesCoalesced(
  prisma: PrismaClient,
  userId: string,
): Promise<CoalescedAnkiScheduleRow[]> {
  const existing = inFlightSchedules.get(userId);
  if (existing) return existing;

  const promise = prisma.ankiCardSchedule
    .findMany({
      where: { userId },
      select: {
        studySetId: true,
        termId: true,
        queue: true,
        step: true,
        interval: true,
        easeFactor: true,
        reps: true,
        lapses: true,
        due: true,
        createdAt: true,
        lastReviewedAt: true,
      },
    })
    .finally(() => {
      inFlightSchedules.delete(userId);
    });

  inFlightSchedules.set(userId, promise);
  return promise;
}

export function fetchUserRecentReviewLogsCoalesced(
  prisma: PrismaClient,
  userId: string,
  windowStart: Date,
): Promise<CoalescedAnkiRevlogRow[]> {
  const existing = inFlightRevlogs.get(userId);
  if (existing) return existing;

  const promise = prisma.ankiReviewLog
    .findMany({
      where: {
        userId,
        kind: "Review",
        reviewedAt: { gte: windowStart },
      },
      select: {
        studySetId: true,
        termId: true,
        kind: true,
        reviewedAt: true,
      },
    })
    .finally(() => {
      inFlightRevlogs.delete(userId);
    });

  inFlightRevlogs.set(userId, promise);
  return promise;
}
