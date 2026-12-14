import dynamic from "next/dynamic";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/router";
import { useSession } from "next-auth/react";

import {
  getAncestorDeckNames,
  getDeckShortName,
} from "@pno/lib/src/anki/deck-tree";
import { parseAnkiDeckTemplate } from "@pno/lib/src/anki/presets";
import { outfit } from "@pno/lib/chakra-theme";
import { api } from "@pno/trpc";

import {
  Alert,
  AlertDescription,
  AlertIcon,
  Badge,
  Box,
  Button,
  Card,
  CardBody,
  Container,
  FormControl,
  FormLabel,
  HStack,
  Heading,
  Icon,
  IconButton,
  Input,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  SimpleGrid,
  Spinner,
  Stack,
  Text,
  Textarea,
  Wrap,
  WrapItem,
  useColorModeValue,
  useToast,
} from "@chakra-ui/react";
import {
  IconAdjustmentsHorizontal,
  IconArrowLeft,
  IconBrain,
  IconCards,
  IconChartBar,
  IconCheck,
  IconClock,
  IconCode,
  IconEdit,
  IconEye,
  IconFilter,
  IconFlame,
  IconPlayerPlay,
  IconPlus,
  IconRefresh,
  IconSettings,
  IconTrash,
  IconTrashOff,
} from "@tabler/icons-react";

import { ConfirmModal } from "../../components/confirm-modal";
import { menuEventChannel } from "../../events/menu";
import {
  removeStudySetCache,
  writeRecentCache,
} from "../../lib/local-query-cache";
import { broadcastSync } from "../../lib/sync-bus";
import { SetData } from "../hydrate-set-data";
import { AnkiCardBrowser } from "./anki-card-browser";
import type { EditableAnkiCard } from "./anki-card-editor-modal";
import { AnkiDeckTree } from "./anki-deck-tree";

const AnkiCardEditorModal = dynamic(
  () => import("./anki-card-editor-modal").then((m) => m.AnkiCardEditorModal),
  { ssr: false },
);
const AnkiTemplateEditorModal = dynamic(
  () =>
    import("./anki-template-editor-modal").then(
      (m) => m.AnkiTemplateEditorModal,
    ),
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
const AnkiCustomStudyModal = dynamic(
  () =>
    import("./anki-custom-study-modal").then((m) => m.AnkiCustomStudyModal),
  { ssr: false },
);

export interface AnkiDeckHubProps {
  data: SetData;
}

interface EditAnkiDeckModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialTitle: string;
  initialDescription: string;
  isSaving: boolean;
  onSubmit: (title: string, description: string) => void;
}

const EditAnkiDeckModal: React.FC<EditAnkiDeckModalProps> = ({
  isOpen,
  onClose,
  initialTitle,
  initialDescription,
  isSaving,
  onSubmit,
}) => {
  const [titleInput, setTitleInput] = useState(initialTitle);
  const [descInput, setDescInput] = useState(initialDescription);

  useEffect(() => {
    if (isOpen) {
      setTitleInput(initialTitle);
      setDescInput(initialDescription);
    }
  }, [isOpen, initialTitle, initialDescription]);

  const handleSave = () => {
    const trimmed = titleInput.trim();
    if (isSaving || !trimmed) return;
    onSubmit(trimmed, descInput.trim());
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      isCentered
      size={{ base: "full", md: "md" }}
    >
      <ModalOverlay />
      <ModalContent>
        <ModalHeader fontFamily={outfit.style.fontFamily} fontWeight={800}>
          Edit Anki Deck
        </ModalHeader>
        <ModalCloseButton rounded="full" top={4} right={4} />
        <ModalBody>
          <Stack spacing={4}>
            <FormControl isRequired>
              <FormLabel fontWeight={700}>Deck Title</FormLabel>
              <Input
                value={titleInput}
                onChange={(e) => setTitleInput(e.target.value)}
              />
            </FormControl>
            <FormControl>
              <FormLabel fontWeight={700}>Description</FormLabel>
              <Textarea
                value={descInput}
                onChange={(e) => setDescInput(e.target.value)}
                rows={3}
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

export const AnkiDeckHub: React.FC<AnkiDeckHubProps> = ({ data }) => {
  const router = useRouter();
  const toast = useToast();
  const utils = api.useUtils();
  const secondaryColor = useColorModeValue("gray.600", "gray.400");
  const cardBg = useColorModeValue("white", "gray.800");
  const borderColor = useColorModeValue("gray.200", "gray.700");

  const [editingCard, setEditingCard] = useState<EditableAnkiCard | null>(null);
  const [isCardModalOpen, setIsCardModalOpen] = useState(false);
  const [isTemplateModalOpen, setIsTemplateModalOpen] = useState(false);
  const [isOptionsOpen, setIsOptionsOpen] = useState(false);
  const [isStatsOpen, setIsStatsOpen] = useState(false);
  const [isCustomStudyOpen, setIsCustomStudyOpen] = useState(false);
  const [isEditDeckOpen, setIsEditDeckOpen] = useState(false);
  const [deleteDeckModalOpen, setDeleteDeckModalOpen] = useState(false);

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

  const { data: session, status } = useSession();
  const isOwner = session?.user?.id === data.userId;

  const rawAnkiTemplate = (data as SetData & { ankiTemplate?: unknown })
    .ankiTemplate;
  const deckTemplate = useMemo(
    () => parseAnkiDeckTemplate(rawAnkiTemplate),
    [rawAnkiTemplate],
  );

  const timezoneOffsetMinutes = useMemo(() => new Date().getTimezoneOffset(), []);
  const queueQuery = api.anki.getReviewQueue.useQuery(
    {
      studySetId: data.id,
      timezoneOffsetMinutes,
      ignoreDailyLimit: false,
      includeCards: false,
    },
    { staleTime: 10_000, enabled: status === "authenticated" },
  );

  // Idle-prefetch the Study route bundle and review queue after the Hub settles
  // so clicking "Study Now" (e.g. after Options/Stats) enters immediately without contention.
  useEffect(() => {
    if (status !== "authenticated" || !queueQuery.data) return;
    const timer = window.setTimeout(() => {
      void router.prefetch(`/${data.id}/anki`);
      const studyInput = {
        studySetId: data.id,
        timezoneOffsetMinutes,
        ignoreDailyLimit: false,
        limit: 25,
      };
      if (!utils.anki.getReviewQueue.getData(studyInput)) {
        void utils.anki.getReviewQueue.prefetch(studyInput);
      }
    }, 400);
    return () => window.clearTimeout(timer);
  }, [status, queueQuery.data, data.id, timezoneOffsetMinutes, router, utils]);

  const ancestorBreadcrumbs = useMemo(() => {
    if (queueQuery.data?.ancestors) {
      return queueQuery.data.ancestors;
    }
    const ancestors = getAncestorDeckNames(data.title);
    if (ancestors.length === 0) return [];
    return ancestors.map((fullTitle) => ({
      fullTitle,
      shortName: getDeckShortName(fullTitle),
      id: null as string | null,
    }));
  }, [data.title, queueQuery.data?.ancestors]);

  const shortDeckTitle = useMemo(
    () => getDeckShortName(data.title),
    [data.title],
  );
  const subdecks = queueQuery.data?.subdecks ?? [];
  const isQueueLoading = status === "loading" || queueQuery.isInitialLoading;
  const totalCardsCount = queueQuery.data?.totalCards ?? data.terms.length;
  const directCardsCount =
    queueQuery.data?.directCardsCount ?? data.terms.length;

  const updateDeckMutation = api.anki.updateDeck.useMutation({
    onMutate: async (vars) => {
      const byIdInput = {
        studySetId: data.id,
        withDistractors: false,
        withCollab: false,
      };
      await Promise.all([
        utils.studySets.byId.cancel(byIdInput),
        utils.recent.get.cancel(),
      ]);
      const prevSet = utils.studySets.byId.getData(byIdInput);
      const prevRecent = utils.recent.get.getData();

      if (prevSet) {
        utils.studySets.byId.setData(byIdInput, {
          ...prevSet,
          title: vars.title,
          description: vars.description ?? prevSet.description,
        });
      }
      if (prevRecent) {
        const nextRecent = {
          ...prevRecent,
          sets: prevRecent.sets.map((s) =>
            s.id === data.id
              ? {
                  ...s,
                  title: vars.title,
                  description: vars.description ?? s.description,
                }
              : s,
          ),
          entities: prevRecent.entities.map((e) =>
            e.id === data.id
              ? {
                  ...e,
                  title: vars.title,
                }
              : e,
          ),
        };
        utils.recent.get.setData(undefined, nextRecent);
        if (session?.user?.id) {
          writeRecentCache(session.user.id, nextRecent);
        }
      }
      setIsEditDeckOpen(false);
      return { prevSet, prevRecent, byIdInput };
    },
    onSuccess: () => {
      broadcastSync("quiz", data.id);
      toast({ title: "Deck details updated", status: "success", duration: 2000 });
      void Promise.all([
        utils.studySets.invalidate(),
        utils.recent.get.invalidate(),
        utils.anki.getDeckTree.invalidate(),
        utils.anki.getReviewQueue.invalidate({ studySetId: data.id }),
      ]);
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prevSet) {
        utils.studySets.byId.setData(ctx.byIdInput, ctx.prevSet);
      }
      if (ctx?.prevRecent) {
        utils.recent.get.setData(undefined, ctx.prevRecent);
        if (session?.user?.id) {
          writeRecentCache(session.user.id, ctx.prevRecent);
        }
      }
      toast({
        title: "Failed to update deck",
        description: err.message,
        status: "error",
        duration: 3000,
      });
    },
  });

  const deleteDeckMutation = api.anki.deleteDeck.useMutation({
    onMutate: async () => {
      await utils.recent.get.cancel();
      const prevRecent = utils.recent.get.getData();
      if (prevRecent) {
        const nextRecent = {
          ...prevRecent,
          sets: prevRecent.sets.filter((s) => s.id !== data.id),
          drafts: prevRecent.drafts.filter((d) => d.id !== data.id),
          entities: prevRecent.entities.filter((e) => e.id !== data.id),
        };
        utils.recent.get.setData(undefined, nextRecent);
        if (session?.user?.id) {
          writeRecentCache(session.user.id, nextRecent);
        }
      }
      if (session?.user?.id) {
        removeStudySetCache(session.user.id, data.id);
      }
      return { prevRecent };
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prevRecent) {
        utils.recent.get.setData(undefined, ctx.prevRecent);
        if (session?.user?.id) {
          writeRecentCache(session.user.id, ctx.prevRecent);
        }
      }
      toast({
        title: "Failed to delete deck",
        description: err.message,
        status: "error",
        duration: 3000,
      });
    },
    onSuccess: async () => {
      broadcastSync("quiz", data.id);
      void Promise.all([
        utils.recent.get.invalidate(),
        utils.anki.getDeckTree.invalidate(),
      ]);
      await router.push("/home");
    },
  });

  const counts = queueQuery.data?.counts ?? null;
  const isFilteredDeck = Boolean(
    queueQuery.data?.deck?.isFilteredDeck ??
      (data as SetData & { isFilteredDeck?: boolean }).isFilteredDeck,
  );
  const buriedCount =
    queueQuery.data?.buriedCount ??
    queueQuery.data?.dailyStats?.buriedCount ??
    0;
  const fsrsEnabled =
    (queueQuery.data?.deck?.options?.schedulerAlgorithm ??
      deckTemplate?.options?.schedulerAlgorithm) === "fsrs";

  const rebuildFilteredMutation = api.anki.rebuildFilteredDeck.useMutation({
    onSuccess: (res) => {
      toast({
        title: "Filtered deck rebuilt",
        description: `${res.cardCount} ${res.cardCount === 1 ? "card" : "cards"} gathered.`,
        status: "success",
        duration: 2500,
      });
      void Promise.all([
        utils.anki.getReviewQueue.invalidate({ studySetId: data.id }),
        utils.anki.getDeckTree.invalidate(),
        utils.anki.browseCards.invalidate({ studySetId: data.id }),
      ]);
    },
    onError: (err) => {
      toast({
        title: "Failed to rebuild filtered deck",
        description: err.message,
        status: "error",
        duration: 3000,
      });
    },
  });

  const emptyFilteredMutation = api.anki.emptyFilteredDeck.useMutation({
    onSuccess: (res) => {
      toast({
        title: "Filtered deck emptied",
        description: `Returned ${res.restoredCount} ${res.restoredCount === 1 ? "card" : "cards"} to home decks.`,
        status: "info",
        duration: 2500,
      });
      void Promise.all([
        utils.anki.getReviewQueue.invalidate({ studySetId: data.id }),
        utils.anki.getDeckTree.invalidate(),
        utils.anki.browseCards.invalidate({ studySetId: data.id }),
      ]);
    },
    onError: (err) => {
      toast({
        title: "Failed to empty filtered deck",
        description: err.message,
        status: "error",
        duration: 3000,
      });
    },
  });

  const unburyDeckMutation = api.anki.unburyDeck.useMutation({
    onSuccess: (res) => {
      toast({
        title:
          res.unburiedCount > 0
            ? `Unburied ${res.unburiedCount} ${res.unburiedCount === 1 ? "card" : "cards"}`
            : "No buried cards to restore",
        status: "success",
        duration: 2200,
      });
      void Promise.all([
        utils.anki.getReviewQueue.invalidate({ studySetId: data.id }),
        utils.anki.getDeckTree.invalidate(),
        utils.anki.browseCards.invalidate({ studySetId: data.id }),
      ]);
    },
    onError: (err) => {
      toast({
        title: "Failed to unbury cards",
        description: err.message,
        status: "error",
        duration: 3000,
      });
    },
  });

  const handleAddCard = useCallback(() => {
    setEditingCard(null);
    setIsCardModalOpen(true);
  }, []);

  const handleEditCard = useCallback((card: EditableAnkiCard) => {
    setEditingCard(card);
    setIsCardModalOpen(true);
  }, []);

  return (
    <Container
      maxW="full"
      px={{ base: 4, md: 8 }}
      py={{ base: 4, md: 8 }}
    >
      <Stack spacing={{ base: 5, md: 8 }}>
        {/* Back navigation */}
        <HStack justify="space-between" align="center" flexWrap="wrap" gap={2}>
          <Button
            size="sm"
            variant="ghost"
            leftIcon={<IconArrowLeft size={16} />}
            onClick={() => navigateOnce("/home")}
          >
            Home
          </Button>
          <Badge colorScheme="purple" fontSize="xs" px={3} py={1} rounded="full">
            <HStack spacing={1}>
              <Icon as={IconBrain} boxSize={3.5} />
              <Text>Anki Spaced Repetition (SRS)</Text>
            </HStack>
          </Badge>
        </HStack>

        {/* Deck Header */}
        <Card
          bg={cardBg}
          borderWidth="2px"
          borderColor={borderColor}
          rounded="2xl"
          p={{ base: 4, md: 6 }}
          shadow="sm"
        >
          <CardBody p={0}>
            <Stack spacing={4}>
              <Stack spacing={1.5}>
                {ancestorBreadcrumbs.length > 0 && (
                  <HStack spacing={1.5} flexWrap="wrap" fontSize="xs" color={secondaryColor}>
                    {ancestorBreadcrumbs.map((crumb, idx) => (
                      <React.Fragment key={crumb.fullTitle}>
                        {idx > 0 && <Text>/</Text>}
                        {crumb.id ? (
                          <Button
                            size="xs"
                            variant="link"
                            colorScheme="purple"
                            fontWeight={600}
                            onClick={() => navigateOnce(`/${crumb.id}`)}
                          >
                            {crumb.shortName}
                          </Button>
                        ) : (
                          <Text fontWeight={600}>{crumb.shortName}</Text>
                        )}
                      </React.Fragment>
                    ))}
                  </HStack>
                )}
                <HStack spacing={2.5} align="center" flexWrap="wrap">
                  <Heading
                    size={{ base: "lg", md: "xl" }}
                    fontFamily={outfit.style.fontFamily}
                  >
                    {shortDeckTitle}
                  </Heading>
                  {isFilteredDeck && (
                    <Badge
                      colorScheme="cyan"
                      variant="subtle"
                      fontSize="xs"
                      px={2.5}
                      py={1}
                      rounded="full"
                    >
                      <HStack spacing={1}>
                        <Icon as={IconFilter} boxSize={3} />
                        <Text>Filtered</Text>
                      </HStack>
                    </Badge>
                  )}
                </HStack>
                {data.description && (
                  <Text color={secondaryColor} fontSize={{ base: "sm", md: "md" }}>
                    {data.description}
                  </Text>
                )}
              </Stack>

              <Wrap spacing={2.5} align="center">
                <WrapItem>
                  <Button
                    size={{ base: "md", md: "lg" }}
                    colorScheme="orange"
                    leftIcon={<IconPlayerPlay size={18} />}
                    onMouseEnter={() => {
                      void utils.anki.getReviewQueue.prefetch({
                        studySetId: data.id,
                        timezoneOffsetMinutes,
                        ignoreDailyLimit: false,
                        limit: 25,
                      });
                    }}
                    onMouseDown={() => {
                      void utils.anki.getReviewQueue.prefetch({
                        studySetId: data.id,
                        timezoneOffsetMinutes,
                        ignoreDailyLimit: false,
                        limit: 25,
                      });
                    }}
                    onClick={() => {
                      void utils.anki.getReviewQueue.prefetch({
                        studySetId: data.id,
                        timezoneOffsetMinutes,
                        ignoreDailyLimit: false,
                        limit: 25,
                      });
                      navigateOnce(`/${data.id}/anki`);
                    }}
                    fontSize="md"
                    px={{ base: 6, md: 8 }}
                    h={{ base: "44px", md: "52px" }}
                    shadow="md"
                  >
                    Study Now
                  </Button>
                </WrapItem>
                <WrapItem>
                  <Button
                    size={{ base: "sm", md: "md" }}
                    h={{ base: "40px", md: "44px" }}
                    variant="outline"
                    colorScheme="purple"
                    leftIcon={<IconChartBar size={16} />}
                    onClick={() => setIsStatsOpen(true)}
                  >
                    Stats
                  </Button>
                </WrapItem>
                {isOwner && (
                  <>
                    {isFilteredDeck ? (
                      <>
                        <WrapItem>
                          <Button
                            size={{ base: "sm", md: "md" }}
                            h={{ base: "40px", md: "44px" }}
                            variant="outline"
                            colorScheme="cyan"
                            leftIcon={<IconRefresh size={16} />}
                            isLoading={rebuildFilteredMutation.isLoading}
                            isDisabled={
                              rebuildFilteredMutation.isLoading ||
                              emptyFilteredMutation.isLoading
                            }
                            onClick={() =>
                              rebuildFilteredMutation.mutate({
                                studySetId: data.id,
                                timezoneOffsetMinutes,
                              })
                            }
                          >
                            Rebuild
                          </Button>
                        </WrapItem>
                        <WrapItem>
                          <Button
                            size={{ base: "sm", md: "md" }}
                            h={{ base: "40px", md: "44px" }}
                            variant="outline"
                            colorScheme="orange"
                            leftIcon={<IconTrashOff size={16} />}
                            isLoading={emptyFilteredMutation.isLoading}
                            isDisabled={
                              emptyFilteredMutation.isLoading ||
                              rebuildFilteredMutation.isLoading
                            }
                            onClick={() =>
                              emptyFilteredMutation.mutate({
                                studySetId: data.id,
                                timezoneOffsetMinutes,
                              })
                            }
                          >
                            Empty
                          </Button>
                        </WrapItem>
                      </>
                    ) : (
                      <WrapItem>
                        <Button
                          size={{ base: "sm", md: "md" }}
                          h={{ base: "40px", md: "44px" }}
                          variant="outline"
                          colorScheme="teal"
                          leftIcon={<IconAdjustmentsHorizontal size={16} />}
                          onClick={() => setIsCustomStudyOpen(true)}
                        >
                          Custom Study
                        </Button>
                      </WrapItem>
                    )}
                    {buriedCount > 0 && (
                      <WrapItem>
                        <Button
                          size={{ base: "sm", md: "md" }}
                          h={{ base: "40px", md: "44px" }}
                          variant="outline"
                          colorScheme="yellow"
                          leftIcon={<IconEye size={16} />}
                          isLoading={unburyDeckMutation.isLoading}
                          isDisabled={unburyDeckMutation.isLoading}
                          onClick={() =>
                            unburyDeckMutation.mutate({
                              studySetId: data.id,
                              mode: "all",
                              timezoneOffsetMinutes,
                            })
                          }
                        >
                          Unbury ({buriedCount})
                        </Button>
                      </WrapItem>
                    )}
                    <WrapItem>
                      <Button
                        size={{ base: "sm", md: "md" }}
                        h={{ base: "40px", md: "44px" }}
                        variant="outline"
                        colorScheme="purple"
                        leftIcon={<IconRefresh size={16} />}
                        onClick={() =>
                          menuEventChannel.emit(
                            "openAnkiConnectSync",
                            data.title,
                          )
                        }
                      >
                        Sync Anki
                      </Button>
                    </WrapItem>
                    <WrapItem>
                      <Button
                        size={{ base: "sm", md: "md" }}
                        h={{ base: "40px", md: "44px" }}
                        variant="outline"
                        colorScheme="orange"
                        leftIcon={<IconSettings size={16} />}
                        onClick={() => setIsOptionsOpen(true)}
                      >
                        Options
                      </Button>
                    </WrapItem>
                    <WrapItem>
                      <Button
                        size={{ base: "sm", md: "md" }}
                        h={{ base: "40px", md: "44px" }}
                        colorScheme="blue"
                        variant="outline"
                        leftIcon={<IconPlus size={16} />}
                        onClick={() => {
                          setEditingCard(null);
                          setIsCardModalOpen(true);
                        }}
                      >
                        Add Card
                      </Button>
                    </WrapItem>
                    <WrapItem>
                      <Button
                        size={{ base: "sm", md: "md" }}
                        h={{ base: "40px", md: "44px" }}
                        variant="outline"
                        leftIcon={<IconCode size={16} />}
                        onClick={() => setIsTemplateModalOpen(true)}
                      >
                        Card Template
                      </Button>
                    </WrapItem>
                    <WrapItem>
                      <Button
                        size={{ base: "sm", md: "md" }}
                        h={{ base: "40px", md: "44px" }}
                        variant="ghost"
                        leftIcon={<IconEdit size={16} />}
                        onClick={() => setIsEditDeckOpen(true)}
                      >
                        Edit Deck
                      </Button>
                    </WrapItem>
                    <WrapItem>
                      <IconButton
                        aria-label="Delete deck"
                        icon={<IconTrash size={17} />}
                        size="md"
                        variant="ghost"
                        colorScheme="red"
                        onClick={() => setDeleteDeckModalOpen(true)}
                      />
                    </WrapItem>
                  </>
                )}
              </Wrap>
            </Stack>
          </CardBody>
        </Card>

        {/* SRS Status Summary Grid (compact 3-column row even on phones) */}
        {queueQuery.isError && (
          <Alert status="error" rounded="xl" justifyContent="space-between" flexWrap="wrap" gap={2}>
            <HStack spacing={2}>
              <AlertIcon />
              <AlertDescription fontSize="sm">
                {queueQuery.error?.message ||
                  "Unable to load due counts for this deck right now."}
              </AlertDescription>
            </HStack>
            <Button
              size="xs"
              colorScheme="red"
              variant="outline"
              onClick={() => void queueQuery.refetch()}
            >
              Retry
            </Button>
          </Alert>
        )}

        <SimpleGrid columns={3} gap={{ base: 2, sm: 4 }}>
          <Card
            bg={cardBg}
            borderWidth="1px"
            borderColor={borderColor}
            rounded="xl"
            p={{ base: 2.5, sm: 4 }}
          >
            <HStack spacing={{ base: 2, sm: 3 }} justify={{ base: "center", sm: "flex-start" }}>
              <Box
                display={{ base: "none", sm: "flex" }}
                p={2.5}
                rounded="lg"
                bg="blue.50"
                _dark={{ bg: "blue.900" }}
                color="blue.500"
              >
                <Icon as={IconCards} boxSize={5} />
              </Box>
              <Stack spacing={0} align={{ base: "center", sm: "flex-start" }}>
                <Text
                  fontSize="2xs"
                  fontWeight={700}
                  color={secondaryColor}
                  textTransform="uppercase"
                >
                  New
                </Text>
                <Heading size={{ base: "md", sm: "lg" }} color="blue.500">
                  {isQueueLoading ? (
                    <Spinner size="sm" />
                  ) : counts ? (
                    counts.new
                  ) : (
                    "—"
                  )}
                </Heading>
              </Stack>
            </HStack>
          </Card>

          <Card
            bg={cardBg}
            borderWidth="1px"
            borderColor={borderColor}
            rounded="xl"
            p={{ base: 2.5, sm: 4 }}
          >
            <HStack spacing={{ base: 2, sm: 3 }} justify={{ base: "center", sm: "flex-start" }}>
              <Box
                display={{ base: "none", sm: "flex" }}
                p={2.5}
                rounded="lg"
                bg="red.50"
                _dark={{ bg: "red.900" }}
                color="red.500"
              >
                <Icon as={IconClock} boxSize={5} />
              </Box>
              <Stack spacing={0} align={{ base: "center", sm: "flex-start" }}>
                <Text
                  fontSize="2xs"
                  fontWeight={700}
                  color={secondaryColor}
                  textTransform="uppercase"
                >
                  Learning
                </Text>
                <Heading size={{ base: "md", sm: "lg" }} color="red.500">
                  {isQueueLoading ? (
                    <Spinner size="sm" />
                  ) : counts ? (
                    counts.learn
                  ) : (
                    "—"
                  )}
                </Heading>
              </Stack>
            </HStack>
          </Card>

          <Card
            bg={cardBg}
            borderWidth="1px"
            borderColor={borderColor}
            rounded="xl"
            p={{ base: 2.5, sm: 4 }}
          >
            <HStack spacing={{ base: 2, sm: 3 }} justify={{ base: "center", sm: "flex-start" }}>
              <Box
                display={{ base: "none", sm: "flex" }}
                p={2.5}
                rounded="lg"
                bg="green.50"
                _dark={{ bg: "green.900" }}
                color="green.500"
              >
                <Icon as={IconCheck} boxSize={5} />
              </Box>
              <Stack spacing={0} align={{ base: "center", sm: "flex-start" }}>
                <Text
                  fontSize="2xs"
                  fontWeight={700}
                  color={secondaryColor}
                  textTransform="uppercase"
                >
                  To Review
                </Text>
                <Heading size={{ base: "md", sm: "lg" }} color="green.500">
                  {isQueueLoading ? (
                    <Spinner size="sm" />
                  ) : counts ? (
                    counts.review
                  ) : (
                    "—"
                  )}
                </Heading>
              </Stack>
            </HStack>
          </Card>
        </SimpleGrid>

        {/* Info card */}
        <Card bg={cardBg} borderWidth="1px" borderColor={borderColor} rounded="xl" p={4}>
          <HStack spacing={3} justify="space-between" flexWrap="wrap">
            <HStack spacing={3}>
              <Icon as={IconFlame} boxSize={5} color="orange.400" flexShrink={0} />
              <Text fontSize="sm" color={secondaryColor}>
                Total cards:{" "}
                {isQueueLoading ? (
                  <Spinner size="xs" mx={1} />
                ) : queueQuery.isError ? (
                  <b>—</b>
                ) : (
                  <>
                    <b>{totalCardsCount.toLocaleString()}</b>
                    {subdecks.length > 0 &&
                      totalCardsCount !== directCardsCount && (
                        <>
                          {" "}
                          ({directCardsCount.toLocaleString()} directly in this
                          deck ·{" "}
                          {(
                            totalCardsCount - directCardsCount
                          ).toLocaleString()}{" "}
                          in {subdecks.length} subdecks)
                        </>
                      )}
                  </>
                )}
                {queueQuery.data?.dailyStats && (
                  <>
                    {" • "}Today:{" "}
                    <b>
                      {queueQuery.data.dailyStats.newStudiedToday}/
                      {queueQuery.data.dailyStats.newLimit}
                    </b>{" "}
                    new,{" "}
                    <b>
                      {queueQuery.data.dailyStats.reviewsStudiedToday}/
                      {queueQuery.data.dailyStats.reviewLimit}
                    </b>{" "}
                    review
                    {queueQuery.data.dailyStats.suspendedCount > 0 && (
                      <>
                        {" • "}
                        <b>{queueQuery.data.dailyStats.suspendedCount}</b> suspended
                      </>
                    )}
                    {buriedCount > 0 && (
                      <>
                        {" • "}
                        <b>{buriedCount}</b> buried
                      </>
                    )}
                  </>
                )}
              </Text>
            </HStack>
            {isOwner && (
              <Button
                size="xs"
                variant="link"
                colorScheme="orange"
                onClick={() => setIsOptionsOpen(true)}
              >
                Adjust daily limits &amp; steps →
              </Button>
            )}
          </HStack>
        </Card>

        {/* Subdecks */}
        {isQueueLoading && subdecks.length === 0 && (
          <HStack spacing={2} color={secondaryColor} fontSize="sm">
            <Spinner size="xs" />
            <Text>Loading subdecks &amp; due counts...</Text>
          </HStack>
        )}
        {subdecks.length > 0 && (
          <Stack spacing={3}>
            <HStack justify="space-between" align="center">
              <Heading size="md" fontFamily={outfit.style.fontFamily}>
                Subdecks ({subdecks.length})
              </Heading>
              <Text fontSize="xs" color={secondaryColor}>
                Clicking &ldquo;Study Now&rdquo; above studies all subdecks together
              </Text>
            </HStack>
            <AnkiDeckTree nodes={subdecks} isOwner={isOwner} />
          </Stack>
        )}

        {/* Full Card Browser (parent + all subdecks) */}
        <AnkiCardBrowser
          rootStudySetId={data.id}
          rootTitle={data.title}
          subdecks={subdecks}
          totalCardsCount={totalCardsCount}
          subdecksCount={subdecks.length}
          isQueueLoading={isQueueLoading}
          isOwner={isOwner}
          onAddCard={handleAddCard}
          onEditCard={handleEditCard}
        />
      </Stack>

      {/* Modals */}
      {isCardModalOpen && (
        <AnkiCardEditorModal
          isOpen={isCardModalOpen}
          onClose={() => {
            setIsCardModalOpen(false);
            setEditingCard(null);
          }}
          studySetId={editingCard?.studySetId ?? data.id}
          rootStudySetId={data.id}
          deckTemplate={deckTemplate}
          card={editingCard}
        />
      )}

      {isTemplateModalOpen && (
        <AnkiTemplateEditorModal
          isOpen={isTemplateModalOpen}
          onClose={() => setIsTemplateModalOpen(false)}
          studySetId={data.id}
          currentTemplate={deckTemplate}
          sampleCardWordRichText={data.terms[0]?.wordRichText}
        />
      )}

      {isOptionsOpen && (
        <AnkiDeckOptionsModal
          isOpen={isOptionsOpen}
          onClose={() => setIsOptionsOpen(false)}
          studySetId={data.id}
          initialPresetId={queueQuery.data?.deck?.ankiConfigPresetId ?? null}
          initialOptions={
            queueQuery.data?.deck?.options ?? deckTemplate?.options ?? null
          }
          dayKey={queueQuery.data?.dailyStats?.dayKey}
          newStudiedToday={queueQuery.data?.dailyStats?.newStudiedToday ?? 0}
          reviewsStudiedToday={
            queueQuery.data?.dailyStats?.reviewsStudiedToday ?? 0
          }
          hasSubdecks={subdecks.length > 0}
        />
      )}

      {isStatsOpen && (
        <AnkiStatsModal
          isOpen={isStatsOpen}
          onClose={() => setIsStatsOpen(false)}
          studySetId={data.id}
        />
      )}

      {isCustomStudyOpen && (
        <AnkiCustomStudyModal
          isOpen={isCustomStudyOpen}
          onClose={() => setIsCustomStudyOpen(false)}
          studySetId={data.id}
          deckTitle={data.title}
          fsrsEnabled={fsrsEnabled}
          currentNewLimit={queueQuery.data?.dailyStats?.newLimit}
          currentReviewLimit={queueQuery.data?.dailyStats?.reviewLimit}
          onCreated={(res) => {
            void Promise.all([
              utils.anki.getReviewQueue.invalidate({ studySetId: data.id }),
              utils.anki.getDeckTree.invalidate(),
            ]);
            if (res.studySetId && res.studySetId !== data.id) {
              navigateOnce(`/${res.studySetId}`);
            }
          }}
        />
      )}

      {/* Edit Deck Title & Description Modal */}
      <EditAnkiDeckModal
        isOpen={isEditDeckOpen}
        onClose={() => setIsEditDeckOpen(false)}
        initialTitle={data.title}
        initialDescription={data.description || ""}
        isSaving={updateDeckMutation.isLoading}
        onSubmit={(title, description) => {
          if (updateDeckMutation.isLoading) return;
          updateDeckMutation.mutate({
            studySetId: data.id,
            title,
            description,
          });
        }}
      />

      <ConfirmModal
        isOpen={deleteDeckModalOpen}
        onClose={() => setDeleteDeckModalOpen(false)}
        heading="Delete this Anki deck?"
        body={
          <Text>
            {subdecks.length > 0
              ? `This will permanently delete "${shortDeckTitle}" along with all ${subdecks.length} subdeck(s), their cards, and spaced-repetition progress.`
              : "All cards and spaced-repetition progress for this deck will be permanently removed."}
          </Text>
        }
        actionText="Delete Deck"
        isLoading={deleteDeckMutation.isLoading}
        onConfirm={() => {
          if (deleteDeckMutation.isLoading) return;
          deleteDeckMutation.mutate({ studySetId: data.id });
        }}
        destructive
      />
    </Container>
  );
};

export default AnkiDeckHub;
