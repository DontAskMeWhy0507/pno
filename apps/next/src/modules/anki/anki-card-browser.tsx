import dynamic from "next/dynamic";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Badge,
  Box,
  Button,
  ButtonGroup,
  Card,
  Checkbox,
  Divider,
  Drawer,
  DrawerBody,
  DrawerCloseButton,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerOverlay,
  HStack,
  Heading,
  Icon,
  IconButton,
  Input,
  InputGroup,
  InputLeftElement,
  InputRightElement,
  Menu,
  MenuButton,
  MenuItem,
  MenuList,
  Select,
  SimpleGrid,
  Skeleton,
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
  Wrap,
  WrapItem,
  useColorModeValue,
  useToast,
} from "@chakra-ui/react";
import {
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconEdit,
  IconEye,
  IconEyeOff,
  IconFolderSymlink,
  IconInfoCircle,
  IconLayoutList,
  IconPlayerPause,
  IconPlayerPlay,
  IconPlus,
  IconSearch,
  IconTable,
  IconTrash,
  IconX,
} from "@tabler/icons-react";

import { splitHighlightSegments } from "@pno/lib/src/anki/card-browser";
import type { AnkiDeckTreeNode } from "@pno/lib/src/anki/deck-tree";
import {
  extractAnkiAudioSources,
  sanitizeAnkiHtml,
} from "@pno/lib/src/anki/template";
import { outfit } from "@pno/lib/chakra-theme";
import { api } from "@pno/trpc";

import { ConfirmModal } from "../../components/confirm-modal";
import { AnkiAudioPlayer } from "./anki-audio-player";
import {
  ANKI_BROWSER_INITIAL_BATCH,
  ANKI_BROWSER_PAGE_SIZE,
  ANKI_BROWSER_TAIL_BATCH,
  clampAnkiBrowserPage,
  getAnkiBrowserGlobalIndex,
  getAnkiBrowserShowingRange,
  mergeAnkiBrowserPageItems,
} from "./anki-card-browser-pagination";
import type { EditableAnkiCard } from "./anki-card-editor-modal";

const AnkiCardInfoModal = dynamic(
  () => import("./anki-card-info-modal").then((m) => m.AnkiCardInfoModal),
  { ssr: false },
);

type CardStateFilter =
  | "all"
  | "new"
  | "learning"
  | "young"
  | "mature"
  | "suspended"
  | "buried"
  | "leech";

type SortByOption =
  | "order"
  | "due_asc"
  | "due_desc"
  | "alpha_asc"
  | "alpha_desc"
  | "lapses_desc";

export interface AnkiBrowserItem {
  id: string;
  studySetId: string;
  deckTitle: string;
  deckShortName: string;
  rank: number;
  word: string;
  definition: string;
  wordRichText: unknown;
  assetUrl: string | null;
  frontPreview: string;
  backPreview: string;
  state: "new" | "learning" | "young" | "mature" | "suspended" | "buried";
  queue: string;
  cardType?: string;
  interval: number;
  easeFactor: number;
  reps: number;
  lapses: number;
  due: Date | string | null;
  ankiTags?: string[];
  isLeech?: boolean;
  stability?: number | null;
  difficulty?: number | null;
  retrievability?: number | null;
}

export interface AnkiCardBrowserProps {
  rootStudySetId: string;
  rootTitle: string;
  subdecks: AnkiDeckTreeNode[];
  totalCardsCount?: number;
  subdecksCount?: number;
  isQueueLoading?: boolean;
  isOwner: boolean;
  onAddCard?: () => void;
  onEditCard: (card: EditableAnkiCard) => void;
  onCardsMutated?: () => void;
}

const STATE_META: Record<
  "new" | "learning" | "young" | "mature" | "suspended" | "buried",
  { label: string; dotColor: string; colorScheme: string }
> = {
  new: { label: "New", dotColor: "#3182ce", colorScheme: "blue" },
  learning: { label: "Learning", dotColor: "#dd6b20", colorScheme: "orange" },
  young: { label: "Young", dotColor: "#38a169", colorScheme: "teal" },
  mature: { label: "Mature", dotColor: "#2f855a", colorScheme: "green" },
  suspended: {
    label: "Suspended",
    dotColor: "#d69e2e",
    colorScheme: "yellow",
  },
  buried: {
    label: "Buried",
    dotColor: "#718096",
    colorScheme: "gray",
  },
};

const STRUCTURED_ANKI_QUERY_REGEX =
  /(^|\s)(-?(?:deck:|tag:|is:|prop:|rated:|added:)|OR\b|[()"])/i;

function isStructuredAnkiSearch(query: string): boolean {
  return STRUCTURED_ANKI_QUERY_REGEX.test(query.trim());
}

function formatFsrsDifficultyPct(difficulty: number): string {
  const clamped = Math.max(1, Math.min(10, difficulty));
  return `${Math.round(((clamped - 1) / 9) * 100)}%`;
}

function formatFsrsStability(stability: number): string {
  if (stability < 10) return `${stability.toFixed(1)}d`;
  return `${Math.round(stability)}d`;
}

function HighlightText({ text, query }: { text: string; query: string }) {
  const markBg = useColorModeValue("orange.100", "orange.700");
  const effectiveQuery = isStructuredAnkiSearch(query) ? "" : query;
  const segments = useMemo(
    () => splitHighlightSegments(text, effectiveQuery),
    [text, effectiveQuery],
  );
  if (segments.length === 0) return null;
  return (
    <>
      {segments.map((seg, i) =>
        seg.matched ? (
          <Box
            as="mark"
            key={i}
            bg={markBg}
            color="inherit"
            px={0.5}
            rounded="xs"
          >
            {seg.text}
          </Box>
        ) : (
          <React.Fragment key={i}>{seg.text}</React.Fragment>
        ),
      )}
    </>
  );
}

function formatDueCell(item: AnkiBrowserItem): string {
  if (item.state === "suspended") return "Suspended";
  if (item.state === "buried") return "Buried";
  if (item.state === "new" || !item.due) return "New";
  const d = new Date(item.due);
  if (Number.isNaN(d.getTime())) return "—";
  const now = new Date();
  const todayStr = now.toISOString().slice(0, 10);
  const dueStr = d.toISOString().slice(0, 10);
  if (dueStr <= todayStr) return "Due now";
  return d.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function inferUnsuspendedState(item: {
  reps: number;
  interval: number;
}): { state: AnkiBrowserItem["state"]; queue: string } {
  if (item.reps <= 0) {
    return { state: "new", queue: "New" };
  }
  return {
    state: item.interval >= 21 ? "mature" : "young",
    queue: "Review",
  };
}

interface BrowserTableRowProps {
  item: AnkiBrowserItem;
  isOwner: boolean;
  isSelected: boolean;
  isActionPending: boolean;
  debouncedSearch: string;
  rowHoverBg: string;
  secondaryColor: string;
  onToggleSelect: (item: AnkiBrowserItem) => void;
  onOpenDrawer: (item: AnkiBrowserItem) => void;
  onOpenCardInfo: (item: AnkiBrowserItem) => void;
  onEdit: (item: AnkiBrowserItem) => void;
  onToggleBury: (item: AnkiBrowserItem) => void;
  onToggleSuspend: (item: AnkiBrowserItem) => void;
  onDelete: (item: AnkiBrowserItem) => void;
}

const BrowserTableRow = React.memo<BrowserTableRowProps>(
  ({
    item,
    isOwner,
    isSelected,
    isActionPending,
    debouncedSearch,
    rowHoverBg,
    secondaryColor,
    onToggleSelect,
    onOpenDrawer,
    onOpenCardInfo,
    onEdit,
    onToggleBury,
    onToggleSuspend,
    onDelete,
  }) => {
    const meta = STATE_META[item.state];
    const hasFsrs =
      typeof item.stability === "number" &&
      typeof item.difficulty === "number";
    return (
      <Tr
        _hover={{ bg: rowHoverBg }}
        cursor="pointer"
        onClick={() => onOpenDrawer(item)}
      >
        {isOwner && (
          <Td
            px={3}
            onClick={(e) => {
              e.stopPropagation();
            }}
          >
            <Checkbox
              isChecked={isSelected}
              onChange={() => onToggleSelect(item)}
            />
          </Td>
        )}
        <Td maxW={{ base: "200px", md: "360px" }}>
          <Text fontWeight={600} fontSize="sm" noOfLines={1}>
            <HighlightText text={item.frontPreview} query={debouncedSearch} />
          </Text>
          {item.backPreview && (
            <Text fontSize="xs" color={secondaryColor} noOfLines={1}>
              <HighlightText text={item.backPreview} query={debouncedSearch} />
            </Text>
          )}
        </Td>
        <Td display={{ base: "none", sm: "table-cell" }}>
          <Badge
            colorScheme="purple"
            variant="subtle"
            fontSize="2xs"
            rounded="md"
            maxW="120px"
            noOfLines={1}
          >
            {item.deckShortName}
          </Badge>
        </Td>
        <Td whiteSpace="nowrap">
          <HStack spacing={1.5}>
            <Box
              w="8px"
              h="8px"
              rounded="full"
              bg={meta.dotColor}
              flexShrink={0}
            />
            <Text fontSize="xs" fontWeight={600}>
              {meta.label}
            </Text>
            {item.isLeech && (
              <Badge colorScheme="red" variant="solid" fontSize="2xs" rounded="sm">
                Leech
              </Badge>
            )}
          </HStack>
        </Td>
        <Td whiteSpace="nowrap" fontSize="xs" color={secondaryColor}>
          {formatDueCell(item)}
        </Td>
        <Td
          isNumeric
          display={{ base: "none", md: "table-cell" }}
          fontSize="xs"
          color={secondaryColor}
          whiteSpace="nowrap"
        >
          {hasFsrs ? (
            <Tooltip
              label={`Stability: ${item.stability!.toFixed(2)}d • Difficulty: ${formatFsrsDifficultyPct(item.difficulty!)} (${item.difficulty!.toFixed(2)})${item.retrievability != null ? ` • Retrievability: ${(item.retrievability * 100).toFixed(1)}%` : ""} • Lapses: ${item.lapses}`}
              fontSize="xs"
            >
              <Text as="span" color="purple.500" fontWeight={600}>
                S:{formatFsrsStability(item.stability!)} · D:
                {formatFsrsDifficultyPct(item.difficulty!)}
                {item.retrievability != null
                  ? ` · R:${Math.round(item.retrievability * 100)}%`
                  : ""}
              </Text>
            </Tooltip>
          ) : (
            `${item.lapses} · ${Math.round(item.easeFactor / 10)}%`
          )}
        </Td>
        <Td
          textAlign="right"
          whiteSpace="nowrap"
          onClick={(e) => e.stopPropagation()}
        >
          <HStack spacing={0.5} justify="flex-end">
            <Tooltip label="Card Info">
              <IconButton
                aria-label="Card info"
                icon={<IconInfoCircle size={14} />}
                size="xs"
                variant="ghost"
                colorScheme="purple"
                onClick={() => onOpenCardInfo(item)}
              />
            </Tooltip>
            {isOwner && (
              <>
                <Tooltip label="Edit card">
                  <IconButton
                    aria-label="Edit card"
                    icon={<IconEdit size={14} />}
                    size="xs"
                    variant="ghost"
                    colorScheme="blue"
                    onClick={() => onEdit(item)}
                  />
                </Tooltip>
                <Tooltip
                  label={
                    item.state === "buried"
                      ? "Unbury card"
                      : item.state === "suspended"
                        ? "Unsuspend before burying"
                        : "Bury card"
                  }
                >
                  <IconButton
                    aria-label={
                      item.state === "buried" ? "Unbury card" : "Bury card"
                    }
                    icon={
                      item.state === "buried" ? (
                        <IconEye size={14} />
                      ) : (
                        <IconEyeOff size={14} />
                      )
                    }
                    size="xs"
                    variant="ghost"
                    colorScheme={item.state === "buried" ? "teal" : "gray"}
                    isLoading={isActionPending}
                    isDisabled={isActionPending || item.state === "suspended"}
                    onClick={() => onToggleBury(item)}
                  />
                </Tooltip>
                <Tooltip
                  label={item.state === "suspended" ? "Unsuspend" : "Suspend"}
                >
                  <IconButton
                    aria-label={
                      item.state === "suspended"
                        ? "Unsuspend card"
                        : "Suspend card"
                    }
                    icon={
                      item.state === "suspended" ? (
                        <IconPlayerPlay size={14} />
                      ) : (
                        <IconPlayerPause size={14} />
                      )
                    }
                    size="xs"
                    variant="ghost"
                    colorScheme={item.state === "suspended" ? "orange" : "gray"}
                    isLoading={isActionPending}
                    isDisabled={isActionPending}
                    onClick={() => onToggleSuspend(item)}
                  />
                </Tooltip>
                <Tooltip label="Delete card">
                  <IconButton
                    aria-label="Delete card"
                    icon={<IconTrash size={14} />}
                    size="xs"
                    variant="ghost"
                    colorScheme="red"
                    onClick={() => onDelete(item)}
                  />
                </Tooltip>
              </>
            )}
          </HStack>
        </Td>
      </Tr>
    );
  },
);
BrowserTableRow.displayName = "BrowserTableRow";

interface BrowserCardItemProps {
  item: AnkiBrowserItem;
  globalIndex: number;
  isOwner: boolean;
  isSelected: boolean;
  isActionPending: boolean;
  cardBg: string;
  borderColor: string;
  secondaryColor: string;
  onToggleSelect: (item: AnkiBrowserItem) => void;
  onOpenCardInfo: (item: AnkiBrowserItem) => void;
  onEdit: (item: AnkiBrowserItem) => void;
  onToggleBury: (item: AnkiBrowserItem) => void;
  onToggleSuspend: (item: AnkiBrowserItem) => void;
  onDelete: (item: AnkiBrowserItem) => void;
}

const BrowserCardItem = React.memo<BrowserCardItemProps>(
  ({
    item,
    globalIndex,
    isOwner,
    isSelected,
    isActionPending,
    cardBg,
    borderColor,
    secondaryColor,
    onToggleSelect,
    onOpenCardInfo,
    onEdit,
    onToggleBury,
    onToggleSuspend,
    onDelete,
  }) => {
    const meta = STATE_META[item.state];
    const hasFsrs =
      typeof item.stability === "number" &&
      typeof item.difficulty === "number";
    const { safeFront, safeBack, frontAudios, backAudios } = useMemo(() => {
      const f = sanitizeAnkiHtml(item.word).html;
      const b = sanitizeAnkiHtml(item.definition).html;
      return {
        safeFront: f,
        safeBack: b,
        frontAudios: extractAnkiAudioSources(f),
        backAudios: extractAnkiAudioSources(b),
      };
    }, [item.word, item.definition]);

    return (
      <Card
        bg={cardBg}
        borderWidth="1px"
        borderColor={isSelected ? "purple.400" : borderColor}
        rounded="xl"
        p={{ base: 3.5, md: 4 }}
        sx={{
          overflowWrap: "anywhere",
          ".anki-cloze": {
            bg: "orange.100",
            color: "orange.800",
            _dark: { bg: "orange.900", color: "orange.200" },
            fontWeight: "bold",
            px: 1,
            rounded: "sm",
          },
          ".anki-img, img": {
            maxH: "140px",
            objectFit: "contain",
            my: 1,
            rounded: "md",
          },
        }}
      >
        <Stack spacing={3}>
          <HStack justify="space-between" align="center" wrap="wrap" gap={2}>
            <HStack spacing={2} wrap="wrap">
              {isOwner && (
                <Checkbox
                  isChecked={isSelected}
                  onChange={() => onToggleSelect(item)}
                />
              )}
              <Badge colorScheme="purple" rounded="md" fontSize="2xs">
                #{globalIndex}
              </Badge>
              <Badge variant="subtle" colorScheme="gray" fontSize="2xs">
                {item.deckShortName}
              </Badge>
              <Badge
                variant="subtle"
                colorScheme={meta.colorScheme}
                fontSize="2xs"
              >
                {meta.label}
              </Badge>
              {item.isLeech && (
                <Badge colorScheme="red" variant="solid" fontSize="2xs">
                  Leech
                </Badge>
              )}
              <Text fontSize="xs" color={secondaryColor}>
                {formatDueCell(item)}
              </Text>
              {hasFsrs && (
                <Badge colorScheme="purple" variant="outline" fontSize="2xs">
                  S:{formatFsrsStability(item.stability!)} · D:
                  {formatFsrsDifficultyPct(item.difficulty!)}
                  {item.retrievability != null
                    ? ` · R:${Math.round(item.retrievability * 100)}%`
                    : ""}
                </Badge>
              )}
            </HStack>

            <HStack spacing={1}>
              <Tooltip label="Card Info">
                <IconButton
                  aria-label="Card info"
                  icon={<IconInfoCircle size={15} />}
                  size="xs"
                  variant="ghost"
                  colorScheme="purple"
                  onClick={() => onOpenCardInfo(item)}
                />
              </Tooltip>
              {isOwner && (
                <>
                  <Tooltip label="Edit card">
                    <IconButton
                      aria-label="Edit card"
                      icon={<IconEdit size={15} />}
                      size="xs"
                      variant="ghost"
                      colorScheme="blue"
                      onClick={() => onEdit(item)}
                    />
                  </Tooltip>
                  <Tooltip
                    label={item.state === "buried" ? "Unbury" : "Bury"}
                  >
                    <IconButton
                      aria-label={
                        item.state === "buried" ? "Unbury" : "Bury"
                      }
                      icon={
                        item.state === "buried" ? (
                          <IconEye size={15} />
                        ) : (
                          <IconEyeOff size={15} />
                        )
                      }
                      size="xs"
                      variant="ghost"
                      colorScheme={item.state === "buried" ? "teal" : "gray"}
                      isLoading={isActionPending}
                      isDisabled={isActionPending || item.state === "suspended"}
                      onClick={() => onToggleBury(item)}
                    />
                  </Tooltip>
                  <Tooltip
                    label={item.state === "suspended" ? "Unsuspend" : "Suspend"}
                  >
                    <IconButton
                      aria-label={
                        item.state === "suspended" ? "Unsuspend" : "Suspend"
                      }
                      icon={
                        item.state === "suspended" ? (
                          <IconPlayerPlay size={15} />
                        ) : (
                          <IconPlayerPause size={15} />
                        )
                      }
                      size="xs"
                      variant="ghost"
                      isLoading={isActionPending}
                      isDisabled={isActionPending}
                      onClick={() => onToggleSuspend(item)}
                    />
                  </Tooltip>
                  <Tooltip label="Delete card">
                    <IconButton
                      aria-label="Delete card"
                      icon={<IconTrash size={15} />}
                      size="xs"
                      variant="ghost"
                      colorScheme="red"
                      onClick={() => onDelete(item)}
                    />
                  </Tooltip>
                </>
              )}
            </HStack>
          </HStack>

          <HStack
            justify="space-between"
            align="flex-start"
            spacing={4}
            wrap={{ base: "wrap", md: "nowrap" }}
          >
            <Box flex="1" minW={{ base: "100%", md: "45%" }}>
              <Text fontSize="xs" fontWeight="bold" color="purple.500" mb={1}>
                Front
              </Text>
              <Box
                fontSize="md"
                fontWeight={500}
                dangerouslySetInnerHTML={{ __html: safeFront }}
              />
              {frontAudios.length > 0 && (
                <Wrap spacing={1.5} mt={2}>
                  {frontAudios.map((src, aIdx) => (
                    <WrapItem key={`b-f-${item.id}-${aIdx}`}>
                      <AnkiAudioPlayer
                        src={src}
                        label={
                          frontAudios.length > 1
                            ? `Audio ${aIdx + 1}`
                            : "Audio"
                        }
                        compact
                      />
                    </WrapItem>
                  ))}
                </Wrap>
              )}
            </Box>

            <Box flex="1" minW={{ base: "100%", md: "45%" }}>
              <Text fontSize="xs" fontWeight="bold" color="blue.500" mb={1}>
                Back (Answer / Definition)
              </Text>
              <Box
                fontSize="sm"
                color={secondaryColor}
                dangerouslySetInnerHTML={{ __html: safeBack }}
              />
              {backAudios.length > 0 && (
                <Wrap spacing={1.5} mt={2}>
                  {backAudios.map((src, aIdx) => (
                    <WrapItem key={`b-b-${item.id}-${aIdx}`}>
                      <AnkiAudioPlayer
                        src={src}
                        label={
                          backAudios.length > 1 ? `Audio ${aIdx + 1}` : "Audio"
                        }
                        compact
                      />
                    </WrapItem>
                  ))}
                </Wrap>
              )}
            </Box>
          </HStack>
        </Stack>
      </Card>
    );
  },
);
BrowserCardItem.displayName = "BrowserCardItem";

export const AnkiCardBrowser: React.FC<AnkiCardBrowserProps> = ({
  rootStudySetId,
  subdecks,
  totalCardsCount,
  subdecksCount,
  isQueueLoading = false,
  isOwner,
  onAddCard,
  onEditCard,
  onCardsMutated,
}) => {
  const toast = useToast();
  const utils = api.useUtils();

  const cardBg = useColorModeValue("white", "gray.800");
  const borderColor = useColorModeValue("gray.200", "gray.700");
  const secondaryColor = useColorModeValue("gray.600", "gray.400");
  const rowHoverBg = useColorModeValue("gray.50", "whiteAlpha.50");
  const headerBg = useColorModeValue("gray.50", "gray.900");
  const bulkBarBg = useColorModeValue("purple.50", "purple.900");

  const [isExpanded, setIsExpanded] = useState(false);
  const [viewMode, setViewMode] = useState<"table" | "cards">("table");

  // Default to vertical Cards layout on mobile screens without SSR hydration mismatch
  useEffect(() => {
    if (typeof window !== "undefined" && window.innerWidth < 768) {
      setViewMode("cards");
    }
  }, []);
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [subdeckId, setSubdeckId] = useState<string>("all");
  const [stateFilter, setStateFilter] = useState<CardStateFilter>("all");
  const [sortBy, setSortBy] = useState<SortByOption>("order");
  const [currentPage, setCurrentPage] = useState(1);
  const [hasLoadedFullPage, setHasLoadedFullPage] = useState(false);

  const browserTopRef = useRef<HTMLDivElement | null>(null);
  const pageSentinelRef = useRef<HTMLDivElement | null>(null);
  const hasScrolledSincePageOpenRef = useRef(false);

  const [selectedMap, setSelectedMap] = useState<
    Map<string, { termId: string; studySetId: string }>
  >(new Map());
  const [drawerCard, setDrawerCard] = useState<AnkiBrowserItem | null>(null);
  const [cardInfoTarget, setCardInfoTarget] = useState<{
    studySetId: string;
    termId: string;
  } | null>(null);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [singleDeleteCard, setSingleDeleteCard] =
    useState<AnkiBrowserItem | null>(null);

  const timezoneOffsetMinutes = useMemo(
    () => new Date().getTimezoneOffset(),
    [],
  );

  const pendingTermIdsRef = useRef<Set<string>>(new Set());
  const [pendingTermIds, setPendingTermIds] = useState<Set<string>>(new Set());
  const bulkInFlightRef = useRef(false);

  // Reset browser state when switching decks
  useEffect(() => {
    setIsExpanded(false);
    setSearchInput("");
    setDebouncedSearch("");
    setSubdeckId("all");
    setStateFilter("all");
    setSortBy("order");
    setCurrentPage(1);
    setHasLoadedFullPage(false);
    setSelectedMap(new Map());
    setDrawerCard(null);
    hasScrolledSincePageOpenRef.current = false;
  }, [rootStudySetId]);

  // StrictMode-safe search debounce (immediate on clear)
  useEffect(() => {
    if (searchInput === "") {
      setDebouncedSearch("");
      return;
    }
    const t = window.setTimeout(() => {
      setDebouncedSearch(searchInput);
    }, 150);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  // Reset to Page 1 on filter/sort changes
  useEffect(() => {
    setCurrentPage(1);
    setHasLoadedFullPage(false);
    setSelectedMap(new Map());
    hasScrolledSincePageOpenRef.current = false;
  }, [rootStudySetId, debouncedSearch, subdeckId, stateFilter, sortBy]);

  const filterKey = `${rootStudySetId}|${debouncedSearch}|${subdeckId}|${stateFilter}|${sortBy}`;
  const settledFilterKeyRef = useRef(filterKey);

  const baseOffset = (currentPage - 1) * ANKI_BROWSER_PAGE_SIZE;
  const headInput = useMemo(
    () => ({
      studySetId: rootStudySetId,
      search: debouncedSearch,
      subdeckId,
      state: stateFilter,
      sortBy,
      page: currentPage,
      pageSize: ANKI_BROWSER_PAGE_SIZE,
      offset: baseOffset,
      limit: ANKI_BROWSER_INITIAL_BATCH,
      timezoneOffsetMinutes,
    }),
    [
      rootStudySetId,
      debouncedSearch,
      subdeckId,
      stateFilter,
      sortBy,
      currentPage,
      baseOffset,
      timezoneOffsetMinutes,
    ],
  );

  const headQuery = api.anki.browseCards.useQuery(headInput, {
    enabled: isExpanded,
    keepPreviousData: true,
    trpc: { context: { skipBatch: true } },
  });

  if (!headQuery.isPreviousData && headQuery.data) {
    settledFilterKeyRef.current = filterKey;
  }
  const isStaleFilterTransition =
    headQuery.isPreviousData && settledFilterKeyRef.current !== filterKey;

  const headItems = useMemo(
    () =>
      isStaleFilterTransition
        ? []
        : ((headQuery.data?.items as AnkiBrowserItem[] | undefined) ?? []),
    [isStaleFilterTransition, headQuery.data?.items],
  );

  const totalCount = isStaleFilterTransition
    ? 0
    : (headQuery.data?.totalCount ?? 0);
  const totalPages = isStaleFilterTransition
    ? 1
    : (headQuery.data?.totalPages ?? 1);
  const remainingOnPage =
    headQuery.isPreviousData || isStaleFilterTransition
      ? 0
      : Math.max(
          0,
          Math.min(
            ANKI_BROWSER_TAIL_BATCH,
            totalCount - (baseOffset + headItems.length),
          ),
        );

  const tailInput = useMemo(
    () => ({
      ...headInput,
      offset: baseOffset + ANKI_BROWSER_INITIAL_BATCH,
      limit: ANKI_BROWSER_TAIL_BATCH,
    }),
    [headInput, baseOffset],
  );

  const tailQuery = api.anki.browseCards.useQuery(tailInput, {
    enabled:
      isExpanded &&
      hasLoadedFullPage &&
      !headQuery.isPreviousData &&
      !isStaleFilterTransition &&
      remainingOnPage > 0,
    keepPreviousData: false,
    trpc: { context: { skipBatch: true } },
  });

  const tailItems = useMemo(
    () =>
      hasLoadedFullPage && !headQuery.isPreviousData && !isStaleFilterTransition
        ? ((tailQuery.data?.items as AnkiBrowserItem[] | undefined) ?? [])
        : [],
    [
      hasLoadedFullPage,
      headQuery.isPreviousData,
      isStaleFilterTransition,
      tailQuery.data?.items,
    ],
  );

  const pageItems = useMemo(
    () =>
      mergeAnkiBrowserPageItems(
        headItems,
        tailItems,
        hasLoadedFullPage &&
          !headQuery.isPreviousData &&
          !isStaleFilterTransition,
      ),
    [
      headItems,
      tailItems,
      hasLoadedFullPage,
      headQuery.isPreviousData,
      isStaleFilterTransition,
    ],
  );

  const totalSubtreeCards =
    headQuery.data?.totalSubtreeCards ?? totalCardsCount ?? 0;
  const effectiveSubdecksCount = subdecksCount ?? subdecks.length;
  const subdeckOptions = headQuery.data?.subdeckOptions ?? [];
  const stateCounts = headQuery.data?.stateCounts ?? {
    all: 0,
    new: 0,
    learning: 0,
    young: 0,
    mature: 0,
    suspended: 0,
    buried: 0,
    leech: 0,
  };

  // Clamp currentPage if deletions shrink totalPages
  useEffect(() => {
    if (
      headQuery.data &&
      !headQuery.isPreviousData &&
      !isStaleFilterTransition &&
      currentPage > totalPages
    ) {
      setHasLoadedFullPage(false);
      setCurrentPage(totalPages);
    }
  }, [
    headQuery.data,
    headQuery.isPreviousData,
    isStaleFilterTransition,
    currentPage,
    totalPages,
  ]);

  // Keep drawerCard synced with fresh cache items
  useEffect(() => {
    if (!drawerCard) return;
    const updated = pageItems.find((x) => x.id === drawerCard.id);
    if (updated && updated !== drawerCard) {
      setDrawerCard(updated);
    }
  }, [pageItems, drawerCard]);

  // Arm scroll-to-load-remaining-10 once per page (never auto-advances across pages)
  useEffect(() => {
    if (!isExpanded || hasLoadedFullPage) return;
    let armed = false;
    const onScroll = () => {
      if (!armed) return;
      hasScrolledSincePageOpenRef.current = true;
      const el = pageSentinelRef.current;
      if (
        el &&
        remainingOnPage > 0 &&
        !headQuery.isFetching &&
        !headQuery.isPreviousData &&
        !isStaleFilterTransition
      ) {
        const rect = el.getBoundingClientRect();
        if (rect.top <= window.innerHeight + 120) {
          setHasLoadedFullPage(true);
        }
      }
    };
    const rafId = window.requestAnimationFrame(() => {
      armed = true;
    });
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", onScroll);
    };
  }, [
    isExpanded,
    hasLoadedFullPage,
    remainingOnPage,
    headQuery.isFetching,
    headQuery.isPreviousData,
    isStaleFilterTransition,
    currentPage,
  ]);

  useEffect(() => {
    const el = pageSentinelRef.current;
    if (
      !el ||
      !isExpanded ||
      hasLoadedFullPage ||
      remainingOnPage <= 0 ||
      headQuery.isFetching ||
      headQuery.isPreviousData ||
      isStaleFilterTransition ||
      typeof IntersectionObserver === "undefined"
    ) {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (
          entries[0]?.isIntersecting &&
          hasScrolledSincePageOpenRef.current
        ) {
          setHasLoadedFullPage(true);
        }
      },
      { rootMargin: "120px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [
    isExpanded,
    hasLoadedFullPage,
    remainingOnPage,
    headQuery.isFetching,
    headQuery.isPreviousData,
    isStaleFilterTransition,
    currentPage,
  ]);

  const goToPage = useCallback(
    (nextPage: number) => {
      const clamped = clampAnkiBrowserPage(nextPage, totalPages);
      if (clamped === currentPage) return;
      hasScrolledSincePageOpenRef.current = false;
      setHasLoadedFullPage(false);
      setCurrentPage(clamped);
      browserTopRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
      });
    },
    [currentPage, totalPages],
  );

  // Prefetch next page's initial 5-card batch once current page is expanded so Next -> Page N+1 is instant
  useEffect(() => {
    if (
      !isExpanded ||
      !hasLoadedFullPage ||
      headQuery.isPreviousData ||
      isStaleFilterTransition ||
      currentPage >= totalPages
    ) {
      return;
    }
    const nextPage = currentPage + 1;
    const nextPageOffset = (nextPage - 1) * ANKI_BROWSER_PAGE_SIZE;
    const nextHeadInput = {
      studySetId: rootStudySetId,
      search: debouncedSearch,
      subdeckId,
      state: stateFilter,
      sortBy,
      page: nextPage,
      pageSize: ANKI_BROWSER_PAGE_SIZE,
      offset: nextPageOffset,
      limit: ANKI_BROWSER_INITIAL_BATCH,
      timezoneOffsetMinutes,
    };
    if (!utils.anki.browseCards.getData(nextHeadInput)) {
      void utils.anki.browseCards.prefetch(nextHeadInput);
    }
  }, [
    isExpanded,
    hasLoadedFullPage,
    headQuery.isPreviousData,
    isStaleFilterTransition,
    currentPage,
    totalPages,
    rootStudySetId,
    debouncedSearch,
    subdeckId,
    stateFilter,
    sortBy,
    timezoneOffsetMinutes,
    utils,
  ]);

  const invalidateAfterMutation = useCallback(
    async (opts?: { refetchBrowse?: boolean }) => {
      const refetchBrowse = opts?.refetchBrowse ?? true;
      await Promise.all([
        utils.anki.browseCards.invalidate(
          { studySetId: rootStudySetId },
          { refetchType: refetchBrowse ? "active" : "none" },
        ),
        utils.anki.getReviewQueue.invalidate(
          { studySetId: rootStudySetId },
          { refetchType: "active" },
        ),
        utils.anki.getDeckTree.invalidate(undefined, { refetchType: "none" }),
      ]);
      onCardsMutated?.();
    },
    [utils, rootStudySetId, onCardsMutated],
  );

  type BrowseCacheData = ReturnType<typeof utils.anki.browseCards.getData>;

  const patchBrowseCaches = useCallback(
    (updater: (prev: NonNullable<BrowseCacheData>) => NonNullable<BrowseCacheData>) => {
      utils.anki.browseCards.setData(headInput, (prev) =>
        prev ? updater(prev) : prev,
      );
      if (hasLoadedFullPage) {
        utils.anki.browseCards.setData(tailInput, (prev) =>
          prev ? updater(prev) : prev,
        );
      }
    },
    [utils, headInput, tailInput, hasLoadedFullPage],
  );

  const bulkMutation = api.anki.bulkCardAction.useMutation({
    onMutate: async (vars) => {
      const affectedIds = new Set(vars.cards.map((c) => c.termId));
      setConfirmBulkDelete(false);
      setSelectedMap(new Map());

      await Promise.all([
        utils.anki.browseCards.cancel(headInput),
        utils.anki.browseCards.cancel(tailInput),
      ]);
      const prevHead = utils.anki.browseCards.getData(headInput);
      const prevTail = utils.anki.browseCards.getData(tailInput);
      const prevDrawer = drawerCard;

      const targetSubdeck =
        vars.action === "move" && vars.targetStudySetId
          ? subdeckOptions.find((opt) => opt.id === vars.targetStudySetId)
          : undefined;

      if (vars.action === "delete") {
        if (drawerCard && affectedIds.has(drawerCard.id)) {
          setDrawerCard(null);
        }
        patchBrowseCaches((prev) => {
          let removedCount = 0;
          const nextStateCounts = { ...prev.stateCounts };
          const nextItems = prev.items.filter((item) => {
            if (!affectedIds.has(item.id)) return true;
            removedCount += 1;
            nextStateCounts.all = Math.max(0, nextStateCounts.all - 1);
            nextStateCounts[item.state] = Math.max(
              0,
              nextStateCounts[item.state] - 1,
            );
            if (item.isLeech) {
              nextStateCounts.leech = Math.max(0, nextStateCounts.leech - 1);
            }
            return false;
          });
          const nextTotalCount = Math.max(0, prev.totalCount - removedCount);
          return {
            ...prev,
            items: nextItems,
            totalCount: nextTotalCount,
            totalSubtreeCards: Math.max(0, prev.totalSubtreeCards - removedCount),
            totalPages: Math.max(1, Math.ceil(nextTotalCount / prev.pageSize)),
            stateCounts: nextStateCounts,
          };
        });
      } else if (
        vars.action === "suspend" ||
        vars.action === "unsuspend" ||
        vars.action === "bury" ||
        vars.action === "unbury"
      ) {
        const resolveNextMeta = (item: {
          state: AnkiBrowserItem["state"];
          queue: string;
          reps: number;
          interval: number;
        }) => {
          if (vars.action === "suspend") {
            return { state: "suspended" as const, queue: "Suspended" as const };
          }
          if (vars.action === "bury") {
            if (item.state === "suspended") {
              return { state: item.state, queue: item.queue };
            }
            return { state: "buried" as const, queue: "UserBuried" as const };
          }
          return inferUnsuspendedState(item);
        };

        if (drawerCard && affectedIds.has(drawerCard.id)) {
          const nextMeta = resolveNextMeta(drawerCard);
          setDrawerCard({ ...drawerCard, ...nextMeta });
        }
        patchBrowseCaches((prev) => {
          const nextStateCounts = { ...prev.stateCounts };
          const mappedItems: typeof prev.items = [];
          let removedByFilter = 0;
          for (const item of prev.items) {
            if (!affectedIds.has(item.id)) {
              mappedItems.push(item);
              continue;
            }
            const nextMeta = resolveNextMeta(item);
            if (item.state !== nextMeta.state) {
              nextStateCounts[item.state] = Math.max(
                0,
                nextStateCounts[item.state] - 1,
              );
              nextStateCounts[nextMeta.state] += 1;
            }
            if (
              stateFilter !== "all" &&
              stateFilter !== "leech" &&
              nextMeta.state !== stateFilter
            ) {
              removedByFilter += 1;
              continue;
            }
            mappedItems.push({
              ...item,
              state: nextMeta.state,
              queue: nextMeta.queue as typeof item.queue,
            });
          }
          const nextTotalCount = Math.max(0, prev.totalCount - removedByFilter);
          return {
            ...prev,
            items: mappedItems,
            totalCount: nextTotalCount,
            totalPages: Math.max(1, Math.ceil(nextTotalCount / prev.pageSize)),
            stateCounts: nextStateCounts,
          };
        });
      } else if (vars.action === "move" && vars.targetStudySetId) {
        const targetId = vars.targetStudySetId;
        if (drawerCard && affectedIds.has(drawerCard.id)) {
          setDrawerCard({
            ...drawerCard,
            studySetId: targetId,
            deckTitle: targetSubdeck?.title ?? drawerCard.deckTitle,
            deckShortName: targetSubdeck?.shortName ?? drawerCard.deckShortName,
          });
        }
        patchBrowseCaches((prev) => {
          let removedByFilter = 0;
          const mappedItems: typeof prev.items = [];
          for (const item of prev.items) {
            if (!affectedIds.has(item.id)) {
              mappedItems.push(item);
              continue;
            }
            if (
              (subdeckId === "direct" && targetId !== rootStudySetId) ||
              (subdeckId !== "all" &&
                subdeckId !== "direct" &&
                subdeckId !== targetId)
            ) {
              removedByFilter += 1;
              continue;
            }
            mappedItems.push({
              ...item,
              studySetId: targetId,
              deckTitle: targetSubdeck?.title ?? item.deckTitle,
              deckShortName: targetSubdeck?.shortName ?? item.deckShortName,
            });
          }
          const nextTotalCount = Math.max(0, prev.totalCount - removedByFilter);
          return {
            ...prev,
            items: mappedItems,
            totalCount: nextTotalCount,
            totalPages: Math.max(1, Math.ceil(nextTotalCount / prev.pageSize)),
          };
        });
      }

      return { prevHead, prevTail, prevDrawer };
    },
    onSuccess: (res, vars) => {
      const actionLabel =
        vars.action === "suspend"
          ? "Suspended"
          : vars.action === "unsuspend"
            ? "Unsuspended"
            : vars.action === "bury"
              ? "Buried"
              : vars.action === "unbury"
                ? "Unburied"
                : vars.action === "delete"
                  ? "Deleted"
                  : "Moved";
      toast({
        title: `${actionLabel} ${res.updatedCount} card(s)`,
        status: "success",
        duration: 2000,
      });
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prevHead !== undefined) {
        utils.anki.browseCards.setData(headInput, ctx.prevHead);
      }
      if (ctx?.prevTail !== undefined) {
        utils.anki.browseCards.setData(tailInput, ctx.prevTail);
      }
      if (ctx?.prevDrawer !== undefined) {
        setDrawerCard(ctx.prevDrawer);
      }
      toast({
        title: "Bulk action failed",
        description: err.message,
        status: "error",
        duration: 3000,
      });
    },
    onSettled: () => {
      bulkInFlightRef.current = false;
      void invalidateAfterMutation();
    },
  });

  const singleSuspendMutation = api.anki.setCardSuspended.useMutation({
    onMutate: async (vars) => {
      await Promise.all([
        utils.anki.browseCards.cancel(headInput),
        utils.anki.browseCards.cancel(tailInput),
      ]);
      const prevHead = utils.anki.browseCards.getData(headInput);
      const prevTail = utils.anki.browseCards.getData(tailInput);
      const prevDrawer = drawerCard;

      if (drawerCard && drawerCard.id === vars.termId) {
        const nextMeta = vars.suspended
          ? { state: "suspended" as const, queue: "Suspended" }
          : inferUnsuspendedState(drawerCard);
        setDrawerCard({ ...drawerCard, ...nextMeta });
      }

      patchBrowseCaches((prev) => {
        const nextStateCounts = { ...prev.stateCounts };
        const nextItems: typeof prev.items = [];
        let removedByFilter = 0;

        for (const item of prev.items) {
          if (item.id !== vars.termId) {
            nextItems.push(item);
            continue;
          }
          const nextMeta = vars.suspended
            ? { state: "suspended" as const, queue: "Suspended" }
            : inferUnsuspendedState(item);
          if (item.state !== nextMeta.state) {
            nextStateCounts[item.state] = Math.max(
              0,
              nextStateCounts[item.state] - 1,
            );
            nextStateCounts[nextMeta.state] += 1;
          }
          if (
            stateFilter !== "all" &&
            stateFilter !== "leech" &&
            nextMeta.state !== stateFilter
          ) {
            removedByFilter += 1;
            continue;
          }
          nextItems.push({
            ...item,
            state: nextMeta.state,
            queue: nextMeta.queue as typeof item.queue,
          });
        }
        const nextTotalCount = Math.max(0, prev.totalCount - removedByFilter);
        return {
          ...prev,
          items: nextItems,
          totalCount: nextTotalCount,
          totalPages: Math.max(1, Math.ceil(nextTotalCount / prev.pageSize)),
          stateCounts: nextStateCounts,
        };
      });

      return { prevHead, prevTail, prevDrawer };
    },
    onSuccess: (_res, vars) => {
      toast({
        title: vars.suspended ? "Card suspended" : "Card unsuspended",
        status: "info",
        duration: 1800,
      });
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prevHead !== undefined) {
        utils.anki.browseCards.setData(headInput, ctx.prevHead);
      }
      if (ctx?.prevTail !== undefined) {
        utils.anki.browseCards.setData(tailInput, ctx.prevTail);
      }
      if (ctx?.prevDrawer !== undefined) {
        setDrawerCard(ctx.prevDrawer);
      }
      toast({
        title: "Failed to update card",
        description: err.message,
        status: "error",
        duration: 3000,
      });
    },
    onSettled: (_data, err, vars) => {
      pendingTermIdsRef.current.delete(vars.termId);
      setPendingTermIds(new Set(pendingTermIdsRef.current));
      void invalidateAfterMutation({ refetchBrowse: Boolean(err) });
    },
  });

  const singleBuryMutation = api.anki.buryCards.useMutation({
    onMutate: async (vars) => {
      await Promise.all([
        utils.anki.browseCards.cancel(headInput),
        utils.anki.browseCards.cancel(tailInput),
      ]);
      const prevHead = utils.anki.browseCards.getData(headInput);
      const prevTail = utils.anki.browseCards.getData(tailInput);
      const prevDrawer = drawerCard;

      if (
        drawerCard &&
        drawerCard.id === vars.termId &&
        drawerCard.state !== "suspended"
      ) {
        setDrawerCard({ ...drawerCard, state: "buried", queue: "UserBuried" });
      }

      patchBrowseCaches((prev) => {
        const nextStateCounts = { ...prev.stateCounts };
        const nextItems: typeof prev.items = [];
        let removedByFilter = 0;

        for (const item of prev.items) {
          if (item.id !== vars.termId || item.state === "suspended") {
            nextItems.push(item);
            continue;
          }
          if (item.state !== "buried") {
            nextStateCounts[item.state] = Math.max(
              0,
              nextStateCounts[item.state] - 1,
            );
            nextStateCounts.buried += 1;
          }
          if (
            stateFilter !== "all" &&
            stateFilter !== "leech" &&
            stateFilter !== "buried"
          ) {
            removedByFilter += 1;
            continue;
          }
          nextItems.push({ ...item, state: "buried", queue: "UserBuried" });
        }
        const nextTotalCount = Math.max(0, prev.totalCount - removedByFilter);
        return {
          ...prev,
          items: nextItems,
          totalCount: nextTotalCount,
          totalPages: Math.max(1, Math.ceil(nextTotalCount / prev.pageSize)),
          stateCounts: nextStateCounts,
        };
      });

      return { prevHead, prevTail, prevDrawer };
    },
    onSuccess: () => {
      toast({
        title: "Card buried until tomorrow",
        status: "info",
        duration: 1800,
      });
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prevHead !== undefined) {
        utils.anki.browseCards.setData(headInput, ctx.prevHead);
      }
      if (ctx?.prevTail !== undefined) {
        utils.anki.browseCards.setData(tailInput, ctx.prevTail);
      }
      if (ctx?.prevDrawer !== undefined) {
        setDrawerCard(ctx.prevDrawer);
      }
      toast({
        title: "Failed to bury card",
        description: err.message,
        status: "error",
        duration: 3000,
      });
    },
    onSettled: (_data, err, vars) => {
      pendingTermIdsRef.current.delete(vars.termId);
      setPendingTermIds(new Set(pendingTermIdsRef.current));
      void invalidateAfterMutation({ refetchBrowse: Boolean(err) });
    },
  });

  const singleDeleteMutation = api.anki.deleteCard.useMutation({
    onMutate: async (vars) => {
      setSingleDeleteCard(null);
      if (drawerCard?.id === vars.termId) {
        setDrawerCard(null);
      }
      setSelectedMap((prev) => {
        if (!prev.has(vars.termId)) return prev;
        const next = new Map(prev);
        next.delete(vars.termId);
        return next;
      });

      const hubQueueInput = {
        studySetId: rootStudySetId,
        timezoneOffsetMinutes,
        ignoreDailyLimit: false,
        includeCards: false,
      };

      await Promise.all([
        utils.anki.browseCards.cancel(headInput),
        utils.anki.browseCards.cancel(tailInput),
        utils.anki.getReviewQueue.cancel(hubQueueInput),
      ]);
      const prevHead = utils.anki.browseCards.getData(headInput);
      const prevTail = utils.anki.browseCards.getData(tailInput);
      const prevQueue = utils.anki.getReviewQueue.getData(hubQueueInput);

      utils.anki.getReviewQueue.setData(hubQueueInput, (prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          totalCards: Math.max(0, prev.totalCards - 1),
          directCardsCount:
            vars.studySetId === rootStudySetId
              ? Math.max(0, prev.directCardsCount - 1)
              : prev.directCardsCount,
        };
      });

      patchBrowseCaches((prev) => {
        let removed = false;
        const nextStateCounts = { ...prev.stateCounts };
        const nextItems = prev.items.filter((item) => {
          if (item.id !== vars.termId) return true;
          removed = true;
          nextStateCounts.all = Math.max(0, nextStateCounts.all - 1);
          nextStateCounts[item.state] = Math.max(
            0,
            nextStateCounts[item.state] - 1,
          );
          return false;
        });
        const dec = removed ? 1 : 0;
        const nextTotalCount = Math.max(0, prev.totalCount - dec);
        return {
          ...prev,
          items: nextItems,
          totalCount: nextTotalCount,
          totalSubtreeCards: Math.max(0, prev.totalSubtreeCards - dec),
          totalPages: Math.max(1, Math.ceil(nextTotalCount / prev.pageSize)),
          stateCounts: nextStateCounts,
        };
      });

      return { prevHead, prevTail, prevQueue, hubQueueInput };
    },
    onSuccess: () => {
      toast({ title: "Card deleted", status: "info", duration: 1800 });
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prevHead !== undefined) {
        utils.anki.browseCards.setData(headInput, ctx.prevHead);
      }
      if (ctx?.prevTail !== undefined) {
        utils.anki.browseCards.setData(tailInput, ctx.prevTail);
      }
      if (ctx?.prevQueue !== undefined && ctx?.hubQueueInput) {
        utils.anki.getReviewQueue.setData(ctx.hubQueueInput, ctx.prevQueue);
      }
      toast({
        title: "Failed to delete card",
        description: err.message,
        status: "error",
        duration: 3000,
      });
    },
    onSettled: (_data, err, vars) => {
      pendingTermIdsRef.current.delete(vars.termId);
      setPendingTermIds(new Set(pendingTermIdsRef.current));
      void invalidateAfterMutation({ refetchBrowse: Boolean(err) });
    },
  });

  const allPageSelected =
    pageItems.length > 0 && pageItems.every((item) => selectedMap.has(item.id));
  const somePageSelected =
    pageItems.some((item) => selectedMap.has(item.id)) && !allPageSelected;

  const toggleSelectAllOnPage = useCallback(() => {
    setSelectedMap((prev) => {
      const next = new Map(prev);
      if (allPageSelected) {
        pageItems.forEach((item) => next.delete(item.id));
      } else {
        pageItems.forEach((item) =>
          next.set(item.id, { termId: item.id, studySetId: item.studySetId }),
        );
      }
      return next;
    });
  }, [allPageSelected, pageItems]);

  const toggleRowSelect = useCallback((item: AnkiBrowserItem) => {
    setSelectedMap((prev) => {
      const next = new Map(prev);
      if (next.has(item.id)) {
        next.delete(item.id);
      } else {
        next.set(item.id, { termId: item.id, studySetId: item.studySetId });
      }
      return next;
    });
  }, []);

  const openEditorForItem = useCallback(
    (item: AnkiBrowserItem) => {
      onEditCard({
        termId: item.id,
        studySetId: item.studySetId,
        word: item.word,
        definition: item.definition,
        wordRichText: item.wordRichText,
        assetUrl: item.assetUrl,
      });
    },
    [onEditCard],
  );

  const handleToggleSuspend = useCallback(
    (item: AnkiBrowserItem) => {
      if (pendingTermIdsRef.current.has(item.id)) return;
      pendingTermIdsRef.current.add(item.id);
      setPendingTermIds(new Set(pendingTermIdsRef.current));
      singleSuspendMutation.mutate({
        studySetId: item.studySetId,
        termId: item.id,
        suspended: item.state !== "suspended",
        timezoneOffsetMinutes,
      });
    },
    [singleSuspendMutation, timezoneOffsetMinutes],
  );

  const handleToggleBury = useCallback(
    (item: AnkiBrowserItem) => {
      if (
        item.state === "suspended" ||
        pendingTermIdsRef.current.has(item.id)
      ) {
        return;
      }
      if (item.state === "buried") {
        if (bulkInFlightRef.current || bulkMutation.isLoading) return;
        bulkInFlightRef.current = true;
        bulkMutation.mutate({
          rootStudySetId,
          cards: [{ termId: item.id, studySetId: item.studySetId }],
          action: "unbury",
          timezoneOffsetMinutes,
        });
        return;
      }
      pendingTermIdsRef.current.add(item.id);
      setPendingTermIds(new Set(pendingTermIdsRef.current));
      singleBuryMutation.mutate({
        studySetId: item.studySetId,
        termId: item.id,
        scope: "card",
        timezoneOffsetMinutes,
      });
    },
    [bulkMutation, rootStudySetId, singleBuryMutation, timezoneOffsetMinutes],
  );

  const handleOpenCardInfo = useCallback((item: AnkiBrowserItem) => {
    setCardInfoTarget({
      studySetId: item.studySetId,
      termId: item.id,
    });
  }, []);

  const handleOpenDeleteConfirm = useCallback((item: AnkiBrowserItem) => {
    if (pendingTermIdsRef.current.has(item.id)) return;
    setSingleDeleteCard(item);
  }, []);

  const selectedArray = useMemo(
    () => Array.from(selectedMap.values()),
    [selectedMap],
  );

  const runBulkAction = useCallback(
    (
      action: "suspend" | "unsuspend" | "bury" | "unbury" | "delete" | "move",
      targetStudySetId?: string,
    ) => {
      if (
        bulkInFlightRef.current ||
        bulkMutation.isLoading ||
        selectedArray.length === 0
      ) {
        return;
      }
      bulkInFlightRef.current = true;
      bulkMutation.mutate({
        rootStudySetId,
        cards: selectedArray,
        action,
        timezoneOffsetMinutes,
        ...(targetStudySetId ? { targetStudySetId } : {}),
      });
    },
    [bulkMutation, rootStudySetId, selectedArray, timezoneOffsetMinutes],
  );

  const drawerContent = useMemo(() => {
    if (!drawerCard) return null;
    const safeFront = sanitizeAnkiHtml(drawerCard.word).html;
    const safeBack = sanitizeAnkiHtml(drawerCard.definition).html;
    const frontAudios = extractAnkiAudioSources(safeFront);
    const backAudios = extractAnkiAudioSources(safeBack);
    return { safeFront, safeBack, frontAudios, backAudios };
  }, [drawerCard]);

  const { start: showingStart, end: showingEnd } = getAnkiBrowserShowingRange(
    currentPage,
    pageItems.length,
    totalCount,
    ANKI_BROWSER_PAGE_SIZE,
  );

  const isInitialListLoading =
    isExpanded &&
    ((headQuery.isLoading && !headQuery.data) || isStaleFilterTransition);

  return (
    <Stack ref={browserTopRef} spacing={4} pt={2}>
      {/* Collapsed/Expanded Header */}
      <Card
        bg={cardBg}
        borderWidth="1px"
        borderColor={borderColor}
        rounded="xl"
        px={4}
        py={3}
      >
        <HStack justify="space-between" align="center" wrap="wrap" gap={3}>
          <HStack spacing={2.5} flexWrap="wrap">
            <Heading size="md" fontFamily={outfit.style.fontFamily}>
              Cards in This Deck (
              {isQueueLoading &&
              !headQuery.data &&
              totalCardsCount === undefined ? (
                <Spinner size="xs" mx={1} />
              ) : (
                totalSubtreeCards.toLocaleString()
              )}
              )
            </Heading>
            {effectiveSubdecksCount > 0 && (
              <Badge colorScheme="purple" variant="subtle" rounded="md">
                Includes {effectiveSubdecksCount} subdeck
                {effectiveSubdecksCount > 1 ? "s" : ""}
              </Badge>
            )}
          </HStack>

          <HStack spacing={2} flexWrap="wrap">
            {isExpanded && (
              <ButtonGroup size="sm" isAttached variant="outline">
                <Button
                  leftIcon={<IconTable size={15} />}
                  colorScheme={viewMode === "table" ? "purple" : "gray"}
                  variant={viewMode === "table" ? "solid" : "outline"}
                  onClick={() => setViewMode("table")}
                >
                  Table
                </Button>
                <Button
                  leftIcon={<IconLayoutList size={15} />}
                  colorScheme={viewMode === "cards" ? "purple" : "gray"}
                  variant={viewMode === "cards" ? "solid" : "outline"}
                  onClick={() => setViewMode("cards")}
                >
                  Cards
                </Button>
              </ButtonGroup>
            )}

            <Button
              size="sm"
              variant={isExpanded ? "outline" : "solid"}
              colorScheme="purple"
              aria-expanded={isExpanded}
              rightIcon={
                isExpanded ? (
                  <IconChevronDown size={15} />
                ) : (
                  <IconChevronRight size={15} />
                )
              }
              onClick={() => setIsExpanded((prev) => !prev)}
            >
              {isExpanded ? "Hide cards" : "Browse cards"}
            </Button>
          </HStack>
        </HStack>
      </Card>

      {isExpanded && (
        <>
          {/* Filter Toolbar */}
          <HStack spacing={2.5} wrap="wrap">
            <InputGroup maxW={{ base: "full", md: "380px" }} size="sm" flex="1">
              <InputLeftElement pointerEvents="none">
                <Icon as={IconSearch} color="gray.400" />
              </InputLeftElement>
              <Input
                placeholder="Search or Anki syntax (tag:leech, is:buried, prop:ivl>=10)..."
                rounded="lg"
                fontSize="sm"
                pr="2rem"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
              <InputRightElement>
                <Tooltip
                  label='Supports Anki search syntax: tag:leech, is:new, is:due, is:review, is:buried, is:suspended, prop:ivl>=10, prop:lapses>=3, rated:7:1, added:7, deck:"Name", -negate, OR'
                  fontSize="xs"
                  placement="top"
                >
                  <Box
                    as="span"
                    display="inline-flex"
                    color="gray.400"
                    cursor="help"
                    aria-label="Anki search syntax help"
                  >
                    <IconInfoCircle size={15} />
                  </Box>
                </Tooltip>
              </InputRightElement>
            </InputGroup>

            {subdeckOptions.length > 1 && (
              <Select
                size="sm"
                rounded="lg"
                maxW={{ base: "full", sm: "210px" }}
                value={subdeckId}
                onChange={(e) => setSubdeckId(e.target.value)}
              >
                <option value="all">
                  All decks ({totalSubtreeCards.toLocaleString()})
                </option>
                {subdeckOptions.map((opt, idx) => (
                  <option key={opt.id} value={opt.id}>
                    {idx === 0 ? `${opt.shortName} (Direct)` : opt.shortName} (
                    {opt.totalCards})
                  </option>
                ))}
              </Select>
            )}

            <Select
              size="sm"
              rounded="lg"
              maxW={{ base: "full", sm: "180px" }}
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortByOption)}
            >
              <option value="order">Sort: Deck order</option>
              <option value="due_asc">Sort: Due earliest</option>
              <option value="due_desc">Sort: Due latest</option>
              <option value="alpha_asc">Sort: A → Z</option>
              <option value="alpha_desc">Sort: Z → A</option>
              <option value="lapses_desc">Sort: Most lapses</option>
            </Select>
          </HStack>

          {/* State Filter Pills */}
          <Wrap spacing={1.5}>
            {(
              [
                { id: "all", label: "All", dotColor: undefined },
                { id: "new", label: "New", dotColor: STATE_META.new.dotColor },
                {
                  id: "learning",
                  label: "Learning",
                  dotColor: STATE_META.learning.dotColor,
                },
                {
                  id: "young",
                  label: "Young",
                  dotColor: STATE_META.young.dotColor,
                },
                {
                  id: "mature",
                  label: "Mature",
                  dotColor: STATE_META.mature.dotColor,
                },
                {
                  id: "suspended",
                  label: "Suspended",
                  dotColor: STATE_META.suspended.dotColor,
                },
                {
                  id: "buried",
                  label: "Buried",
                  dotColor: STATE_META.buried.dotColor,
                },
                {
                  id: "leech",
                  label: "Leech",
                  dotColor: "#e53e3e",
                },
              ] as const
            ).map((pill) => {
              const active = stateFilter === pill.id;
              return (
                <WrapItem key={pill.id}>
                  <Button
                    size="xs"
                    rounded="full"
                    variant={active ? "solid" : "outline"}
                    colorScheme={active ? "purple" : "gray"}
                    onClick={() => setStateFilter(pill.id)}
                  >
                    <HStack spacing={1.5}>
                      {pill.dotColor && (
                        <Box
                          w="7px"
                          h="7px"
                          rounded="full"
                          bg={pill.dotColor}
                          flexShrink={0}
                        />
                      )}
                      <Text>
                        {pill.label} ({stateCounts[pill.id].toLocaleString()})
                      </Text>
                    </HStack>
                  </Button>
                </WrapItem>
              );
            })}
          </Wrap>

          {/* Bulk Action Bar */}
          {isOwner && selectedArray.length > 0 && (
            <HStack
              bg={bulkBarBg}
              borderWidth="1px"
              borderColor="purple.300"
              rounded="xl"
              px={3.5}
              py={2}
              justify="space-between"
              wrap="wrap"
              gap={2}
            >
              <Text fontSize="xs" fontWeight={700}>
                {selectedArray.length} card
                {selectedArray.length > 1 ? "s" : ""} selected
              </Text>
              <HStack spacing={1.5} wrap="wrap">
                <Button
                  size="xs"
                  leftIcon={<IconPlayerPause size={13} />}
                  isLoading={bulkMutation.isLoading}
                  isDisabled={bulkMutation.isLoading}
                  onClick={() => runBulkAction("suspend")}
                >
                  Suspend
                </Button>
                <Button
                  size="xs"
                  leftIcon={<IconPlayerPlay size={13} />}
                  isLoading={bulkMutation.isLoading}
                  isDisabled={bulkMutation.isLoading}
                  onClick={() => runBulkAction("unsuspend")}
                >
                  Unsuspend
                </Button>
                <Button
                  size="xs"
                  leftIcon={<IconEyeOff size={13} />}
                  isLoading={bulkMutation.isLoading}
                  isDisabled={bulkMutation.isLoading}
                  onClick={() => runBulkAction("bury")}
                >
                  Bury
                </Button>
                <Button
                  size="xs"
                  leftIcon={<IconEye size={13} />}
                  isLoading={bulkMutation.isLoading}
                  isDisabled={bulkMutation.isLoading}
                  onClick={() => runBulkAction("unbury")}
                >
                  Unbury
                </Button>
                {subdeckOptions.length > 1 && (
                  <Menu isLazy>
                    <MenuButton
                      as={Button}
                      size="xs"
                      leftIcon={<IconFolderSymlink size={13} />}
                      rightIcon={<IconChevronDown size={13} />}
                      isLoading={bulkMutation.isLoading}
                      isDisabled={bulkMutation.isLoading}
                    >
                      Move to
                    </MenuButton>
                    <MenuList fontSize="xs" zIndex={30}>
                      {subdeckOptions.map((opt) => (
                        <MenuItem
                          key={opt.id}
                          isDisabled={bulkMutation.isLoading}
                          onClick={() => runBulkAction("move", opt.id)}
                        >
                          {opt.shortName}
                        </MenuItem>
                      ))}
                    </MenuList>
                  </Menu>
                )}
                <Button
                  size="xs"
                  colorScheme="red"
                  variant="outline"
                  leftIcon={<IconTrash size={13} />}
                  isLoading={bulkMutation.isLoading}
                  isDisabled={bulkMutation.isLoading}
                  onClick={() => {
                    if (!bulkMutation.isLoading) {
                      setConfirmBulkDelete(true);
                    }
                  }}
                >
                  Delete
                </Button>
                <IconButton
                  aria-label="Clear selection"
                  icon={<IconX size={13} />}
                  size="xs"
                  variant="ghost"
                  onClick={() => setSelectedMap(new Map())}
                />
              </HStack>
            </HStack>
          )}

          {/* Loading Skeleton */}
          {isInitialListLoading && pageItems.length === 0 && (
            <Stack spacing={2}>
              <Skeleton h="38px" rounded="lg" />
              <Skeleton h="38px" rounded="lg" />
              <Skeleton h="38px" rounded="lg" />
              <Skeleton h="38px" rounded="lg" />
              <Skeleton h="38px" rounded="lg" />
            </Stack>
          )}

          {/* Error State */}
          {headQuery.isError && !isInitialListLoading && pageItems.length === 0 && (
            <Card
              bg={cardBg}
              borderWidth="1px"
              borderColor="red.300"
              rounded="xl"
              p={6}
              textAlign="center"
            >
              <Stack spacing={3} align="center">
                <Text fontSize="sm" color="red.500" fontWeight={600}>
                  {headQuery.error?.message || "Failed to load cards."}
                </Text>
                <Button
                  size="xs"
                  colorScheme="red"
                  variant="outline"
                  onClick={() => void headQuery.refetch()}
                >
                  Retry
                </Button>
              </Stack>
            </Card>
          )}

          {/* Empty State */}
          {!isInitialListLoading && !headQuery.isError && pageItems.length === 0 && (
            <Card
              bg={cardBg}
              borderWidth="2px"
              borderStyle="dashed"
              borderColor={borderColor}
              rounded="2xl"
              p={8}
              textAlign="center"
            >
              <Stack spacing={3} align="center">
                <Text fontWeight={700}>
                  {debouncedSearch ||
                  stateFilter !== "all" ||
                  subdeckId !== "all"
                    ? "No matching cards found"
                    : "No cards in this deck yet"}
                </Text>
                {isOwner &&
                  !debouncedSearch &&
                  stateFilter === "all" &&
                  subdeckId === "all" &&
                  onAddCard && (
                    <Button
                      size="sm"
                      colorScheme="blue"
                      leftIcon={<IconPlus size={15} />}
                      onClick={onAddCard}
                    >
                      Add First Card
                    </Button>
                  )}
              </Stack>
            </Card>
          )}

          {/* Table View (Default) */}
          {pageItems.length > 0 && viewMode === "table" && (
            <Box
              bg={cardBg}
              borderWidth="1px"
              borderColor={borderColor}
              rounded="xl"
              overflowX="auto"
              opacity={headQuery.isPreviousData ? 0.65 : 1}
              transition="opacity 0.15s ease"
            >
              <Table size="sm" variant="simple">
                <Thead bg={headerBg}>
                  <Tr>
                    {isOwner && (
                      <Th w="36px" px={3}>
                        <Checkbox
                          isChecked={allPageSelected}
                          isIndeterminate={somePageSelected}
                          onChange={toggleSelectAllOnPage}
                        />
                      </Th>
                    )}
                    <Th>Card / Front</Th>
                    <Th display={{ base: "none", sm: "table-cell" }}>Deck</Th>
                    <Th>State</Th>
                    <Th>Due</Th>
                    <Th isNumeric display={{ base: "none", md: "table-cell" }}>
                      Memory / Ease
                    </Th>
                    <Th w={isOwner ? "132px" : "44px"} textAlign="right">
                      Actions
                    </Th>
                  </Tr>
                </Thead>
                <Tbody>
                  {pageItems.map((item) => (
                    <BrowserTableRow
                      key={item.id}
                      item={item}
                      isOwner={isOwner}
                      isSelected={selectedMap.has(item.id)}
                      isActionPending={pendingTermIds.has(item.id)}
                      debouncedSearch={debouncedSearch}
                      rowHoverBg={rowHoverBg}
                      secondaryColor={secondaryColor}
                      onToggleSelect={toggleRowSelect}
                      onOpenDrawer={setDrawerCard}
                      onOpenCardInfo={handleOpenCardInfo}
                      onEdit={openEditorForItem}
                      onToggleBury={handleToggleBury}
                      onToggleSuspend={handleToggleSuspend}
                      onDelete={handleOpenDeleteConfirm}
                    />
                  ))}
                </Tbody>
              </Table>
            </Box>
          )}

          {/* Card List View */}
          {pageItems.length > 0 && viewMode === "cards" && (
            <Stack
              spacing={3}
              opacity={headQuery.isPreviousData ? 0.65 : 1}
              transition="opacity 0.15s ease"
            >
              {pageItems.map((item, index) => (
                <BrowserCardItem
                  key={item.id}
                  item={item}
                  globalIndex={getAnkiBrowserGlobalIndex(
                    currentPage,
                    index,
                    ANKI_BROWSER_PAGE_SIZE,
                  )}
                  isOwner={isOwner}
                  isSelected={selectedMap.has(item.id)}
                  isActionPending={pendingTermIds.has(item.id)}
                  cardBg={cardBg}
                  borderColor={borderColor}
                  secondaryColor={secondaryColor}
                  onToggleSelect={toggleRowSelect}
                  onOpenCardInfo={handleOpenCardInfo}
                  onEdit={openEditorForItem}
                  onToggleBury={handleToggleBury}
                  onToggleSuspend={handleToggleSuspend}
                  onDelete={handleOpenDeleteConfirm}
                />
              ))}
            </Stack>
          )}

          {/* 5 -> 15 -> Next Page Footer */}
          {totalCount > 0 && (
            <Stack spacing={2.5} pt={1}>
              <Box ref={pageSentinelRef} h="1px" w="full" />

              {tailQuery.isFetching && (
                <HStack
                  spacing={2}
                  color={secondaryColor}
                  fontSize="xs"
                  justify="center"
                >
                  <Spinner size="xs" />
                  <Text>Loading remaining {remainingOnPage} cards...</Text>
                </HStack>
              )}

              <HStack justify="space-between" w="full" wrap="wrap" gap={2}>
                <HStack spacing={2.5} wrap="wrap">
                  <Text fontSize="xs" color={secondaryColor}>
                    Showing{" "}
                    {showingStart > 0
                      ? `${showingStart.toLocaleString()}–${showingEnd.toLocaleString()}`
                      : "0"}{" "}
                    of {totalCount.toLocaleString()} card
                    {totalCount > 1 ? "s" : ""}
                  </Text>
                  {!hasLoadedFullPage &&
                    remainingOnPage > 0 &&
                    !tailQuery.isFetching && (
                      <Button
                        size="xs"
                        variant="outline"
                        colorScheme="purple"
                        onClick={() => setHasLoadedFullPage(true)}
                      >
                        Show remaining {remainingOnPage} card
                        {remainingOnPage > 1 ? "s" : ""}
                      </Button>
                    )}
                </HStack>

                <HStack spacing={2}>
                  <Button
                    size="xs"
                    variant="outline"
                    leftIcon={<IconChevronLeft size={14} />}
                    isDisabled={currentPage <= 1 || headQuery.isFetching}
                    onClick={() => goToPage(currentPage - 1)}
                  >
                    Prev
                  </Button>
                  <Text fontSize="xs" fontWeight={600} color={secondaryColor}>
                    Page {currentPage} of {totalPages}
                  </Text>
                  <Button
                    size="xs"
                    variant="outline"
                    rightIcon={<IconChevronRight size={14} />}
                    isDisabled={
                      currentPage >= totalPages || headQuery.isFetching
                    }
                    onClick={() => goToPage(currentPage + 1)}
                  >
                    Next
                  </Button>
                </HStack>
              </HStack>
            </Stack>
          )}
        </>
      )}

      {/* Card Detail Drawer */}
      {drawerCard && (
        <Drawer
          isOpen
          placement="right"
          size="lg"
          onClose={() => setDrawerCard(null)}
        >
          <DrawerOverlay />
          <DrawerContent motionProps={{ initial: false, transition: { duration: 0 } }}>
          <DrawerCloseButton />
          <DrawerHeader borderBottomWidth="1px" borderColor={borderColor}>
            <HStack spacing={2} pr={6} flexWrap="wrap">
              <Text fontWeight={800}>Card Details</Text>
              {drawerCard && (
                <>
                  <Badge colorScheme="purple" variant="subtle">
                    {drawerCard.deckShortName}
                  </Badge>
                  <Badge
                    colorScheme={STATE_META[drawerCard.state].colorScheme}
                    variant="subtle"
                  >
                    {STATE_META[drawerCard.state].label}
                  </Badge>
                  {drawerCard.isLeech && (
                    <Badge colorScheme="red" variant="solid">
                      Leech
                    </Badge>
                  )}
                </>
              )}
            </HStack>
          </DrawerHeader>
          <DrawerBody py={5}>
            {drawerCard && drawerContent && (
              <Stack
                spacing={5}
                sx={{
                  overflowWrap: "anywhere",
                  ".anki-cloze": {
                    bg: "orange.100",
                    color: "orange.800",
                    fontWeight: "bold",
                    px: 1,
                    rounded: "sm",
                  },
                  ".anki-img, img": {
                    maxH: "220px",
                    objectFit: "contain",
                    my: 2,
                    rounded: "md",
                  },
                }}
              >
                <SimpleGrid columns={{ base: 2, sm: 3 }} spacing={2.5}>
                  <Box
                    p={2.5}
                    rounded="lg"
                    borderWidth="1px"
                    borderColor={borderColor}
                  >
                    <Text fontSize="2xs" color={secondaryColor}>
                      Queue / State
                    </Text>
                    <Text fontSize="sm" fontWeight={700}>
                      {drawerCard.queue}
                    </Text>
                  </Box>
                  <Box
                    p={2.5}
                    rounded="lg"
                    borderWidth="1px"
                    borderColor={borderColor}
                  >
                    <Text fontSize="2xs" color={secondaryColor}>
                      Interval
                    </Text>
                    <Text fontSize="sm" fontWeight={700}>
                      {drawerCard.interval}d
                    </Text>
                  </Box>
                  <Box
                    p={2.5}
                    rounded="lg"
                    borderWidth="1px"
                    borderColor={borderColor}
                  >
                    <Text fontSize="2xs" color={secondaryColor}>
                      Ease Factor
                    </Text>
                    <Text fontSize="sm" fontWeight={700}>
                      {Math.round(drawerCard.easeFactor / 10)}%
                    </Text>
                  </Box>
                  <Box
                    p={2.5}
                    rounded="lg"
                    borderWidth="1px"
                    borderColor={borderColor}
                  >
                    <Text fontSize="2xs" color={secondaryColor}>
                      Reps
                    </Text>
                    <Text fontSize="sm" fontWeight={700}>
                      {drawerCard.reps}
                    </Text>
                  </Box>
                  <Box
                    p={2.5}
                    rounded="lg"
                    borderWidth="1px"
                    borderColor={borderColor}
                  >
                    <Text fontSize="2xs" color={secondaryColor}>
                      Lapses
                    </Text>
                    <Text fontSize="sm" fontWeight={700}>
                      {drawerCard.lapses}
                    </Text>
                  </Box>
                  <Box
                    p={2.5}
                    rounded="lg"
                    borderWidth="1px"
                    borderColor={borderColor}
                  >
                    <Text fontSize="2xs" color={secondaryColor}>
                      Due
                    </Text>
                    <Text fontSize="sm" fontWeight={700}>
                      {formatDueCell(drawerCard)}
                    </Text>
                  </Box>
                  {typeof drawerCard.stability === "number" && (
                    <Box
                      p={2.5}
                      rounded="lg"
                      borderWidth="1px"
                      borderColor={borderColor}
                    >
                      <Text fontSize="2xs" color={secondaryColor}>
                        FSRS Stability
                      </Text>
                      <Text fontSize="sm" fontWeight={700} color="purple.500">
                        {drawerCard.stability.toFixed(2)}d
                      </Text>
                    </Box>
                  )}
                  {typeof drawerCard.difficulty === "number" && (
                    <Box
                      p={2.5}
                      rounded="lg"
                      borderWidth="1px"
                      borderColor={borderColor}
                    >
                      <Text fontSize="2xs" color={secondaryColor}>
                        FSRS Difficulty
                      </Text>
                      <Text fontSize="sm" fontWeight={700} color="purple.500">
                        {formatFsrsDifficultyPct(drawerCard.difficulty)} (
                        {drawerCard.difficulty.toFixed(2)})
                      </Text>
                    </Box>
                  )}
                  {typeof drawerCard.retrievability === "number" && (
                    <Box
                      p={2.5}
                      rounded="lg"
                      borderWidth="1px"
                      borderColor={borderColor}
                    >
                      <Text fontSize="2xs" color={secondaryColor}>
                        FSRS Retrievability
                      </Text>
                      <Text fontSize="sm" fontWeight={700} color="purple.500">
                        {(drawerCard.retrievability * 100).toFixed(1)}%
                      </Text>
                    </Box>
                  )}
                </SimpleGrid>

                {drawerCard.ankiTags && drawerCard.ankiTags.length > 0 && (
                  <Wrap spacing={1.5}>
                    {drawerCard.ankiTags.map((tag) => (
                      <WrapItem key={tag}>
                        <Badge
                          colorScheme={
                            tag.toLowerCase() === "leech" ? "red" : "gray"
                          }
                          variant={
                            tag.toLowerCase() === "leech" ? "solid" : "subtle"
                          }
                          fontSize="2xs"
                        >
                          {tag}
                        </Badge>
                      </WrapItem>
                    ))}
                  </Wrap>
                )}

                <Divider />

                <Box>
                  <Text
                    fontSize="xs"
                    fontWeight={700}
                    color="purple.500"
                    mb={1.5}
                  >
                    Front
                  </Text>
                  <Box
                    fontSize="md"
                    fontWeight={500}
                    dangerouslySetInnerHTML={{
                      __html: drawerContent.safeFront,
                    }}
                  />
                  {drawerContent.frontAudios.length > 0 && (
                    <Wrap spacing={1.5} mt={2}>
                      {drawerContent.frontAudios.map((src, i) => (
                        <WrapItem key={`drw-f-${i}`}>
                          <AnkiAudioPlayer
                            src={src}
                            label={
                              drawerContent.frontAudios.length > 1
                                ? `Audio ${i + 1}`
                                : "Audio"
                            }
                            compact
                          />
                        </WrapItem>
                      ))}
                    </Wrap>
                  )}
                </Box>

                <Divider />

                <Box>
                  <Text
                    fontSize="xs"
                    fontWeight={700}
                    color="blue.500"
                    mb={1.5}
                  >
                    Back (Answer / Definition)
                  </Text>
                  <Box
                    fontSize="sm"
                    dangerouslySetInnerHTML={{ __html: drawerContent.safeBack }}
                  />
                  {drawerContent.backAudios.length > 0 && (
                    <Wrap spacing={1.5} mt={2}>
                      {drawerContent.backAudios.map((src, i) => (
                        <WrapItem key={`drw-b-${i}`}>
                          <AnkiAudioPlayer
                            src={src}
                            label={
                              drawerContent.backAudios.length > 1
                                ? `Audio ${i + 1}`
                                : "Audio"
                            }
                            compact
                          />
                        </WrapItem>
                      ))}
                    </Wrap>
                  )}
                </Box>
              </Stack>
            )}
          </DrawerBody>
          {drawerCard && (
            <DrawerFooter
              borderTopWidth="1px"
              borderColor={borderColor}
              gap={2}
              flexWrap="wrap"
            >
              <Button
                size="sm"
                variant="outline"
                colorScheme="purple"
                leftIcon={<IconInfoCircle size={15} />}
                onClick={() => handleOpenCardInfo(drawerCard)}
              >
                Card Info
              </Button>
              {isOwner && (
                <>
                  <Button
                    size="sm"
                    leftIcon={<IconEdit size={15} />}
                    colorScheme="blue"
                    onClick={() => {
                      const target = drawerCard;
                      setDrawerCard(null);
                      openEditorForItem(target);
                    }}
                  >
                    Edit
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    leftIcon={
                      drawerCard.state === "buried" ? (
                        <IconEye size={15} />
                      ) : (
                        <IconEyeOff size={15} />
                      )
                    }
                    isLoading={pendingTermIds.has(drawerCard.id)}
                    isDisabled={
                      pendingTermIds.has(drawerCard.id) ||
                      drawerCard.state === "suspended"
                    }
                    onClick={() => handleToggleBury(drawerCard)}
                  >
                    {drawerCard.state === "buried" ? "Unbury" : "Bury"}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    leftIcon={
                      drawerCard.state === "suspended" ? (
                        <IconPlayerPlay size={15} />
                      ) : (
                        <IconPlayerPause size={15} />
                      )
                    }
                    isLoading={pendingTermIds.has(drawerCard.id)}
                    isDisabled={pendingTermIds.has(drawerCard.id)}
                    onClick={() => handleToggleSuspend(drawerCard)}
                  >
                    {drawerCard.state === "suspended" ? "Unsuspend" : "Suspend"}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    colorScheme="red"
                    leftIcon={<IconTrash size={15} />}
                    onClick={() => handleOpenDeleteConfirm(drawerCard)}
                  >
                    Delete
                  </Button>
                </>
              )}
            </DrawerFooter>
          )}
          </DrawerContent>
        </Drawer>
      )}

      {/* Card Info Modal */}
      {cardInfoTarget && (
        <AnkiCardInfoModal
          isOpen={Boolean(cardInfoTarget)}
          onClose={() => setCardInfoTarget(null)}
          studySetId={cardInfoTarget.studySetId}
          termId={cardInfoTarget.termId}
        />
      )}

      {/* Bulk Delete Confirm Modal */}
      <ConfirmModal
        isOpen={confirmBulkDelete}
        onClose={() => setConfirmBulkDelete(false)}
        heading={`Delete ${selectedArray.length} selected card(s)?`}
        body={
          <Text>
            All selected cards and their spaced-repetition progress will be
            permanently removed.
          </Text>
        }
        actionText="Delete Cards"
        isLoading={bulkMutation.isLoading}
        onConfirm={() => runBulkAction("delete")}
        destructive
      />

      {/* Single Delete Confirm Modal */}
      <ConfirmModal
        isOpen={Boolean(singleDeleteCard)}
        onClose={() => setSingleDeleteCard(null)}
        heading="Delete this card?"
        body={<Text>This card and its SRS schedule will be removed.</Text>}
        actionText="Delete Card"
        isLoading={singleDeleteMutation.isLoading}
        onConfirm={() => {
          if (
            !singleDeleteCard ||
            singleDeleteMutation.isLoading ||
            pendingTermIdsRef.current.has(singleDeleteCard.id)
          ) {
            return;
          }
          pendingTermIdsRef.current.add(singleDeleteCard.id);
          setPendingTermIds(new Set(pendingTermIdsRef.current));
          singleDeleteMutation.mutate({
            studySetId: singleDeleteCard.studySetId,
            termId: singleDeleteCard.id,
          });
        }}
        destructive
      />
    </Stack>
  );
};

export default AnkiCardBrowser;
