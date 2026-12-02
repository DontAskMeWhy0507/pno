import { useSession } from "next-auth/react";
import React from "react";

import { shuffleArray } from "@pno/lib/array";
import { api } from "@pno/trpc";

import { Box, Button, Flex, IconButton, Stack } from "@chakra-ui/react";

import {
  IconArrowsShuffle,
  IconPlayerPlay,
  IconSettings,
} from "@tabler/icons-react";

import { RootFlashcardWrapper } from "../../components/root-flashcard-wrapper";
import { useSet } from "../../hooks/use-set";
import { useContainerContext } from "../../stores/use-container-store";
import { useSetPropertiesStore } from "../../stores/use-set-properties-store";
import { FlashcardsSettingsModal } from "../flashcards/flashcards-settings-modal";
import { LinkArea } from "./link-area";

export const FlashcardPreview = () => {
  const authed = useSession().status == "authenticated";
  const data = useSet();
  const enableCardsSorting = useContainerContext((s) => s.enableCardsSorting);
  const [isDirty, setIsDirty] = useSetPropertiesStore((s) => [
    s.isDirty,
    s.setIsDirty,
  ]);

  const apiSetShuffle = api.container.setShuffle.useMutation({
    onSuccess: () => {
      if (enableCardsSorting) {
        setIsDirty(true);
      }
    },
  });

  const [shuffle, toggleShuffle] = useContainerContext((s) => [
    s.shuffleFlashcards,
    s.toggleShuffleFlashcards,
  ]);
  const [autoplay, toggleAutoplay] = useContainerContext((s) => [
    s.autoplayFlashcards,
    s.toggleAutoplayFlashcards,
  ]);

  const _termOrder = React.useMemo(
    () => [...data.terms].sort((a, b) => a.rank - b.rank).map((t) => t.id),
    [data.terms],
  );
  const termOrderKey = React.useMemo(
    () => _termOrder.join("\0"),
    [_termOrder],
  );
  const [termOrder, setTermOrder] = React.useState<string[]>(() =>
    shuffle ? shuffleArray(Array.from(_termOrder)) : _termOrder,
  );
  const prevDepsRef = React.useRef({
    shuffle,
    setId: data.id,
    termOrderKey,
  });

  React.useEffect(() => {
    if (
      prevDepsRef.current.shuffle === shuffle &&
      prevDepsRef.current.setId === data.id &&
      prevDepsRef.current.termOrderKey === termOrderKey
    ) {
      return;
    }
    prevDepsRef.current = { shuffle, setId: data.id, termOrderKey };
    setTermOrder(shuffle ? shuffleArray(Array.from(_termOrder)) : _termOrder);
  }, [shuffle, data.id, termOrderKey, _termOrder]);

  const [settingsOpen, setSettingsOpen] = React.useState(false);

  return (
    <>
      <FlashcardsSettingsModal
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
      />
      <Flex
        gap={8}
        flexDir={{ base: "column", lg: "row" }}
        alignItems="stretch"
        w="full"
      >
        <LinkArea />
        <Flex flex="1">
          <Box w="full" zIndex={10}>
            <RootFlashcardWrapper
              terms={data.terms}
              termOrder={termOrder}
              isDirty={isDirty}
            />
          </Box>
        </Flex>
        <Flex
          flexDir="column"
          justifyContent="space-between"
          w={{ base: "full", lg: "160px" }}
        >
          <Stack spacing={4} direction={{ base: "row", lg: "column" }}>
            <Stack
              direction={{ base: "row", lg: "column" }}
              w="full"
              spacing="3"
            >
              <Button
                w="full"
                leftIcon={<IconArrowsShuffle />}
                variant={shuffle ? "solid" : "outline"}
                onClick={() => {
                  if (authed) {
                    void (async () => {
                      try {
                        await apiSetShuffle.mutateAsync({
                          entityId: data.id,
                          shuffle: !shuffle,
                          type: "StudySet",
                        });
                      } catch {
                        // Non-fatal shuffle sync
                      }
                    })();
                  }

                  toggleShuffle();
                }}
                isLoading={enableCardsSorting && apiSetShuffle.isLoading}
              >
                Shuffle
              </Button>
              <Button
                leftIcon={<IconPlayerPlay />}
                variant={autoplay ? "solid" : "outline"}
                w="full"
                onClick={toggleAutoplay}
                isDisabled={enableCardsSorting}
              >
                Autoplay
              </Button>
            </Stack>
            <Button
              leftIcon={<IconSettings />}
              variant="ghost"
              display={{ base: "none", lg: "flex" }}
              onClick={() => setSettingsOpen(true)}
            >
              Settings
            </Button>
          </Stack>
          <Flex justifyContent={{ base: "end", lg: "start" }} marginTop="4">
            <IconButton
              w="max"
              icon={<IconSettings />}
              rounded="full"
              variant="ghost"
              display={{ base: "flex", lg: "none" }}
              aria-label="Settings"
              colorScheme="gray"
              onClick={() => setSettingsOpen(true)}
            />
          </Flex>
        </Flex>
      </Flex>
    </>
  );
};
