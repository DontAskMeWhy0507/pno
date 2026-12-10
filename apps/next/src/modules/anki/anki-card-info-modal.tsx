import React from "react";
import {
  Alert,
  AlertIcon,
  Badge,
  Box,
  Divider,
  HStack,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalHeader,
  ModalOverlay,
  SimpleGrid,
  Spinner,
  Stack,
  Table,
  Tbody,
  Td,
  Text,
  Th,
  Thead,
  Tr,
  useColorModeValue,
} from "@chakra-ui/react";
import { api } from "@pno/trpc";

export interface AnkiCardInfoModalProps {
  isOpen: boolean;
  onClose: () => void;
  studySetId: string;
  termId: string;
}

function formatDateTime(value: Date | string | null | undefined): string {
  if (!value) return "—";
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0s";
  const secs = ms / 1000;
  if (secs < 60) return `${secs.toFixed(1)}s`;
  const mins = Math.floor(secs / 60);
  const rem = Math.round(secs % 60);
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}

function formatIntervalDays(days: number): string {
  if (!Number.isFinite(days) || days <= 0) return "0d";
  if (days < 30) return `${days}d`;
  if (days < 365) return `${(days / 30).toFixed(1)}mo`;
  return `${(days / 365).toFixed(1)}y`;
}

function ratingBadgeProps(rating: number): { label: string; colorScheme: string } {
  switch (rating) {
    case 1:
      return { label: "Again", colorScheme: "red" };
    case 2:
      return { label: "Hard", colorScheme: "orange" };
    case 3:
      return { label: "Good", colorScheme: "green" };
    case 4:
      return { label: "Easy", colorScheme: "blue" };
    default:
      return { label: String(rating), colorScheme: "gray" };
  }
}

function queueBadgeColor(queue: string): string {
  switch (queue) {
    case "New":
      return "blue";
    case "Learning":
    case "DayLearn":
      return "orange";
    case "Review":
      return "green";
    case "Suspended":
      return "red";
    case "UserBuried":
    case "SchedBuried":
      return "yellow";
    default:
      return "gray";
  }
}

export const AnkiCardInfoModal: React.FC<AnkiCardInfoModalProps> = ({
  isOpen,
  onClose,
  studySetId,
  termId,
}) => {
  const sectionBg = useColorModeValue("gray.50", "gray.800");
  const borderColor = useColorModeValue("gray.200", "gray.700");
  const mutedText = useColorModeValue("gray.600", "gray.400");

  const infoQuery = api.anki.getCardInfo.useQuery(
    {
      studySetId,
      termId,
      timezoneOffsetMinutes: new Date().getTimezoneOffset(),
    },
    {
      enabled: isOpen && Boolean(studySetId) && Boolean(termId),
      refetchOnWindowFocus: false,
    },
  );

  const info = infoQuery.data;
  const hasLeechTag = Boolean(
    info?.ankiTags.some((t) => t.toLowerCase() === "leech"),
  );
  const hasFsrsState =
    info != null &&
    (typeof info.stability === "number" || typeof info.difficulty === "number");

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      size={{ base: "full", md: "2xl" }}
      scrollBehavior="inside"
      motionPreset="none"
    >
      <ModalOverlay />
      <ModalContent>
        <ModalHeader>
          <HStack justify="space-between" pr={8} flexWrap="wrap" gap={2}>
            <Text fontWeight={800}>Card Info</Text>
            {info?.deckTitle && (
              <Badge colorScheme="gray" rounded="md" fontSize="xs">
                {info.deckTitle}
              </Badge>
            )}
          </HStack>
        </ModalHeader>
        <ModalCloseButton rounded="full" top={3.5} right={3.5} />

        <ModalBody pb={6}>
          {infoQuery.isLoading ? (
            <HStack justify="center" py={10} spacing={3}>
              <Spinner size="md" color="orange.400" />
              <Text fontSize="sm" color={mutedText}>
                Loading card info...
              </Text>
            </HStack>
          ) : infoQuery.error ? (
            <Alert status="error" rounded="lg">
              <AlertIcon />
              {infoQuery.error.message}
            </Alert>
          ) : info ? (
            <Stack spacing={4}>
              {/* Card Metadata */}
              <Box
                p={4}
                rounded="xl"
                bg={sectionBg}
                borderWidth="1px"
                borderColor={borderColor}
              >
                <SimpleGrid columns={{ base: 2, sm: 3 }} spacing={3}>
                  <Box>
                    <Text fontSize="xs" color={mutedText}>
                      Card Type
                    </Text>
                    <Badge
                      mt={0.5}
                      colorScheme={queueBadgeColor(info.cardType)}
                    >
                      {info.cardType}
                    </Badge>
                  </Box>

                  <Box>
                    <Text fontSize="xs" color={mutedText}>
                      Queue
                    </Text>
                    <Badge mt={0.5} colorScheme={queueBadgeColor(info.queue)}>
                      {info.queue}
                    </Badge>
                  </Box>

                  <Box>
                    <Text fontSize="xs" color={mutedText}>
                      Position
                    </Text>
                    <Text fontSize="sm" fontWeight={600}>
                      {info.rank}
                    </Text>
                  </Box>

                  <Box>
                    <Text fontSize="xs" color={mutedText}>
                      Note ID
                    </Text>
                    <Text fontSize="sm" fontFamily="mono" noOfLines={1}>
                      {info.ankiNoteId ?? "—"}
                    </Text>
                  </Box>

                  <Box>
                    <Text fontSize="xs" color={mutedText}>
                      Card Ordinal
                    </Text>
                    <Text fontSize="sm" fontWeight={600}>
                      {info.ankiCardOrd != null ? info.ankiCardOrd : "—"}
                    </Text>
                  </Box>

                  <Box>
                    <Text fontSize="xs" color={mutedText}>
                      Due
                    </Text>
                    <Text fontSize="sm" fontWeight={600}>
                      {formatDateTime(info.schedule?.due)}
                    </Text>
                  </Box>
                </SimpleGrid>

                {/* Tags */}
                <Divider my={3} />
                <HStack spacing={2} flexWrap="wrap">
                  <Text fontSize="xs" color={mutedText}>
                    Tags:
                  </Text>
                  {hasLeechTag && (
                    <Badge colorScheme="red" variant="solid" fontSize="2xs">
                      Leech
                    </Badge>
                  )}
                  {info.ankiTags.length === 0 ? (
                    <Text fontSize="xs" color={mutedText}>
                      None
                    </Text>
                  ) : (
                    info.ankiTags
                      .filter((t) => t.toLowerCase() !== "leech")
                      .map((tag) => (
                        <Badge
                          key={tag}
                          colorScheme="gray"
                          variant="subtle"
                          fontSize="2xs"
                        >
                          {tag}
                        </Badge>
                      ))
                  )}
                </HStack>
              </Box>

              {/* Scheduling & Memory State */}
              <Box
                p={4}
                rounded="xl"
                bg={sectionBg}
                borderWidth="1px"
                borderColor={borderColor}
              >
                <HStack justify="space-between" mb={3}>
                  <Text fontSize="sm" fontWeight={700}>
                    Scheduling &amp; Memory State
                  </Text>
                  <Badge
                    colorScheme={hasFsrsState ? "purple" : "orange"}
                    fontSize="2xs"
                  >
                    {hasFsrsState ? "FSRS Memory" : "SM-2 State"}
                  </Badge>
                </HStack>

                <SimpleGrid columns={{ base: 2, sm: 4 }} spacing={3}>
                  <Box>
                    <Text fontSize="xs" color={mutedText}>
                      Interval
                    </Text>
                    <Text fontSize="sm" fontWeight={700}>
                      {formatIntervalDays(info.schedule?.interval ?? 0)}
                    </Text>
                  </Box>

                  <Box>
                    <Text fontSize="xs" color={mutedText}>
                      Reviews (Reps)
                    </Text>
                    <Text fontSize="sm" fontWeight={700}>
                      {info.schedule?.reps ?? 0}
                    </Text>
                  </Box>

                  <Box>
                    <Text fontSize="xs" color={mutedText}>
                      Lapses
                    </Text>
                    <Text fontSize="sm" fontWeight={700}>
                      {info.schedule?.lapses ?? 0}
                    </Text>
                  </Box>

                  <Box>
                    <Text fontSize="xs" color={mutedText}>
                      Avg / Total Time
                    </Text>
                    <Text fontSize="sm" fontWeight={700}>
                      {formatDurationMs(info.averageTimeMs)} /{" "}
                      {formatDurationMs(info.totalTimeMs)}
                    </Text>
                  </Box>

                  {hasFsrsState ? (
                    <>
                      <Box>
                        <Text fontSize="xs" color={mutedText}>
                          Stability
                        </Text>
                        <Text fontSize="sm" fontWeight={700} color="purple.500">
                          {info.stability != null
                            ? `${info.stability.toFixed(2)} d`
                            : "—"}
                        </Text>
                      </Box>
                      <Box>
                        <Text fontSize="xs" color={mutedText}>
                          Difficulty
                        </Text>
                        <Text fontSize="sm" fontWeight={700} color="purple.500">
                          {info.difficulty != null
                            ? `${Math.round(((info.difficulty - 1) / 9) * 100)}% (${info.difficulty.toFixed(2)})`
                            : "—"}
                        </Text>
                      </Box>
                      <Box>
                        <Text fontSize="xs" color={mutedText}>
                          Retrievability
                        </Text>
                        <Text fontSize="sm" fontWeight={700} color="purple.500">
                          {info.retrievability != null
                            ? `${(info.retrievability * 100).toFixed(1)}%`
                            : "—"}
                        </Text>
                      </Box>
                      <Box>
                        <Text fontSize="xs" color={mutedText}>
                          SM-2 Ease
                        </Text>
                        <Text fontSize="sm" fontWeight={600}>
                          {info.schedule
                            ? `${Math.round(info.schedule.easeFactor / 10)}%`
                            : "250%"}
                        </Text>
                      </Box>
                    </>
                  ) : (
                    <Box>
                      <Text fontSize="xs" color={mutedText}>
                        Ease
                      </Text>
                      <Text fontSize="sm" fontWeight={700}>
                        {info.schedule
                          ? `${Math.round(info.schedule.easeFactor / 10)}%`
                          : "250%"}
                      </Text>
                    </Box>
                  )}
                </SimpleGrid>
              </Box>

              {/* Review History Table */}
              <Box
                p={4}
                rounded="xl"
                bg={sectionBg}
                borderWidth="1px"
                borderColor={borderColor}
              >
                <HStack justify="space-between" mb={2}>
                  <Text fontSize="sm" fontWeight={700}>
                    Review History
                  </Text>
                  <Text fontSize="xs" color={mutedText}>
                    {info.totalReviews}{" "}
                    {info.totalReviews === 1 ? "review" : "reviews"}
                  </Text>
                </HStack>

                {info.reviewLogs.length === 0 ? (
                  <Text fontSize="xs" color={mutedText} py={2}>
                    No reviews recorded for this card yet.
                  </Text>
                ) : (
                  <Box overflowX="auto" maxH="280px" overflowY="auto">
                    <Table size="sm" variant="simple">
                      <Thead>
                        <Tr>
                          <Th>Date</Th>
                          <Th>Type</Th>
                          <Th>Rating</Th>
                          <Th isNumeric>Interval</Th>
                          <Th isNumeric>Ease</Th>
                          <Th isNumeric>Time</Th>
                        </Tr>
                      </Thead>
                      <Tbody>
                        {info.reviewLogs.map((log) => {
                          const rb = ratingBadgeProps(log.rating);
                          return (
                            <Tr key={log.id}>
                              <Td fontSize="xs" whiteSpace="nowrap">
                                {formatDateTime(log.reviewedAt)}
                              </Td>
                              <Td fontSize="xs">{log.kind}</Td>
                              <Td>
                                <Badge
                                  colorScheme={rb.colorScheme}
                                  fontSize="2xs"
                                >
                                  {rb.label}
                                </Badge>
                              </Td>
                              <Td isNumeric fontSize="xs">
                                {formatIntervalDays(log.interval)}
                              </Td>
                              <Td isNumeric fontSize="xs">
                                {Math.round(log.easeFactor / 10)}%
                              </Td>
                              <Td isNumeric fontSize="xs">
                                {formatDurationMs(log.takenMillis)}
                              </Td>
                            </Tr>
                          );
                        })}
                      </Tbody>
                    </Table>
                  </Box>
                )}
              </Box>
            </Stack>
          ) : null}
        </ModalBody>
      </ModalContent>
    </Modal>
  );
};

export default AnkiCardInfoModal;
