import React, { useEffect, useMemo } from "react";
import { useRouter } from "next/router";
import { useSession } from "next-auth/react";
import { Container, Stack } from "@chakra-ui/react";

import { api } from "@pno/trpc";

import { EditorGlobalStyles } from "../common/editor-global-styles";
import HydrateSetData from "../modules/hydrate-set-data";
import { useSet } from "../hooks/use-set";
import { AnkiDeckHub } from "../modules/anki/anki-deck-hub";
import { CollabDetails } from "../modules/main/collab-details";
import { DescriptionArea } from "../modules/main/description-area";
import { FlashcardPreview } from "../modules/main/flashcard-preview";
import { HeadingArea } from "../modules/main/heading-area";
import { SetLoading } from "../modules/main/set-loading";
import { TermsOverview } from "../modules/main/terms-overview";
import { TermImageLayer } from "../modules/term-image-layer";
import { PhotoViewProvider } from "./photo-view/provider";
import { WithFooter } from "./with-footer";

interface InternalSetProps {
  collab?: boolean;
}

const InternalSetContent: React.FC<InternalSetProps> = ({ collab }) => {
  const data = useSet();

  const isAnki = Array.isArray(data.tags) && data.tags.includes("anki");
  const isCollab = collab ?? data.type === "Collab";

  if (isAnki) {
    return (
      <WithFooter>
        <AnkiDeckHub data={data} />
      </WithFooter>
    );
  }

  return (
    <WithFooter>
      <Container maxW="full" px={{ base: 4, md: 8 }}>
        <Stack spacing={10}>
          <HeadingArea />
        </Stack>
      </Container>
      <Container maxW="full" overflow="hidden" px="0" py="6">
        <Container maxW="full" px={{ base: 4, md: 8 }} py="4">
          <Stack spacing={10} w="full">
            <FlashcardPreview />
            {isCollab ? <CollabDetails /> : <DescriptionArea />}
          </Stack>
        </Container>
      </Container>
      <Container maxW="full" px={{ base: 4, md: 8 }}>
        <Stack spacing={10}>
          <TermsOverview />
        </Stack>
      </Container>
    </WithFooter>
  );
};

const InternalSet: React.FC<InternalSetProps> = ({ collab }) => {
  const router = useRouter();
  const { status } = useSession();
  const utils = api.useUtils();
  const id = typeof router.query.id === "string" ? router.query.id : "";
  const timezoneOffsetMinutes = useMemo(
    () => new Date().getTimezoneOffset(),
    [],
  );

  // Eliminate the studySets.byId -> anki.getReviewQueue waterfall for known Anki decks
  useEffect(() => {
    if (status !== "authenticated" || !id) return;
    const recent = utils.recent.get.getData();
    const recentMatch = recent?.sets.find((s) => s.id === id);
    const isKnownAnkiFromRecent =
      recentMatch &&
      ((Array.isArray(recentMatch.tags) && recentMatch.tags.includes("anki")) ||
        (typeof recentMatch.tags === "string" &&
          recentMatch.tags.includes("anki")));

    const deckTree = utils.anki.getDeckTree.getData({ timezoneOffsetMinutes });
    const hasInTree = (
      nodes: NonNullable<typeof deckTree>["tree"] | undefined,
    ): boolean => {
      if (!nodes) return false;
      for (const n of nodes) {
        if (n.id === id || hasInTree(n.children)) return true;
      }
      return false;
    };

    if (isKnownAnkiFromRecent || hasInTree(deckTree?.tree)) {
      const queueInput = {
        studySetId: id,
        timezoneOffsetMinutes,
        ignoreDailyLimit: false,
        includeCards: false,
      };
      if (!utils.anki.getReviewQueue.getData(queueInput)) {
        void utils.anki.getReviewQueue.prefetch(queueInput);
      }
    }
  }, [id, status, timezoneOffsetMinutes, utils]);

  return (
    <PhotoViewProvider>
      <HydrateSetData
        placeholder={<SetLoading collab={collab} />}
        isPublic
        withCollab={collab}
      >
        <EditorGlobalStyles />
        <TermImageLayer />
        <InternalSetContent collab={collab} />
      </HydrateSetData>
    </PhotoViewProvider>
  );
};

export default InternalSet;
