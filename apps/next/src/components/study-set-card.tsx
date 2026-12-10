import { useSession } from "next-auth/react";
import React from "react";

import type { SetFolderEntity } from "@pno/interfaces";
import type { StudySet } from "@pno/prisma/client";
import { api } from "@pno/trpc";

import { Badge, Box, Flex, HStack, Stack, Text } from "@chakra-ui/react";

import { IconPointFilled, IconProgress } from "@tabler/icons-react";

import { visibilityIcon } from "../common/visibility-icon";
import { plural } from "../utils/string";
import { GenericCard } from "./generic-card";
import { GenericCollaboratorsFooter } from "./generic-collaborators-footer";

export interface StudySetCardProps {
  studySet: Pick<StudySet, "id" | "title" | "visibility" | "type"> & {
    tags?: unknown;
    description?: string | null;
  };
  numTerms: number;
  ankiStats?: SetFolderEntity["ankiStats"];
  collaborators?: { total: number; avatars: string[] };
  draft?: boolean;
  user: {
    username: string | null;
    image: string | null;
  };
  verified?: boolean;
  removable?: boolean;
  onRemove?: () => void;
}

export const StudySetCard: React.FC<StudySetCardProps> = ({
  studySet,
  numTerms,
  ankiStats,
  collaborators,
  draft,
  user,
  verified = false,
  removable = false,
  onRemove,
}) => {
  const { status } = useSession();
  const utils = api.useContext();
  const prefetchedRef = React.useRef(false);

  const isAnki =
    (Array.isArray(studySet.tags) && studySet.tags.includes("anki")) ||
    (typeof studySet.tags === "string" && studySet.tags.includes("anki")) ||
    (studySet.description?.toLowerCase().includes("anki") ?? false);

  const cardUrl = draft ? `/${studySet.id}/create` : `/${studySet.id}`;
  const totalCards = ankiStats?.total ?? numTerms;
  const learnedCards = ankiStats?.learnedCount ?? 0;
  const learnedPct =
    totalCards > 0 ? Math.round((learnedCards / totalCards) * 100) : 0;

  const handlePrefetch = React.useCallback(() => {
    if (draft || status !== "authenticated" || prefetchedRef.current) return;
    prefetchedRef.current = true;
    void utils.studySets.byId.prefetch(
      {
        studySetId: studySet.id,
        withDistractors: false,
        withCollab: false,
      },
      { staleTime: 30_000 },
    );
  }, [draft, status, studySet.id, utils]);

  return (
    <GenericCard
      title={studySet.title || "Untitled"}
      numItems={numTerms}
      url={cardUrl}
      itemsLabel={isAnki ? "card" : "term"}
      favoriteItem={
        draft
          ? undefined
          : {
              id: `set:${studySet.id}`,
              kind: isAnki ? "anki" : "quiz",
              title: studySet.title || "Untitled",
              subtitle: isAnki
                ? plural(totalCards, "card")
                : plural(numTerms, "term"),
              href: isAnki ? `/${studySet.id}/anki` : cardUrl,
            }
      }
      label={
        draft ? (
          <>
            <IconProgress size={16} />
            <HStack spacing="1" fontSize="sm">
              <Text>Draft</Text>
              <IconPointFilled size={8} />
              <Text>{plural(numTerms, "term")}</Text>
            </HStack>
          </>
        ) : isAnki ? (
          <HStack spacing={2} flexWrap="wrap">
            <Badge
              colorScheme="purple"
              fontSize="xs"
              px={1.5}
              py={0.5}
              rounded="md"
            >
              Anki SRS
            </Badge>
            <Text fontSize="sm" fontWeight={500}>
              {plural(totalCards, "card")}
            </Text>
            {studySet.visibility !== "Public" &&
              visibilityIcon(studySet.visibility, 15)}
          </HStack>
        ) : undefined
      }
      extraContent={
        !draft && isAnki ? (
          <Stack spacing={1.5} pt={0.5}>
            <Flex justify="space-between" align="center" gap={2} flexWrap="wrap">
              <HStack spacing={1.5}>
                {ankiStats ? (
                  ankiStats.dueCount > 0 || ankiStats.newCount > 0 ? (
                    <>
                      {ankiStats.dueCount > 0 && (
                        <Badge
                          colorScheme="orange"
                          variant="subtle"
                          fontSize="2xs"
                          px={1.5}
                          py={0.5}
                          rounded="md"
                        >
                          {ankiStats.dueCount} due
                        </Badge>
                      )}
                      {ankiStats.newCount > 0 && (
                        <Badge
                          colorScheme="blue"
                          variant="subtle"
                          fontSize="2xs"
                          px={1.5}
                          py={0.5}
                          rounded="md"
                        >
                          {ankiStats.newCount} new
                        </Badge>
                      )}
                    </>
                  ) : (
                    <Badge
                      colorScheme="green"
                      variant="subtle"
                      fontSize="2xs"
                      px={1.5}
                      py={0.5}
                      rounded="md"
                    >
                      All caught up
                    </Badge>
                  )
                ) : (
                  <Text fontSize="xs" color="gray.500">
                    Ready to study
                  </Text>
                )}
              </HStack>
              <Text fontSize="2xs" fontWeight={700} color="purple.400">
                {learnedPct}% studied
              </Text>
            </Flex>
            <Box>
              <progress
                className="anki-card-progress"
                value={learnedCards}
                max={Math.max(1, totalCards)}
                aria-label={`${studySet.title || "Anki deck"} progress: ${learnedPct}% studied`}
              />
            </Box>
          </Stack>
        ) : undefined
      }
      reverseTitle={draft}
      rightIcon={
        studySet.visibility !== "Public"
          ? visibilityIcon(studySet.visibility, 16)
          : undefined
      }
      user={user}
      bottom={
        studySet.type == "Collab" ? (
          <GenericCollaboratorsFooter
            avatars={collaborators?.avatars || []}
            total={collaborators?.total || 0}
          />
        ) : undefined
      }
      verified={verified}
      removable={removable}
      onRemove={onRemove}
      onPrefetch={handlePrefetch}
    />
  );
};
