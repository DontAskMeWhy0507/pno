import React, { useEffect, useMemo, useRef, useState } from "react";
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
  IconEdit,
  IconFolderSymlink,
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
import type { EditableAnkiCard } from "./anki-card-editor-modal";

type CardStateFilter =
  | "all"
  | "new"
  | "learning"
  | "young"
  | "mature"
  | "suspended";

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
  state: "new" | "learning" | "young" | "mature" | "suspended";
  queue: string;
  interval: number;
  easeFactor: number;
  reps: number;
  lapses: number;
  due: Date | string | null;
}

export interface AnkiCardBrowserProps {
  rootStudySetId: string;
  rootTitle: string;
  subdecks: AnkiDeckTreeNode[];
  isOwner: boolean;
  onAddCard?: () => void;
  onEditCard: (card: EditableAnkiCard) => void;
  onCardsMutated?: () => void;
}

const STATE_META: Record<
  "new" | "learning" | "young" | "mature" | "suspended",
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
};

function HighlightText({ text, query }: { text: string; query: string }) {
  const markBg = useColorModeValue("orange.100", "orange.700");
  const segments = useMemo(
    () => splitHighlightSegments(text, query),
    [text, query],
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

export const AnkiCardBrowser: React.FC<AnkiCardBrowserProps> = ({
  rootStudySetId,
  subdecks,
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

  const PAGE_SIZE = 15;
  const [viewMode, setViewMode] = useState<"table" | "cards">("table");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [subdeckId, setSubdeckId] = useState<string>("all");
  const [stateFilter, setStateFilter] = useState<CardStateFilter>("all");
  const [sortBy, setSortBy] = useState<SortByOption>("order");
  const [page, setPage] = useState(1);
  const [loadedItems, setLoadedItems] = useState<AnkiBrowserItem[]>([]);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);

  const [selectedMap, setSelectedMap] = useState<
    Map<string, { termId: string; studySetId: string }>
  >(new Map());
  const [drawerCard, setDrawerCard] = useState<AnkiBrowserItem | null>(null);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [singleDeleteCard, setSingleDeleteCard] =
    useState<AnkiBrowserItem | null>(null);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedSearch((prev) => {
        if (prev !== searchInput) {
          setPage(1);
          setLoadedItems([]);
        }
        return searchInput;
      });
    }, 250);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    setPage(1);
    setLoadedItems([]);
    setSelectedMap(new Map());
  }, [rootStudySetId, subdeckId, stateFilter, sortBy]);

  const browseQuery = api.anki.browseCards.useQuery(
    {
      studySetId: rootStudySetId,
      search: debouncedSearch,
      subdeckId,
      state: stateFilter,
      sortBy,
      page,
      pageSize: PAGE_SIZE,
    },
    {
      keepPreviousData: true,
    },
  );

  useEffect(() => {
    const data = browseQuery.data;
    if (!data) return;
    const incoming = data.items as AnkiBrowserItem[];
    setDrawerCard((prev) => {
      if (!prev) return prev;
      const updated = incoming.find((x) => x.id === prev.id);
      return updated ?? prev;
    });
    if (data.page <= 1) {
      setLoadedItems(incoming);
      return;
    }
    setLoadedItems((prev) => {
      const seen = new Set(prev.map((x) => x.id));
      const next = [...prev];
      for (const item of incoming) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          next.push(item);
        }
      }
      return next;
    });
  }, [browseQuery.data]);

  const totalCount = browseQuery.data?.totalCount ?? 0;
  const totalSubtreeCards = browseQuery.data?.totalSubtreeCards ?? 0;
  const totalPages = browseQuery.data?.totalPages ?? 1;
  const subdeckOptions = browseQuery.data?.subdeckOptions ?? [];
  const stateCounts = browseQuery.data?.stateCounts ?? {
    all: 0,
    new: 0,
    learning: 0,
    young: 0,
    mature: 0,
    suspended: 0,
  };

  useEffect(() => {
    const el = loadMoreRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (
          entries[0]?.isIntersecting &&
          page < totalPages &&
          !browseQuery.isFetching
        ) {
          setPage((p) => p + 1);
        }
      },
      { rootMargin: "250px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [page, totalPages, browseQuery.isFetching]);

  const refreshAfterMutation = async () => {
    setPage(1);
    await Promise.all([
      utils.anki.browseCards.invalidate({ studySetId: rootStudySetId }),
      utils.anki.getReviewQueue.invalidate({ studySetId: rootStudySetId }),
      utils.anki.getDeckTree.invalidate(),
      utils.studySets.invalidate(),
    ]);
    onCardsMutated?.();
  };

  const bulkMutation = api.anki.bulkCardAction.useMutation({
    onSuccess: async (res, vars) => {
      setSelectedMap(new Map());
      setConfirmBulkDelete(false);
      await refreshAfterMutation();
      if (drawerCard && selectedMap.has(drawerCard.id)) {
        setDrawerCard(null);
      }
      const actionLabel =
        vars.action === "suspend"
          ? "Suspended"
          : vars.action === "unsuspend"
            ? "Unsuspended"
            : vars.action === "delete"
              ? "Deleted"
              : "Moved";
      toast({
        title: `${actionLabel} ${res.updatedCount} card(s)`,
        status: "success",
        duration: 2000,
      });
    },
    onError: (err) => {
      toast({
        title: "Bulk action failed",
        description: err.message,
        status: "error",
        duration: 3000,
      });
    },
  });

  const singleSuspendMutation = api.anki.setCardSuspended.useMutation({
    onSuccess: async (_res, vars) => {
      await refreshAfterMutation();
      setDrawerCard((prev) =>
        prev && prev.id === vars.termId
          ? {
              ...prev,
              state: vars.suspended ? "suspended" : "new",
              queue: vars.suspended ? "Suspended" : "New",
            }
          : prev,
      );
      toast({
        title: vars.suspended ? "Card suspended" : "Card unsuspended",
        status: "info",
        duration: 1800,
      });
    },
    onError: (err) => {
      toast({
        title: "Failed to update card",
        description: err.message,
        status: "error",
        duration: 3000,
      });
    },
  });

  const singleDeleteMutation = api.anki.deleteCard.useMutation({
    onSuccess: async (_res, vars) => {
      setSingleDeleteCard(null);
      if (drawerCard?.id === vars.termId) {
        setDrawerCard(null);
      }
      await refreshAfterMutation();
      toast({ title: "Card deleted", status: "info", duration: 1800 });
    },
    onError: (err) => {
      toast({
        title: "Failed to delete card",
        description: err.message,
        status: "error",
        duration: 3000,
      });
    },
  });

  const allPageSelected =
    loadedItems.length > 0 &&
    loadedItems.every((item) => selectedMap.has(item.id));
  const somePageSelected =
    loadedItems.some((item) => selectedMap.has(item.id)) && !allPageSelected;

  const toggleSelectAllOnPage = () => {
    setSelectedMap((prev) => {
      const next = new Map(prev);
      if (allPageSelected) {
        loadedItems.forEach((item) => next.delete(item.id));
      } else {
        loadedItems.forEach((item) =>
          next.set(item.id, { termId: item.id, studySetId: item.studySetId }),
        );
      }
      return next;
    });
  };

  const toggleRowSelect = (item: AnkiBrowserItem) => {
    setSelectedMap((prev) => {
      const next = new Map(prev);
      if (next.has(item.id)) {
        next.delete(item.id);
      } else {
        next.set(item.id, { termId: item.id, studySetId: item.studySetId });
      }
      return next;
    });
  };

  const openEditorForItem = (item: AnkiBrowserItem) => {
    onEditCard({
      termId: item.id,
      studySetId: item.studySetId,
      word: item.word,
      definition: item.definition,
      wordRichText: item.wordRichText,
      assetUrl: item.assetUrl,
    });
  };

  const selectedArray = Array.from(selectedMap.values());

  return (
    <Stack spacing={4} pt={2}>
      {/* Header + View Switcher */}
      <HStack justify="space-between" align="center" wrap="wrap" gap={3}>
        <HStack spacing={2.5} flexWrap="wrap">
          <Heading size="md" fontFamily={outfit.style.fontFamily}>
            Cards in This Deck ({totalSubtreeCards.toLocaleString()})
          </Heading>
          {subdecks.length > 0 && (
            <Badge colorScheme="purple" variant="subtle" rounded="md">
              Includes {subdecks.length} subdeck{subdecks.length > 1 ? "s" : ""}
            </Badge>
          )}
        </HStack>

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
      </HStack>

      {/* Filter Toolbar */}
      <HStack spacing={2.5} wrap="wrap">
        <InputGroup maxW={{ base: "full", md: "320px" }} size="sm" flex="1">
          <InputLeftElement pointerEvents="none">
            <Icon as={IconSearch} color="gray.400" />
          </InputLeftElement>
          <Input
            placeholder="Search cards (accent-insensitive)..."
            rounded="lg"
            fontSize="sm"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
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
            {selectedArray.length} card{selectedArray.length > 1 ? "s" : ""}{" "}
            selected
          </Text>
          <HStack spacing={1.5} wrap="wrap">
            <Button
              size="xs"
              leftIcon={<IconPlayerPause size={13} />}
              isLoading={bulkMutation.isLoading}
              onClick={() =>
                bulkMutation.mutate({
                  rootStudySetId,
                  cards: selectedArray,
                  action: "suspend",
                })
              }
            >
              Suspend
            </Button>
            <Button
              size="xs"
              leftIcon={<IconPlayerPlay size={13} />}
              isLoading={bulkMutation.isLoading}
              onClick={() =>
                bulkMutation.mutate({
                  rootStudySetId,
                  cards: selectedArray,
                  action: "unsuspend",
                })
              }
            >
              Unsuspend
            </Button>
            {subdeckOptions.length > 1 && (
              <Menu isLazy>
                <MenuButton
                  as={Button}
                  size="xs"
                  leftIcon={<IconFolderSymlink size={13} />}
                  rightIcon={<IconChevronDown size={13} />}
                  isLoading={bulkMutation.isLoading}
                >
                  Move to
                </MenuButton>
                <MenuList fontSize="xs" zIndex={30}>
                  {subdeckOptions.map((opt) => (
                    <MenuItem
                      key={opt.id}
                      onClick={() =>
                        bulkMutation.mutate({
                          rootStudySetId,
                          cards: selectedArray,
                          action: "move",
                          targetStudySetId: opt.id,
                        })
                      }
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
              onClick={() => setConfirmBulkDelete(true)}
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
      {browseQuery.isLoading && loadedItems.length === 0 && (
        <Stack spacing={2}>
          <Skeleton h="38px" rounded="lg" />
          <Skeleton h="38px" rounded="lg" />
          <Skeleton h="38px" rounded="lg" />
          <Skeleton h="38px" rounded="lg" />
        </Stack>
      )}

      {/* Empty State */}
      {!browseQuery.isLoading && loadedItems.length === 0 && (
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
              {debouncedSearch || stateFilter !== "all" || subdeckId !== "all"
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
      {loadedItems.length > 0 && viewMode === "table" && (
        <Box
          bg={cardBg}
          borderWidth="1px"
          borderColor={borderColor}
          rounded="xl"
          overflowX="auto"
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
                <Th>Deck</Th>
                <Th>State</Th>
                <Th>Due</Th>
                <Th isNumeric display={{ base: "none", md: "table-cell" }}>
                  Lapses / Ease
                </Th>
                {isOwner && <Th w="92px" textAlign="right">Actions</Th>}
              </Tr>
            </Thead>
            <Tbody>
              {loadedItems.map((item) => {
                const meta = STATE_META[item.state];
                const isSelected = selectedMap.has(item.id);
                return (
                  <Tr
                    key={item.id}
                    _hover={{ bg: rowHoverBg }}
                    cursor="pointer"
                    onClick={() => setDrawerCard(item)}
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
                          onChange={() => toggleRowSelect(item)}
                        />
                      </Td>
                    )}
                    <Td maxW={{ base: "200px", md: "360px" }}>
                      <Text fontWeight={600} fontSize="sm" noOfLines={1}>
                        <HighlightText
                          text={item.frontPreview}
                          query={debouncedSearch}
                        />
                      </Text>
                      {item.backPreview && (
                        <Text fontSize="xs" color={secondaryColor} noOfLines={1}>
                          <HighlightText
                            text={item.backPreview}
                            query={debouncedSearch}
                          />
                        </Text>
                      )}
                    </Td>
                    <Td>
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
                      {item.lapses} · {Math.round(item.easeFactor / 10)}%
                    </Td>
                    {isOwner && (
                      <Td
                        textAlign="right"
                        whiteSpace="nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <HStack spacing={0.5} justify="flex-end">
                          <Tooltip label="Edit card">
                            <IconButton
                              aria-label="Edit card"
                              icon={<IconEdit size={14} />}
                              size="xs"
                              variant="ghost"
                              colorScheme="blue"
                              onClick={() => openEditorForItem(item)}
                            />
                          </Tooltip>
                          <Tooltip
                            label={
                              item.state === "suspended"
                                ? "Unsuspend"
                                : "Suspend"
                            }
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
                              colorScheme={
                                item.state === "suspended" ? "orange" : "gray"
                              }
                              onClick={() =>
                                singleSuspendMutation.mutate({
                                  studySetId: item.studySetId,
                                  termId: item.id,
                                  suspended: item.state !== "suspended",
                                })
                              }
                            />
                          </Tooltip>
                          <Tooltip label="Delete card">
                            <IconButton
                              aria-label="Delete card"
                              icon={<IconTrash size={14} />}
                              size="xs"
                              variant="ghost"
                              colorScheme="red"
                              onClick={() => setSingleDeleteCard(item)}
                            />
                          </Tooltip>
                        </HStack>
                      </Td>
                    )}
                  </Tr>
                );
              })}
            </Tbody>
          </Table>
        </Box>
      )}

      {/* Card List View */}
      {loadedItems.length > 0 && viewMode === "cards" && (
        <Stack spacing={3}>
          {loadedItems.map((item, index) => {
            const meta = STATE_META[item.state];
            const safeFront = sanitizeAnkiHtml(item.word).html;
            const safeBack = sanitizeAnkiHtml(item.definition).html;
            const frontAudios = extractAnkiAudioSources(safeFront);
            const backAudios = extractAnkiAudioSources(safeBack);
            const isSelected = selectedMap.has(item.id);

            return (
              <Card
                key={item.id}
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
                          onChange={() => toggleRowSelect(item)}
                        />
                      )}
                      <Badge colorScheme="purple" rounded="md" fontSize="2xs">
                        #{index + 1}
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
                      <Text fontSize="xs" color={secondaryColor}>
                        {formatDueCell(item)}
                      </Text>
                    </HStack>

                    {isOwner && (
                      <HStack spacing={1}>
                        <IconButton
                          aria-label="Edit card"
                          icon={<IconEdit size={15} />}
                          size="xs"
                          variant="ghost"
                          colorScheme="blue"
                          onClick={() => openEditorForItem(item)}
                        />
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
                          onClick={() =>
                            singleSuspendMutation.mutate({
                              studySetId: item.studySetId,
                              termId: item.id,
                              suspended: item.state !== "suspended",
                            })
                          }
                        />
                        <IconButton
                          aria-label="Delete card"
                          icon={<IconTrash size={15} />}
                          size="xs"
                          variant="ghost"
                          colorScheme="red"
                          onClick={() => setSingleDeleteCard(item)}
                        />
                      </HStack>
                    )}
                  </HStack>

                  <HStack
                    justify="space-between"
                    align="flex-start"
                    spacing={4}
                    wrap={{ base: "wrap", md: "nowrap" }}
                  >
                    <Box flex="1" minW={{ base: "100%", md: "45%" }}>
                      <Text
                        fontSize="xs"
                        fontWeight="bold"
                        color="purple.500"
                        mb={1}
                      >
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
                      <Text
                        fontSize="xs"
                        fontWeight="bold"
                        color="blue.500"
                        mb={1}
                      >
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
                                  backAudios.length > 1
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
                  </HStack>
                </Stack>
              </Card>
            );
          })}
        </Stack>
      )}

      {/* Infinite Scroll Footer */}
      {totalCount > 0 && (
        <Stack spacing={2} pt={1} align="center">
          <Box ref={loadMoreRef} h="1px" w="full" />
          <HStack justify="space-between" w="full" wrap="wrap" gap={2}>
            <Text fontSize="xs" color={secondaryColor}>
              Showing {loadedItems.length.toLocaleString()} of{" "}
              {totalCount.toLocaleString()} card{totalCount > 1 ? "s" : ""}
            </Text>
            {browseQuery.isFetching && page > 1 ? (
              <HStack spacing={2} color={secondaryColor} fontSize="xs">
                <Spinner size="xs" />
                <Text>Loading next {PAGE_SIZE} cards...</Text>
              </HStack>
            ) : (
              page < totalPages && (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => setPage((p) => p + 1)}
                >
                  Load {Math.min(PAGE_SIZE, totalCount - loadedItems.length)} more
                </Button>
              )
            )}
          </HStack>
        </Stack>
      )}

      {/* Card Detail Drawer */}
      <Drawer
        isOpen={Boolean(drawerCard)}
        placement="right"
        size="lg"
        onClose={() => setDrawerCard(null)}
      >
        <DrawerOverlay />
        <DrawerContent>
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
                </>
              )}
            </HStack>
          </DrawerHeader>
          <DrawerBody py={5}>
            {drawerCard && (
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
                </SimpleGrid>

                <Divider />

                {(() => {
                  const safeFront = sanitizeAnkiHtml(drawerCard.word).html;
                  const safeBack = sanitizeAnkiHtml(drawerCard.definition).html;
                  const frontAudios = extractAnkiAudioSources(safeFront);
                  const backAudios = extractAnkiAudioSources(safeBack);
                  return (
                    <>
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
                          dangerouslySetInnerHTML={{ __html: safeFront }}
                        />
                        {frontAudios.length > 0 && (
                          <Wrap spacing={1.5} mt={2}>
                            {frontAudios.map((src, i) => (
                              <WrapItem key={`drw-f-${i}`}>
                                <AnkiAudioPlayer
                                  src={src}
                                  label={
                                    frontAudios.length > 1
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
                          dangerouslySetInnerHTML={{ __html: safeBack }}
                        />
                        {backAudios.length > 0 && (
                          <Wrap spacing={1.5} mt={2}>
                            {backAudios.map((src, i) => (
                              <WrapItem key={`drw-b-${i}`}>
                                <AnkiAudioPlayer
                                  src={src}
                                  label={
                                    backAudios.length > 1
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
                    </>
                  );
                })()}
              </Stack>
            )}
          </DrawerBody>
          {isOwner && drawerCard && (
            <DrawerFooter borderTopWidth="1px" borderColor={borderColor} gap={2}>
              <Button
                size="sm"
                leftIcon={<IconEdit size={15} />}
                colorScheme="blue"
                onClick={() => openEditorForItem(drawerCard)}
              >
                Edit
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
                isLoading={singleSuspendMutation.isLoading}
                onClick={() =>
                  singleSuspendMutation.mutate({
                    studySetId: drawerCard.studySetId,
                    termId: drawerCard.id,
                    suspended: drawerCard.state !== "suspended",
                  })
                }
              >
                {drawerCard.state === "suspended" ? "Unsuspend" : "Suspend"}
              </Button>
              <Button
                size="sm"
                variant="outline"
                colorScheme="red"
                leftIcon={<IconTrash size={15} />}
                onClick={() => setSingleDeleteCard(drawerCard)}
              >
                Delete
              </Button>
            </DrawerFooter>
          )}
        </DrawerContent>
      </Drawer>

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
        onConfirm={() =>
          bulkMutation.mutate({
            rootStudySetId,
            cards: selectedArray,
            action: "delete",
          })
        }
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
          if (singleDeleteCard) {
            singleDeleteMutation.mutate({
              studySetId: singleDeleteCard.studySetId,
              termId: singleDeleteCard.id,
            });
          }
        }}
        destructive
      />
    </Stack>
  );
};

export default AnkiCardBrowser;
