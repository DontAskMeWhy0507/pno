import dynamic from "next/dynamic";
import { useRouter } from "next/router";
import React, { useEffect, useMemo, useState } from "react";

import type { AnkiDeckTreeNode } from "@pno/lib/src/anki/deck-tree";
import { api } from "@pno/trpc";

import {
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
  IconChartBar,
  IconEdit,
  IconMinus,
  IconPlayerPlay,
  IconPlus,
  IconSettings,
  IconTrash,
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

const COLLAPSED_STORAGE_KEY = "anki-collapsed-decks";

function filterTreeByQuery(
  nodes: AnkiDeckTreeNode[],
  qLower: string,
): AnkiDeckTreeNode[] {
  if (!qLower) return nodes;
  const result: AnkiDeckTreeNode[] = [];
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
  nodes: AnkiDeckTreeNode[];
  searchQuery?: string;
  isOwner?: boolean;
  onDeckChanged?: () => void;
}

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

  const [optionsTarget, setOptionsTarget] = useState<AnkiDeckTreeNode | null>(
    null,
  );
  const [statsTargetId, setStatsTargetId] = useState<string | null>(null);
  const [subdeckParentTitle, setSubdeckParentTitle] = useState<string | null>(
    null,
  );
  const [renameTarget, setRenameTarget] = useState<AnkiDeckTreeNode | null>(
    null,
  );
  const [renameTitleInput, setRenameTitleInput] = useState("");
  const [renameDescInput, setRenameDescInput] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<AnkiDeckTreeNode | null>(
    null,
  );

  const renameMutation = api.anki.updateDeck.useMutation({
    onSuccess: async () => {
      setRenameTarget(null);
      await Promise.all([
        utils.anki.getDeckTree.invalidate(),
        utils.anki.getReviewQueue.invalidate(),
        utils.recent.get.invalidate(),
        utils.studySets.invalidate(),
      ]);
      onDeckChanged?.();
      toast({ title: "Deck renamed", status: "success", duration: 2000 });
    },
    onError: (err) => {
      toast({
        title: "Failed to rename deck",
        description: err.message,
        status: "error",
        duration: 3000,
      });
    },
  });

  const deleteMutation = api.anki.deleteDeck.useMutation({
    onSuccess: async (res) => {
      setDeleteTarget(null);
      await Promise.all([
        utils.anki.getDeckTree.invalidate(),
        utils.anki.getReviewQueue.invalidate(),
        utils.recent.get.invalidate(),
        utils.studySets.invalidate(),
      ]);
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
    onError: (err) => {
      toast({
        title: "Failed to delete deck",
        description: err.message,
        status: "error",
        duration: 3000,
      });
    },
  });

  const qLower = searchQuery.trim().toLowerCase();
  const visibleRoots = useMemo(
    () => filterTreeByQuery(nodes, qLower),
    [nodes, qLower],
  );

  const flatRows = useMemo(() => {
    const rows: Array<{ node: AnkiDeckTreeNode; depth: number }> = [];
    const expandAll = qLower.length > 0;
    function walk(node: AnkiDeckTreeNode, depth: number) {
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
          <HStack spacing={{ base: 2, sm: 4 }} flexShrink={0}>
            <Text
              w={{ base: "36px", sm: "48px" }}
              textAlign="right"
              fontSize="xs"
              fontWeight={700}
              textTransform="uppercase"
              color={mutedText}
            >
              New
            </Text>
            <Text
              w={{ base: "36px", sm: "48px" }}
              textAlign="right"
              fontSize="xs"
              fontWeight={700}
              textTransform="uppercase"
              color={mutedText}
            >
              Learn
            </Text>
            <Text
              w={{ base: "36px", sm: "48px" }}
              textAlign="right"
              fontSize="xs"
              fontWeight={700}
              textTransform="uppercase"
              color={mutedText}
            >
              Due
            </Text>
            <Box w={isOwner ? "64px" : "32px"} />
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
                      w="20px"
                      h="20px"
                      minW="20px"
                      rounded="md"
                      variant="ghost"
                      bg={toggleBg}
                      onClick={() => toggleCollapse(node.id)}
                    />
                  ) : (
                    <Box w="20px" flexShrink={0} />
                  )}

                  <Box
                    as="button"
                    type="button"
                    textAlign="left"
                    minW={0}
                    flex="1"
                    onClick={() => router.push(`/${node.id}`)}
                    _hover={{ textDecoration: "underline", color: "purple.500" }}
                    cursor="pointer"
                  >
                    <Text
                      fontSize={{ base: "sm", sm: "md" }}
                      fontWeight={depth === 0 || hasChildren ? 700 : 500}
                      noOfLines={1}
                    >
                      {node.shortName}
                    </Text>
                  </Box>
                </HStack>

                {/* Anki Counts + Quick Actions */}
                <HStack spacing={{ base: 2, sm: 4 }} flexShrink={0}>
                  <Text
                    w={{ base: "36px", sm: "48px" }}
                    textAlign="right"
                    fontSize={{ base: "sm", sm: "md" }}
                    fontWeight={node.newCount > 0 ? 700 : 500}
                    color={node.newCount > 0 ? "blue.500" : zeroColor}
                    sx={{ fontVariantNumeric: "tabular-nums" }}
                  >
                    {node.newCount}
                  </Text>
                  <Text
                    w={{ base: "36px", sm: "48px" }}
                    textAlign="right"
                    fontSize={{ base: "sm", sm: "md" }}
                    fontWeight={node.learnCount > 0 ? 700 : 500}
                    color={node.learnCount > 0 ? "red.500" : zeroColor}
                    sx={{ fontVariantNumeric: "tabular-nums" }}
                  >
                    {node.learnCount}
                  </Text>
                  <Text
                    w={{ base: "36px", sm: "48px" }}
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
                    w={isOwner ? "64px" : "32px"}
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
                        size="xs"
                        rounded="lg"
                        colorScheme={totalDue > 0 ? "orange" : "gray"}
                        variant={totalDue > 0 ? "solid" : "ghost"}
                        onClick={() => router.push(`/${node.id}/anki`)}
                      />
                    </Tooltip>

                    {isOwner && (
                      <Menu placement="bottom-end" isLazy>
                        <MenuButton
                          as={IconButton}
                          aria-label={`Deck actions for ${node.shortName}`}
                          icon={<Icon as={IconSettings} boxSize={4} />}
                          size="xs"
                          variant="ghost"
                          rounded="lg"
                          color={mutedText}
                        />
                        <MenuList fontSize="sm" zIndex={20}>
                          <MenuItem
                            icon={<IconPlayerPlay size={15} />}
                            onClick={() => router.push(`/${node.id}/anki`)}
                          >
                            Study Now
                          </MenuItem>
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
                            onClick={() => {
                              setRenameTarget(node);
                              setRenameTitleInput(node.title);
                              setRenameDescInput(node.description || "");
                            }}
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

      {subdeckParentTitle !== null && (
        <AnkiCreateDeckModal
          isOpen={subdeckParentTitle !== null}
          onClose={() => setSubdeckParentTitle(null)}
          initialTitle={`${subdeckParentTitle}::`}
          skipRedirect
        />
      )}

      {/* Rename Modal */}
      <Modal
        isOpen={Boolean(renameTarget)}
        onClose={() => setRenameTarget(null)}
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
                  value={renameTitleInput}
                  onChange={(e) => setRenameTitleInput(e.target.value)}
                />
                <FormHelperText fontSize="xs">
                  Use <code>::</code> for hierarchy (e.g.{" "}
                  <code>Parent::Child</code>). Renaming a parent deck also
                  updates all of its subdecks.
                </FormHelperText>
              </FormControl>
              <FormControl>
                <FormLabel fontWeight={700}>Description</FormLabel>
                <Textarea
                  value={renameDescInput}
                  onChange={(e) => setRenameDescInput(e.target.value)}
                  rows={2}
                />
              </FormControl>
            </Stack>
          </ModalBody>
          <ModalFooter gap={3}>
            <Button variant="ghost" onClick={() => setRenameTarget(null)}>
              Cancel
            </Button>
            <Button
              colorScheme="blue"
              isLoading={renameMutation.isLoading}
              isDisabled={!renameTitleInput.trim()}
              onClick={() => {
                if (!renameTarget) return;
                renameMutation.mutate({
                  studySetId: renameTarget.id,
                  title: renameTitleInput.trim(),
                  description: renameDescInput.trim(),
                });
              }}
            >
              Save
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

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
          if (deleteTarget) {
            deleteMutation.mutate({ studySetId: deleteTarget.id });
          }
        }}
        destructive
      />
    </>
  );
};

export default AnkiDeckTree;
