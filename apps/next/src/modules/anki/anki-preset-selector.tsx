import React, { useEffect, useMemo, useState } from "react";
import {
  Badge,
  Box,
  Button,
  HStack,
  Input,
  Menu,
  MenuButton,
  MenuDivider,
  MenuItem,
  MenuList,
  Select,
  Spinner,
  Stack,
  Text,
  useColorModeValue,
  useToast,
} from "@chakra-ui/react";
import type { AnkiDeckOptions } from "@pno/lib/src/anki/srs";
import { api } from "@pno/trpc";

export interface AnkiPresetItem {
  id: string;
  name: string;
  isDefault: boolean;
  options: AnkiDeckOptions;
  deckCount: number;
}

export interface AnkiPresetSelectorProps {
  studySetId: string;
  selectedPresetId: string | null;
  currentOptions: AnkiDeckOptions;
  hasSubdecks?: boolean;
  onSelectPreset: (preset: AnkiPresetItem) => void;
  onPresetSaved?: (preset: AnkiPresetItem) => void;
  onAppliedToSubdecks?: () => void;
}

type InlineActionMode = "add" | "clone" | "rename" | null;

export const AnkiPresetSelector: React.FC<AnkiPresetSelectorProps> = ({
  studySetId,
  selectedPresetId,
  currentOptions,
  hasSubdecks = false,
  onSelectPreset,
  onPresetSaved,
  onAppliedToSubdecks,
}) => {
  const toast = useToast();
  const utils = api.useUtils();
  const bg = useColorModeValue("gray.50", "gray.800");
  const borderColor = useColorModeValue("gray.200", "gray.700");
  const mutedText = useColorModeValue("gray.600", "gray.400");

  const [actionMode, setActionMode] = useState<InlineActionMode>(null);
  const [nameInput, setNameInput] = useState("");

  const presetsQuery = api.anki.listPresets.useQuery(undefined, {
    refetchOnWindowFocus: false,
  });

  const presets: AnkiPresetItem[] = useMemo(
    () => presetsQuery.data?.presets ?? [],
    [presetsQuery.data?.presets],
  );

  const activePreset = useMemo(() => {
    if (presets.length === 0) return null;
    if (selectedPresetId) {
      const matched = presets.find((p) => p.id === selectedPresetId);
      if (matched) return matched;
    }
    return presets.find((p) => p.isDefault) ?? presets[0] ?? null;
  }, [presets, selectedPresetId]);

  useEffect(() => {
    if (!selectedPresetId && activePreset) {
      // Inform parent of active preset ID without clobbering unsaved options
      onPresetSaved?.(activePreset);
    }
  }, [activePreset, selectedPresetId, onPresetSaved]);

  const invalidatePresets = async () => {
    await Promise.all([
      utils.anki.listPresets.invalidate(),
      utils.anki.getDeckTree.invalidate(undefined, { refetchType: "none" }),
    ]);
  };

  const upsertMutation = api.anki.upsertPreset.useMutation({
    onSuccess: async (data) => {
      await invalidatePresets();
      const saved = data.preset;
      onPresetSaved?.(saved);
      if (actionMode === "add" || actionMode === "clone") {
        onSelectPreset(saved);
      }
      toast({
        title:
          actionMode === "add"
            ? `Preset "${saved.name}" created`
            : actionMode === "clone"
              ? `Preset "${saved.name}" cloned`
              : actionMode === "rename"
                ? `Preset renamed to "${saved.name}"`
                : `Preset "${saved.name}" updated`,
        status: "success",
        duration: 2200,
      });
      setActionMode(null);
      setNameInput("");
    },
    onError: (err) => {
      toast({
        title: "Preset action failed",
        description: err.message,
        status: "error",
        duration: 3000,
      });
    },
  });

  const deleteMutation = api.anki.deletePreset.useMutation({
    onSuccess: async (data) => {
      await invalidatePresets();
      const fallback = presets.find((p) => p.id === data.reassignedToPresetId);
      if (fallback) {
        onSelectPreset(fallback);
      }
      toast({
        title: "Preset deleted",
        status: "info",
        duration: 2200,
      });
    },
    onError: (err) => {
      toast({
        title: "Failed to delete preset",
        description: err.message,
        status: "error",
        duration: 3000,
      });
    },
  });

  const applySubdecksMutation = api.anki.applyPresetToSubdecks.useMutation({
    onSuccess: async (data) => {
      await invalidatePresets();
      onAppliedToSubdecks?.();
      toast({
        title: `Applied preset to ${data.updatedCount} ${data.updatedCount === 1 ? "deck" : "decks"}`,
        status: "success",
        duration: 2500,
      });
    },
    onError: (err) => {
      toast({
        title: "Failed to apply preset to subdecks",
        description: err.message,
        status: "error",
        duration: 3000,
      });
    },
  });

  const isBusy =
    upsertMutation.isLoading ||
    deleteMutation.isLoading ||
    applySubdecksMutation.isLoading;

  const canDelete =
    Boolean(activePreset) && !activePreset?.isDefault && presets.length > 1;

  const startInlineAction = (mode: Exclude<InlineActionMode, null>) => {
    setActionMode(mode);
    if (mode === "rename" && activePreset) {
      setNameInput(activePreset.name);
    } else if (mode === "clone" && activePreset) {
      setNameInput(`${activePreset.name} Copy`);
    } else {
      setNameInput("");
    }
  };

  const handleConfirmInlineAction = () => {
    const trimmed = nameInput.trim();
    if (!trimmed) {
      toast({
        title: "Preset name is required",
        status: "warning",
        duration: 2000,
      });
      return;
    }

    if (actionMode === "add") {
      upsertMutation.mutate({
        name: trimmed,
        assignToStudySetId: studySetId,
      });
      return;
    }

    if (actionMode === "clone" && activePreset) {
      const { todayOverride: _omit, ...cleanOpts } = currentOptions;
      upsertMutation.mutate({
        name: trimmed,
        cloneFromPresetId: activePreset.id,
        options: cleanOpts,
        assignToStudySetId: studySetId,
      });
      return;
    }

    if (actionMode === "rename" && activePreset) {
      upsertMutation.mutate({
        id: activePreset.id,
        name: trimmed,
      });
    }
  };

  const handleSaveCurrentToPreset = () => {
    if (!activePreset) return;
    const { todayOverride: _omit, ...cleanOpts } = currentOptions;
    setActionMode(null);
    upsertMutation.mutate({
      id: activePreset.id,
      name: activePreset.name,
      options: cleanOpts,
      assignToStudySetId: studySetId,
    });
  };

  const handleApplyToSubdecks = () => {
    if (!activePreset) return;
    applySubdecksMutation.mutate({
      studySetId,
      presetId: activePreset.id,
      includeSelf: true,
    });
  };

  const handleDelete = () => {
    if (!activePreset || !canDelete) return;
    deleteMutation.mutate({ presetId: activePreset.id });
  };

  return (
    <Box
      p={3.5}
      rounded="xl"
      bg={bg}
      borderWidth="1px"
      borderColor={borderColor}
    >
      <Stack spacing={2.5}>
        <HStack justify="space-between" flexWrap="wrap" gap={2}>
          <HStack spacing={2}>
            <Text fontSize="sm" fontWeight={700}>
              Preset
            </Text>
            {activePreset?.isDefault && (
              <Badge colorScheme="blue" fontSize="2xs" rounded="md">
                Default
              </Badge>
            )}
          </HStack>
          <Text fontSize="xs" color={mutedText}>
            Shared across linked decks
          </Text>
        </HStack>

        <HStack spacing={2} align="center">
          {presetsQuery.isLoading ? (
            <HStack flex={1} spacing={2} py={1}>
              <Spinner size="xs" />
              <Text fontSize="xs" color={mutedText}>
                Loading presets...
              </Text>
            </HStack>
          ) : (
            <Select
              size="sm"
              flex={1}
              value={activePreset?.id ?? ""}
              isDisabled={isBusy || presets.length === 0}
              onChange={(e) => {
                const next = presets.find((p) => p.id === e.target.value);
                if (next) {
                  onSelectPreset(next);
                }
              }}
            >
              {presets.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.name} (Used by {preset.deckCount}{" "}
                  {preset.deckCount === 1 ? "deck" : "decks"})
                </option>
              ))}
            </Select>
          )}

          <Button
            size="sm"
            variant="outline"
            colorScheme="orange"
            onClick={handleSaveCurrentToPreset}
            isLoading={upsertMutation.isLoading && actionMode === null}
            isDisabled={isBusy || !activePreset}
          >
            Update Preset
          </Button>

          <Menu placement="bottom-end">
            <MenuButton
              as={Button}
              size="sm"
              variant="outline"
              isDisabled={isBusy}
            >
              Manage ▾
            </MenuButton>
            <MenuList fontSize="sm" zIndex={20}>
              <MenuItem onClick={() => startInlineAction("add")}>
                Add Preset
              </MenuItem>
              <MenuItem
                onClick={() => startInlineAction("clone")}
                isDisabled={!activePreset}
              >
                Clone Preset
              </MenuItem>
              <MenuItem
                onClick={() => startInlineAction("rename")}
                isDisabled={!activePreset}
              >
                Rename Preset
              </MenuItem>
              <MenuDivider />
              <MenuItem
                onClick={handleApplyToSubdecks}
                isDisabled={!activePreset || (!hasSubdecks && false)}
              >
                Save to All Subdecks
              </MenuItem>
              <MenuDivider />
              <MenuItem
                color="red.500"
                onClick={handleDelete}
                isDisabled={!canDelete}
              >
                Delete Preset
                {activePreset?.isDefault ? " (Default)" : ""}
              </MenuItem>
            </MenuList>
          </Menu>
        </HStack>

        {actionMode && (
          <HStack spacing={2} pt={1}>
            <Input
              size="sm"
              placeholder={
                actionMode === "add"
                  ? "New preset name"
                  : actionMode === "clone"
                    ? "Cloned preset name"
                    : "Rename preset"
              }
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  e.preventDefault();
                  handleConfirmInlineAction();
                } else if (e.key === "Escape") {
                  setActionMode(null);
                }
              }}
              autoFocus
            />
            <Button
              size="sm"
              colorScheme="orange"
              onClick={handleConfirmInlineAction}
              isLoading={upsertMutation.isLoading}
            >
              {actionMode === "add"
                ? "Create"
                : actionMode === "clone"
                  ? "Clone"
                  : "Rename"}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setActionMode(null);
                setNameInput("");
              }}
            >
              Cancel
            </Button>
          </HStack>
        )}
      </Stack>
    </Box>
  );
};

export default AnkiPresetSelector;
