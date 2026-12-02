import dynamic from "next/dynamic";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/router";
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
  IconChartBar,
  IconClock,
  IconDotsVertical,
  IconEdit,
  IconRefresh,
  IconSettings,
  IconTrophy,
  IconVolume,
} from "@tabler/icons-react";
import { getDeckShortName } from "@pno/lib/src/anki/deck-tree";
import { parseAnkiDeckTemplate } from "@pno/lib/src/anki/presets";
import {
  calculateNextSchedule,
  deckOptionsToScheduleConfig,
  DEFAULT_SCHEDULE_CONFIG,
  getIntervalEstimateLabel,
  resolveDeckOptions,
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
  step: number;
  interval: number;
  easeFactor: number;
  reps: number;
  lapses: number;
  due: Date | string;
  estimates: {
    again: string;
    hard: string;
    good: string;
    easy: string;
  };
}

function pickNextV3Card(
  pool: SessionCard[],
  nowMs: number,
  learnAheadMinutes: number,
  options?: Pick<AnkiDeckOptions, "newMix" | "interdayLearnMix">,
): { active: SessionCard | null; remaining: SessionCard[] } {
  if (pool.length === 0) {
    return { active: null, remaining: [] };
  }

  const dueIntradayLearn: SessionCard[] = [];
  const dueDayLearn: SessionCard[] = [];
  const review: SessionCard[] = [];
  const newCards: SessionCard[] = [];
  const waitingLearn: SessionCard[] = [];

  for (const card of pool) {
    const dueMs = new Date(card.due).getTime();
    if (card.queue === "Learning") {
      if (dueMs <= nowMs) {
        dueIntradayLearn.push(card);
      } else {
        waitingLearn.push(card);
      }
    } else if (card.queue === "DayLearn") {
      if (dueMs <= nowMs) {
        dueDayLearn.push(card);
      }
    } else if (card.queue === "Review") {
      review.push(card);
    } else if (card.queue === "New") {
      newCards.push(card);
    }
  }

  dueIntradayLearn.sort(
    (a, b) => new Date(a.due).getTime() - new Date(b.due).getTime(),
  );
  dueDayLearn.sort(
    (a, b) => new Date(a.due).getTime() - new Date(b.due).getTime(),
  );
  waitingLearn.sort(
    (a, b) => new Date(a.due).getTime() - new Date(b.due).getTime(),
  );

  let chosen: SessionCard | null = null;
  if (dueIntradayLearn.length > 0) {
    chosen = dueIntradayLearn[0]!;
  } else if (
    options?.interdayLearnMix === "before_reviews" &&
    dueDayLearn.length > 0
  ) {
    chosen = dueDayLearn[0]!;
  } else if (options?.newMix === "before_reviews" && newCards.length > 0) {
    chosen = newCards[0]!;
  } else if (review.length > 0) {
    chosen = review[0]!;
  } else if (dueDayLearn.length > 0) {
    chosen = dueDayLearn[0]!;
  } else if (newCards.length > 0) {
    chosen = newCards[0]!;
  } else if (waitingLearn.length > 0) {
    const nextLearn = waitingLearn[0]!;
    const learnAheadMs = learnAheadMinutes * 60 * 1000;
    if (new Date(nextLearn.due).getTime() <= nowMs + learnAheadMs) {
      chosen = nextLearn;
    }
  }

  if (!chosen) {
    return { active: null, remaining: [] };
  }

  return {
    active: chosen,
    remaining: pool.filter((c) => c.termId !== chosen!.termId),
  };
}

function countPool(
  active: SessionCard | null,
  remaining: SessionCard[],
): { new: number; learn: number; review: number } {
  let newCount = 0;
  let learnCount = 0;
  let reviewCount = 0;
  const all = active ? [active, ...remaining] : remaining;
  for (const c of all) {
    if (c.queue === "New") newCount += 1;
    else if (c.queue === "Review") reviewCount += 1;
    else if (c.queue === "Learning" || c.queue === "DayLearn") learnCount += 1;
  }
  return { new: newCount, learn: learnCount, review: reviewCount };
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
  const toast = useToast();

  const [reviewStepCount, setReviewStepCount] = useState(0);
  const [isAnswerShown, setIsAnswerShown] = useState(false);
  const [activeCard, setActiveCard] = useState<SessionCard | null>(null);
  const [remainingCards, setRemainingCards] = useState<SessionCard[]>([]);
  const [sessionInitialized, setSessionInitialized] = useState(false);
  const [pendingSettled, setPendingSettled] = useState(
    () => !hasPendingAnkiMutations(studySetId),
  );
  const [ignoreDailyLimit, setIgnoreDailyLimit] = useState(false);
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [optionsModalOpen, setOptionsModalOpen] = useState(false);
  const [statsModalOpen, setStatsModalOpen] = useState(false);
  const [replaySignal, setReplaySignal] = useState(0);
  const [sessionCounts, setSessionCounts] = useState<{
    new: number;
    learn: number;
    review: number;
  } | null>(null);
  const [inFlightSubmitCount, setInFlightSubmitCount] = useState(0);
  const [undoStack, setUndoStack] = useState<
    Array<{
      ratedCard: SessionCard;
      prevBucket: "new" | "learn" | "review";
      addedLearn: boolean;
      undoData: {
        termId: string;
        studySetId: string;
        reviewLogId: string;
        hadPreviousSchedule: boolean;
        previousSchedule: {
          queue: AnkiQueue;
          step: number;
          interval: number;
          easeFactor: number;
          reps: number;
          lapses: number;
          due: Date;
          lastReviewedAt: Date | null;
        } | null;
      };
    }>
  >([]);
  const cardShownAtRef = useRef<number>(Date.now());
  const answerShownAtRef = useRef<number>(0);
  const lastRatedStepRef = useRef<number>(-1);
  const undoInFlightRef = useRef<boolean>(false);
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
  const isOwner = Boolean(deckInfo?.isOwner);

  // Reset local session state whenever navigating between decks and wait for any pending mutations
  useEffect(() => {
    sessionEpochRef.current += 1;
    const epoch = sessionEpochRef.current;
    sessionStudySetIdRef.current = studySetId;

    hasReviewedRef.current = false;
    undoInFlightRef.current = false;
    lastRatedStepRef.current = -1;
    answerShownAtRef.current = 0;
    prefetchInFlightRef.current = false;

    setReviewStepCount(0);
    setIsAnswerShown(false);
    setActiveCard(null);
    setRemainingCards([]);
    setSessionInitialized(false);
    setIgnoreDailyLimit(false);
    setEditModalOpen(false);
    setOptionsModalOpen(false);
    setStatsModalOpen(false);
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
      const picked = pickNextV3Card(
        queueQuery.data.cards as SessionCard[],
        Date.now(),
        opts.learnAheadMinutes,
        opts,
      );
      setActiveCard(picked.active);
      setRemainingCards(picked.remaining);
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

  const submitReviewMutation = api.anki.submitReview.useMutation();
  const undoReviewMutation = api.anki.undoReview.useMutation();

  const currentCard = activeCard;
  const counts = useMemo(
    () => sessionCounts ?? countPool(activeCard, remainingCards),
    [sessionCounts, activeCard, remainingCards],
  );
  const totalRemainingSession = counts.new + counts.learn + counts.review;
  const isRefilling =
    sessionInitialized && currentCard === null && totalRemainingSession > 0;
  const isFinished =
    pendingSettled &&
    sessionStudySetIdRef.current === studySetId &&
    !queueQuery.isLoading &&
    !queueQuery.isFetching &&
    sessionInitialized &&
    currentCard === null &&
    totalRemainingSession === 0;

  const { isFetching: isQueueFetching, refetch: refetchQueue } = queueQuery;

  useEffect(() => {
    if (isRefilling && inFlightSubmitCount === 0 && !isQueueFetching) {
      blockedCachedDataRef.current = queueQuery.data ?? undefined;
      lastLoadedUpdatedAtRef.current = 0;
      setSessionInitialized(false);
      void refetchQueue();
    }
  }, [isRefilling, inFlightSubmitCount, isQueueFetching, refetchQueue, queueQuery.data]);

  // Background prefetch when remainingCards runs low so users don't hit a refill spinner
  useEffect(() => {
    const loadedPoolCount = remainingCards.length + (activeCard ? 1 : 0);
    if (
      !pendingSettled ||
      !sessionInitialized ||
      isFinished ||
      isQueueFetching ||
      inFlightSubmitCount > 0 ||
      prefetchInFlightRef.current ||
      remainingCards.length > 10 ||
      totalRemainingSession <= loadedPoolCount
    ) {
      return;
    }

    prefetchInFlightRef.current = true;
    const opEpoch = sessionEpochRef.current;
    void utils.client.anki.getReviewQueue
      .query(queueQueryInput)
      .then((res) => {
        if (!isMountedRef.current || sessionEpochRef.current !== opEpoch) {
          return;
        }
        const fetched = (res?.cards ?? []) as SessionCard[];
        if (fetched.length === 0) return;
        setRemainingCards((prev) => {
          const existingIds = new Set(prev.map((c) => c.termId));
          if (activeCard) existingIds.add(activeCard.termId);
          const additions = fetched.filter((c) => !existingIds.has(c.termId));
          return additions.length > 0 ? [...prev, ...additions] : prev;
        });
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
    remainingCards.length,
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
      hasReviewedRef.current = true;

      const now = new Date();
      const takenMillis = Math.min(
        Math.max(0, now.getTime() - cardShownAtRef.current),
        deckOptions.capAnswerTimeSecs * 1000,
      );

      setIsAnswerShown(false);

      const prevState: CardScheduleState = {
        queue: ratedCard.queue,
        step: ratedCard.step,
        interval: ratedCard.interval,
        easeFactor: ratedCard.easeFactor,
        reps: ratedCard.reps,
        lapses: ratedCard.lapses,
        due: new Date(ratedCard.due),
        lastReviewedAt: null,
      };
      const schedCfg = deckOptionsToScheduleConfig(
        deckOptions,
        timezoneOffsetMinutes,
        false,
      );
      const nextState = calculateNextSchedule(prevState, rating, now, schedCfg);
      const stayInIntradaySession = nextState.queue === "Learning";
      const prevBucket: "new" | "learn" | "review" =
        prevState.queue === "New"
          ? "new"
          : prevState.queue === "Review"
            ? "review"
            : "learn";

      const opEpoch = sessionEpochRef.current;
      const opStudySetId = studySetId;
      const targetStudySetId = ratedCard.studySetId ?? studySetId;
      const undoMeta = {
        ratedCard,
        prevBucket,
        addedLearn: stayInIntradaySession,
      };

      setInFlightSubmitCount((c) => c + 1);
      void enqueueSerializedAnkiMutation(
        [opStudySetId, targetStudySetId],
        ratedCard.termId,
        () =>
          submitReviewMutation.mutateAsync({
            studySetId: targetStudySetId,
            termId: ratedCard.termId,
            rating,
            takenMillis,
            timezoneOffsetMinutes,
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
                undoData: res.undoData,
              },
            ]);
          }
          if (res.schedule?.queue === "Suspended") {
            toast({
              title: "Card marked as Leech & suspended",
              description: `Forgotten ${res.schedule.lapses} times. You can review your deck in the hub anytime.`,
              status: "warning",
              duration: 4000,
              isClosable: true,
            });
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
              (stayInIntradaySession ? 1 : 0),
          ),
        };
      });

      const nextPool = stayInIntradaySession
        ? [
            ...remainingCards,
            {
              ...ratedCard,
              ...nextState,
              estimates: {
                again: getIntervalEstimateLabel(nextState, 1, now, schedCfg),
                hard: getIntervalEstimateLabel(nextState, 2, now, schedCfg),
                good: getIntervalEstimateLabel(nextState, 3, now, schedCfg),
                easy: getIntervalEstimateLabel(nextState, 4, now, schedCfg),
              },
            },
          ]
        : remainingCards;

      const picked = pickNextV3Card(
        nextPool,
        now.getTime(),
        deckOptions.learnAheadMinutes,
        deckOptions,
      );
      setActiveCard(picked.active);
      setRemainingCards(picked.remaining);
      setReviewStepCount((prev) => prev + 1);
    },
    [
      currentCard,
      reviewStepCount,
      deckOptions,
      remainingCards,
      studySetId,
      submitReviewMutation,
      timezoneOffsetMinutes,
      toast,
      utils,
    ],
  );

  const handleUndo = useCallback(() => {
    if (undoInFlightRef.current || undoStack.length === 0) return;
    undoInFlightRef.current = true;

    const opEpoch = sessionEpochRef.current;
    const opStudySetId = studySetId;
    const entry = undoStack[undoStack.length - 1]!;
    const snapshot = {
      undoStack,
      activeCard,
      remainingCards,
      sessionCounts,
      isAnswerShown,
      reviewStepCount,
    };

    // Apply optimistic UI restoration immediately
    setUndoStack((prev) => prev.slice(0, -1));
    setRemainingCards((prev) => {
      const filtered = prev.filter((c) => c.termId !== entry.ratedCard.termId);
      if (activeCard && activeCard.termId !== entry.ratedCard.termId) {
        return [activeCard, ...filtered];
      }
      return filtered;
    });
    setActiveCard(entry.ratedCard);
    setSessionCounts((prev) => {
      if (!prev) return prev;
      return {
        new: prev.new + (entry.prevBucket === "new" ? 1 : 0),
        review: prev.review + (entry.prevBucket === "review" ? 1 : 0),
        learn: Math.max(
          0,
          prev.learn +
            (entry.prevBucket === "learn" ? 1 : 0) -
            (entry.addedLearn ? 1 : 0),
        ),
      };
    });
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
        setRemainingCards(snapshot.remainingCards);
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
    activeCard,
    remainingCards,
    sessionCounts,
    isAnswerShown,
    reviewStepCount,
    undoReviewMutation,
    toast,
    utils.anki.getReviewQueue,
    utils.anki.getDeckTree,
    studySetId,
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
        statsModalOpen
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
    isOwner,
    handleShowAnswer,
    handleRate,
    handleUndo,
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
      const targetTop = scroller.scrollTop + (ansRect.top - containerRect.top) - 12;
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

  if (isFinished) {
    const dailyStats = queueQuery.data?.dailyStats;
    const hasMoreBeyondDailyLimit =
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
          {dailyStats && (
            <Text color={secondaryText} fontSize="sm">
              Today&apos;s limit: {dailyStats.newStudiedToday}/{dailyStats.newLimit} new
              {" • "}
              {dailyStats.reviewsStudiedToday}/{dailyStats.reviewLimit} review
              {dailyStats.suspendedCount > 0
                ? ` • ${dailyStats.suspendedCount} suspended`
                : ""}
            </Text>
          )}
          <HStack spacing={4} flexWrap="wrap" justify="center">
            <Button
              leftIcon={<IconRefresh size={18} />}
              isLoading={queueQuery.isFetching}
              onClick={() => {
                blockedCachedDataRef.current = queueQuery.data ?? undefined;
                lastLoadedUpdatedAtRef.current = 0;
                setSessionCounts(null);
                setReviewStepCount(0);
                setActiveCard(null);
                setRemainingCards([]);
                setSessionInitialized(false);
                setIsAnswerShown(false);
                void queueQuery.refetch();
              }}
            >
              Check Again
            </Button>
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
                  setRemainingCards([]);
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
          {currentCard?.studySetId &&
            currentCard.studySetId !== studySetId &&
            currentCard.deckName && (
              <HStack spacing={1.5} minW={0} maxW={{ base: "220px", sm: "360px" }}>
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

        {/* Anki Review Counters + Replay/Edit */}
        <HStack spacing={{ base: 1, sm: 2.5 }} flexWrap="wrap" justify="flex-end">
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

          {isOwner && (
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
              display={{ base: "inline-flex", sm: "none" }}
            />
            <MenuList fontSize="sm" zIndex={30}>
              <MenuItem
                icon={<IconChartBar size={15} />}
                onClick={() => setStatsModalOpen(true)}
              >
                Statistics
              </MenuItem>
              {isOwner && (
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
            setActiveCard((prev) =>
              prev && prev.termId === updated.id
                ? {
                    ...prev,
                    word: updated.word,
                    definition: updated.definition,
                    wordRichText: updated.wordRichText,
                    assetUrl: updated.assetUrl,
                  }
                : prev,
            );
            setRemainingCards((prev) =>
              prev.map((c) =>
                c.termId === updated.id
                  ? {
                      ...c,
                      word: updated.word,
                      definition: updated.definition,
                      wordRichText: updated.wordRichText,
                      assetUrl: updated.assetUrl,
                    }
                  : c,
              ),
            );
            if (cardStudySetId !== studySetId) {
              void utils.anki.getReviewQueue.invalidate({ studySetId });
            }
            broadcastSync("quiz", studySetId);
          }}
        />
      )}

      {isOwner && optionsModalOpen && (
        <AnkiDeckOptionsModal
          isOpen={optionsModalOpen}
          onClose={() => setOptionsModalOpen(false)}
          studySetId={studySetId}
          initialOptions={deckOptions}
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
            setRemainingCards([]);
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
