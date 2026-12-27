import dynamic from "next/dynamic";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/router";
import { useSession } from "next-auth/react";
import {
  Badge,
  Box,
  Button,
  Container,
  HStack,
  Heading,
  Icon,
  IconButton,
  Menu,
  MenuButton,
  MenuDivider,
  MenuItem,
  MenuList,
  Spinner,
  Stack,
  Text,
  Tooltip,
  useColorModeValue,
  useToast,
} from "@chakra-ui/react";
import {
  IconArrowBackUp,
  IconArrowLeft,
  IconBan,
  IconChartBar,
  IconClock,
  IconDotsVertical,
  IconEdit,
  IconEyeOff,
  IconFilter,
  IconInfoCircle,
  IconRefresh,
  IconSettings,
  IconTrash,
  IconTrophy,
  IconVolume,
} from "@tabler/icons-react";
import { getDeckShortName } from "@pno/lib/src/anki/deck-tree";
import { parseAnkiDeckTemplate } from "@pno/lib/src/anki/presets";
import {
  cmpLearningByRepsThenDue,
  fnv1a64,
  requeueIntradayLearning,
} from "@pno/lib/src/anki/queue";
import {
  calculateNextSchedule,
  deckOptionsToScheduleConfig,
  getAnkiDayStart,
  getIntervalEstimateLabel,
  resolveDeckOptions,
  type AnkiCardType,
  type AnkiDeckOptions,
  type AnkiQueue,
  type CardScheduleState,
} from "@pno/lib/src/anki/srs";
import { api } from "@pno/trpc";
import {
  enqueueSerializedAnkiMutation,
  hasPendingAnkiMutations,
  waitForPendingAnkiMutations,
} from "../../lib/anki-pending-mutations";
import { broadcastSync } from "../../lib/sync-bus";
import { AnkiCard } from "./anki-card";
import { AnkiRatingBar } from "./anki-rating-bar";

const AnkiCardEditorModal = dynamic(
  () => import("./anki-card-editor-modal").then((m) => m.AnkiCardEditorModal),
  { ssr: false },
);
const AnkiDeckOptionsModal = dynamic(
  () =>
    import("./anki-deck-options-modal").then(
      (m) => m.AnkiDeckOptionsModal,
    ),
  { ssr: false },
);
const AnkiStatsModal = dynamic(
  () => import("./anki-stats-modal").then((m) => m.AnkiStatsModal),
  { ssr: false },
);
const AnkiCardInfoModal = dynamic(
  () => import("./anki-card-info-modal").then((m) => m.AnkiCardInfoModal),
  { ssr: false },
);
const AnkiCustomStudyModal = dynamic(
  () =>
    import("./anki-custom-study-modal").then((m) => m.AnkiCustomStudyModal),
  { ssr: false },
);

const DAY_MS = 24 * 60 * 60 * 1000;

export interface AnkiStudyViewProps {
  studySetId: string;
}

interface SessionCard {
  termId: string;
  studySetId?: string;
  deckName?: string;
  word: string;
  definition: string;
  wordRichText?: unknown;
  assetUrl: string | null;
  rank: number;
  queue: AnkiQueue;
  cardType?: AnkiCardType;
  step: number;
  interval: number;
  easeFactor: number;
  reps: number;
  lapses: number;
  due: Date | string;
  lastReviewedAt?: Date | string | null;
  ankiNoteId?: string | null;
  ankiCardOrd?: number | null;
  ankiTags?: string[];
  stability?: number | null;
  difficulty?: number | null;
  desiredRetention?: number | null;
  decay?: number | null;
  estimates: {
    again: string;
    hard: string;
    good: string;
    easy: string;
  };
}

interface IntradayCardEntry extends SessionCard {
  dueMs: number;
}

function toIntradayEntry(card: SessionCard): IntradayCardEntry {
  return {
    ...card,
    dueMs: new Date(card.due).getTime(),
  };
}

/**
 * Exact Anki v3 two-queue presentation selector:
 * 1. `intradayNow` (`dueMs <= currentLearningCutoffMs`, ordered by `cmpLearningByRepsThenDue`)
 * 2. `mainQueue[0]` (exact server-interspersed Review / DayLearn / New order)
 * 3. `intradayAhead` (`currentLearningCutoffMs < dueMs <= currentLearningCutoffMs + learnAheadMs`)
 */
function pickNextFromTwoQueues(
  mainQueue: SessionCard[],
  intradayLearning: SessionCard[],
  currentLearningCutoffMs: number,
  learnAheadMs: number,
): {
  active: SessionCard | null;
  nextMain: SessionCard[];
  nextIntraday: SessionCard[];
} {
  const sortedIntraday = intradayLearning
    .map(toIntradayEntry)
    .sort(cmpLearningByRepsThenDue);

  // 1. Intraday learning cards due right now (<= frozen cutoff)
  const nowIdx = sortedIntraday.findIndex(
    (c) => c.dueMs <= currentLearningCutoffMs,
  );
  if (nowIdx !== -1) {
    const active = sortedIntraday[nowIdx]!;
    const nextIntraday = [
      ...sortedIntraday.slice(0, nowIdx),
      ...sortedIntraday.slice(nowIdx + 1),
    ];
    return { active, nextMain: mainQueue, nextIntraday };
  }

  // 2. Next card from exact server-interspersed mainQueue
  if (mainQueue.length > 0) {
    return {
      active: mainQueue[0]!,
      nextMain: mainQueue.slice(1),
      nextIntraday: sortedIntraday,
    };
  }

  // 3. Intraday learn-ahead cards within learnAheadMs of frozen cutoff
  const aheadCutoff = currentLearningCutoffMs + learnAheadMs;
  const aheadIdx = sortedIntraday.findIndex((c) => c.dueMs <= aheadCutoff);
  if (aheadIdx !== -1) {
    const active = sortedIntraday[aheadIdx]!;
    const nextIntraday = [
      ...sortedIntraday.slice(0, aheadIdx),
      ...sortedIntraday.slice(aheadIdx + 1),
    ];
    return { active, nextMain: mainQueue, nextIntraday };
  }

  return {
    active: null,
    nextMain: mainQueue,
    nextIntraday: sortedIntraday,
  };
}

function countTwoQueues(
  active: SessionCard | null,
  mainQueue: SessionCard[],
  intradayLearning: SessionCard[],
): { new: number; learn: number; review: number } {
  let newCount = 0;
  let learnCount = 0;
  let reviewCount = 0;
  const all = [
    ...(active ? [active] : []),
    ...mainQueue,
    ...intradayLearning,
  ];
  for (const c of all) {
    if (c.queue === "New") newCount += 1;
    else if (c.queue === "Review") reviewCount += 1;
    else if (
      c.queue === "Learning" ||
      c.queue === "DayLearn" ||
      c.queue === "PreviewRepeat"
    ) {
      learnCount += 1;
    }
  }
  return { new: newCount, learn: learnCount, review: reviewCount };
}

function bucketOfQueue(queue: AnkiQueue): "new" | "learn" | "review" {
  if (queue === "New") return "new";
  if (queue === "Review") return "review";
  return "learn";
}

function parseAnkiCardId(wordRichText: unknown): number | null {
  if (!wordRichText || typeof wordRichText !== "object" || Array.isArray(wordRichText)) {
    return null;
  }
  const raw = (wordRichText as Record<string, unknown>).ankiCardId;
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return Math.trunc(raw);
  }
  if (typeof raw === "string" && /^\d+$/.test(raw)) {
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? Math.trunc(n) : null;
  }
  return null;
}

function computeClientFuzzSeed(
  userPrefix: string,
  termId: string,
  reps: number,
  wordRichText?: unknown,
): bigint {
  const safeReps = BigInt(Math.max(0, Math.trunc(reps)));
  const ankiCardId = parseAnkiCardId(wordRichText);
  if (ankiCardId != null) {
    return BigInt.asUintN(64, BigInt(ankiCardId) + safeReps);
  }
  return fnv1a64(`${userPrefix}:${termId}`, safeReps);
}

const StudyTimerBadge: React.FC<{
  cardKey: string;
  showTimer: boolean;
  capAnswerTimeSecs: number;
}> = React.memo(({ cardKey, showTimer, capAnswerTimeSecs }) => {
  const [elapsedSecs, setElapsedSecs] = useState(0);

  useEffect(() => {
    setElapsedSecs(0);
    if (!showTimer) return;
    const startedAt = Date.now();
    const id = window.setInterval(() => {
      const secs = Math.min(
        capAnswerTimeSecs,
        Math.floor((Date.now() - startedAt) / 1000),
      );
      setElapsedSecs(secs);
    }, 1000);
    return () => window.clearInterval(id);
  }, [cardKey, showTimer, capAnswerTimeSecs]);

  if (!showTimer) return null;

  return (
    <Badge
      colorScheme="gray"
      variant="subtle"
      px={2}
      py={1}
      rounded="md"
      fontSize="xs"
    >
      <HStack spacing={1}>
        <IconClock size={12} />
        <Text>
          {Math.floor(elapsedSecs / 60)}:
          {String(elapsedSecs % 60).padStart(2, "0")}
        </Text>
      </HStack>
    </Badge>
  );
});

StudyTimerBadge.displayName = "StudyTimerBadge";

export const AnkiStudyView: React.FC<AnkiStudyViewProps> = ({ studySetId }) => {
  const router = useRouter();
  const { data: authSession } = useSession();
  const toast = useToast();

  const [reviewStepCount, setReviewStepCount] = useState(0);
  const [isAnswerShown, setIsAnswerShown] = useState(false);
  const [activeCard, setActiveCard] = useState<SessionCard | null>(null);
  const [mainQueue, setMainQueue] = useState<SessionCard[]>([]);
  const [intradayLearning, setIntradayLearning] = useState<SessionCard[]>([]);
  const [sessionInitialized, setSessionInitialized] = useState(false);
  const [pendingSettled, setPendingSettled] = useState(
    () => !hasPendingAnkiMutations(studySetId),
  );
  const [ignoreDailyLimit, setIgnoreDailyLimit] = useState(false);
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [optionsModalOpen, setOptionsModalOpen] = useState(false);
  const [statsModalOpen, setStatsModalOpen] = useState(false);
  const [cardInfoModalOpen, setCardInfoModalOpen] = useState(false);
  const [customStudyModalOpen, setCustomStudyModalOpen] = useState(false);
  const [replaySignal, setReplaySignal] = useState(0);
  const [localBuriedDelta, setLocalBuriedDelta] = useState(0);
  const [sessionCounts, setSessionCounts] = useState<{
    new: number;
    learn: number;
    review: number;
  } | null>(null);
  const [inFlightSubmitCount, setInFlightSubmitCount] = useState(0);

  const submitReviewMutation = api.anki.submitReview.useMutation();
  const undoReviewMutation = api.anki.undoReview.useMutation();
  const buryCardsMutation = api.anki.buryCards.useMutation();
  const suspendCardsMutation = api.anki.suspendCards.useMutation();
  const unburyDeckMutation = api.anki.unburyDeck.useMutation();
  const rebuildFilteredMutation = api.anki.rebuildFilteredDeck.useMutation();
  const emptyFilteredMutation = api.anki.emptyFilteredDeck.useMutation();

  type UndoReviewPayload = Parameters<typeof undoReviewMutation.mutateAsync>[0];

  const [undoStack, setUndoStack] = useState<
    Array<{
      ratedCard: SessionCard;
      prevBucket: "new" | "learn" | "review";
      addedLearn: boolean;
      newlyEnteredLearnCount: number;
      prevMainQueue: SessionCard[];
      prevIntradayLearning: SessionCard[];
      undoData: UndoReviewPayload;
    }>
  >([]);
  const [waitingCountdownSecs, setWaitingCountdownSecs] = useState<number | null>(
    null,
  );

  const currentLearningCutoffRef = useRef<number>(Date.now());
  const activeCardRef = useRef<SessionCard | null>(null);
  const mainQueueRef = useRef<SessionCard[]>([]);
  const intradayLearningRef = useRef<SessionCard[]>([]);
  const recentlyRatedIdsRef = useRef<Set<string>>(new Set());
  activeCardRef.current = activeCard;
  mainQueueRef.current = mainQueue;
  intradayLearningRef.current = intradayLearning;
  const cardShownAtRef = useRef<number>(Date.now());
  const answerShownAtRef = useRef<number>(0);
  const lastRatedStepRef = useRef<number>(-1);
  const undoInFlightRef = useRef<boolean>(false);
  const cardActionInFlightRef = useRef<boolean>(false);
  const prefetchInFlightRef = useRef<boolean>(false);
  const sessionEpochRef = useRef<number>(0);
  const sessionStudySetIdRef = useRef<string>(studySetId);
  const blockedCachedDataRef = useRef<unknown>(undefined);
  const lastLoadedUpdatedAtRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);
  const hasReviewedRef = useRef<boolean>(false);
  const cardScrollRef = useRef<HTMLDivElement>(null);
  const answerRef = useRef<HTMLDivElement>(null);

  const timezoneOffsetMinutes = useMemo(
    () => new Date().getTimezoneOffset(),
    [],
  );

  const utils = api.useContext();

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (hasReviewedRef.current) {
        void Promise.all([
          utils.anki.getReviewQueue.invalidate(
            { studySetId },
            { refetchType: "active" },
          ),
          utils.anki.getDeckTree.invalidate(undefined, { refetchType: "none" }),
          utils.anki.browseCards.invalidate(undefined, { refetchType: "none" }),
          utils.anki.getStats.invalidate(undefined, { refetchType: "none" }),
        ]);
      }
    };
  }, [studySetId, utils]);

  const queueQueryInput = useMemo(
    () => ({
      studySetId,
      timezoneOffsetMinutes,
      ignoreDailyLimit,
      limit: 25,
    }),
    [studySetId, timezoneOffsetMinutes, ignoreDailyLimit],
  );

  const queueQuery = api.anki.getReviewQueue.useQuery(queueQueryInput, {
    enabled: pendingSettled,
    refetchOnWindowFocus: false,
    staleTime: 15_000,
  });

  const deckInfo = queueQuery.data?.deck ?? null;
  const deckTemplate = useMemo(
    () => parseAnkiDeckTemplate(deckInfo?.ankiTemplate),
    [deckInfo?.ankiTemplate],
  );
  const deckOptions = useMemo(
    () => resolveDeckOptions(deckInfo?.options ?? deckTemplate?.options),
    [deckInfo?.options, deckTemplate?.options],
  );
  const optionsByDeckId = useMemo(
    () =>
      (queueQuery.data?.optionsByDeckId ?? {}) as Record<
        string,
        AnkiDeckOptions
      >,
    [queueQuery.data?.optionsByDeckId],
  );
  const isOwner = Boolean(deckInfo?.isOwner);
  const isFilteredDeck = Boolean(deckInfo?.isFilteredDeck);
  const buriedCount = Math.max(
    0,
    (queueQuery.data?.buriedCount ?? 0) + localBuriedDelta,
  );

  const resetAndRefetchQueue = useCallback(() => {
    blockedCachedDataRef.current = queueQuery.data ?? undefined;
    lastLoadedUpdatedAtRef.current = 0;
    setSessionCounts(null);
    setReviewStepCount(0);
    setActiveCard(null);
    setMainQueue([]);
    setIntradayLearning([]);
    setLocalBuriedDelta(0);
    setSessionInitialized(false);
    setIsAnswerShown(false);
    void queueQuery.refetch();
  }, [queueQuery]);

  // Reset local session state whenever navigating between decks and wait for any pending mutations
  useEffect(() => {
    sessionEpochRef.current += 1;
    const epoch = sessionEpochRef.current;
    sessionStudySetIdRef.current = studySetId;

    hasReviewedRef.current = false;
    undoInFlightRef.current = false;
    cardActionInFlightRef.current = false;
    lastRatedStepRef.current = -1;
    answerShownAtRef.current = 0;
    prefetchInFlightRef.current = false;
    currentLearningCutoffRef.current = Date.now();
    recentlyRatedIdsRef.current.clear();

    setReviewStepCount(0);
    setIsAnswerShown(false);
    setActiveCard(null);
    setMainQueue([]);
    setIntradayLearning([]);
    setLocalBuriedDelta(0);
    setSessionInitialized(false);
    setIgnoreDailyLimit(false);
    setEditModalOpen(false);
    setOptionsModalOpen(false);
    setStatsModalOpen(false);
    setCardInfoModalOpen(false);
    setCustomStudyModalOpen(false);
    setReplaySignal(0);
    setSessionCounts(null);
    setInFlightSubmitCount(0);
    setUndoStack([]);
    lastLoadedUpdatedAtRef.current = 0;

    const baseInput = {
      studySetId,
      timezoneOffsetMinutes,
      ignoreDailyLimit: false,
      limit: 25,
    };

    if (hasPendingAnkiMutations(studySetId)) {
      blockedCachedDataRef.current =
        utils.anki.getReviewQueue.getData(baseInput) ?? undefined;
      setPendingSettled(false);
      void (async () => {
        await waitForPendingAnkiMutations(studySetId);
        if (!isMountedRef.current || sessionEpochRef.current !== epoch) {
          return;
        }
        blockedCachedDataRef.current =
          utils.anki.getReviewQueue.getData(baseInput) ?? undefined;
        await utils.anki.getReviewQueue.invalidate(
          { studySetId },
          { refetchType: "active" },
        );
        if (!isMountedRef.current || sessionEpochRef.current !== epoch) {
          return;
        }
        setPendingSettled(true);
      })();
    } else {
      blockedCachedDataRef.current = undefined;
      setPendingSettled(true);
    }
  }, [studySetId, timezoneOffsetMinutes, utils]);

  // Initialize two-queue state from server response
  useEffect(() => {
    if (
      pendingSettled &&
      sessionStudySetIdRef.current === studySetId &&
      queueQuery.data &&
      queueQuery.dataUpdatedAt !== lastLoadedUpdatedAtRef.current &&
      !sessionInitialized &&
      (blockedCachedDataRef.current === undefined ||
        (!queueQuery.isFetching &&
          queueQuery.data !== blockedCachedDataRef.current))
    ) {
      blockedCachedDataRef.current = undefined;
      lastLoadedUpdatedAtRef.current = queueQuery.dataUpdatedAt;
      const opts = resolveDeckOptions(queueQuery.data.deck?.options);
      const nowMs = Date.now();
      currentLearningCutoffRef.current = nowMs;

      const serverMain = Array.isArray(queueQuery.data.main)
        ? (queueQuery.data.main as SessionCard[])
        : (queueQuery.data.cards as SessionCard[]).filter(
            (c) => c.queue !== "Learning" && c.queue !== "PreviewRepeat",
          );
      const serverIntraday = Array.isArray(queueQuery.data.intradayLearning)
        ? (queueQuery.data.intradayLearning as SessionCard[])
        : (queueQuery.data.cards as SessionCard[]).filter(
            (c) => c.queue === "Learning" || c.queue === "PreviewRepeat",
          );

      const picked = pickNextFromTwoQueues(
        serverMain,
        serverIntraday,
        nowMs,
        opts.learnAheadMinutes * 60 * 1000,
      );
      setActiveCard(picked.active);
      setMainQueue(picked.nextMain);
      setIntradayLearning(picked.nextIntraday);
      setLocalBuriedDelta(0);
      setSessionCounts({
        new: queueQuery.data.counts.new,
        learn: queueQuery.data.counts.learn,
        review: queueQuery.data.counts.review,
      });
      setSessionInitialized(true);
    }
  }, [
    pendingSettled,
    studySetId,
    queueQuery.data,
    queueQuery.isFetching,
    queueQuery.dataUpdatedAt,
    sessionInitialized,
  ]);

  const currentCard = activeCard;
  const counts = useMemo(
    () =>
      sessionCounts ?? countTwoQueues(activeCard, mainQueue, intradayLearning),
    [sessionCounts, activeCard, mainQueue, intradayLearning],
  );
  const totalRemainingSession = counts.new + counts.learn + counts.review;
  const earliestFutureLearnDueMs = useMemo(() => {
    if (intradayLearning.length === 0) return null;
    let minDue = Infinity;
    for (const c of intradayLearning) {
      const ms = new Date(c.due).getTime();
      if (Number.isFinite(ms) && ms < minDue) minDue = ms;
    }
    return Number.isFinite(minDue) ? minDue : null;
  }, [intradayLearning]);
  const isWaitingForLearnAhead =
    sessionInitialized &&
    currentCard === null &&
    mainQueue.length === 0 &&
    intradayLearning.length > 0 &&
    earliestFutureLearnDueMs !== null;
  const isRefilling =
    sessionInitialized &&
    currentCard === null &&
    !isWaitingForLearnAhead &&
    totalRemainingSession > 0;
  const isFinished =
    pendingSettled &&
    sessionStudySetIdRef.current === studySetId &&
    !queueQuery.isLoading &&
    !queueQuery.isFetching &&
    sessionInitialized &&
    currentCard === null &&
    !isWaitingForLearnAhead &&
    totalRemainingSession === 0;

  // Countdown + auto-wake when waiting on intraday learning cards beyond learnAheadMinutes
  useEffect(() => {
    if (!isWaitingForLearnAhead || earliestFutureLearnDueMs === null) {
      setWaitingCountdownSecs(null);
      return;
    }
    const learnAheadMs = deckOptions.learnAheadMinutes * 60 * 1000;
    const wakeAtMs = earliestFutureLearnDueMs - learnAheadMs;

    const tick = () => {
      const nowMs = Date.now();
      const remMs = wakeAtMs - nowMs;
      if (remMs <= 0) {
        currentLearningCutoffRef.current = nowMs;
        const picked = pickNextFromTwoQueues(
          mainQueueRef.current,
          intradayLearningRef.current,
          nowMs,
          learnAheadMs,
        );
        if (picked.active) {
          setActiveCard(picked.active);
          setMainQueue(picked.nextMain);
          setIntradayLearning(picked.nextIntraday);
          setWaitingCountdownSecs(null);
          return;
        }
      }
      setWaitingCountdownSecs(
        Math.max(1, Math.ceil((earliestFutureLearnDueMs - nowMs) / 1000)),
      );
    };

    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [isWaitingForLearnAhead, earliestFutureLearnDueMs, deckOptions.learnAheadMinutes]);

  const { isFetching: isQueueFetching, refetch: refetchQueue } = queueQuery;

  useEffect(() => {
    if (isRefilling && inFlightSubmitCount === 0 && !isQueueFetching) {
      blockedCachedDataRef.current = queueQuery.data ?? undefined;
      lastLoadedUpdatedAtRef.current = 0;
      setSessionInitialized(false);
      void refetchQueue();
    }
  }, [
    isRefilling,
    inFlightSubmitCount,
    isQueueFetching,
    refetchQueue,
    queueQuery.data,
  ]);

  // Background prefetch when mainQueue + intradayLearning runs low
  useEffect(() => {
    const loadedPoolCount =
      mainQueue.length + intradayLearning.length + (activeCard ? 1 : 0);
    if (
      !pendingSettled ||
      !sessionInitialized ||
      isFinished ||
      isQueueFetching ||
      inFlightSubmitCount > 0 ||
      prefetchInFlightRef.current ||
      mainQueue.length > 10 ||
      totalRemainingSession <= loadedPoolCount
    ) {
      return;
    }

    prefetchInFlightRef.current = true;
    const opEpoch = sessionEpochRef.current;
    const ratedBeforePrefetch = new Set(recentlyRatedIdsRef.current);
    void utils.client.anki.getReviewQueue
      .query(queueQueryInput)
      .then((res) => {
        if (!isMountedRef.current || sessionEpochRef.current !== opEpoch) {
          return;
        }
        const fetchedMain = (res?.main ?? []) as SessionCard[];
        const fetchedIntraday = (res?.intradayLearning ?? []) as SessionCard[];

        if (fetchedMain.length > 0) {
          setMainQueue((prev) => {
            const existingIds = new Set(prev.map((c) => c.termId));
            if (activeCardRef.current) {
              existingIds.add(activeCardRef.current.termId);
            }
            for (const c of intradayLearningRef.current) {
              existingIds.add(c.termId);
            }
            for (const id of recentlyRatedIdsRef.current) {
              if (!ratedBeforePrefetch.has(id)) existingIds.add(id);
            }
            const additions = fetchedMain.filter(
              (c) => !existingIds.has(c.termId),
            );
            return additions.length > 0 ? [...prev, ...additions] : prev;
          });
        }
        if (fetchedIntraday.length > 0) {
          setIntradayLearning((prev) => {
            const existingIds = new Set(prev.map((c) => c.termId));
            if (activeCardRef.current) {
              existingIds.add(activeCardRef.current.termId);
            }
            for (const c of mainQueueRef.current) {
              existingIds.add(c.termId);
            }
            for (const id of recentlyRatedIdsRef.current) {
              if (!ratedBeforePrefetch.has(id)) existingIds.add(id);
            }
            const additions = fetchedIntraday.filter(
              (c) => !existingIds.has(c.termId),
            );
            return additions.length > 0
              ? [...prev, ...additions]
                  .map(toIntradayEntry)
                  .sort(cmpLearningByRepsThenDue)
              : prev;
          });
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (sessionEpochRef.current === opEpoch) {
          prefetchInFlightRef.current = false;
        }
      });
  }, [
    pendingSettled,
    sessionInitialized,
    isFinished,
    isQueueFetching,
    inFlightSubmitCount,
    mainQueue.length,
    intradayLearning,
    activeCard,
    totalRemainingSession,
    utils.client.anki.getReviewQueue,
    queueQueryInput,
  ]);

  // Record card presentation time without per-second parent re-renders
  useEffect(() => {
    if (!currentCard) return;
    cardShownAtRef.current = Date.now();
  }, [currentCard, reviewStepCount]);

  // Invalidate queue when finishing a batch so remaining due cards or hub counts stay fresh
  useEffect(() => {
    if (isFinished && reviewStepCount > 0) {
      currentLearningCutoffRef.current = Date.now();
      void utils.anki.getReviewQueue.invalidate({ studySetId });
      void utils.anki.getDeckTree.invalidate();
      void utils.recent.get.invalidate();
    }
  }, [
    isFinished,
    reviewStepCount,
    studySetId,
    utils.anki.getReviewQueue,
    utils.anki.getDeckTree,
    utils.recent.get,
  ]);

  const handleShowAnswer = useCallback(() => {
    if (isAnswerShown) return;
    answerShownAtRef.current = Date.now();
    setIsAnswerShown(true);
  }, [isAnswerShown]);

  const handleRate = useCallback(
    (rating: 1 | 2 | 3 | 4) => {
      if (!currentCard || lastRatedStepRef.current === reviewStepCount) {
        return;
      }
      lastRatedStepRef.current = reviewStepCount;
      const ratedCard = currentCard;
      recentlyRatedIdsRef.current.add(ratedCard.termId);
      hasReviewedRef.current = true;

      const now = new Date();
      const nowMs = now.getTime();
      const targetStudySetId = ratedCard.studySetId ?? studySetId;
      const cardOpts = optionsByDeckId[targetStudySetId] ?? deckOptions;

      const takenMillis = Math.min(
        Math.max(0, nowMs - cardShownAtRef.current),
        cardOpts.capAnswerTimeSecs * 1000,
      );

      setIsAnswerShown(false);

      // Advance frozen learning cutoff on card answer (per Anki v3 spec)
      const oldCutoffMs = currentLearningCutoffRef.current;
      const learnAheadMs = cardOpts.learnAheadMinutes * 60 * 1000;
      const oldAheadCutoff = oldCutoffMs + learnAheadMs;
      const newAheadCutoff = nowMs + learnAheadMs;
      currentLearningCutoffRef.current = nowMs;

      // Count any previously beyond-ahead intraday cards that just entered the ahead window
      let newlyEnteredLearnCount = 0;
      for (const c of intradayLearning) {
        const dueMs = new Date(c.due).getTime();
        if (dueMs > oldAheadCutoff && dueMs <= newAheadCutoff) {
          newlyEnteredLearnCount += 1;
        }
      }

      const seedPrefix = authSession?.user?.id ?? deckInfo?.userId ?? studySetId;
      const filteredCfg =
        isFilteredDeck &&
        deckInfo?.filteredConfig &&
        typeof deckInfo.filteredConfig === "object"
          ? (deckInfo.filteredConfig as {
              reschedule?: boolean;
              previewAgainSecs?: number;
              previewHardSecs?: number;
              previewGoodSecs?: number;
              customStepsMinutes?: number[];
            })
          : null;
      const isPreviewMode =
        isFilteredDeck && filteredCfg?.reschedule === false;
      const customFilteredSteps =
        isFilteredDeck &&
        !isPreviewMode &&
        Array.isArray(filteredCfg?.customStepsMinutes)
          ? {
              learningStepsMinutes: filteredCfg!.customStepsMinutes,
              relearningStepsMinutes: filteredCfg!.customStepsMinutes,
            }
          : null;

      const prevState: CardScheduleState = {
        queue: ratedCard.queue,
        cardType: ratedCard.cardType,
        step: ratedCard.step,
        interval: ratedCard.interval,
        easeFactor: ratedCard.easeFactor,
        reps: ratedCard.reps,
        lapses: ratedCard.lapses,
        due: new Date(ratedCard.due),
        lastReviewedAt: ratedCard.lastReviewedAt
          ? new Date(ratedCard.lastReviewedAt)
          : null,
        stability: ratedCard.stability ?? null,
        difficulty: ratedCard.difficulty ?? null,
        desiredRetention: ratedCard.desiredRetention ?? null,
        decay: ratedCard.decay ?? null,
      };
      const schedCfg = {
        ...deckOptionsToScheduleConfig(cardOpts, timezoneOffsetMinutes, true),
        ...(customFilteredSteps ?? {}),
        fuzzSeed: computeClientFuzzSeed(
          seedPrefix,
          ratedCard.termId,
          ratedCard.reps,
          ratedCard.wordRichText,
        ),
      };

      let nextState: CardScheduleState;
      let stayInIntradaySession: boolean;

      if (isPreviewMode) {
        const previewAgainSecs = filteredCfg?.previewAgainSecs ?? 60;
        const previewHardSecs = filteredCfg?.previewHardSecs ?? 600;
        const previewGoodSecs = filteredCfg?.previewGoodSecs ?? 0;
        const exits = rating === 4 || (rating === 3 && previewGoodSecs <= 0);
        if (exits) {
          nextState = { ...prevState, queue: "Review" };
          stayInIntradaySession = false;
        } else {
          const delaySecs =
            rating === 1
              ? previewAgainSecs
              : rating === 2
                ? previewHardSecs
                : previewGoodSecs;
          nextState = {
            ...prevState,
            queue: "PreviewRepeat",
            due: new Date(nowMs + Math.max(1, delaySecs) * 1000),
          };
          stayInIntradaySession = true;
        }
      } else {
        nextState = calculateNextSchedule(prevState, rating, now, schedCfg);
        stayInIntradaySession = nextState.queue === "Learning";
      }

      const prevBucket = bucketOfQueue(prevState.queue);
      const prevMainSnapshot = mainQueue;
      const prevIntradaySnapshot = intradayLearning;

      const opEpoch = sessionEpochRef.current;
      const opStudySetId = studySetId;
      const undoMeta = {
        ratedCard,
        prevBucket,
        addedLearn: stayInIntradaySession,
        newlyEnteredLearnCount,
        prevMainQueue: prevMainSnapshot,
        prevIntradayLearning: prevIntradaySnapshot,
      };

      setInFlightSubmitCount((c) => c + 1);
      void enqueueSerializedAnkiMutation(
        [opStudySetId, targetStudySetId],
        ratedCard.termId,
        () =>
          submitReviewMutation.mutateAsync({
            studySetId: isFilteredDeck ? opStudySetId : targetStudySetId,
            termId: ratedCard.termId,
            rating,
            takenMillis,
            timezoneOffsetMinutes,
            ...(isFilteredDeck ? { filteredStudySetId: opStudySetId } : {}),
          }),
      )
        .then((res) => {
          broadcastSync("quiz", opStudySetId);
          if (targetStudySetId !== opStudySetId) {
            broadcastSync("quiz", targetStudySetId);
          }

          if (!isMountedRef.current || sessionEpochRef.current !== opEpoch) {
            void Promise.all([
              utils.anki.getReviewQueue.invalidate({
                studySetId: opStudySetId,
              }),
              utils.anki.getDeckTree.invalidate(),
              utils.anki.browseCards.invalidate(),
              utils.anki.getStats.invalidate(),
              utils.studySets.invalidate(),
            ]);
            return;
          }

          setInFlightSubmitCount((c) => Math.max(0, c - 1));
          if (res.undoData) {
            setUndoStack((prev) => [
              ...prev.slice(-19),
              {
                ratedCard: undoMeta.ratedCard,
                prevBucket: undoMeta.prevBucket,
                addedLearn: undoMeta.addedLearn,
                newlyEnteredLearnCount: undoMeta.newlyEnteredLearnCount,
                prevMainQueue: undoMeta.prevMainQueue,
                prevIntradayLearning: undoMeta.prevIntradayLearning,
                undoData: res.undoData,
              },
            ]);

            // Remove any siblings that were auto-buried on the server from local queues (including activeCard)
            const buriedIds = new Set(
              (res.undoData.buriedSiblings ?? []).map((b) => b.termId),
            );
            if (buriedIds.size > 0) {
              const removedFromSession: SessionCard[] = [];
              if (
                activeCardRef.current &&
                buriedIds.has(activeCardRef.current.termId)
              ) {
                removedFromSession.push(activeCardRef.current);
              }
              for (const c of mainQueueRef.current) {
                if (buriedIds.has(c.termId)) removedFromSession.push(c);
              }
              for (const c of intradayLearningRef.current) {
                if (buriedIds.has(c.termId)) removedFromSession.push(c);
              }
              const nextMainFiltered = mainQueueRef.current.filter(
                (c) => !buriedIds.has(c.termId),
              );
              const nextIntradayFiltered = intradayLearningRef.current.filter(
                (c) => !buriedIds.has(c.termId),
              );

              setLocalBuriedDelta((d) => d + buriedIds.size);
              if (
                activeCardRef.current &&
                buriedIds.has(activeCardRef.current.termId)
              ) {
                const pickedNext = pickNextFromTwoQueues(
                  nextMainFiltered,
                  nextIntradayFiltered,
                  currentLearningCutoffRef.current,
                  cardOpts.learnAheadMinutes * 60 * 1000,
                );
                setIsAnswerShown(false);
                setActiveCard(pickedNext.active);
                setMainQueue(pickedNext.nextMain);
                setIntradayLearning(pickedNext.nextIntraday);
              } else {
                setMainQueue(nextMainFiltered);
                setIntradayLearning(nextIntradayFiltered);
              }
              if (removedFromSession.length > 0) {
                setSessionCounts((prev) => {
                  if (!prev) return prev;
                  let decNew = 0;
                  let decLearn = 0;
                  let decReview = 0;
                  for (const c of removedFromSession) {
                    const b = bucketOfQueue(c.queue);
                    if (b === "new") decNew += 1;
                    else if (b === "review") decReview += 1;
                    else decLearn += 1;
                  }
                  return {
                    new: Math.max(0, prev.new - decNew),
                    learn: Math.max(0, prev.learn - decLearn),
                    review: Math.max(0, prev.review - decReview),
                  };
                });
              }
            }
          }

          if (res.isLeech) {
            if (res.schedule?.queue === "Suspended") {
              toast({
                title: "Card marked as Leech & suspended",
                description: `Forgotten ${res.schedule.lapses} times. You can unsuspend it anytime in the Card Browser.`,
                status: "warning",
                duration: 4000,
                isClosable: true,
              });
            } else {
              toast({
                title: "Card tagged as Leech",
                description: `Forgotten ${res.schedule?.lapses ?? ratedCard.lapses + 1} times. Tagged with "leech" and kept active.`,
                status: "info",
                duration: 4000,
                isClosable: true,
              });
            }
          }
        })
        .catch((err: unknown) => {
          if (!isMountedRef.current || sessionEpochRef.current !== opEpoch) {
            return;
          }
          setInFlightSubmitCount((c) => Math.max(0, c - 1));
          const message =
            err instanceof Error
              ? err.message
              : "Check your connection and try again.";
          toast({
            title: "Could not save review",
            description: message,
            status: "error",
            duration: 4000,
            isClosable: true,
          });
        });

      setSessionCounts((prev) => {
        if (!prev) return prev;
        return {
          new: Math.max(0, prev.new - (prevBucket === "new" ? 1 : 0)),
          review: Math.max(0, prev.review - (prevBucket === "review" ? 1 : 0)),
          learn: Math.max(
            0,
            prev.learn -
              (prevBucket === "learn" ? 1 : 0) +
              (stayInIntradaySession ? 1 : 0) +
              newlyEnteredLearnCount,
          ),
        };
      });

      // Re-insert intraday learning card using Anki v3 +1s anti-immediate-repeat nudge
      let updatedIntraday: SessionCard[] = intradayLearning;
      if (stayInIntradaySession) {
        const nextEstCfg = {
          ...deckOptionsToScheduleConfig(cardOpts, timezoneOffsetMinutes, true),
          ...(customFilteredSteps ?? {}),
          fuzzSeed: computeClientFuzzSeed(
            seedPrefix,
            ratedCard.termId,
            nextState.reps,
            ratedCard.wordRichText,
          ),
        };
        const requeuedCard: IntradayCardEntry = {
          ...ratedCard,
          ...nextState,
          dueMs: nextState.due.getTime(),
          estimates: isPreviewMode
            ? ratedCard.estimates
            : {
                again: getIntervalEstimateLabel(
                  nextState,
                  1,
                  now,
                  nextEstCfg,
                ),
                hard: getIntervalEstimateLabel(nextState, 2, now, nextEstCfg),
                good: getIntervalEstimateLabel(nextState, 3, now, nextEstCfg),
                easy: getIntervalEstimateLabel(nextState, 4, now, nextEstCfg),
              },
        };

        const nextDayAtMs =
          getAnkiDayStart(
            now,
            cardOpts.rolloverHour,
            timezoneOffsetMinutes,
          ).getTime() + DAY_MS;

        const requeueRes = requeueIntradayLearning(
          intradayLearning.map(toIntradayEntry),
          requeuedCard,
          {
            currentLearningCutoffMs: nowMs,
            learnAheadMs,
            mainQueueEmpty: mainQueue.length === 0,
            nextDayAtMs,
          },
        );
        updatedIntraday = requeueRes.queue.map((entry) => ({
          ...entry,
          due: new Date(entry.dueMs),
        }));
      }

      const picked = pickNextFromTwoQueues(
        mainQueue,
        updatedIntraday,
        nowMs,
        learnAheadMs,
      );
      setActiveCard(picked.active);
      setMainQueue(picked.nextMain);
      setIntradayLearning(picked.nextIntraday);
      setReviewStepCount((prev) => prev + 1);
    },
    [
      currentCard,
      reviewStepCount,
      deckOptions,
      optionsByDeckId,
      authSession?.user?.id,
      deckInfo?.userId,
      deckInfo?.filteredConfig,
      isFilteredDeck,
      mainQueue,
      intradayLearning,
      studySetId,
      submitReviewMutation,
      timezoneOffsetMinutes,
      toast,
      utils,
    ],
  );

  const handleUndo = useCallback(() => {
    if (
      undoInFlightRef.current ||
      inFlightSubmitCount > 0 ||
      undoStack.length === 0
    ) {
      return;
    }
    undoInFlightRef.current = true;

    const opEpoch = sessionEpochRef.current;
    const opStudySetId = studySetId;
    const entry = undoStack[undoStack.length - 1]!;
    recentlyRatedIdsRef.current.delete(entry.ratedCard.termId);
    const snapshot = {
      undoStack,
      activeCard,
      mainQueue,
      intradayLearning,
      sessionCounts,
      isAnswerShown,
      reviewStepCount,
    };

    // Apply optimistic UI restoration immediately
    setUndoStack((prev) => prev.slice(0, -1));
    setActiveCard(entry.ratedCard);
    setMainQueue(entry.prevMainQueue);
    setIntradayLearning(entry.prevIntradayLearning);
    setSessionCounts((prev) => {
      if (!prev) return prev;
      return {
        new: prev.new + (entry.prevBucket === "new" ? 1 : 0),
        review: prev.review + (entry.prevBucket === "review" ? 1 : 0),
        learn: Math.max(
          0,
          prev.learn +
            (entry.prevBucket === "learn" ? 1 : 0) -
            (entry.addedLearn ? 1 : 0) -
            (entry.newlyEnteredLearnCount ?? 0),
        ),
      };
    });
    if ((entry.undoData.buriedSiblings?.length ?? 0) > 0) {
      setLocalBuriedDelta((d) =>
        Math.max(0, d - (entry.undoData.buriedSiblings?.length ?? 0)),
      );
    }
    setIsAnswerShown(false);
    setReviewStepCount((prev) => Math.max(0, prev - 1));
    lastRatedStepRef.current = -1;
    cardShownAtRef.current = Date.now();

    void enqueueSerializedAnkiMutation(
      [opStudySetId, entry.undoData.studySetId],
      entry.undoData.termId,
      () => undoReviewMutation.mutateAsync(entry.undoData),
    )
      .then(() => {
        broadcastSync("quiz", opStudySetId);
        if (entry.undoData.studySetId !== opStudySetId) {
          broadcastSync("quiz", entry.undoData.studySetId);
        }
        void Promise.all([
          utils.anki.getReviewQueue.invalidate({ studySetId: opStudySetId }),
          utils.anki.getDeckTree.invalidate(),
        ]);
        if (isMountedRef.current && sessionEpochRef.current === opEpoch) {
          toast({
            title: "Undid last review",
            status: "info",
            duration: 1500,
          });
        }
      })
      .catch((err: unknown) => {
        if (!isMountedRef.current || sessionEpochRef.current !== opEpoch) {
          return;
        }
        setUndoStack(snapshot.undoStack);
        setActiveCard(snapshot.activeCard);
        setMainQueue(snapshot.mainQueue);
        setIntradayLearning(snapshot.intradayLearning);
        setSessionCounts(snapshot.sessionCounts);
        setIsAnswerShown(snapshot.isAnswerShown);
        setReviewStepCount(snapshot.reviewStepCount);
        const message = err instanceof Error ? err.message : "Try again.";
        toast({
          title: "Could not undo review",
          description: message,
          status: "error",
          duration: 3000,
        });
      })
      .finally(() => {
        if (sessionEpochRef.current === opEpoch) {
          undoInFlightRef.current = false;
        }
      });
  }, [
    undoStack,
    inFlightSubmitCount,
    activeCard,
    mainQueue,
    intradayLearning,
    sessionCounts,
    isAnswerShown,
    reviewStepCount,
    undoReviewMutation,
    toast,
    utils.anki.getReviewQueue,
    utils.anki.getDeckTree,
    studySetId,
  ]);

  // Bury / Suspend current card or note (`-`, `=`, `@`, `!`)
  const handleBuryOrSuspend = useCallback(
    (action: "bury" | "suspend", scope: "card" | "note") => {
      if (!currentCard || cardActionInFlightRef.current) return;
      cardActionInFlightRef.current = true;
      const targetCard = currentCard;
      const targetDeckId = targetCard.studySetId ?? studySetId;
      const opEpoch = sessionEpochRef.current;

      const shouldRemove = (c: SessionCard) =>
        c.termId === targetCard.termId ||
        (scope === "note" &&
          Boolean(targetCard.ankiNoteId) &&
          c.ankiNoteId === targetCard.ankiNoteId);

      const removedCards = [
        targetCard,
        ...mainQueue.filter(shouldRemove),
        ...intradayLearning.filter(shouldRemove),
      ];
      const nextMainFiltered = mainQueue.filter((c) => !shouldRemove(c));
      const nextIntradayFiltered = intradayLearning.filter(
        (c) => !shouldRemove(c),
      );

      const picked = pickNextFromTwoQueues(
        nextMainFiltered,
        nextIntradayFiltered,
        currentLearningCutoffRef.current,
        deckOptions.learnAheadMinutes * 60 * 1000,
      );

      setIsAnswerShown(false);
      setActiveCard(picked.active);
      setMainQueue(picked.nextMain);
      setIntradayLearning(picked.nextIntraday);
      setReviewStepCount((prev) => prev + 1);
      hasReviewedRef.current = true;

      if (action === "bury") {
        setLocalBuriedDelta((d) => d + removedCards.length);
      }

      setSessionCounts((prev) => {
        if (!prev) return prev;
        let decNew = 0;
        let decLearn = 0;
        let decReview = 0;
        for (const c of removedCards) {
          const b = bucketOfQueue(c.queue);
          if (b === "new") decNew += 1;
          else if (b === "review") decReview += 1;
          else decLearn += 1;
        }
        return {
          new: Math.max(0, prev.new - decNew),
          learn: Math.max(0, prev.learn - decLearn),
          review: Math.max(0, prev.review - decReview),
        };
      });

      const removedIdSet = new Set(removedCards.map((c) => c.termId));
      setUndoStack((prev) =>
        prev.map((u) => ({
          ...u,
          prevMainQueue: u.prevMainQueue.filter(
            (c) => !removedIdSet.has(c.termId),
          ),
          prevIntradayLearning: u.prevIntradayLearning.filter(
            (c) => !removedIdSet.has(c.termId),
          ),
        })),
      );

      void enqueueSerializedAnkiMutation<unknown>(
        [studySetId, targetDeckId],
        targetCard.termId,
        () =>
          action === "bury"
            ? buryCardsMutation.mutateAsync({
                studySetId: targetDeckId,
                termId: targetCard.termId,
                scope,
                timezoneOffsetMinutes,
              })
            : suspendCardsMutation.mutateAsync({
                studySetId: targetDeckId,
                termId: targetCard.termId,
                suspended: true,
                scope,
                timezoneOffsetMinutes,
              }),
      )
        .then(() => {
          broadcastSync("quiz", studySetId);
          void utils.anki.getDeckTree.invalidate();
          if (isMountedRef.current && sessionEpochRef.current === opEpoch) {
            toast({
              title:
                action === "bury"
                  ? scope === "note"
                    ? "Note buried until tomorrow"
                    : "Card buried until tomorrow"
                  : scope === "note"
                    ? "Note suspended"
                    : "Card suspended",
              status: "info",
              duration: 2000,
            });
          }
        })
        .catch((err: unknown) => {
          if (isMountedRef.current && sessionEpochRef.current === opEpoch) {
            toast({
              title: `Could not ${action} ${scope}`,
              description: err instanceof Error ? err.message : "Try again.",
              status: "error",
              duration: 3000,
            });
            resetAndRefetchQueue();
          }
        })
        .finally(() => {
          if (sessionEpochRef.current === opEpoch) {
            cardActionInFlightRef.current = false;
          }
        });
    },
    [
      currentCard,
      mainQueue,
      intradayLearning,
      studySetId,
      deckOptions.learnAheadMinutes,
      timezoneOffsetMinutes,
      buryCardsMutation,
      suspendCardsMutation,
      toast,
      utils.anki.getDeckTree,
      resetAndRefetchQueue,
    ],
  );

  const handleUnburyDeck = useCallback(async () => {
    try {
      await unburyDeckMutation.mutateAsync({
        studySetId,
        mode: "all",
        timezoneOffsetMinutes,
      });
      broadcastSync("quiz", studySetId);
      await utils.anki.getDeckTree.invalidate();
      toast({
        title: "Unburied cards in this deck",
        status: "success",
        duration: 2000,
      });
      resetAndRefetchQueue();
    } catch (err) {
      toast({
        title: "Failed to unbury deck",
        description: err instanceof Error ? err.message : "Try again.",
        status: "error",
        duration: 3000,
      });
    }
  }, [
    unburyDeckMutation,
    studySetId,
    timezoneOffsetMinutes,
    utils.anki.getDeckTree,
    toast,
    resetAndRefetchQueue,
  ]);

  const handleRebuildFiltered = useCallback(async () => {
    try {
      await rebuildFilteredMutation.mutateAsync({
        studySetId,
        timezoneOffsetMinutes,
      });
      broadcastSync("quiz", studySetId);
      await utils.anki.getDeckTree.invalidate();
      toast({
        title: "Rebuilt filtered deck",
        status: "success",
        duration: 2000,
      });
      resetAndRefetchQueue();
    } catch (err) {
      toast({
        title: "Could not rebuild filtered deck",
        description: err instanceof Error ? err.message : "Try again.",
        status: "error",
        duration: 3000,
      });
    }
  }, [
    rebuildFilteredMutation,
    studySetId,
    timezoneOffsetMinutes,
    utils.anki.getDeckTree,
    toast,
    resetAndRefetchQueue,
  ]);

  const handleEmptyFiltered = useCallback(async () => {
    try {
      await emptyFilteredMutation.mutateAsync({
        studySetId,
        timezoneOffsetMinutes,
      });
      broadcastSync("quiz", studySetId);
      await utils.anki.getDeckTree.invalidate();
      toast({
        title: "Emptied filtered deck",
        description: "All cards returned to their home decks.",
        status: "info",
        duration: 2500,
      });
      resetAndRefetchQueue();
    } catch (err) {
      toast({
        title: "Could not empty filtered deck",
        description: err instanceof Error ? err.message : "Try again.",
        status: "error",
        duration: 3000,
      });
    }
  }, [
    emptyFilteredMutation,
    studySetId,
    timezoneOffsetMinutes,
    utils.anki.getDeckTree,
    toast,
    resetAndRefetchQueue,
  ]);

  // Global Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        !pendingSettled ||
        !sessionInitialized ||
        queueQuery.isLoading ||
        isRefilling ||
        editModalOpen ||
        optionsModalOpen ||
        statsModalOpen ||
        cardInfoModalOpen ||
        customStudyModalOpen
      ) {
        return;
      }

      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement ||
        (e.target instanceof HTMLElement && e.target.isContentEditable)
      ) {
        return;
      }

      if (e.repeat) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        if (undoStack.length > 0) {
          e.preventDefault();
          handleUndo();
        }
        return;
      }

      if (isFinished || !currentCard) return;
      if (e.ctrlKey || e.altKey || e.metaKey) return;

      if (e.code === "Space" || e.key === "Enter") {
        e.preventDefault();
        if (!isAnswerShown) {
          handleShowAnswer();
        } else if (Date.now() - answerShownAtRef.current >= 150) {
          handleRate(3);
        }
      } else if (e.key.toLowerCase() === "r") {
        e.preventDefault();
        setReplaySignal((s) => s + 1);
      } else if (e.key.toLowerCase() === "e" && isOwner) {
        e.preventDefault();
        setEditModalOpen(true);
      } else if (e.key.toLowerCase() === "i") {
        e.preventDefault();
        setCardInfoModalOpen(true);
      } else if (e.key === "-") {
        e.preventDefault();
        handleBuryOrSuspend("bury", "card");
      } else if (e.key === "=") {
        e.preventDefault();
        handleBuryOrSuspend("bury", "note");
      } else if (e.key === "@") {
        e.preventDefault();
        handleBuryOrSuspend("suspend", "card");
      } else if (e.key === "!") {
        e.preventDefault();
        handleBuryOrSuspend("suspend", "note");
      } else if (isAnswerShown) {
        if (e.key === "1") handleRate(1);
        else if (e.key === "2") handleRate(2);
        else if (e.key === "3") handleRate(3);
        else if (e.key === "4") handleRate(4);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    pendingSettled,
    sessionInitialized,
    isFinished,
    queueQuery.isLoading,
    isRefilling,
    currentCard,
    isAnswerShown,
    editModalOpen,
    optionsModalOpen,
    statsModalOpen,
    cardInfoModalOpen,
    customStudyModalOpen,
    isOwner,
    handleShowAnswer,
    handleRate,
    handleUndo,
    handleBuryOrSuspend,
    undoStack.length,
  ]);

  const activeCardTemplate = useMemo(() => {
    const rawTmpl =
      (currentCard?.studySetId &&
        queueQuery.data?.templatesByDeckId?.[currentCard.studySetId]) ??
      deckInfo?.ankiTemplate;
    return parseAnkiDeckTemplate(rawTmpl);
  }, [
    currentCard?.studySetId,
    queueQuery.data?.templatesByDeckId,
    deckInfo?.ankiTemplate,
  ]);

  const cardStudySetId = currentCard?.studySetId ?? studySetId;

  const secondaryText = useColorModeValue("gray.600", "gray.400");
  const stickyBg = useColorModeValue(
    "rgba(247, 250, 252, 0.86)",
    "rgba(23, 25, 35, 0.86)",
  );
  const barBorderColor = useColorModeValue("gray.200", "gray.700");

  // Reset card scroll position when advancing to a new card or switching decks
  useEffect(() => {
    cardScrollRef.current?.scrollTo({ top: 0, behavior: "auto" });
  }, [reviewStepCount, studySetId]);

  // Smoothly scroll the card pane to bring the answer side into view on Show Answer
  useEffect(() => {
    if (!isAnswerShown) return;
    const scrollToAnswer = () => {
      const scroller = cardScrollRef.current;
      const ans = answerRef.current;
      if (!scroller || !ans) return;
      const containerRect = scroller.getBoundingClientRect();
      const ansRect = ans.getBoundingClientRect();
      const targetTop =
        scroller.scrollTop + (ansRect.top - containerRect.top) - 12;
      scroller.scrollTo({
        top: Math.max(0, targetTop),
        behavior: "smooth",
      });
    };
    const rafId = window.requestAnimationFrame(scrollToAnswer);
    const timerId = window.setTimeout(scrollToAnswer, 80);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(timerId);
    };
  }, [isAnswerShown, reviewStepCount]);

  if (queueQuery.isError && !queueQuery.isFetching) {
    return (
      <Container maxW="2xl" py={20} textAlign="center">
        <Stack spacing={4} align="center">
          <Heading size="md" color="red.400">
            Error Loading Review Queue
          </Heading>
          <Text color={secondaryText}>
            {queueQuery.error.message || "Failed to load study cards."}
          </Text>
          <HStack spacing={3}>
            <Button
              variant="outline"
              leftIcon={<IconArrowLeft size={18} />}
              onClick={() => router.push(`/${studySetId}`)}
            >
              Back to Deck
            </Button>
            <Button
              leftIcon={<IconRefresh size={18} />}
              colorScheme="orange"
              onClick={() => {
                blockedCachedDataRef.current = queueQuery.data ?? undefined;
                void queueQuery.refetch();
              }}
            >
              Retry
            </Button>
          </HStack>
        </Stack>
      </Container>
    );
  }

  if (
    !pendingSettled ||
    sessionStudySetIdRef.current !== studySetId ||
    !sessionInitialized ||
    queueQuery.isLoading ||
    isRefilling
  ) {
    return (
      <Container maxW="3xl" py={20} textAlign="center">
        <Spinner size="xl" color="orange.400" />
        <Text mt={4} color={secondaryText}>
          {isRefilling
            ? "Loading next cards..."
            : "Loading Anki review queue..."}
        </Text>
      </Container>
    );
  }

  if (isWaitingForLearnAhead) {
    const mins = Math.floor((waitingCountdownSecs ?? 0) / 60);
    const secs = (waitingCountdownSecs ?? 0) % 60;
    const waitLabel =
      mins > 0 ? `${mins}m ${secs}s` : `${Math.max(1, secs)}s`;
    return (
      <Container maxW="2xl" py={20} textAlign="center">
        <Stack spacing={6} align="center">
          <Icon as={IconClock} boxSize={14} color="orange.400" />
          <Heading size="lg">Learning cards due soon</Heading>
          <Text color={secondaryText} fontSize="md">
            You have {intradayLearning.length} learning{" "}
            {intradayLearning.length === 1 ? "card" : "cards"} waiting. Next
            card is due in <b>{waitLabel}</b> (learn-ahead limit:{" "}
            {deckOptions.learnAheadMinutes}m).
          </Text>
          <HStack spacing={3} flexWrap="wrap" justify="center">
            {undoStack.length > 0 && (
              <Button
                leftIcon={<IconArrowBackUp size={18} />}
                variant="outline"
                isDisabled={inFlightSubmitCount > 0}
                onClick={handleUndo}
              >
                Undo Last Review
              </Button>
            )}
            <Button
              leftIcon={<IconRefresh size={18} />}
              onClick={() => {
                const nowMs = Date.now();
                currentLearningCutoffRef.current = nowMs;
                const picked = pickNextFromTwoQueues(
                  mainQueueRef.current,
                  intradayLearningRef.current,
                  nowMs,
                  deckOptions.learnAheadMinutes * 60 * 1000,
                );
                if (picked.active) {
                  setActiveCard(picked.active);
                  setMainQueue(picked.nextMain);
                  setIntradayLearning(picked.nextIntraday);
                } else {
                  resetAndRefetchQueue();
                }
              }}
            >
              Check Now
            </Button>
            <Button
              colorScheme="orange"
              onClick={() => router.push(`/${studySetId}`)}
            >
              Back to Deck
            </Button>
          </HStack>
        </Stack>
      </Container>
    );
  }

  if (isFinished) {
    const dailyStats = queueQuery.data?.dailyStats;
    const hasMoreBeyondDailyLimit =
      !isFilteredDeck &&
      Boolean(dailyStats) &&
      (dailyStats!.remainingNewAvailable > 0 ||
        dailyStats!.remainingReviewAvailable > 0);
    return (
      <Container maxW="2xl" py={20} textAlign="center">
        <Stack spacing={6} align="center">
          <Icon as={IconTrophy} boxSize={16} color="orange.400" />
          <Heading size="lg">Congratulations!</Heading>
          <Text color={secondaryText} fontSize="md">
            You have finished all due cards in this deck for now.
          </Text>
          {dailyStats && !isFilteredDeck && (
            <Text color={secondaryText} fontSize="sm">
              Today&apos;s limit: {dailyStats.newStudiedToday}/
              {dailyStats.newLimit} new
              {" • "}
              {dailyStats.reviewsStudiedToday}/{dailyStats.reviewLimit} review
              {dailyStats.suspendedCount > 0
                ? ` • ${dailyStats.suspendedCount} suspended`
                : ""}
            </Text>
          )}
          {buriedCount > 0 && (
            <HStack
              spacing={3}
              px={4}
              py={2.5}
              rounded="xl"
              borderWidth="1px"
              borderColor={barBorderColor}
            >
              <Text fontSize="sm" color={secondaryText}>
                {buriedCount} {buriedCount === 1 ? "card is" : "cards are"}{" "}
                buried until tomorrow.
              </Text>
              <Button
                size="sm"
                variant="outline"
                colorScheme="orange"
                isLoading={unburyDeckMutation.isLoading}
                onClick={() => void handleUnburyDeck()}
              >
                Unbury
              </Button>
            </HStack>
          )}
          <HStack spacing={3} flexWrap="wrap" justify="center">
            <Button
              leftIcon={<IconRefresh size={18} />}
              isLoading={queueQuery.isFetching}
              onClick={resetAndRefetchQueue}
            >
              Check Again
            </Button>
            {isFilteredDeck ? (
              <>
                <Button
                  variant="outline"
                  colorScheme="purple"
                  leftIcon={<IconRefresh size={18} />}
                  isLoading={rebuildFilteredMutation.isLoading}
                  onClick={() => void handleRebuildFiltered()}
                >
                  Rebuild
                </Button>
                <Button
                  variant="outline"
                  colorScheme="red"
                  leftIcon={<IconTrash size={18} />}
                  isLoading={emptyFilteredMutation.isLoading}
                  onClick={() => void handleEmptyFiltered()}
                >
                  Empty
                </Button>
              </>
            ) : (
              <>
                {hasMoreBeyondDailyLimit && (
                  <Button
                    variant="outline"
                    colorScheme="orange"
                    isLoading={queueQuery.isFetching}
                    onClick={() => {
                      blockedCachedDataRef.current =
                        utils.anki.getReviewQueue.getData({
                          studySetId,
                          timezoneOffsetMinutes,
                          ignoreDailyLimit: true,
                          limit: 25,
                        }) ?? undefined;
                      lastLoadedUpdatedAtRef.current = 0;
                      setSessionCounts(null);
                      setIgnoreDailyLimit(true);
                      setReviewStepCount(0);
                      setActiveCard(null);
                      setMainQueue([]);
                      setIntradayLearning([]);
                      setSessionInitialized(false);
                      setIsAnswerShown(false);
                    }}
                  >
                    Study More (
                    {(dailyStats?.remainingNewAvailable ?? 0) +
                      (dailyStats?.remainingReviewAvailable ?? 0)}
                    )
                  </Button>
                )}
                {isOwner && (
                  <Button
                    variant="outline"
                    colorScheme="purple"
                    leftIcon={<IconFilter size={18} />}
                    onClick={() => setCustomStudyModalOpen(true)}
                  >
                    Custom Study
                  </Button>
                )}
              </>
            )}
            <Button
              colorScheme="orange"
              onClick={() => router.push(`/${studySetId}`)}
            >
              Back to Deck
            </Button>
          </HStack>
        </Stack>

        {isOwner && customStudyModalOpen && (
          <AnkiCustomStudyModal
            isOpen={customStudyModalOpen}
            onClose={() => setCustomStudyModalOpen(false)}
            studySetId={studySetId}
            deckTitle={deckInfo?.title ?? ""}
            fsrsEnabled={deckOptions.schedulerAlgorithm === "fsrs"}
            currentNewLimit={dailyStats?.newLimit}
            currentReviewLimit={dailyStats?.reviewLimit}
            onCreated={(result) => {
              setCustomStudyModalOpen(false);
              if (result.studySetId && result.studySetId !== studySetId) {
                void router.push(`/${result.studySetId}/anki`);
              } else {
                resetAndRefetchQueue();
              }
            }}
          />
        )}
      </Container>
    );
  }

  if (!currentCard) {
    return (
      <Container maxW="3xl" py={20} textAlign="center">
        <Spinner size="xl" color="orange.400" />
        <Text mt={4} color={secondaryText}>
          Loading Anki review queue...
        </Text>
      </Container>
    );
  }

  return (
    <Container
      maxW="4xl"
      px={{ base: 3, sm: 6 }}
      pt={{ base: 2, md: 4 }}
      pb={0}
      h="calc(100dvh - 80px)"
      maxH="calc(100dvh - 80px)"
      overflow="hidden"
      display="flex"
      flexDirection="column"
    >
      {/* Header Bar */}
      <HStack
        flexShrink={0}
        pb={{ base: 2, md: 3 }}
        justify="space-between"
        align="center"
        flexWrap="wrap"
        gap={2}
      >
        <HStack spacing={2} minW={0}>
          <Button
            size="sm"
            variant="ghost"
            leftIcon={<IconArrowLeft size={16} />}
            onClick={() => router.push(`/${studySetId}`)}
          >
            <Box as="span" display={{ base: "none", sm: "inline" }}>
              Back to Deck
            </Box>
            <Box as="span" display={{ base: "inline", sm: "none" }}>
              Deck
            </Box>
          </Button>
          {isFilteredDeck && (
            <Badge colorScheme="purple" variant="solid" rounded="md" px={2}>
              Filtered
            </Badge>
          )}
          {currentCard?.studySetId &&
            currentCard.studySetId !== studySetId &&
            currentCard.deckName && (
              <HStack
                spacing={1.5}
                minW={0}
                maxW={{ base: "220px", sm: "360px" }}
              >
                {deckInfo?.title && (
                  <>
                    <Text
                      fontSize="xs"
                      fontWeight={600}
                      color={secondaryText}
                      noOfLines={1}
                    >
                      {getDeckShortName(deckInfo.title)}
                    </Text>
                    <Text fontSize="xs" color={secondaryText}>
                      ›
                    </Text>
                  </>
                )}
                <Badge
                  colorScheme="purple"
                  variant="subtle"
                  px={2}
                  py={0.5}
                  rounded="md"
                  fontSize="xs"
                  maxW="180px"
                  noOfLines={1}
                  flexShrink={0}
                >
                  {currentCard.deckName}
                </Badge>
              </HStack>
            )}
        </HStack>

        {/* Anki Review Counters + Actions */}
        <HStack
          spacing={{ base: 1, sm: 2 }}
          flexWrap="wrap"
          justify="flex-end"
        >
          <Badge
            colorScheme="blue"
            px={{ base: 1.5, sm: 2.5 }}
            py={1}
            rounded="md"
            fontSize={{ base: "2xs", sm: "sm" }}
          >
            New: {counts.new}
          </Badge>
          <Badge
            colorScheme="red"
            px={{ base: 1.5, sm: 2.5 }}
            py={1}
            rounded="md"
            fontSize={{ base: "2xs", sm: "sm" }}
          >
            Learn: {counts.learn}
          </Badge>
          <Badge
            colorScheme="green"
            px={{ base: 1.5, sm: 2.5 }}
            py={1}
            rounded="md"
            fontSize={{ base: "2xs", sm: "sm" }}
          >
            Review: {counts.review}
          </Badge>

          <StudyTimerBadge
            cardKey={`${currentCard.termId}-${reviewStepCount}`}
            showTimer={deckOptions.showTimer}
            capAnswerTimeSecs={deckOptions.capAnswerTimeSecs}
          />

          <Tooltip label="Statistics">
            <IconButton
              aria-label="Anki Statistics"
              icon={<IconChartBar size={17} />}
              size="sm"
              variant="ghost"
              rounded="lg"
              display={{ base: "none", sm: "inline-flex" }}
              onClick={() => setStatsModalOpen(true)}
            />
          </Tooltip>

          {isOwner && !isFilteredDeck && (
            <Tooltip label="Deck Options">
              <IconButton
                aria-label="Deck Options"
                icon={<IconSettings size={17} />}
                size="sm"
                variant="ghost"
                rounded="lg"
                display={{ base: "none", sm: "inline-flex" }}
                onClick={() => setOptionsModalOpen(true)}
              />
            </Tooltip>
          )}

          <Tooltip label="Replay audio (R)">
            <IconButton
              aria-label="Replay audio"
              icon={<IconVolume size={17} />}
              size="sm"
              variant="ghost"
              rounded="lg"
              onClick={() => setReplaySignal((s) => s + 1)}
            />
          </Tooltip>

          {undoStack.length > 0 && (
            <Tooltip label="Undo last review (Ctrl+Z)">
              <IconButton
                aria-label="Undo last review"
                icon={<IconArrowBackUp size={17} />}
                size="sm"
                variant="ghost"
                rounded="lg"
                onClick={handleUndo}
              />
            </Tooltip>
          )}

          {isOwner && currentCard && (
            <Tooltip label="Edit card (E)">
              <IconButton
                aria-label="Edit card"
                icon={<IconEdit size={17} />}
                size="sm"
                variant="outline"
                rounded="lg"
                display={{ base: "none", sm: "inline-flex" }}
                onClick={() => setEditModalOpen(true)}
              />
            </Tooltip>
          )}

          <Menu placement="bottom-end" isLazy>
            <MenuButton
              as={IconButton}
              aria-label="More study actions"
              icon={<IconDotsVertical size={17} />}
              size="sm"
              variant="ghost"
              rounded="lg"
            />
            <MenuList fontSize="sm" zIndex={30}>
              <MenuItem
                icon={<IconInfoCircle size={15} />}
                command="I"
                onClick={() => setCardInfoModalOpen(true)}
              >
                Card Info
              </MenuItem>
              <MenuItem
                icon={<IconEyeOff size={15} />}
                command="-"
                onClick={() => handleBuryOrSuspend("bury", "card")}
              >
                Bury Card
              </MenuItem>
              <MenuItem
                icon={<IconEyeOff size={15} />}
                command="="
                onClick={() => handleBuryOrSuspend("bury", "note")}
              >
                Bury Note
              </MenuItem>
              <MenuItem
                icon={<IconBan size={15} />}
                command="@"
                onClick={() => handleBuryOrSuspend("suspend", "card")}
              >
                Suspend Card
              </MenuItem>
              <MenuItem
                icon={<IconBan size={15} />}
                command="!"
                onClick={() => handleBuryOrSuspend("suspend", "note")}
              >
                Suspend Note
              </MenuItem>
              <MenuDivider />
              <MenuItem
                icon={<IconChartBar size={15} />}
                onClick={() => setStatsModalOpen(true)}
              >
                Statistics
              </MenuItem>
              {isOwner && !isFilteredDeck && (
                <MenuItem
                  icon={<IconSettings size={15} />}
                  onClick={() => setOptionsModalOpen(true)}
                >
                  Deck Options
                </MenuItem>
              )}
              {isOwner && currentCard && (
                <MenuItem
                  icon={<IconEdit size={15} />}
                  command="E"
                  onClick={() => setEditModalOpen(true)}
                >
                  Edit Card
                </MenuItem>
              )}
            </MenuList>
          </Menu>
        </HStack>
      </HStack>

      {/* Scrollable Card Pane */}
      <Box
        ref={cardScrollRef}
        flex="1"
        minH={0}
        overflowY="auto"
        overscrollBehavior="contain"
        pb={{ base: 4, md: 6 }}
      >
        {currentCard && (
          <AnkiCard
            key={`${currentCard.termId}-${reviewStepCount}`}
            frontHtml={currentCard.word}
            backHtml={currentCard.definition}
            assetUrl={currentCard.assetUrl}
            customCss={activeCardTemplate?.css}
            replaySignal={replaySignal}
            disableAutoPlay={deckOptions.disableAutoplay}
            isAnswerShown={isAnswerShown}
            onFlip={handleShowAnswer}
            answerRef={answerRef}
          />
        )}
      </Box>

      {/* Docked Bottom Action Controls */}
      <Box
        flexShrink={0}
        bg={stickyBg}
        backdropFilter="blur(12px)"
        borderTopWidth="1px"
        borderColor={barBorderColor}
        pt={{ base: 2.5, md: 3 }}
        pb={{ base: "max(12px, env(safe-area-inset-bottom))", md: 4 }}
        mx={{ base: -3, sm: 0 }}
        px={{ base: 3, sm: 0 }}
      >
        {!isAnswerShown ? (
          <Button
            w="full"
            h={{ base: "50px", md: "54px" }}
            colorScheme="orange"
            fontSize="md"
            fontWeight={700}
            rounded="xl"
            onClick={handleShowAnswer}
          >
            Show Answer
            <Box as="span" display={{ base: "none", sm: "inline" }} ml={1}>
              (Space)
            </Box>
          </Button>
        ) : (
          currentCard && (
            <AnkiRatingBar
              estimates={currentCard.estimates}
              onRate={handleRate}
              schedulerAlgorithm={
                (optionsByDeckId[cardStudySetId] ?? deckOptions)
                  .schedulerAlgorithm
              }
            />
          )
        )}
      </Box>

      {isOwner && currentCard && editModalOpen && (
        <AnkiCardEditorModal
          isOpen={editModalOpen}
          onClose={() => setEditModalOpen(false)}
          studySetId={cardStudySetId}
          deckTemplate={activeCardTemplate}
          card={{
            termId: currentCard.termId,
            word: currentCard.word,
            definition: currentCard.definition,
            wordRichText: currentCard.wordRichText,
            assetUrl: currentCard.assetUrl,
          }}
          onSaved={(updated) => {
            const patchCard = (c: SessionCard) =>
              c.termId === updated.id
                ? {
                    ...c,
                    word: updated.word,
                    definition: updated.definition,
                    wordRichText: updated.wordRichText,
                    assetUrl: updated.assetUrl,
                  }
                : c;
            setActiveCard((prev) => (prev ? patchCard(prev) : prev));
            setMainQueue((prev) => prev.map(patchCard));
            setIntradayLearning((prev) => prev.map(patchCard));
            if (cardStudySetId !== studySetId) {
              void utils.anki.getReviewQueue.invalidate({ studySetId });
            }
            broadcastSync("quiz", studySetId);
          }}
        />
      )}

      {cardInfoModalOpen && currentCard && (
        <AnkiCardInfoModal
          isOpen={cardInfoModalOpen}
          onClose={() => setCardInfoModalOpen(false)}
          studySetId={cardStudySetId}
          termId={currentCard.termId}
        />
      )}

      {isOwner && optionsModalOpen && (
        <AnkiDeckOptionsModal
          isOpen={optionsModalOpen}
          onClose={() => setOptionsModalOpen(false)}
          studySetId={studySetId}
          initialOptions={deckOptions}
          initialPresetId={deckInfo?.ankiConfigPresetId ?? null}
          dayKey={queueQuery.data?.dailyStats?.dayKey}
          newStudiedToday={queueQuery.data?.dailyStats?.newStudiedToday ?? 0}
          reviewsStudiedToday={
            queueQuery.data?.dailyStats?.reviewsStudiedToday ?? 0
          }
          hasSubdecks={Boolean(queueQuery.data?.subdecks?.length)}
          onSaved={() => {
            blockedCachedDataRef.current = queueQuery.data ?? undefined;
            setSessionInitialized(false);
            setActiveCard(null);
            setMainQueue([]);
            setIntradayLearning([]);
            setIsAnswerShown(false);
            setSessionCounts(null);
            lastLoadedUpdatedAtRef.current = 0;
            void utils.anki.getReviewQueue.invalidate({ studySetId });
            broadcastSync("quiz", studySetId);
          }}
        />
      )}

      {statsModalOpen && (
        <AnkiStatsModal
          isOpen={statsModalOpen}
          onClose={() => setStatsModalOpen(false)}
          studySetId={studySetId}
        />
      )}
    </Container>
  );
};

export default AnkiStudyView;
