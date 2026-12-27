import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Badge,
  Box,
  Button,
  ButtonGroup,
  Card,
  CardBody,
  Divider,
  Flex,
  HStack,
  Heading,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalHeader,
  ModalOverlay,
  Radio,
  RadioGroup,
  SimpleGrid,
  Spinner,
  Stack,
  Table,
  Tbody,
  Td,
  Text,
  Th,
  Thead,
  Tooltip,
  Tr,
  useColorModeValue,
  useToast,
} from "@chakra-ui/react";
import { api } from "@pno/trpc";

export interface AnkiStatsModalProps {
  isOpen: boolean;
  onClose: () => void;
  studySetId?: string;
}

function formatDuration(ms: number): string {
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hrs}h ${remMins}m`;
}

interface SuspendedCardItem {
  termId: string;
  studySetId?: string;
  wordPreview: string;
  lapses: number;
  interval: number;
}

const SuspendedCardsSection = React.memo<{
  suspendedCards: SuspendedCardItem[];
  cardBg: string;
  barTrackBg: string;
  mutedText: string;
  pendingTermIds: Set<string>;
  onUnsuspend: (card: SuspendedCardItem) => void;
}>(({ suspendedCards, cardBg, barTrackBg, mutedText, pendingTermIds, onUnsuspend }) => {
  const [suspendedLimit, setSuspendedLimit] = useState<number>(20);

  if (suspendedCards.length === 0) return null;

  return (
    <Card bg={cardBg} borderWidth="1px" borderColor="yellow.400" rounded="xl">
      <CardBody>
        <Heading size="sm" mb={2}>
          Suspended / Leech Cards ({suspendedCards.length})
        </Heading>
        <Divider mb={3} />
        <Stack spacing={2}>
          {suspendedCards.slice(0, suspendedLimit).map((c) => (
            <HStack
              key={c.termId}
              justify="space-between"
              p={2}
              rounded="lg"
              bg={barTrackBg}
            >
              <Stack spacing={0} minW={0}>
                <Text fontSize="sm" fontWeight={600} noOfLines={1}>
                  {c.wordPreview}
                </Text>
                <Text fontSize="xs" color={mutedText}>
                  Lapses: {c.lapses} • Interval: {c.interval}d
                </Text>
              </Stack>
              <Button
                size="xs"
                colorScheme="orange"
                isLoading={pendingTermIds.has(c.termId)}
                isDisabled={pendingTermIds.has(c.termId)}
                onClick={() => onUnsuspend(c)}
              >
                Unsuspend
              </Button>
            </HStack>
          ))}
        </Stack>
        {suspendedCards.length > suspendedLimit && (
          <Button
            mt={3}
            size="sm"
            variant="outline"
            w="full"
            onClick={() => setSuspendedLimit((prev) => prev + 20)}
          >
            Show 20 more ({suspendedCards.length - suspendedLimit} remaining)
          </Button>
        )}
      </CardBody>
    </Card>
  );
});
SuspendedCardsSection.displayName = "SuspendedCardsSection";

export const AnkiStatsModal: React.FC<AnkiStatsModalProps> = ({
  isOpen,
  onClose,
  studySetId,
}) => {
  const toast = useToast();
  const utils = api.useUtils();
  const [scope, setScope] = useState<"deck" | "collection">(
    studySetId ? "deck" : "collection",
  );
  const [rangeDays, setRangeDays] = useState<number>(30);
  const [futureDueRange, setFutureDueRange] = useState<30 | 90 | 365>(30);
  const [reviewsMode, setReviewsMode] = useState<"count" | "time">("count");
  const [retentionFilter, setRetentionFilter] = useState<
    "all" | "young" | "mature"
  >("all");
  const [separateSuspendedBuried, setSeparateSuspendedBuried] = useState(true);

  useEffect(() => {
    if (isOpen) {
      setScope(studySetId ? "deck" : "collection");
    }
  }, [isOpen, studySetId]);

  const cardBg = useColorModeValue("white", "gray.800");
  const borderColor = useColorModeValue("gray.200", "gray.700");
  const mutedText = useColorModeValue("gray.600", "gray.400");
  const barTrackBg = useColorModeValue("gray.100", "gray.700");

  const timezoneOffsetMinutes = useMemo(
    () => new Date().getTimezoneOffset(),
    [],
  );

  const pendingTermIdsRef = useRef<Set<string>>(new Set());
  const [pendingTermIds, setPendingTermIds] = useState<Set<string>>(new Set());

  const statsInput = useMemo(
    () => ({
      studySetId: scope === "deck" ? studySetId : undefined,
      scope,
      rangeDays,
      timezoneOffsetMinutes,
    }),
    [studySetId, scope, rangeDays, timezoneOffsetMinutes],
  );

  const statsQuery = api.anki.getStats.useQuery(statsInput, {
    enabled: isOpen,
    trpc: { context: { skipBatch: true } },
  });

  const setSuspendedMutation = api.anki.setCardSuspended.useMutation({
    onMutate: async (vars) => {
      await utils.anki.getStats.cancel(statsInput);
      const prevStats = utils.anki.getStats.getData(statsInput);
      if (prevStats) {
        const nextSuspended = prevStats.suspendedCards.filter(
          (c) => c.termId !== vars.termId,
        );
        utils.anki.getStats.setData(statsInput, {
          ...prevStats,
          suspendedCards: nextSuspended,
          stats: {
            ...prevStats.stats,
            cardCounts: {
              ...prevStats.stats.cardCounts,
              suspended: Math.max(
                0,
                prevStats.stats.cardCounts.suspended -
                  (nextSuspended.length < prevStats.suspendedCards.length
                    ? 1
                    : 0),
              ),
            },
          },
        });
      }
      return { prevStats };
    },
    onSuccess: () => {
      toast({ title: "Card unsuspended", status: "success", duration: 1800 });
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prevStats) {
        utils.anki.getStats.setData(statsInput, ctx.prevStats);
      }
      toast({
        title: "Failed to unsuspend card",
        description: err.message,
        status: "error",
        duration: 3000,
      });
    },
    onSettled: (_data, _err, vars) => {
      pendingTermIdsRef.current.delete(vars.termId);
      setPendingTermIds(new Set(pendingTermIdsRef.current));
      void Promise.all([
        utils.anki.getStats.invalidate(),
        utils.anki.getReviewQueue.invalidate(),
        utils.anki.getDeckTree.invalidate(),
        utils.anki.browseCards.invalidate(),
      ]);
    },
  });

  const handleUnsuspend = React.useCallback(
    (c: SuspendedCardItem) => {
      if (pendingTermIdsRef.current.has(c.termId)) {
        return;
      }
      pendingTermIdsRef.current.add(c.termId);
      setPendingTermIds(new Set(pendingTermIdsRef.current));
      setSuspendedMutation.mutate({
        studySetId: c.studySetId ?? studySetId ?? "",
        termId: c.termId,
        suspended: false,
      });
    },
    [setSuspendedMutation, studySetId],
  );

  const stats = statsQuery.data?.stats;
  const suspendedCards = statsQuery.data?.suspendedCards ?? [];
  const isFsrsDeck = statsQuery.data?.schedulerAlgorithm === "fsrs";
  const desiredRetention =
    statsQuery.data?.desiredRetention ?? stats?.fsrs?.desiredRetention ?? 0.9;

  const futureDueSeries = useMemo(() => {
    if (!stats) return [];
    const sliced = stats.futureDue.days.slice(0, futureDueRange);
    let cumulative = stats.futureDue.backlog;
    return sliced.map((d) => {
      cumulative += d.count;
      return { ...d, cumulative };
    });
  }, [stats, futureDueRange]);

  const maxFuture = useMemo(() => {
    if (futureDueSeries.length === 0) return 1;
    return Math.max(1, ...futureDueSeries.map((d) => d.count));
  }, [futureDueSeries]);

  const maxFsrsStability = useMemo(() => {
    if (!stats?.fsrs) return 1;
    return Math.max(1, ...stats.fsrs.stability.buckets.map((b) => b.count));
  }, [stats]);

  const maxFsrsDifficulty = useMemo(() => {
    if (!stats?.fsrs) return 1;
    return Math.max(1, ...stats.fsrs.difficulty.buckets.map((b) => b.count));
  }, [stats]);

  const maxFsrsRetrievability = useMemo(() => {
    if (!stats?.fsrs) return 1;
    return Math.max(
      1,
      ...stats.fsrs.retrievability.buckets.map((b) => b.count),
    );
  }, [stats]);

  const maxReviewsDay = useMemo(() => {
    if (!stats) return 1;
    return Math.max(
      1,
      ...stats.reviews.days.map((d) =>
        reviewsMode === "count"
          ? d.learn + d.relearn + d.young + d.mature
          : Math.round((d.learnMs + d.relearnMs + d.youngMs + d.matureMs) / 60000),
      ),
    );
  }, [stats, reviewsMode]);

  const maxHourTotal = useMemo(() => {
    if (!stats) return 1;
    return Math.max(1, ...stats.hours.map((h) => h.total));
  }, [stats]);

  const maxIntervalBucket = useMemo(() => {
    if (!stats) return 1;
    return Math.max(1, ...stats.intervals.buckets.map((b) => b.count));
  }, [stats]);

  const maxEaseBucket = useMemo(() => {
    if (!stats) return 1;
    return Math.max(1, ...stats.eases.buckets.map((b) => b.count));
  }, [stats]);

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      size={{ base: "full", md: "6xl" }}
      scrollBehavior="inside"
    >
      <ModalOverlay />
      <ModalContent>
        <ModalHeader>
          <Flex
            justify="space-between"
            align="center"
            flexWrap="wrap"
            gap={3}
            pr={8}
          >
            <Stack spacing={0}>
              <Text fontWeight={800}>Anki Statistics</Text>
              {statsQuery.data?.deckTitle && (
                <Text fontSize="xs" color={mutedText} fontWeight={500}>
                  {statsQuery.data.deckTitle}
                </Text>
              )}
            </Stack>
            <HStack spacing={2} flexWrap="wrap">
              {studySetId && (
                <ButtonGroup size="xs" isAttached variant="outline">
                  <Button
                    colorScheme={scope === "deck" ? "purple" : "gray"}
                    variant={scope === "deck" ? "solid" : "outline"}
                    onClick={() => setScope("deck")}
                  >
                    This Deck
                  </Button>
                  <Button
                    colorScheme={scope === "collection" ? "purple" : "gray"}
                    variant={scope === "collection" ? "solid" : "outline"}
                    onClick={() => setScope("collection")}
                  >
                    All Decks
                  </Button>
                </ButtonGroup>
              )}
              <ButtonGroup size="xs" isAttached variant="outline">
                {[
                  { label: "1 month", value: 30 },
                  { label: "3 months", value: 90 },
                  { label: "1 year", value: 365 },
                  { label: "All time", value: 0 },
                ].map((opt) => (
                  <Button
                    key={opt.value}
                    colorScheme={rangeDays === opt.value ? "orange" : "gray"}
                    variant={rangeDays === opt.value ? "solid" : "outline"}
                    onClick={() => setRangeDays(opt.value)}
                  >
                    {opt.label}
                  </Button>
                ))}
              </ButtonGroup>
            </HStack>
          </Flex>
        </ModalHeader>
        <ModalCloseButton rounded="full" top={3.5} right={3.5} />

        <ModalBody pb={8}>
          {statsQuery.isLoading || !stats ? (
            <Flex justify="center" py={16} align="center" gap={3}>
              <Spinner color="orange.400" />
              <Text color={mutedText}>Calculating Anki statistics...</Text>
            </Flex>
          ) : (
            <Stack spacing={5}>
              {/* Row 1: Today + Card Counts */}
              <SimpleGrid columns={{ base: 1, lg: 2 }} spacing={4}>
                {/* Today */}
                <Card bg={cardBg} borderWidth="1px" borderColor={borderColor} rounded="xl">
                  <CardBody>
                    <Heading size="sm" mb={2}>
                      Today
                    </Heading>
                    {stats.today.answerCount === 0 ? (
                      <Text fontSize="sm" color={mutedText}>
                        No cards studied today yet.
                      </Text>
                    ) : (
                      <Stack spacing={2} fontSize="sm">
                        <Text>
                          Studied <b>{stats.today.answerCount}</b> cards in{" "}
                          <b>{formatDuration(stats.today.answerMillis)}</b> today (
                          <b>{stats.today.avgSecs}s</b>/card)
                        </Text>
                        <Text color={mutedText}>
                          Again: <b>{stats.today.answerCount - stats.today.correctCount}</b>{" "}
                          • Correct:{" "}
                          <b>
                            {stats.today.correctCount}/{stats.today.answerCount} (
                            {stats.today.correctPct ?? 0}%)
                          </b>
                        </Text>
                        <HStack spacing={2} flexWrap="wrap">
                          <Badge colorScheme="red">Learn: {stats.today.learnCount}</Badge>
                          <Badge colorScheme="green">Review: {stats.today.reviewCount}</Badge>
                          <Badge colorScheme="orange">
                            Relearn: {stats.today.relearnCount}
                          </Badge>
                          {stats.today.matureCount > 0 && (
                            <Badge colorScheme="teal">
                              Mature: {stats.today.matureCorrect}/{stats.today.matureCount}
                            </Badge>
                          )}
                        </HStack>
                      </Stack>
                    )}
                  </CardBody>
                </Card>

                {/* Card Counts (Anki Pie Chart) */}
                <Card bg={cardBg} borderWidth="1px" borderColor={borderColor} rounded="xl">
                  <CardBody>
                    <Flex justify="space-between" align="center" mb={2} flexWrap="wrap" gap={2}>
                      <Heading size="sm">Card Counts</Heading>
                      <Button
                        size="xs"
                        variant={separateSuspendedBuried ? "solid" : "outline"}
                        colorScheme="blue"
                        onClick={() =>
                          setSeparateSuspendedBuried((prev) => !prev)
                        }
                      >
                        {separateSuspendedBuried
                          ? "Showing suspended/buried"
                          : "Hiding suspended/buried"}
                      </Button>
                    </Flex>
                    {(() => {
                      const segments = [
                        { label: "New", v: stats.cardCounts.newCards, c: "#3182CE" },
                        { label: "Learning", v: stats.cardCounts.learn, c: "#DD6B20" },
                        { label: "Relearning", v: stats.cardCounts.relearn, c: "#E53E3E" },
                        { label: "Young", v: stats.cardCounts.young, c: "#68D391" },
                        { label: "Mature", v: stats.cardCounts.mature, c: "#2F855A" },
                        ...(separateSuspendedBuried
                          ? [
                              {
                                label: "Suspended",
                                v: stats.cardCounts.suspended,
                                c: "#ECC94B",
                              },
                              {
                                label: "Buried",
                                v: stats.cardCounts.buried ?? 0,
                                c: "#A0AEC0",
                              },
                            ]
                          : []),
                      ];
                      const pieTotal = segments.reduce((sum, s) => sum + s.v, 0);
                      const radius = 58;
                      const cx = 68;
                      const cy = 68;
                      let startAngle = -Math.PI / 2;
                      const slices = segments
                        .filter((s) => s.v > 0)
                        .map((s) => {
                          const angle = (s.v / Math.max(1, pieTotal)) * Math.PI * 2;
                          const endAngle = startAngle + angle;
                          const largeArc = angle > Math.PI ? 1 : 0;
                          const x1 = cx + radius * Math.cos(startAngle);
                          const y1 = cy + radius * Math.sin(startAngle);
                          const x2 = cx + radius * Math.cos(endAngle);
                          const y2 = cy + radius * Math.sin(endAngle);
                          const isFullCircle = angle >= Math.PI * 2 - 1e-4;
                          const d = isFullCircle
                            ? ""
                            : `M ${cx} ${cy} L ${x1} ${y1} A ${radius} ${radius} 0 ${largeArc} 1 ${x2} ${y2} Z`;
                          startAngle = endAngle;
                          return { ...s, d, isFullCircle };
                        });

                      return (
                        <Flex
                          direction={{ base: "column", sm: "row" }}
                          align="center"
                          gap={5}
                          mt={1}
                        >
                          <Box w="136px" h="136px" flexShrink={0}>
                            <svg
                              width="136"
                              height="136"
                              viewBox="0 0 136 136"
                              role="img"
                              aria-label="Card counts pie chart"
                            >
                              {pieTotal === 0 ? (
                                <circle
                                  cx={cx}
                                  cy={cy}
                                  r={radius}
                                  fill="rgba(160,174,192,0.2)"
                                />
                              ) : (
                                slices.map((slice) =>
                                  slice.isFullCircle ? (
                                    <circle
                                      key={slice.label}
                                      cx={cx}
                                      cy={cy}
                                      r={radius}
                                      fill={slice.c}
                                    >
                                      <title>
                                        {slice.label}: {slice.v} (100%)
                                      </title>
                                    </circle>
                                  ) : (
                                    <path key={slice.label} d={slice.d} fill={slice.c}>
                                      <title>
                                        {slice.label}: {slice.v} (
                                        {((slice.v / pieTotal) * 100).toFixed(1)}%)
                                      </title>
                                    </path>
                                  ),
                                )
                              )}
                            </svg>
                          </Box>
                          <Stack spacing={1} flex="1" w="full" fontSize="xs">
                            {segments.map((seg) => (
                              <HStack key={seg.label} justify="space-between">
                                <HStack spacing={2}>
                                  <Box w={2.5} h={2.5} rounded="sm" bg={seg.c} />
                                  <Text>{seg.label}</Text>
                                </HStack>
                                <HStack spacing={3}>
                                  <Text fontWeight={700} minW="36px" textAlign="right">
                                    {seg.v.toLocaleString()}
                                  </Text>
                                  <Text color={mutedText} minW="44px" textAlign="right">
                                    {pieTotal > 0
                                      ? `${((seg.v / pieTotal) * 100).toFixed(1)}%`
                                      : "0%"}
                                  </Text>
                                </HStack>
                              </HStack>
                            ))}
                            <HStack
                              justify="space-between"
                              pt={1}
                              mt={0.5}
                              borderTopWidth="1px"
                              borderColor={borderColor}
                              fontWeight={700}
                            >
                              <Text>Total</Text>
                              <Text>{pieTotal.toLocaleString()}</Text>
                            </HStack>
                          </Stack>
                        </Flex>
                      );
                    })()}
                  </CardBody>
                </Card>
              </SimpleGrid>

              {/* Row 2: Calendar Heatmap */}
              <Card bg={cardBg} borderWidth="1px" borderColor={borderColor} rounded="xl">
                <CardBody>
                  <Flex justify="space-between" align="center" flexWrap="wrap" gap={2} mb={3}>
                    <Heading size="sm">Calendar (Last 26 Weeks)</Heading>
                    <HStack spacing={4} fontSize="xs" color={mutedText} flexWrap="wrap">
                      <Text>
                        Days studied:{" "}
                        <b>
                          {Math.round(
                            (stats.calendar.daysStudied /
                              Math.max(1, stats.calendar.totalDays)) *
                              100,
                          )}
                          %
                        </b>{" "}
                        ({stats.calendar.daysStudied}/{stats.calendar.totalDays})
                      </Text>
                      <Text>
                        Daily average: <b>{stats.calendar.dailyAverage}</b>
                      </Text>
                      <Text>
                        Streak: <b>{stats.calendar.currentStreak}d</b> (Best:{" "}
                        {stats.calendar.longestStreak}d)
                      </Text>
                    </HStack>
                  </Flex>

                  <HStack align="flex-start" spacing={2} overflowX="auto" pb={1}>
                    <Stack spacing="3px" fontSize="9px" color={mutedText} lineHeight="12px" pt="0">
                      {["S", "M", "T", "W", "T", "F", "S"].map((lbl, idx) => (
                        <Text key={idx} h="12px" textAlign="center" w="10px">
                          {lbl}
                        </Text>
                      ))}
                    </Stack>
                    <Box
                      display="grid"
                      gridTemplateRows="repeat(7, 12px)"
                      gridAutoFlow="column"
                      gap="3px"
                      w="max-content"
                    >
                      {stats.calendar.days.map((d) => {
                        const colors = [
                          "var(--chakra-colors-blackAlpha-100)",
                          "#9ecae1",
                          "#4292c6",
                          "#2171b5",
                          "#084594",
                        ];
                        return (
                          <Tooltip
                            key={d.dateKey}
                            label={`${d.dateKey}: ${d.count} reviews`}
                            fontSize="xs"
                          >
                            <Box
                              w="12px"
                              h="12px"
                              rounded="2px"
                              bg={colors[d.level]}
                              _dark={{
                                bg:
                                  d.level === 0
                                    ? "whiteAlpha.100"
                                    : colors[d.level],
                              }}
                            />
                          </Tooltip>
                        );
                      })}
                    </Box>
                  </HStack>
                </CardBody>
              </Card>

              {/* Row 3: Future Due + Reviews */}
              <SimpleGrid columns={{ base: 1, lg: 2 }} spacing={4}>
                {/* Future Due */}
                <Card bg={cardBg} borderWidth="1px" borderColor={borderColor} rounded="xl">
                  <CardBody>
                    <Flex justify="space-between" align="center" mb={2} flexWrap="wrap" gap={2}>
                      <HStack spacing={2}>
                        <Heading size="sm">Future Due</Heading>
                        {stats.futureDue.backlog > 0 && (
                          <Badge colorScheme="red">
                            Backlog: {stats.futureDue.backlog}
                          </Badge>
                        )}
                      </HStack>
                      <HStack spacing={2} flexWrap="wrap">
                        <Text fontSize="xs" color={mutedText}>
                          Avg: <b>{stats.futureDue.averageDue}</b>/day • Load:{" "}
                          <b>{stats.futureDue.dailyLoad}</b>
                        </Text>
                        <ButtonGroup size="xs" isAttached variant="outline">
                          {(
                            [
                              { label: "1 mo", value: 30 },
                              { label: "3 mo", value: 90 },
                              { label: "1 yr", value: 365 },
                            ] as const
                          ).map((opt) => (
                            <Button
                              key={opt.value}
                              colorScheme={
                                futureDueRange === opt.value ? "green" : "gray"
                              }
                              variant={
                                futureDueRange === opt.value
                                  ? "solid"
                                  : "outline"
                              }
                              onClick={() => setFutureDueRange(opt.value)}
                            >
                              {opt.label}
                            </Button>
                          ))}
                        </ButtonGroup>
                      </HStack>
                    </Flex>

                    <Box overflowX="auto">
                      <Flex
                        align="flex-end"
                        h="130px"
                        gap={futureDueSeries.length > 90 ? "1px" : "2px"}
                        pt={2}
                        minW={
                          futureDueSeries.length > 90
                            ? `${futureDueSeries.length * 3}px`
                            : "full"
                        }
                        borderBottomWidth="1px"
                        borderColor={borderColor}
                      >
                        {futureDueSeries.map((d) => {
                          const pct = (d.count / maxFuture) * 100;
                          return (
                            <Tooltip
                              key={d.dayOffset}
                              label={`+${d.dayOffset}d: ${d.count} due (${d.young} young, ${d.mature} mature) • Cumulative: ${d.cumulative}`}
                              fontSize="xs"
                            >
                              <Flex
                                flex="1"
                                direction="column"
                                justify="flex-end"
                                h="full"
                                minW={futureDueSeries.length > 90 ? "2px" : "3px"}
                              >
                                {d.count > 0 && (
                                  <Flex
                                    direction="column"
                                    h={`${Math.max(4, pct)}%`}
                                    w="full"
                                    roundedTop="2px"
                                    overflow="hidden"
                                  >
                                    <Box flex={d.mature} bg="#276749" />
                                    <Box flex={d.young} bg="#48BB78" />
                                  </Flex>
                                )}
                              </Flex>
                            </Tooltip>
                          );
                        })}
                      </Flex>
                    </Box>
                    <HStack justify="space-between" fontSize="2xs" color={mutedText} mt={1.5}>
                      <HStack spacing={3}>
                        <Text>Today</Text>
                        <HStack spacing={1}>
                          <Box w={2} h={2} rounded="xs" bg="#48BB78" />
                          <Text>Young</Text>
                        </HStack>
                        <HStack spacing={1}>
                          <Box w={2} h={2} rounded="xs" bg="#276749" />
                          <Text>Mature</Text>
                        </HStack>
                      </HStack>
                      <Text>+{futureDueSeries.length} days</Text>
                    </HStack>
                  </CardBody>
                </Card>

                {/* Reviews */}
                <Card bg={cardBg} borderWidth="1px" borderColor={borderColor} rounded="xl">
                  <CardBody>
                    <Flex justify="space-between" align="center" mb={2} flexWrap="wrap" gap={2}>
                      <Heading size="sm">Reviews</Heading>
                      <HStack spacing={2}>
                        <Text fontSize="xs" color={mutedText}>
                          Total: <b>{stats.reviews.totalReviews}</b> (
                          {formatDuration(stats.reviews.totalMillis)})
                        </Text>
                        <ButtonGroup size="xs" isAttached variant="outline">
                          <Button
                            colorScheme={reviewsMode === "count" ? "orange" : "gray"}
                            variant={reviewsMode === "count" ? "solid" : "outline"}
                            onClick={() => setReviewsMode("count")}
                          >
                            Count
                          </Button>
                          <Button
                            colorScheme={reviewsMode === "time" ? "orange" : "gray"}
                            variant={reviewsMode === "time" ? "solid" : "outline"}
                            onClick={() => setReviewsMode("time")}
                          >
                            Time
                          </Button>
                        </ButtonGroup>
                      </HStack>
                    </Flex>

                    <Box overflowX="auto">
                      <Flex
                        align="flex-end"
                        h="130px"
                        gap={stats.reviews.days.length > 90 ? "1px" : "2px"}
                        pt={2}
                        minW={
                          stats.reviews.days.length > 90
                            ? `${stats.reviews.days.length * 3}px`
                            : "full"
                        }
                        borderBottomWidth="1px"
                        borderColor={borderColor}
                      >
                        {stats.reviews.days.map((d) => {
                          const learnVal =
                            reviewsMode === "count" ? d.learn : d.learnMs / 60000;
                          const relearnVal =
                            reviewsMode === "count" ? d.relearn : d.relearnMs / 60000;
                          const youngVal =
                            reviewsMode === "count" ? d.young : d.youngMs / 60000;
                          const matureVal =
                            reviewsMode === "count" ? d.mature : d.matureMs / 60000;
                          const totalVal =
                            learnVal + relearnVal + youngVal + matureVal;
                          const hPct = Math.min(100, (totalVal / maxReviewsDay) * 100);
                          return (
                            <Tooltip
                              key={d.dateKey}
                              label={`${d.dateKey}: ${d.learn} learn, ${d.relearn} relearn, ${d.young} young, ${d.mature} mature`}
                              fontSize="xs"
                            >
                              <Flex
                                flex="1"
                                direction="column"
                                justify="flex-end"
                                h="full"
                                minW={stats.reviews.days.length > 90 ? "2px" : "3px"}
                              >
                                {totalVal > 0 && (
                                  <Flex
                                    direction="column"
                                    h={`${Math.max(4, hPct)}%`}
                                    w="full"
                                    roundedTop="2px"
                                    overflow="hidden"
                                  >
                                    <Box flex={matureVal} bg="#276749" />
                                    <Box flex={youngVal} bg="#48BB78" />
                                    <Box flex={relearnVal} bg="#DD6B20" />
                                    <Box flex={learnVal} bg="#E53E3E" />
                                  </Flex>
                                )}
                              </Flex>
                            </Tooltip>
                          );
                        })}
                      </Flex>
                    </Box>
                    <HStack justify="space-between" fontSize="2xs" color={mutedText} mt={1}>
                      <Text>Past</Text>
                      <Text>Today</Text>
                    </HStack>
                  </CardBody>
                </Card>
              </SimpleGrid>

              {/* Row 4: Review Intervals + Card Ease */}
              <SimpleGrid columns={{ base: 1, lg: 2 }} spacing={4}>
                {/* Review Intervals */}
                <Card bg={cardBg} borderWidth="1px" borderColor={borderColor} rounded="xl">
                  <CardBody>
                    <Flex justify="space-between" align="center" mb={3}>
                      <Heading size="sm">Review Intervals</Heading>
                      <Text fontSize="xs" color={mutedText}>
                        Avg: <b>{stats.intervals.averageDays}d</b> • Max:{" "}
                        <b>{stats.intervals.longestDays}d</b>
                      </Text>
                    </Flex>
                    <Stack spacing={2}>
                      {stats.intervals.buckets.map((b) => (
                        <HStack key={b.label} spacing={3} fontSize="xs">
                          <Text w="56px" color={mutedText}>
                            {b.label}
                          </Text>
                          <Box flex="1" h="12px" bg={barTrackBg} rounded="full" overflow="hidden">
                            <Box
                              h="full"
                              w={`${(b.count / maxIntervalBucket) * 100}%`}
                              bg="cyan.500"
                              rounded="full"
                            />
                          </Box>
                          <Text w="32px" textAlign="right" fontWeight={700}>
                            {b.count}
                          </Text>
                        </HStack>
                      ))}
                    </Stack>
                  </CardBody>
                </Card>

                {/* Card Ease */}
                <Card bg={cardBg} borderWidth="1px" borderColor={borderColor} rounded="xl">
                  <CardBody>
                    <Flex justify="space-between" align="center" mb={3}>
                      <Heading size="sm">Card Ease</Heading>
                      <Text fontSize="xs" color={mutedText}>
                        Avg: <b>{stats.eases.averageEasePct}%</b> • Median:{" "}
                        <b>{stats.eases.medianEasePct}%</b>
                      </Text>
                    </Flex>
                    {stats.eases.buckets.length === 0 ? (
                      <Text fontSize="sm" color={mutedText}>
                        No graduated review cards yet.
                      </Text>
                    ) : (
                      <Stack spacing={2}>
                        {stats.eases.buckets.map((b) => (
                          <HStack key={b.label} spacing={3} fontSize="xs">
                            <Text w="48px" color={mutedText}>
                              {b.label}
                            </Text>
                            <Box flex="1" h="12px" bg={barTrackBg} rounded="full" overflow="hidden">
                              <Box
                                h="full"
                                w={`${(b.count / maxEaseBucket) * 100}%`}
                                bg="purple.400"
                                rounded="full"
                              />
                            </Box>
                            <Text w="32px" textAlign="right" fontWeight={700}>
                              {b.count}
                            </Text>
                          </HStack>
                        ))}
                      </Stack>
                    )}
                  </CardBody>
                </Card>
              </SimpleGrid>

              {/* Row 5: Hourly Breakdown + Answer Buttons */}
              <SimpleGrid columns={{ base: 1, lg: 2 }} spacing={4}>
                {/* Hourly Breakdown */}
                <Card bg={cardBg} borderWidth="1px" borderColor={borderColor} rounded="xl">
                  <CardBody>
                    <Heading size="sm" mb={3}>
                      Hourly Breakdown
                    </Heading>
                    <Flex
                      align="flex-end"
                      h="110px"
                      gap="3px"
                      borderBottomWidth="1px"
                      borderColor={borderColor}
                    >
                      {stats.hours.map((h) => {
                        const hPct = (h.total / maxHourTotal) * 100;
                        return (
                          <Tooltip
                            key={h.hour}
                            label={`${String(h.hour).padStart(2, "0")}:00 — ${h.total} reviews (${h.pct ?? 0}% correct)`}
                            fontSize="xs"
                          >
                            <Flex
                              flex="1"
                              direction="column"
                              justify="flex-end"
                              h="full"
                            >
                              {h.total > 0 && (
                                <Box
                                  h={`${Math.max(5, hPct)}%`}
                                  w="full"
                                  bg="blue.400"
                                  roundedTop="2px"
                                />
                              )}
                            </Flex>
                          </Tooltip>
                        );
                      })}
                    </Flex>
                    <HStack justify="space-between" fontSize="2xs" color={mutedText} mt={1}>
                      <Text>0h</Text>
                      <Text>6h</Text>
                      <Text>12h</Text>
                      <Text>18h</Text>
                      <Text>23h</Text>
                    </HStack>
                  </CardBody>
                </Card>

                {/* Answer Buttons (Grouped Bar Chart like Anki) */}
                <Card bg={cardBg} borderWidth="1px" borderColor={borderColor} rounded="xl">
                  <CardBody>
                    <Flex justify="space-between" align="center" mb={3} flexWrap="wrap" gap={2}>
                      <Heading size="sm">Answer Buttons</Heading>
                      <HStack spacing={2.5} fontSize="2xs" color={mutedText}>
                        {[
                          { label: "Again", color: "#C53030" },
                          { label: "Hard", color: "#ED8936" },
                          { label: "Good", color: "#9AE6B4" },
                          { label: "Easy", color: "#2F855A" },
                        ].map((it) => (
                          <HStack key={it.label} spacing={1}>
                            <Box w={2} h={2} rounded="xs" bg={it.color} />
                            <Text>{it.label}</Text>
                          </HStack>
                        ))}
                      </HStack>
                    </Flex>
                    {(() => {
                      const groups = [
                        { label: "Learning", arr: stats.buttons.learning },
                        { label: "Young", arr: stats.buttons.young },
                        { label: "Mature", arr: stats.buttons.mature },
                      ];
                      const maxBtn = Math.max(
                        1,
                        ...groups.flatMap((g) => g.arr),
                      );
                      const btnColors = ["#C53030", "#ED8936", "#9AE6B4", "#2F855A"];
                      const btnNames = ["Again", "Hard", "Good", "Easy"];
                      return (
                        <Flex
                          h="120px"
                          align="flex-end"
                          justify="space-around"
                          gap={4}
                          pt={2}
                          borderBottomWidth="1px"
                          borderColor={borderColor}
                        >
                          {groups.map((g) => {
                            const gTotal = g.arr.reduce((a, b) => a + b, 0);
                            return (
                              <Stack key={g.label} spacing={1} h="full" justify="flex-end" flex="1">
                                <HStack align="flex-end" spacing="4px" h="full" w="full" justify="center">
                                  {g.arr.map((val, idx) => {
                                    const pct = (val / maxBtn) * 100;
                                    const share =
                                      gTotal > 0
                                        ? ((val / gTotal) * 100).toFixed(1)
                                        : "0";
                                    return (
                                      <Tooltip
                                        key={idx}
                                        label={`${g.label} · ${btnNames[idx]}: ${val.toLocaleString()} (${share}%)`}
                                        fontSize="xs"
                                      >
                                        <Box
                                          w={{ base: "12px", sm: "18px" }}
                                          h={val > 0 ? `${Math.max(4, pct)}%` : "2px"}
                                          bg={val > 0 ? btnColors[idx] : barTrackBg}
                                          roundedTop="2px"
                                        />
                                      </Tooltip>
                                    );
                                  })}
                                </HStack>
                              </Stack>
                            );
                          })}
                        </Flex>
                      );
                    })()}
                    <Flex justify="space-around" fontSize="xs" fontWeight={600} mt={1.5}>
                      <Text flex="1" textAlign="center">Learning</Text>
                      <Text flex="1" textAlign="center">Young</Text>
                      <Text flex="1" textAlign="center">Mature</Text>
                    </Flex>
                  </CardBody>
                </Card>
              </SimpleGrid>

              {/* Row 5b: Added Cards */}
              {stats.added && (
                <Card bg={cardBg} borderWidth="1px" borderColor={borderColor} rounded="xl">
                  <CardBody>
                    <Flex justify="space-between" align="center" mb={2} flexWrap="wrap" gap={2}>
                      <Heading size="sm">Added</Heading>
                      <Text fontSize="xs" color={mutedText}>
                        Total: <b>{stats.added.total.toLocaleString()}</b> • Avg:{" "}
                        <b>{stats.added.averagePerDay}</b>/day
                      </Text>
                    </Flex>
                    {stats.added.total === 0 ? (
                      <Flex
                        h="90px"
                        align="center"
                        justify="center"
                        color={mutedText}
                        fontSize="xs"
                      >
                        NO DATA (No cards added in this period)
                      </Flex>
                    ) : (
                      <>
                        <Box overflowX="auto">
                          <Flex
                            align="flex-end"
                            h="100px"
                            gap={stats.added.days.length > 90 ? "1px" : "2px"}
                            pt={2}
                            minW={
                              stats.added.days.length > 90
                                ? `${stats.added.days.length * 3}px`
                                : "full"
                            }
                            borderBottomWidth="1px"
                            borderColor={borderColor}
                          >
                            {(() => {
                              const maxAdded = Math.max(
                                1,
                                ...stats.added.days.map((d) => d.count),
                              );
                              return stats.added.days.map((d) => (
                                <Tooltip
                                  key={d.dateKey}
                                  label={`${d.dateKey}: ${d.count} added`}
                                  fontSize="xs"
                                >
                                  <Flex
                                    flex="1"
                                    direction="column"
                                    justify="flex-end"
                                    h="full"
                                    minW={stats.added.days.length > 90 ? "2px" : "3px"}
                                  >
                                    {d.count > 0 && (
                                      <Box
                                        h={`${Math.max(5, (d.count / maxAdded) * 100)}%`}
                                        w="full"
                                        bg="blue.400"
                                        roundedTop="2px"
                                      />
                                    )}
                                  </Flex>
                                </Tooltip>
                              ));
                            })()}
                          </Flex>
                        </Box>
                        <HStack justify="space-between" fontSize="2xs" color={mutedText} mt={1}>
                          <Text>Past</Text>
                          <Text>Today</Text>
                        </HStack>
                      </>
                    )}
                  </CardBody>
                </Card>
              )}

              {/* Row 6: True Retention Table */}
              <Card bg={cardBg} borderWidth="1px" borderColor={borderColor} rounded="xl">
                <CardBody>
                  <Flex
                    justify="space-between"
                    align="center"
                    flexWrap="wrap"
                    gap={2}
                    mb={3}
                  >
                    <HStack spacing={2} flexWrap="wrap">
                      <Heading size="sm">True Retention</Heading>
                      {isFsrsDeck && (
                        <Badge colorScheme="purple" fontSize="2xs" rounded="md">
                          Desired Retention: {Math.round(desiredRetention * 100)}%
                        </Badge>
                      )}
                    </HStack>
                    <RadioGroup
                      size="sm"
                      value={retentionFilter}
                      onChange={(val) =>
                        setRetentionFilter(val as "all" | "young" | "mature")
                      }
                    >
                      <HStack spacing={3}>
                        <Radio value="young" colorScheme="orange">
                          <Text fontSize="xs">Young</Text>
                        </Radio>
                        <Radio value="mature" colorScheme="orange">
                          <Text fontSize="xs">Mature</Text>
                        </Radio>
                        <Radio value="all" colorScheme="orange">
                          <Text fontSize="xs">All</Text>
                        </Radio>
                      </HStack>
                    </RadioGroup>
                  </Flex>
                  <Box overflowX="auto">
                    <Table size="sm" variant="simple">
                      <Thead>
                        <Tr>
                          <Th>Past</Th>
                          {(retentionFilter === "all" ||
                            retentionFilter === "young") && (
                            <Th isNumeric>Young Pass %</Th>
                          )}
                          {(retentionFilter === "all" ||
                            retentionFilter === "mature") && (
                            <Th isNumeric>Mature Pass %</Th>
                          )}
                          {retentionFilter === "all" ? (
                            <Th isNumeric>Total</Th>
                          ) : (
                            <>
                              <Th isNumeric>Passed</Th>
                              <Th isNumeric>Failed</Th>
                            </>
                          )}
                          <Th isNumeric>Reviews</Th>
                        </Tr>
                      </Thead>
                      <Tbody>
                        {(
                          [
                            { label: "Today", data: stats.trueRetention.today },
                            {
                              label: "Yesterday",
                              data: stats.trueRetention.yesterday,
                            },
                            { label: "Last week", data: stats.trueRetention.week },
                            { label: "Last month", data: stats.trueRetention.month },
                            { label: "Last year", data: stats.trueRetention.year },
                            {
                              label: "All time",
                              data: stats.trueRetention.allTime,
                            },
                          ] as const
                        ).map((row) => {
                          const totalRev =
                            retentionFilter === "young"
                              ? row.data.youngTotal
                              : retentionFilter === "mature"
                                ? row.data.matureTotal
                                : row.data.allTotal;
                          const passedCount =
                            retentionFilter === "young"
                              ? row.data.youngPassed
                              : row.data.maturePassed;
                          const failedCount =
                            retentionFilter === "young"
                              ? row.data.youngFailed
                              : row.data.matureFailed;
                          return (
                            <Tr key={row.label}>
                              <Td fontWeight={600}>{row.label}</Td>
                              {(retentionFilter === "all" ||
                                retentionFilter === "young") && (
                                <Td isNumeric>
                                  <Tooltip
                                    label={`${row.data.youngPassed} passed / ${row.data.youngFailed} failed`}
                                    fontSize="xs"
                                  >
                                    <Text as="span">
                                      {row.data.youngPct !== null
                                        ? `${row.data.youngPct}%`
                                        : "—"}
                                    </Text>
                                  </Tooltip>
                                </Td>
                              )}
                              {(retentionFilter === "all" ||
                                retentionFilter === "mature") && (
                                <Td isNumeric>
                                  <Tooltip
                                    label={`${row.data.maturePassed} passed / ${row.data.matureFailed} failed`}
                                    fontSize="xs"
                                  >
                                    <Text as="span">
                                      {row.data.maturePct !== null
                                        ? `${row.data.maturePct}%`
                                        : "—"}
                                    </Text>
                                  </Tooltip>
                                </Td>
                              )}
                              {retentionFilter === "all" ? (
                                <Td isNumeric fontWeight={700}>
                                  <Tooltip
                                    label={`${row.data.allPassed} passed / ${row.data.allFailed} failed`}
                                    fontSize="xs"
                                  >
                                    <Text as="span">
                                      {row.data.totalPct !== null
                                        ? `${row.data.totalPct}%`
                                        : "—"}
                                    </Text>
                                  </Tooltip>
                                </Td>
                              ) : (
                                <>
                                  <Td isNumeric color="green.500">
                                    {passedCount}
                                  </Td>
                                  <Td isNumeric color="red.400">
                                    {failedCount}
                                  </Td>
                                </>
                              )}
                              <Td isNumeric color={mutedText}>
                                {totalRev}
                              </Td>
                            </Tr>
                          );
                        })}
                      </Tbody>
                    </Table>
                  </Box>
                </CardBody>
              </Card>

              {/* Row 7: FSRS Memory Stability, Difficulty & Retrievability Histograms */}
              {stats.fsrs?.hasData && (
                <SimpleGrid columns={{ base: 1, lg: 3 }} spacing={4}>
                  {/* FSRS Memory Stability */}
                  <Card
                    bg={cardBg}
                    borderWidth="1px"
                    borderColor={borderColor}
                    rounded="xl"
                  >
                    <CardBody>
                      <Flex
                        justify="space-between"
                        align="center"
                        mb={1}
                        flexWrap="wrap"
                        gap={1}
                      >
                        <Heading size="sm">FSRS Stability</Heading>
                        <Badge colorScheme="purple" fontSize="2xs">
                          {stats.fsrs.cardCount} cards
                        </Badge>
                      </Flex>
                      <Text fontSize="xs" color={mutedText} mb={3}>
                        Avg: <b>{stats.fsrs.stability.averageDays}d</b> •
                        Median: <b>{stats.fsrs.stability.medianDays}d</b>
                      </Text>
                      <Stack spacing={1.5}>
                        {stats.fsrs.stability.buckets.map((b) => (
                          <HStack key={b.label} spacing={2.5} fontSize="xs">
                            <Text w="56px" color={mutedText} flexShrink={0}>
                              {b.label}
                            </Text>
                            <Box
                              flex="1"
                              h="10px"
                              bg={barTrackBg}
                              rounded="full"
                              overflow="hidden"
                            >
                              <Box
                                h="full"
                                w={`${(b.count / maxFsrsStability) * 100}%`}
                                bg="teal.400"
                                rounded="full"
                              />
                            </Box>
                            <Text w="28px" textAlign="right" fontWeight={700}>
                              {b.count}
                            </Text>
                          </HStack>
                        ))}
                      </Stack>
                    </CardBody>
                  </Card>

                  {/* FSRS Memory Difficulty */}
                  <Card
                    bg={cardBg}
                    borderWidth="1px"
                    borderColor={borderColor}
                    rounded="xl"
                  >
                    <CardBody>
                      <Flex
                        justify="space-between"
                        align="center"
                        mb={1}
                        flexWrap="wrap"
                        gap={1}
                      >
                        <Heading size="sm">FSRS Difficulty</Heading>
                        <Badge colorScheme="orange" fontSize="2xs">
                          0%–100%
                        </Badge>
                      </Flex>
                      <Text fontSize="xs" color={mutedText} mb={3}>
                        Avg: <b>{stats.fsrs.difficulty.averageDifficultyPct}%</b>{" "}
                        ({stats.fsrs.difficulty.averageDifficulty}) • Median:{" "}
                        <b>{stats.fsrs.difficulty.medianDifficulty}</b>
                      </Text>
                      <Stack spacing={1.5}>
                        {stats.fsrs.difficulty.buckets.map((b) => (
                          <HStack key={b.label} spacing={2.5} fontSize="xs">
                            <Text w="56px" color={mutedText} flexShrink={0}>
                              {b.label}
                            </Text>
                            <Box
                              flex="1"
                              h="10px"
                              bg={barTrackBg}
                              rounded="full"
                              overflow="hidden"
                            >
                              <Box
                                h="full"
                                w={`${(b.count / maxFsrsDifficulty) * 100}%`}
                                bg="orange.400"
                                rounded="full"
                              />
                            </Box>
                            <Text w="28px" textAlign="right" fontWeight={700}>
                              {b.count}
                            </Text>
                          </HStack>
                        ))}
                      </Stack>
                    </CardBody>
                  </Card>

                  {/* FSRS Retrievability */}
                  <Card
                    bg={cardBg}
                    borderWidth="1px"
                    borderColor={borderColor}
                    rounded="xl"
                  >
                    <CardBody>
                      <Flex
                        justify="space-between"
                        align="center"
                        mb={1}
                        flexWrap="wrap"
                        gap={1}
                      >
                        <Heading size="sm">FSRS Retrievability</Heading>
                        <Badge colorScheme="purple" fontSize="2xs">
                          Target {Math.round(desiredRetention * 100)}%
                        </Badge>
                      </Flex>
                      <Text fontSize="xs" color={mutedText} mb={3}>
                        Avg:{" "}
                        <b>
                          {stats.fsrs.retrievability.averageRetrievabilityPct}%
                        </b>{" "}
                        • Est. Knowledge:{" "}
                        <b>{stats.fsrs.retrievability.estimatedKnowledge}</b>
                      </Text>
                      <Stack spacing={1.5}>
                        {stats.fsrs.retrievability.buckets.map((b) => (
                          <HStack key={b.label} spacing={2.5} fontSize="xs">
                            <Text w="56px" color={mutedText} flexShrink={0}>
                              {b.label}
                            </Text>
                            <Box
                              flex="1"
                              h="10px"
                              bg={barTrackBg}
                              rounded="full"
                              overflow="hidden"
                            >
                              <Box
                                h="full"
                                w={`${(b.count / maxFsrsRetrievability) * 100}%`}
                                bg="purple.400"
                                rounded="full"
                              />
                            </Box>
                            <Text w="28px" textAlign="right" fontWeight={700}>
                              {b.count}
                            </Text>
                          </HStack>
                        ))}
                      </Stack>
                    </CardBody>
                  </Card>
                </SimpleGrid>
              )}

              {/* Suspended / Leech Cards */}
              {suspendedCards.length > 0 && (
                <SuspendedCardsSection
                  suspendedCards={suspendedCards}
                  cardBg={cardBg}
                  barTrackBg={barTrackBg}
                  mutedText={mutedText}
                  pendingTermIds={pendingTermIds}
                  onUnsuspend={handleUnsuspend}
                />
              )}
            </Stack>
          )}
        </ModalBody>
      </ModalContent>
    </Modal>
  );
};

export default AnkiStatsModal;
