import React, { useEffect, useState } from "react";
import {
  Box,
  Button,
  CloseButton,
  HStack,
  Icon,
  Progress,
  Stack,
  Text,
  useColorModeValue,
} from "@chakra-ui/react";
import {
  IconAlertTriangle,
  IconCheck,
  IconCloudUpload,
} from "@tabler/icons-react";

import {
  dismissAnkiMediaSync,
  getAnkiMediaSyncState,
  retryLastAnkiPackUpload,
  subscribeAnkiMediaSync,
  type AnkiMediaSyncState,
} from "../lib/anki-media-pack-uploader";

export const AnkiBackgroundSyncPill: React.FC = () => {
  const [state, setState] = useState<AnkiMediaSyncState>(() =>
    getAnkiMediaSyncState(),
  );

  const bg = useColorModeValue("white", "gray.800");
  const borderColor = useColorModeValue("gray.200", "gray.700");
  const mutedText = useColorModeValue("gray.600", "gray.400");

  useEffect(() => {
    return subscribeAnkiMediaSync(setState);
  }, []);

  if (state.phase === "idle") return null;

  const pct =
    state.totalPacks > 0
      ? Math.min(100, Math.round((state.packsUploaded / state.totalPacks) * 100))
      : state.totalFiles > 0
        ? Math.min(
            100,
            Math.round((state.filesProcessed / state.totalFiles) * 100),
          )
        : 0;

  return (
    <Box
      position="fixed"
      bottom={{ base: 3, md: 5 }}
      right={{ base: 3, md: 5 }}
      zIndex={1500}
      w={{ base: "calc(100vw - 24px)", sm: "340px" }}
      bg={bg}
      borderWidth="1px"
      borderColor={
        state.phase === "error"
          ? "red.400"
          : state.phase === "done"
            ? "green.400"
            : borderColor
      }
      rounded="xl"
      shadow="xl"
      p={3.5}
      data-testid="anki-bg-sync-pill"
    >
      <Stack spacing={2}>
        <HStack justify="space-between" align="start">
          <HStack spacing={2} minW={0}>
            <Icon
              as={
                state.phase === "done"
                  ? IconCheck
                  : state.phase === "error"
                    ? IconAlertTriangle
                    : IconCloudUpload
              }
              color={
                state.phase === "done"
                  ? "green.400"
                  : state.phase === "error"
                    ? "red.400"
                    : "orange.400"
              }
              boxSize={5}
              flexShrink={0}
            />
            <Stack spacing={0} minW={0}>
              <Text fontSize="xs" fontWeight={700} noOfLines={1}>
                {state.phase === "done"
                  ? "Đã đồng bộ xong media!"
                  : state.phase === "error"
                    ? "Lỗi đồng bộ media"
                    : "Đang tải ngầm âm thanh & ảnh..."}
              </Text>
              <Text fontSize="2xs" color={mutedText} noOfLines={1}>
                {state.deckTitle}
              </Text>
            </Stack>
          </HStack>
          {state.phase !== "syncing" && (
            <CloseButton size="sm" onClick={dismissAnkiMediaSync} />
          )}
        </HStack>

        {state.phase === "syncing" && (
          <>
            <Progress
              value={pct}
              size="xs"
              colorScheme="orange"
              rounded="full"
              isIndeterminate={state.packsUploaded === 0}
            />
            <HStack justify="space-between" fontSize="2xs" color={mutedText}>
              <Text>
                Gói {state.packsUploaded}/{state.totalPacks} ({pct}%)
              </Text>
              <Text>
                {(state.bytesUploaded / (1024 * 1024)).toFixed(1)} MB
                {state.mbPerSec > 0 ? ` · ${state.mbPerSec.toFixed(1)} MB/s` : ""}
              </Text>
            </HStack>
          </>
        )}

        {state.phase === "done" && (
          <Text fontSize="xs" color="green.500">
            {state.totalFiles.toLocaleString()} file ({state.totalPacks} gói ·{" "}
            {state.mbPerSec.toFixed(1)} MB/s) đã sẵn sàng trên mọi thiết bị.
          </Text>
        )}

        {state.phase === "error" && (
          <Stack spacing={1.5}>
            <Text fontSize="xs" color="red.400">
              {state.errorMessage || "Không thể tải media lên cloud."}
            </Text>
            {state.retryAvailable && (
              <Button
                size="xs"
                colorScheme="orange"
                onClick={retryLastAnkiPackUpload}
                alignSelf="flex-start"
              >
                Thử lại tải media
              </Button>
            )}
          </Stack>
        )}
      </Stack>
    </Box>
  );
};

export default AnkiBackgroundSyncPill;
