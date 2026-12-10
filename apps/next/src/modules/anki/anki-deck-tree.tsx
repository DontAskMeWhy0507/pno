import dynamic from "next/dynamic";
import { useRouter } from "next/router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  getDeckShortName,
  type AnkiDeckTreeNode,
} from "@pno/lib/src/anki/deck-tree";
import { api } from "@pno/trpc";

import {
  Badge,
  Box,
  Button,
  FormControl,
  FormHelperText,
  FormLabel,
  HStack,
  Icon,
  IconButton,
  Input,
  Menu,
  MenuButton,
  MenuDivider,
  MenuItem,
  MenuList,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  Stack,
  Text,
  Textarea,
  Tooltip,
  useColorModeValue,
  useToast,
} from "@chakra-ui/react";
import {
  IconAdjustmentsHorizontal,
  IconChartBar,
  IconEdit,
  IconEye,
  IconFilter,
  IconMinus,
  IconPlayerPlay,
  IconPlus,
  IconRefresh,
  IconSettings,
  IconTrash,
  IconTrashOff,
} from "@tabler/icons-react";

import { ConfirmModal } from "../../components/confirm-modal";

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
const AnkiCreateDeckModal = dynamic(
  () =>
    import("./anki-create-deck-modal").then(
      (m) => m.AnkiCreateDeckModal,
    ),
  { ssr: false },
);
const AnkiCustomStudyModal = dynamic(
  () =>
    import("./anki-custom-study-modal").then((m) => m.AnkiCustomStudyModal),
  { ssr: false },
);

export type DeckTreeDisplayNode = AnkiDeckTreeNode & {
  buriedCount?: number;
  isFilteredDeck?: boolean;
  ankiConfigPresetId?: string | null;
  children: DeckTreeDisplayNode[];
};

const COLLAPSED_STORAGE_KEY = "anki-collapsed-decks";

function filterTreeByQuery(
  nodes: DeckTreeDisplayNode[],
  qLower: string,
): DeckTreeDisplayNode[] {
  if (!qLower) return nodes;
  const result: DeckTreeDisplayNode[] = [];
  for (const node of nodes) {
    const filteredChildren = filterTreeByQuery(node.children, qLower);
    const selfMatches =
      node.title.toLowerCase().includes(qLower) ||
      node.shortName.toLowerCase().includes(qLower) ||
      node.description.toLowerCase().includes(qLower);
    if (selfMatches || filteredChildren.length > 0) {
      result.push({
        ...node,
        children: selfMatches && filteredChildren.length === 0
          ? node.children
          : filteredChildren,
      });
    }
  }
  return result;
}

export interface AnkiDeckTreeProps {
  nodes: DeckTreeDisplayNode[];
  searchQuery?: string;
  isOwner?: boolean;
  onDeckChanged?: () => void;
}

function updateNodeInTree<T extends DeckTreeDisplayNode>(
  nodes: T[],
  targetId: string,
  title: string,
  description: string,
): T[] {
  return nodes.map((node) => ({
    ...node,
    ...(node.id === targetId
      ? {
          title,
          shortName: getDeckShortName(title),
          description,
        }
      : {}),
    children:
      node.children.length > 0
        ? updateNodeInTree(node.children as T[], targetId, title, description)
        : node.children,
  }));
}

function removeNodeFromTree<T extends DeckTreeDisplayNode>(
  nodes: T[],
  targetId: string,
): T[] {
  const next: T[] = [];
  for (const node of nodes) {
    if (node.id === targetId) continue;
    next.push({
      ...node,
      children:
        node.children.length > 0
          ? removeNodeFromTree(node.children as T[], targetId)
          : node.children,
    });
  }
  return next;
}

interface RenameDeckModalProps {
  target: AnkiDeckTreeNode | null;
  isSaving: boolean;
  onClose: () => void;
  onSubmit: (target: AnkiDeckTreeNode, title: string, description: string) => void;
}

const RenameDeckModal: React.FC<RenameDeckModalProps> = ({
  target,
  isSaving,
  onClose,
  onSubmit,
}) => {
  const [titleInput, setTitleInput] = useState("");
  const [descInput, setDescInput] = useState("");

  useEffect(() => {
    if (target) {
      setTitleInput(target.title);
      setDescInput(target.description || "");
    }
  }, [target]);

  const handleSave = () => {
    const trimmed = titleInput.trim();
    if (!target || isSaving || !trimmed) return;
    onSubmit(target, trimmed, descInput.trim());
  };

  return (
    <Modal
      isOpen={Boolean(target)}
      onClose={onClose}
      isCentered
      size={{ base: "full", md: "md" }}
    >
      <ModalOverlay />
      <ModalContent>
        <ModalHeader fontWeight={800}>Rename Deck</ModalHeader>
        <ModalCloseButton rounded="full" top={4} right={4} />
        <ModalBody>
          <Stack spacing={4}>
            <FormControl isRequired>
              <FormLabel fontWeight={700}>Deck Title</FormLabel>
              <Input
                value={titleInput}
                onChange={(e) => setTitleInput(e.target.value)}
              />
              <FormHelperText fontSize="xs">
                Use <code>::</code> for hierarchy (e.g.{" "}
                <code>Parent::Child</code>). Renaming a parent deck also updates
                all of its subdecks.
              </FormHelperText>
            </FormControl>
            <FormControl>
              <FormLabel fontWeight={700}>Description</FormLabel>
              <Textarea
                value={descInput}
                onChange={(e) => setDescInput(e.target.value)}
                rows={2}
              />
            </FormControl>
          </Stack>
        </ModalBody>
        <ModalFooter gap={3}>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            colorScheme="blue"
            isLoading={isSaving}
            isDisabled={!titleInput.trim() || isSaving}
            onClick={handleSave}
          >
            Save
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
};

export const AnkiDeckTree: React.FC<AnkiDeckTreeProps> = ({
  nodes,
  searchQuery = "",
  isOwner = true,
  onDeckChanged,
}) => {
  const router = useRouter();
  const toast = useToast();
  const utils = api.useUtils();

  const cardBg = useColorModeValue("white", "gray.800");
  const borderColor = useColorModeValue("gray.200", "gray.700");
  const headerBg = useColorModeValue("gray.50", "gray.900");
  const rowHoverBg = useColorModeValue("gray.50", "whiteAlpha.50");
  const mutedText = useColorModeValue("gray.500", "gray.400");
  const zeroColor = useColorModeValue("gray.400", "gray.600");
  const toggleBg = useColorModeValue("gray.100", "gray.700");

  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => {
    if (typeof window === "undefined") return new Set();
    try {
      const raw = window.localStorage.getItem(COLLAPSED_STORAGE_KEY);
      if (!raw) return new Set();
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? new Set(parsed) : new Set();
    } catch {
      return new Set();
    }
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(
        COLLAPSED_STORAGE_KEY,
        JSON.stringify(Array.from(collapsedIds)),
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [collapsedIds]);

  const toggleCollapse = (id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const [optionsTarget, setOptionsTarget] = useState<DeckTreeDisplayNode | null>(
    null,
  );
  const [statsTargetId, setStatsTargetId] = useState<string | null>(null);
  const [customStudyTarget, setCustomStudyTarget] =
    useState<DeckTreeDisplayNode | null>(null);
  const [subdeckParentTitle, setSubdeckParentTitle] = useState<string | null>(
    null,
  );
  const [renameTarget, setRenameTarget] = useState<DeckTreeDisplayNode | null>(
    null,
  );
  const [deleteTarget, setDeleteTarget] = useState<DeckTreeDisplayNode | null>(
    null,
  );

  const timezoneOffsetMinutes = useMemo(
    () => new Date().getTimezoneOffset(),
    [],
  );

  const navigatingRef = useRef(false);
  useEffect(() => {
    const resetNav = () => {
      navigatingRef.current = false;
    };
    router.events.on("routeChangeComplete", resetNav);
    router.events.on("routeChangeError", resetNav);
    return () => {
      navigatingRef.current = false;
      router.events.off("routeChangeComplete", resetNav);
      router.events.off("routeChangeError", resetNav);
    };
  }, [router.events]);

  const prefetchDeckHub = useCallback(
    (deckId: string) => {
      void utils.studySets.byId.prefetch({
        studySetId: deckId,
        withDistractors: false,
        withCollab: false,
      });
      void utils.anki.getReviewQueue.prefetch({
        studySetId: deckId,
        timezoneOffsetMinutes,
        ignoreDailyLimit: false,
        includeCards: false,
      });
    },
    [utils, timezoneOffsetMinutes],
  );

  const prefetchDeckStudy = useCallback(
    (deckId: string) => {
      void utils.anki.getReviewQueue.prefetch({
        studySetId: deckId,
        timezoneOffsetMinutes,
        ignoreDailyLimit: false,
        limit: 25,
      });
    },
    [utils, timezoneOffsetMinutes],
  );

  const navigateOnce = useCallback(
    (targetUrl: string) => {
      if (navigatingRef.current) return;
      navigatingRef.current = true;
      void router
        .push(targetUrl)
        .then((ok) => {
          if (!ok) navigatingRef.current = false;
        })
        .catch(() => {
          navigatingRef.current = false;
        });
    },
    [router],
  );

  const renameMutation = api.anki.updateDeck.useMutation({
    onMutate: async (vars) => {
      setRenameTarget(null);
      const treeInput = { timezoneOffsetMinutes };
      await utils.anki.getDeckTree.cancel(treeInput);
      const prevTree = utils.anki.getDeckTree.getData(treeInput);
      if (prevTree) {
        utils.anki.getDeckTree.setData(treeInput, {
          ...prevTree,
          tree: updateNodeInTree(
            prevTree.tree,
            vars.studySetId,
            vars.title,
            vars.description ?? "",
          ),
        });
      }
      return { prevTree, treeInput };
    },
    onSuccess: () => {
      onDeckChanged?.();
      toast({ title: "Deck renamed", status: "success", duration: 2000 });
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prevTree) {
        utils.anki.getDeckTree.setData(ctx.treeInput, ctx.prevTree);
      }
      toast({
        title: "Failed to rename deck",
        description: err.message,
        status: "error",
        duration: 3000,
      });
    },
    onSettled: () => {
      void Promise.all([
        utils.anki.getDeckTree.invalidate(),
        utils.anki.getReviewQueue.invalidate(),
        utils.recent.get.invalidate(),
        utils.studySets.invalidate(),
      ]);
    },
  });

  const deleteMutation = api.anki.deleteDeck.useMutation({
    onMutate: async (vars) => {
      setDeleteTarget(null);
      const treeInput = { timezoneOffsetMinutes };
      await utils.anki.getDeckTree.cancel(treeInput);
      const prevTree = utils.anki.getDeckTree.getData(treeInput);
      if (prevTree) {
        utils.anki.getDeckTree.setData(treeInput, {
          ...prevTree,
          tree: removeNodeFromTree(prevTree.tree, vars.studySetId),
        });
      }
      return { prevTree, treeInput };
    },
    onSuccess: (res) => {
      onDeckChanged?.();
      toast({
        title:
          res.deletedCount > 1
            ? `Deleted ${res.deletedCount} decks`
            : "Deck deleted",
        status: "info",
        duration: 2200,
      });
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prevTree) {
        utils.anki.getDeckTree.setData(ctx.treeInput, ctx.prevTree);
      }
      toast({
        title: "Failed to delete deck",
        description: err.message,
        status: "error",
        duration: 3000,
      });
    },
    onSettled: () => {
      void Promise.all([
        utils.anki.getDeckTree.invalidate(),
        utils.anki.getReviewQueue.invalidate(),
        utils.recent.get.invalidate(),
        utils.studySets.invalidate(),
      ]);
    },
  });

  const rebuildFilteredMutation = api.anki.rebuildFilteredDeck.useMutation({
    onSuccess: (res) => {
      onDeckChanged?.();
      toast({
        title: "Filtered deck rebuilt",
        description: `${res.cardCount} ${res.cardCount === 1 ? "card" : "cards"} gathered.`,
        status: "success",
        duration: 2400,
      });
    },
    onError: (err) => {
      toast({
        title: "Failed to rebuild filtered deck",
        description: err.message,
        status: "error",
        duration: 3000,
      });
    },
    onSettled: () => {
      void Promise.all([
        utils.anki.getDeckTree.invalidate(),
        utils.anki.getReviewQueue.invalidate(),
        utils.anki.browseCards.invalidate(),
      ]);
    },
  });

  const emptyFilteredMutation = api.anki.emptyFilteredDeck.useMutation({
    onSuccess: (res) => {
      onDeckChanged?.();
      toast({
        title: "Filtered deck emptied",
        description: `Returned ${res.restoredCount} ${res.restoredCount === 1 ? "card" : "cards"} to home decks.`,
        status: "info",
        duration: 2400,
      });
    },
    onError: (err) => {
      toast({
        title: "Failed to empty filtered deck",
        description: err.message,
        status: "error",
        duration: 3000,
      });
    },
    onSettled: () => {
      void Promise.all([
        utils.anki.getDeckTree.invalidate(),
        utils.anki.getReviewQueue.invalidate(),
        utils.anki.browseCards.invalidate(),
      ]);
    },
  });

  const unburyDeckMutation = api.anki.unburyDeck.useMutation({
    onSuccess: (res) => {
      onDeckChanged?.();
      toast({
        title:
          res.unburiedCount > 0
            ? `Unburied ${res.unburiedCount} ${res.unburiedCount === 1 ? "card" : "cards"}`
            : "No buried cards to restore",
        status: "success",
        duration: 2200,
      });
    },
    onError: (err) => {
      toast({
        title: "Failed to unbury deck",
        description: err.message,
        status: "error",
        duration: 3000,
      });
    },
    onSettled: () => {
      void Promise.all([
        utils.anki.getDeckTree.invalidate(),
        utils.anki.getReviewQueue.invalidate(),
        utils.anki.browseCards.invalidate(),
      ]);
    },
  });

  const qLower = searchQuery.trim().toLowerCase();
  const visibleRoots = useMemo(
    () => filterTreeByQuery(nodes, qLower),
    [nodes, qLower],
  );

  const flatRows = useMemo(() => {
    const rows: Array<{ node: DeckTreeDisplayNode; depth: number }> = [];
    const expandAll = qLower.length > 0;
    function walk(node: DeckTreeDisplayNode, depth: number) {
      rows.push({ node, depth });
      if (node.children.length > 0 && (expandAll || !collapsedIds.has(node.id))) {
        for (const child of node.children) {
          walk(child, depth + 1);
        }
      }
    }
    for (const root of visibleRoots) {
      walk(root, 0);
    }
    return rows;
  }, [visibleRoots, collapsedIds, qLower]);

  if (flatRows.length === 0) {
    return null;
  }

  return (
    <>
      <Box
        bg={cardBg}
        borderWidth="1px"
        borderColor={borderColor}
        rounded="2xl"
        overflow="hidden"
        shadow="xs"
      >
        {/* Header Row */}
        <HStack
          px={{ base: 3, sm: 5 }}
          py={2.5}
          bg={headerBg}
          borderBottomWidth="1px"
          borderColor={borderColor}
          spacing={2}
        >
          <Text
            flex="1"
            minW={0}
            fontSize="xs"
            fontWeight={700}
            textTransform="uppercase"
            letterSpacing="wider"
            color={mutedText}
          >
            Deck
          </Text>
          <HStack spacing={{ base: 1.5, sm: 4 }} flexShrink={0}>
            <Text
              w={{ base: "28px", sm: "48px" }}
              textAlign="right"
              fontSize="xs"
              fontWeight={700}
              textTransform="uppercase"
              color={mutedText}
            >
              New
            </Text>
            <Text
              w={{ base: "28px", sm: "48px" }}
              textAlign="right"
              fontSize="xs"
              fontWeight={700}
              textTransform="uppercase"
              color={mutedText}
            >
              Learn
            </Text>
            <Text
              w={{ base: "28px", sm: "48px" }}
              textAlign="right"
              fontSize="xs"
              fontWeight={700}
              textTransform="uppercase"
              color={mutedText}
            >
              Due
            </Text>
            <Box w={isOwner ? { base: "72px", sm: "64px" } : { base: "36px", sm: "32px" }} />
          </HStack>
        </HStack>

        {/* Deck Rows */}
        <Stack spacing={0} divider={<Box borderBottomWidth="1px" borderColor={borderColor} />}>
          {flatRows.map(({ node, depth }) => {
            const hasChildren = node.children.length > 0;
            const isCollapsed = qLower.length === 0 && collapsedIds.has(node.id);
            const totalDue = node.newCount + node.learnCount + node.reviewCount;

            return (
              <HStack
                key={node.id}
                px={{ base: 3, sm: 5 }}
                py={2.5}
                spacing={2}
                _hover={{ bg: rowHoverBg }}
                transition="background 120ms ease"
              >
                {/* Deck Name + Tree Indent + Toggle */}
                <HStack
                  flex="1"
                  minW={0}
                  pl={{
                    base: `${Math.min(depth, 4) * 14}px`,
                    sm: `${Math.min(depth, 5) * 22}px`,
                  }}
                  spacing={2}
                >
                  {hasChildren ? (
                    <IconButton
                      aria-label={isCollapsed ? "Expand subdecks" : "Collapse subdecks"}
                      icon={
                        isCollapsed ? (
                          <IconPlus size={12} />
                        ) : (
                          <IconMinus size={12} />
                        )
                      }
                      size="xs"
                      w={{ base: "28px", sm: "20px" }}
                      h={{ base: "28px", sm: "20px" }}
                      minW={{ base: "28px", sm: "20px" }}
                      rounded="md"
                      variant="ghost"
                      bg={toggleBg}
                      onClick={() => toggleCollapse(node.id)}
                    />
                  ) : (
                    <Box w={{ base: "28px", sm: "20px" }} flexShrink={0} />
                  )}

                  <Box
                    as="button"
                    type="button"
                    textAlign="left"
                    minW={0}
                    flex="1"
                    onMouseEnter={() => prefetchDeckHub(node.id)}
                    onClick={() => {
                      prefetchDeckHub(node.id);
                      navigateOnce(`/${node.id}`);
                    }}
                    _hover={{ textDecoration: "underline", color: "purple.500" }}
                    cursor="pointer"
                  >
                    <HStack spacing={2} minW={0}>
                      <Text
                        fontSize={{ base: "sm", sm: "md" }}
                        fontWeight={depth === 0 || hasChildren ? 700 : 500}
                        color={node.isFilteredDeck ? "cyan.500" : undefined}
                        noOfLines={1}
                      >
                        {node.shortName}
                      </Text>
                      {node.isFilteredDeck && (
                        <Badge
                          colorScheme="cyan"
                          variant="subtle"
                          fontSize="2xs"
                          rounded="md"
                          flexShrink={0}
                        >
                          <HStack spacing={0.5}>
                            <Icon as={IconFilter} boxSize={2.5} />
                            <Text>Filtered</Text>
                          </HStack>
                        </Badge>
                      )}
                      {(node.buriedCount ?? 0) > 0 && (
                        <Tooltip label={`${node.buriedCount} buried card(s) today`}>
                          <Badge
                            colorScheme="gray"
                            variant="subtle"
                            fontSize="2xs"
                            rounded="md"
                            flexShrink={0}
                            display={{ base: "none", md: "inline-flex" }}
                          >
                            {node.buriedCount} buried
                          </Badge>
                        </Tooltip>
                      )}
                    </HStack>
                  </Box>
                </HStack>

                {/* Anki Counts + Quick Actions */}
                <HStack spacing={{ base: 1.5, sm: 4 }} flexShrink={0}>
                  <Text
                    w={{ base: "28px", sm: "48px" }}
                    textAlign="right"
                    fontSize={{ base: "sm", sm: "md" }}
                    fontWeight={node.newCount > 0 ? 700 : 500}
                    color={node.newCount > 0 ? "blue.500" : zeroColor}
                    sx={{ fontVariantNumeric: "tabular-nums" }}
                  >
                    {node.newCount}
                  </Text>
                  <Text
                    w={{ base: "28px", sm: "48px" }}
                    textAlign="right"
                    fontSize={{ base: "sm", sm: "md" }}
                    fontWeight={node.learnCount > 0 ? 700 : 500}
                    color={node.learnCount > 0 ? "red.500" : zeroColor}
                    sx={{ fontVariantNumeric: "tabular-nums" }}
                  >
                    {node.learnCount}
                  </Text>
                  <Text
                    w={{ base: "28px", sm: "48px" }}
                    textAlign="right"
                    fontSize={{ base: "sm", sm: "md" }}
                    fontWeight={node.reviewCount > 0 ? 700 : 500}
                    color={node.reviewCount > 0 ? "green.500" : zeroColor}
                    sx={{ fontVariantNumeric: "tabular-nums" }}
                  >
                    {node.reviewCount}
                  </Text>

                  <HStack
                    spacing={1}
                    w={isOwner ? { base: "72px", sm: "64px" } : { base: "36px", sm: "32px" }}
                    justify="flex-end"
                  >
                    <Tooltip
                      label={
                        totalDue > 0
                          ? `Study Now (${totalDue} due)`
                          : "Open Study View"
                      }
                    >
                      <IconButton
                        aria-label={`Study ${node.shortName}`}
                        icon={<IconPlayerPlay size={15} />}
                        size={{ base: "sm", sm: "xs" }}
                        rounded="lg"
                        colorScheme={totalDue > 0 ? "orange" : "gray"}
                        variant={totalDue > 0 ? "solid" : "ghost"}
                        onMouseEnter={() => prefetchDeckStudy(node.id)}
                        onMouseDown={() => prefetchDeckStudy(node.id)}
                        onClick={() => {
                          prefetchDeckStudy(node.id);
                          navigateOnce(`/${node.id}/anki`);
                        }}
                      />
                    </Tooltip>

                    {isOwner && (
                      <Menu placement="bottom-end" isLazy>
                        <MenuButton
                          as={IconButton}
                          aria-label={`Deck actions for ${node.shortName}`}
                          icon={<Icon as={IconSettings} boxSize={4} />}
                          size={{ base: "sm", sm: "xs" }}
                          variant="ghost"
                          rounded="lg"
                          color={mutedText}
                        />
                        <MenuList fontSize="sm" zIndex={20}>
                          <MenuItem
                            icon={<IconPlayerPlay size={15} />}
                            onClick={() => navigateOnce(`/${node.id}/anki`)}
                          >
                            Study Now
                          </MenuItem>
                          {node.isFilteredDeck ? (
                            <>
                              <MenuItem
                                icon={<IconRefresh size={15} />}
                                isDisabled={rebuildFilteredMutation.isLoading}
                                onClick={() =>
                                  rebuildFilteredMutation.mutate({
                                    studySetId: node.id,
                                    timezoneOffsetMinutes,
                                  })
                                }
                              >
                                Rebuild Filtered Deck
                              </MenuItem>
                              <MenuItem
                                icon={<IconTrashOff size={15} />}
                                isDisabled={emptyFilteredMutation.isLoading}
                                onClick={() =>
                                  emptyFilteredMutation.mutate({
                                    studySetId: node.id,
                                    timezoneOffsetMinutes,
                                  })
                                }
                              >
                                Empty Filtered Deck
                              </MenuItem>
                            </>
                          ) : (
                            <MenuItem
                              icon={<IconAdjustmentsHorizontal size={15} />}
                              onClick={() => setCustomStudyTarget(node)}
                            >
                              Custom Study
                            </MenuItem>
                          )}
                          {(node.buriedCount ?? 0) > 0 && (
                            <MenuItem
                              icon={<IconEye size={15} />}
                              isDisabled={unburyDeckMutation.isLoading}
                              onClick={() =>
                                unburyDeckMutation.mutate({
                                  studySetId: node.id,
                                  mode: "all",
                                  timezoneOffsetMinutes,
                                })
                              }
                            >
                              Unbury ({node.buriedCount})
                            </MenuItem>
                          )}
                          <MenuItem
                            icon={<IconSettings size={15} />}
                            onClick={() => setOptionsTarget(node)}
                          >
                            Options
                          </MenuItem>
                          <MenuItem
                            icon={<IconChartBar size={15} />}
                            onClick={() => setStatsTargetId(node.id)}
                          >
                            Stats
                          </MenuItem>
                          <MenuItem
                            icon={<IconPlus size={15} />}
                            onClick={() => setSubdeckParentTitle(node.title)}
                          >
                            Add Subdeck
                          </MenuItem>
                          <MenuItem
                            icon={<IconEdit size={15} />}
                            onClick={() => setRenameTarget(node)}
                          >
                            Rename
                          </MenuItem>
                          <MenuDivider />
                          <MenuItem
                            icon={<IconTrash size={15} />}
                            color="red.500"
                            onClick={() => setDeleteTarget(node)}
                          >
                            Delete
                          </MenuItem>
                        </MenuList>
                      </Menu>
                    )}
                  </HStack>
                </HStack>
              </HStack>
            );
          })}
        </Stack>
      </Box>

      {optionsTarget && (
        <AnkiDeckOptionsModal
          isOpen={Boolean(optionsTarget)}
          onClose={() => setOptionsTarget(null)}
          studySetId={optionsTarget.id}
          initialOptions={optionsTarget.options ?? null}
          newStudiedToday={optionsTarget.subtreeNewStudiedToday}
          reviewsStudiedToday={optionsTarget.subtreeReviewsStudiedToday}
          hasSubdecks={optionsTarget.children.length > 0}
        />
      )}

      {statsTargetId && (
        <AnkiStatsModal
          isOpen={Boolean(statsTargetId)}
          onClose={() => setStatsTargetId(null)}
          studySetId={statsTargetId}
        />
      )}

      {customStudyTarget && (
        <AnkiCustomStudyModal
          isOpen={Boolean(customStudyTarget)}
          onClose={() => setCustomStudyTarget(null)}
          studySetId={customStudyTarget.id}
          deckTitle={customStudyTarget.title}
          fsrsEnabled={
            customStudyTarget.options?.schedulerAlgorithm === "fsrs"
          }
          currentNewLimit={customStudyTarget.effectiveNewLimit}
          currentReviewLimit={customStudyTarget.effectiveReviewLimit}
          onCreated={(res) => {
            onDeckChanged?.();
            void utils.anki.getDeckTree.invalidate();
            if (res.studySetId && res.studySetId !== customStudyTarget.id) {
              navigateOnce(`/${res.studySetId}`);
            }
          }}
        />
      )}

      {subdeckParentTitle !== null && (
        <AnkiCreateDeckModal
          isOpen={subdeckParentTitle !== null}
          onClose={() => setSubdeckParentTitle(null)}
          initialTitle={`${subdeckParentTitle}::`}
          skipRedirect
        />
      )}

      {/* Rename Modal */}
      <RenameDeckModal
        target={renameTarget}
        isSaving={renameMutation.isLoading}
        onClose={() => setRenameTarget(null)}
        onSubmit={(target, title, description) => {
          if (renameMutation.isLoading) return;
          renameMutation.mutate({
            studySetId: target.id,
            title,
            description,
          });
        }}
      />

      <ConfirmModal
        isOpen={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        heading={`Delete "${deleteTarget?.shortName ?? "deck"}"?`}
        body={
          <Text>
            {deleteTarget && deleteTarget.children.length > 0
              ? `This will permanently delete "${deleteTarget.shortName}" along with all ${deleteTarget.children.length} direct subdeck(s) and their cards & SRS progress.`
              : "All cards and spaced-repetition progress for this deck will be permanently removed."}
          </Text>
        }
        actionText="Delete Deck"
        isLoading={deleteMutation.isLoading}
        onConfirm={() => {
          if (!deleteTarget || deleteMutation.isLoading) return;
          deleteMutation.mutate({ studySetId: deleteTarget.id });
        }}
        destructive
      />
    </>
  );
};

export default AnkiDeckTree;
