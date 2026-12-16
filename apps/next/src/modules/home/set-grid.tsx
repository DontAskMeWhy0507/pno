import { useSession } from "next-auth/react";
import dynamic from "next/dynamic";
import React from "react";

import { Link } from "@pno/components";
import type { SetFolderEntity } from "@pno/interfaces";
import {
  flattenAnkiDeckTree,
  type AnkiDeckTreeNode,
} from "@pno/lib/src/anki/deck-tree";
import { api, type RouterOutputs } from "@pno/trpc";

import {
  Badge,
  Box,
  Button,
  Center,
  Grid,
  GridItem,
  HStack,
  Heading,
  Icon,
  IconButton,
  Input,
  InputGroup,
  InputLeftElement,
  InputRightElement,
  Skeleton,
  Stack,
  Text,
  useColorModeValue,
} from "@chakra-ui/react";
import {
  IconBrain,
  IconCards,
  IconChartBar,
  IconCloudDownload,
  IconFolderPlus,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconX,
} from "@tabler/icons-react";

import { FolderCard } from "../../components/folder-card";
import { GenericCard } from "../../components/generic-card";
import { StudySetCard } from "../../components/study-set-card";
import { menuEventChannel } from "../../events/menu";
import {
  readAnkiDeckTreeCache,
  writeAnkiDeckTreeCache,
} from "../../lib/local-query-cache";
import { AnkiDeckTree } from "../anki/anki-deck-tree";

const AnkiStatsModal = dynamic(
  () => import("../anki/anki-stats-modal").then((m) => m.AnkiStatsModal),
  { ssr: false },
);

interface DashedQuickActionCardProps {
  icon: React.ElementType;
  title: string;
  subtitle: string;
  accentColor?: string;
  href?: string;
  onClick?: () => void;
}

const DashedQuickActionCard: React.FC<DashedQuickActionCardProps> = ({
  icon,
  title,
  subtitle,
  accentColor = "blue.400",
  href,
  onClick,
}) => {
  const borderColor = useColorModeValue("gray.300", "gray.700");
  const bg = useColorModeValue("whiteAlpha.700", "rgba(26, 32, 44, 0.45)");
  const hoverBg = useColorModeValue("white", "gray.800");
  const subColor = useColorModeValue("gray.600", "gray.400");

  const content = (
    <Center
      h="full"
      minH="176px"
      p={5}
      rounded="lg"
      borderWidth="2px"
      borderStyle="dashed"
      borderColor={borderColor}
      bg={bg}
      transition="transform 150ms ease, background-color 150ms ease, border-color 150ms ease, box-shadow 150ms ease"
      cursor="pointer"
      role="group"
      _hover={{
        bg: hoverBg,
        borderColor: accentColor,
        transform: "translateY(-2px)",
        shadow: "md",
      }}
      _active={{
        transform: "translateY(0)",
      }}
    >
      <Stack spacing={2} align="center" textAlign="center">
        <Center
          w={10}
          h={10}
          rounded="xl"
          bg={useColorModeValue("gray.100", "gray.750")}
          color={accentColor}
          transition="transform 150ms ease"
          _groupHover={{ transform: "scale(1.06)" }}
        >
          <Icon as={icon} boxSize={5} />
        </Center>
        <Text fontWeight={700} fontSize="sm">
          {title}
        </Text>
        <Text fontSize="xs" color={subColor} noOfLines={2}>
          {subtitle}
        </Text>
      </Stack>
    </Center>
  );

  if (href) {
    return (
      <Link
        href={href}
        display="block"
        h="full"
        rounded="lg"
        _focusVisible={{
          outline: "none",
          boxShadow: "0 0 0 3px rgba(66, 153, 225, 0.55)",
        }}
      >
        {content}
      </Link>
    );
  }

  return (
    <Box
      as="button"
      type="button"
      w="full"
      h="full"
      rounded="lg"
      textAlign="center"
      onClick={onClick}
      _focusVisible={{
        outline: "none",
        boxShadow: "0 0 0 3px rgba(66, 153, 225, 0.55)",
      }}
    >
      {content}
    </Box>
  );
};

type FilterKind = "all" | "anki" | "quiz" | "folders";

export const SetGrid = () => {
  const { data: session, status } = useSession();
  const { data, isLoading: recentLoading } = api.recent.get.useQuery();
  const timezoneOffsetMinutes = React.useMemo(
    () => new Date().getTimezoneOffset(),
    [],
  );
  const cachedDeckTree = React.useMemo(
    () =>
      session?.user?.id
        ? readAnkiDeckTreeCache<RouterOutputs["anki"]["getDeckTree"]>(
            session.user.id,
          )
        : null,
    [session?.user?.id],
  );
  const deckTreeQuery = api.anki.getDeckTree.useQuery(
    { timezoneOffsetMinutes },
    {
      enabled: status === "authenticated",
      staleTime: 0,
      refetchOnMount: "always",
      initialData: cachedDeckTree?.data,
      initialDataUpdatedAt: cachedDeckTree?.updatedAt,
    },
  );
  React.useEffect(() => {
    if (session?.user?.id && deckTreeQuery.data) {
      writeAnkiDeckTreeCache(session.user.id, deckTreeQuery.data);
    }
  }, [session?.user?.id, deckTreeQuery.data]);
  const isLoading = status == "unauthenticated" || recentLoading;
  const secondaryColor = useColorModeValue("gray.600", "gray.400");
  const searchBg = useColorModeValue("white", "gray.800");
  const searchBorder = useColorModeValue("gray.200", "gray.700");

  const [query, setQuery] = React.useState("");
  const [filterKind, setFilterKind] = React.useState<FilterKind>("all");
  const [isGlobalStatsOpen, setIsGlobalStatsOpen] = React.useState(false);

  const deckTreeRoots = deckTreeQuery.data?.tree ?? [];

  if (
    data &&
    !data.entities.length &&
    !deckTreeQuery.isLoading &&
    deckTreeRoots.length === 0
  ) {
    return null;
  }

  type EntityWithMeta = SetFolderEntity & {
    tags?: unknown;
    description?: string | null;
  };

  const isAnkiEntity = (item: EntityWithMeta) =>
    (Array.isArray(item.tags) && item.tags.includes("anki")) ||
    (typeof item.tags === "string" && item.tags.includes("anki")) ||
    (item.description?.toLowerCase().includes("anki") ?? false);

  const allEntities = (data?.entities || []) as EntityWithMeta[];
  const qLower = query.trim().toLowerCase();

  const matchesQuery = (item: EntityWithMeta) => {
    if (!qLower) return true;
    const tagStr = Array.isArray(item.tags)
      ? item.tags.join(" ").toLowerCase()
      : typeof item.tags === "string"
        ? item.tags.toLowerCase()
        : "";
    return (
      item.title.toLowerCase().includes(qLower) ||
      (item.description || "").toLowerCase().includes(qLower) ||
      tagStr.includes(qLower)
    );
  };

  const flatAnkiNodes = flattenAnkiDeckTree(deckTreeRoots);
  const totalAnkiCount =
    deckTreeQuery.data?.totalDecks ??
    allEntities.filter((item) => item.entityType === "set" && isAnkiEntity(item))
      .length;
  const totalQuizCount = allEntities.filter(
    (item) => item.entityType === "set" && !isAnkiEntity(item),
  ).length;
  const totalFolderCount = allEntities.filter(
    (item) => item.entityType === "folder",
  ).length;

  const hasMatchingAnkiTree =
    filterKind === "all" || filterKind === "anki"
      ? deckTreeRoots.length > 0 &&
        (!qLower ||
          flatAnkiNodes.some(
            (n) =>
              n.title.toLowerCase().includes(qLower) ||
              n.shortName.toLowerCase().includes(qLower) ||
              n.description.toLowerCase().includes(qLower),
          ))
      : false;

  const ankiDecks =
    filterKind === "all" || filterKind === "anki"
      ? allEntities.filter(
          (item) =>
            item.entityType === "set" &&
            isAnkiEntity(item) &&
            matchesQuery(item),
        )
      : [];

  const quizEntities =
    filterKind === "all" || filterKind === "quiz" || filterKind === "folders"
      ? allEntities.filter((item) => {
          if (item.entityType === "set" && isAnkiEntity(item)) return false;
          if (filterKind === "quiz" && item.entityType !== "set") return false;
          if (filterKind === "folders" && item.entityType !== "folder")
            return false;
          return matchesQuery(item);
        })
      : [];

  const hasActiveFilter = qLower.length > 0 || filterKind !== "all";
  const showAnkiSection =
    hasMatchingAnkiTree || (deckTreeRoots.length === 0 && ankiDecks.length > 0);
  const hasNoFilteredResults =
    !isLoading &&
    (allEntities.length > 0 || deckTreeRoots.length > 0) &&
    !showAnkiSection &&
    quizEntities.length === 0;

  return (
    <Stack spacing={8}>
      {/* Search & Quick Filter Toolbar */}
      {!isLoading && (allEntities.length > 0 || deckTreeRoots.length > 0) && (
        <HStack
          justify="space-between"
          align={{ base: "stretch", md: "center" }}
          flexDir={{ base: "column", md: "row" }}
          spacing={3}
        >
          <InputGroup size="md" maxW={{ base: "full", md: "360px" }}>
            <InputLeftElement pointerEvents="none" color="gray.400">
              <IconSearch size={16} />
            </InputLeftElement>
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search study sets, Anki decks, folders..."
              rounded="xl"
              bg={searchBg}
              borderWidth="2px"
              borderColor={searchBorder}
              fontWeight={500}
              _focus={{
                borderColor: "blue.400",
                boxShadow: "none",
              }}
            />
            {query && (
              <InputRightElement>
                <IconButton
                  aria-label="Clear search"
                  icon={<IconX size={14} />}
                  size="xs"
                  variant="ghost"
                  onClick={() => setQuery("")}
                />
              </InputRightElement>
            )}
          </InputGroup>

          <HStack spacing={2} flexWrap="wrap">
            {(
              [
                { id: "all", label: `All (${allEntities.length})` },
                ...(totalAnkiCount > 0
                  ? [{ id: "anki" as const, label: `Anki (${totalAnkiCount})` }]
                  : []),
                { id: "quiz", label: `Quiz Sets (${totalQuizCount})` },
                ...(totalFolderCount > 0
                  ? [
                      {
                        id: "folders" as const,
                        label: `Folders (${totalFolderCount})`,
                      },
                    ]
                  : []),
              ] as const
            ).map((pill) => (
              <Button
                key={pill.id}
                size="sm"
                rounded="xl"
                variant={filterKind === pill.id ? "solid" : "outline"}
                colorScheme={filterKind === pill.id ? "blue" : "gray"}
                fontWeight={700}
                onClick={() => setFilterKind(pill.id)}
              >
                {pill.label}
              </Button>
            ))}
          </HStack>
        </HStack>
      )}

      {hasNoFilteredResults && (
        <Stack
          align="center"
          justify="center"
          py={12}
          px={6}
          rounded="2xl"
          borderWidth="2px"
          borderStyle="dashed"
          borderColor={searchBorder}
          spacing={3}
        >
          <Text fontWeight={700} fontSize="md">
            No matching study sets or folders
          </Text>
          <Text fontSize="sm" color={secondaryColor}>
            Try another keyword or clear your active filter.
          </Text>
          {hasActiveFilter && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setQuery("");
                setFilterKind("all");
              }}
            >
              Clear filter
            </Button>
          )}
        </Stack>
      )}

      {/* Dedicated Anki Decks Section */}
      {showAnkiSection && (
        <Stack spacing={4}>
          <HStack justify="space-between" align="center" flexWrap="wrap" gap={2}>
            <HStack spacing={2.5} flexWrap="wrap">
              <IconBrain size={24} color="#805ad5" />
              <Heading size={{ base: "md", sm: "lg" }}>Anki Decks (SRS)</Heading>
              <Badge
                colorScheme="purple"
                fontSize="sm"
                px={2}
                py={0.5}
                rounded="md"
              >
                {totalAnkiCount} {totalAnkiCount === 1 ? "deck" : "decks"}
              </Badge>
            </HStack>
            <HStack spacing={2} flexWrap="wrap">
              <Button
                size="sm"
                variant="outline"
                colorScheme="purple"
                leftIcon={<IconChartBar size={16} />}
                onClick={() => setIsGlobalStatsOpen(true)}
              >
                Stats
              </Button>
              <Button
                size="sm"
                variant="outline"
                colorScheme="purple"
                leftIcon={<IconRefresh size={16} />}
                onClick={() => menuEventChannel.emit("openAnkiConnectSync")}
              >
                Sync Anki
              </Button>
              <Button
                size="sm"
                variant="outline"
                colorScheme="purple"
                leftIcon={<IconCloudDownload size={16} />}
                onClick={() => menuEventChannel.emit("openAnkiImportDialog")}
              >
                Import .apkg
              </Button>
              <Button
                size="sm"
                colorScheme="purple"
                leftIcon={<IconPlus size={16} />}
                onClick={() => menuEventChannel.emit("openCreateAnkiDeck")}
              >
                Create Deck
              </Button>
            </HStack>
          </HStack>
          <Text fontSize="sm" color={secondaryColor} mt={-2}>
            Dedicated Anki study mode with SM-2 spaced repetition algorithm,
            subdeck hierarchy, audio, and images.
          </Text>

          {deckTreeRoots.length > 0 ? (
            <AnkiDeckTree nodes={deckTreeRoots} searchQuery={query} />
          ) : deckTreeQuery.isLoading ? (
            <Box
              bg={searchBg}
              borderWidth="1px"
              borderColor={searchBorder}
              rounded="2xl"
              p={4}
            >
              <Stack spacing={3}>
                <Skeleton h="24px" rounded="md" />
                <Skeleton h="36px" rounded="md" />
                <Skeleton h="36px" rounded="md" />
                <Skeleton h="36px" rounded="md" />
              </Stack>
            </Box>
          ) : (
            <Grid
              templateColumns="repeat(auto-fill, minmax(min(100%, 260px), 1fr))"
              gap={4}
            >
              {ankiDecks.map((item) => (
                <GridItem key={item.id} minH="176px">
                  <StudySetCard
                    studySet={{
                      ...item,
                      visibility: item.visibility!,
                      type: item.type!,
                    }}
                    collaborators={item.collaborators}
                    draft={item.draft}
                    numTerms={item.numItems}
                    ankiStats={item.ankiStats}
                    user={item.user}
                  />
                </GridItem>
              ))}
            </Grid>
          )}
        </Stack>
      )}

      {/* Standard Quiz Sets & Folders Section */}
      {(quizEntities.length > 0 || (isLoading && ankiDecks.length === 0)) && (
        <Stack spacing={4}>
          <Skeleton isLoaded={!!data} rounded="md" fitContent>
            <HStack spacing={2}>
              <IconCards size={24} />
              <Heading size={{ base: "md", sm: "lg" }}>
                Quiz Sets &amp; Folders
              </Heading>
            </HStack>
          </Skeleton>
          <Grid
            templateColumns="repeat(auto-fill, minmax(min(100%, 260px), 1fr))"
            gap={4}
          >
            {isLoading &&
              Array.from({ length: 8 }).map((_, i) => (
                <GridItem minH="176px" key={i}>
                  <GenericCard.Skeleton />
                </GridItem>
              ))}
            {quizEntities.map((item) => (
              <GridItem key={item.id} minH="176px">
                {item.entityType == "set" ? (
                  <StudySetCard
                    studySet={{
                      ...item,
                      visibility: item.visibility!,
                      type: item.type!,
                    }}
                    collaborators={item.collaborators}
                    draft={item.draft}
                    numTerms={item.numItems}
                    ankiStats={item.ankiStats}
                    user={item.user}
                  />
                ) : (
                  <FolderCard
                    folder={{ ...item }}
                    numSets={item.numItems}
                    user={item.user}
                  />
                )}
              </GridItem>
            ))}
            {!isLoading && !qLower && (
              <>
                <GridItem minH="176px">
                  <DashedQuickActionCard
                    icon={IconPlus}
                    title="Create Study Set"
                    subtitle="Build a new flashcard & quiz set"
                    accentColor="blue.400"
                    href="/create"
                  />
                </GridItem>
                {quizEntities.length <= 2 && (
                  <GridItem minH="176px">
                    <DashedQuickActionCard
                      icon={IconCloudDownload}
                      title="Import from Quizlet"
                      subtitle="Paste terms directly from Quizlet"
                      accentColor="blue.400"
                      onClick={() =>
                        menuEventChannel.emit("openImportDialog", false)
                      }
                    />
                  </GridItem>
                )}
                {quizEntities.length <= 1 && (
                  <GridItem minH="176px">
                    <DashedQuickActionCard
                      icon={IconFolderPlus}
                      title="New Folder"
                      subtitle="Organize your study sets by topic"
                      accentColor="orange.400"
                      onClick={() => menuEventChannel.emit("createFolder")}
                    />
                  </GridItem>
                )}
              </>
            )}
          </Grid>
        </Stack>
      )}

      {isGlobalStatsOpen && (
        <AnkiStatsModal
          isOpen={isGlobalStatsOpen}
          onClose={() => setIsGlobalStatsOpen(false)}
        />
      )}
    </Stack>
  );
};
