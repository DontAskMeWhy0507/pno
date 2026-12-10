import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Accordion,
  AccordionButton,
  AccordionIcon,
  AccordionItem,
  AccordionPanel,
  Alert,
  AlertDescription,
  AlertIcon,
  Badge,
  Box,
  Button,
  Divider,
  FormControl,
  FormHelperText,
  FormLabel,
  HStack,
  Input,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  NumberDecrementStepper,
  NumberIncrementStepper,
  NumberInput,
  NumberInputField,
  NumberInputStepper,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Tab,
  TabList,
  TabPanel,
  TabPanels,
  Tabs,
  Text,
  useColorModeValue,
  useToast,
} from "@chakra-ui/react";
import {
  DEFAULT_DECK_OPTIONS,
  formatStepsString,
  parseStepsString,
  resolveDeckOptions,
  type AnkiDeckOptions,
  type AnkiLeechAction,
  type AnkiNewGatherOrder,
  type AnkiNewInsertionOrder,
  type AnkiNewSortOrder,
  type AnkiReviewMix,
  type AnkiReviewSortOrder,
} from "@pno/lib/src/anki/srs";
import { api } from "@pno/trpc";

import { AnkiFsrsOptionsSection } from "./anki-fsrs-options-section";
import {
  AnkiPresetSelector,
  type AnkiPresetItem,
} from "./anki-preset-selector";

export interface AnkiDeckOptionsModalProps {
  isOpen: boolean;
  onClose: () => void;
  studySetId: string;
  initialOptions?: Partial<AnkiDeckOptions> | null;
  initialPresetId?: string | null;
  dayKey?: string;
  newStudiedToday?: number;
  reviewsStudiedToday?: number;
  hasSubdecks?: boolean;
  onSaved?: () => void;
}

function normalizeGatherOrderForUi(
  order: AnkiNewGatherOrder,
): Exclude<AnkiNewGatherOrder, "sequential" | "random"> {
  if (order === "sequential") return "lowest_position";
  if (order === "random") return "random_cards";
  return order;
}

function getDisabledSortOrders(
  gatherOrder: AnkiNewGatherOrder,
): Set<AnkiNewSortOrder> {
  const normalized = normalizeGatherOrderForUi(gatherOrder);
  if (normalized === "random_cards") {
    return new Set<AnkiNewSortOrder>([
      "card_type_random",
      "random_note_card_type",
      "random",
    ]);
  }
  if (normalized === "random_notes" || normalized === "deck_random_notes") {
    return new Set<AnkiNewSortOrder>(["random_note_card_type"]);
  }
  return new Set<AnkiNewSortOrder>();
}

export const AnkiDeckOptionsModal: React.FC<AnkiDeckOptionsModalProps> = ({
  isOpen,
  onClose,
  studySetId,
  initialOptions,
  initialPresetId = null,
  dayKey,
  newStudiedToday = 0,
  reviewsStudiedToday = 0,
  hasSubdecks = false,
  onSaved,
}) => {
  const toast = useToast();
  const utils = api.useUtils();
  const sectionBg = useColorModeValue("gray.50", "gray.800");
  const borderColor = useColorModeValue("gray.200", "gray.700");
  const mutedText = useColorModeValue("gray.600", "gray.400");

  const resolvedInit = resolveDeckOptions(initialOptions);
  const [form, setForm] = useState<AnkiDeckOptions>(resolvedInit);
  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(
    initialPresetId,
  );
  const [selectedPresetName, setSelectedPresetName] = useState<string>("Default");
  const [learnStepsText, setLearnStepsText] = useState(() =>
    formatStepsString(resolvedInit.learningStepsMinutes),
  );
  const [relearnStepsText, setRelearnStepsText] = useState(() =>
    formatStepsString(resolvedInit.relearningStepsMinutes),
  );

  // Today-only override state
  const activeTodayOverride =
    resolvedInit.todayOverride &&
    (!dayKey || resolvedInit.todayOverride.dayKey === dayKey)
      ? resolvedInit.todayOverride
      : null;
  const [todayNewText, setTodayNewText] = useState<string>(
    activeTodayOverride?.newCardsPerDay !== undefined
      ? String(activeTodayOverride.newCardsPerDay)
      : "",
  );
  const [todayReviewText, setTodayReviewText] = useState<string>(
    activeTodayOverride?.maxReviewsPerDay !== undefined
      ? String(activeTodayOverride.maxReviewsPerDay)
      : "",
  );

  useEffect(() => {
    if (!isOpen) return;
    const next = resolveDeckOptions(initialOptions);
    setForm(next);
    setSelectedPresetId(initialPresetId);
    setLearnStepsText(formatStepsString(next.learningStepsMinutes));
    setRelearnStepsText(formatStepsString(next.relearningStepsMinutes));
    const ov =
      next.todayOverride && (!dayKey || next.todayOverride.dayKey === dayKey)
        ? next.todayOverride
        : null;
    setTodayNewText(
      ov?.newCardsPerDay !== undefined ? String(ov.newCardsPerDay) : "",
    );
    setTodayReviewText(
      ov?.maxReviewsPerDay !== undefined ? String(ov.maxReviewsPerDay) : "",
    );
  }, [isOpen, initialOptions, initialPresetId, dayKey]);

  const isFsrs = form.schedulerAlgorithm === "fsrs";

  const parsedLearnPreview = useMemo(
    () => parseStepsString(learnStepsText),
    [learnStepsText],
  );
  const parsedRelearnPreview = useMemo(
    () => parseStepsString(relearnStepsText),
    [relearnStepsText],
  );

  const hasLongLearnStep = useMemo(
    () => isFsrs && parsedLearnPreview.some((m) => m >= 1440),
    [isFsrs, parsedLearnPreview],
  );
  const hasLongRelearnStep = useMemo(
    () => isFsrs && parsedRelearnPreview.some((m) => m >= 1440),
    [isFsrs, parsedRelearnPreview],
  );

  const reviewLimitWarning =
    form.maxReviewsPerDay < Math.min(9999, form.newCardsPerDay * 10);

  const uiGatherOrder = normalizeGatherOrderForUi(form.newCardGatherOrder);
  const disabledSortOrders = useMemo(
    () => getDisabledSortOrders(form.newCardGatherOrder),
    [form.newCardGatherOrder],
  );

  const handleGatherOrderChange = (nextGather: AnkiNewGatherOrder) => {
    const nextDisabled = getDisabledSortOrders(nextGather);
    setForm((p) => ({
      ...p,
      newCardGatherOrder: nextGather,
      newCardSortOrder: nextDisabled.has(p.newCardSortOrder)
        ? "card_type"
        : p.newCardSortOrder,
    }));
  };

  const handleFsrsPatch = useCallback((patch: Partial<AnkiDeckOptions>) => {
    setForm((prev) => ({
      ...prev,
      ...patch,
    }));
  }, []);

  const handleSelectPreset = useCallback((preset: AnkiPresetItem) => {
    setSelectedPresetId(preset.id);
    setSelectedPresetName(preset.name);
    const resolved = resolveDeckOptions(preset.options);
    setForm(resolved);
    setLearnStepsText(formatStepsString(resolved.learningStepsMinutes));
    setRelearnStepsText(formatStepsString(resolved.relearningStepsMinutes));
  }, []);

  const handlePresetSaved = useCallback((preset: AnkiPresetItem) => {
    setSelectedPresetId(preset.id);
    setSelectedPresetName(preset.name);
  }, []);

  const submitInFlightRef = useRef(false);

  const updateOptionsMutation = api.anki.updateDeckOptions.useMutation({
    onSuccess: () => {
      toast({
        title: "Deck options saved",
        status: "success",
        duration: 2000,
      });
      onSaved?.();
      onClose();
      void Promise.all([
        utils.anki.getDeckTree.invalidate(undefined, { refetchType: "none" }),
        utils.anki.getReviewQueue.invalidate(
          { studySetId },
          { refetchType: "active" },
        ),
        utils.anki.getStats.invalidate(
          { studySetId },
          { refetchType: "active" },
        ),
      ]);
    },
    onError: (err) => {
      toast({
        title: "Failed to save deck options",
        description: err.message,
        status: "error",
        duration: 3000,
      });
    },
    onSettled: () => {
      submitInFlightRef.current = false;
    },
  });

  const handleSave = (applyToSubdecks = false) => {
    if (updateOptionsMutation.isLoading || submitInFlightRef.current) return;
    const parsedLearn = parseStepsString(learnStepsText);
    const parsedRelearn = parseStepsString(relearnStepsText);
    if (learnStepsText.trim() !== "" && parsedLearn.length === 0) {
      toast({
        title: "Invalid learning steps",
        description: 'Use formats like "15s 1m 10m", "1m 10m 1d", or leave blank.',
        status: "warning",
        duration: 3000,
      });
      return;
    }
    if (relearnStepsText.trim() !== "" && parsedRelearn.length === 0) {
      toast({
        title: "Invalid relearning steps",
        description: 'Use formats like "30s 10m", "10m 1d", or leave blank.',
        status: "warning",
        duration: 3000,
      });
      return;
    }

    const tNewTrim = todayNewText.trim();
    const tRevTrim = todayReviewText.trim();
    const hasTodayOverride = tNewTrim !== "" || tRevTrim !== "";
    const todayOnly = hasTodayOverride
      ? {
          ...(tNewTrim !== ""
            ? {
                newCardsPerDay: Math.max(
                  0,
                  Math.min(9999, Math.round(Number(tNewTrim) || 0)),
                ),
              }
            : {}),
          ...(tRevTrim !== ""
            ? {
                maxReviewsPerDay: Math.max(
                  0,
                  Math.min(9999, Math.round(Number(tRevTrim) || 0)),
                ),
              }
            : {}),
        }
      : null;

    const effectiveReviewSortOrder: AnkiReviewSortOrder =
      !isFsrs &&
      (form.reviewSortOrder === "retrievability_asc" ||
        form.reviewSortOrder === "retrievability_desc")
        ? "due_asc"
        : form.reviewSortOrder;

    submitInFlightRef.current = true;
    updateOptionsMutation.mutate({
      studySetId,
      timezoneOffsetMinutes: new Date().getTimezoneOffset(),
      todayOnly,
      applyToSubdecks,
      options: {
        newCardsPerDay: form.newCardsPerDay,
        maxReviewsPerDay: form.maxReviewsPerDay,
        newCardsIgnoreReviewLimit: form.newCardsIgnoreReviewLimit,
        applyAllParentLimits: form.applyAllParentLimits,
        learningStepsMinutes: parsedLearn,
        graduatingIntervalDays: form.graduatingIntervalDays,
        easyIntervalDays: form.easyIntervalDays,
        newCardGatherOrder: uiGatherOrder,
        newCardSortOrder: form.newCardSortOrder,
        newCardInsertionOrder: form.newCardInsertionOrder,
        relearningStepsMinutes: parsedRelearn,
        minimumLapseIntervalDays: form.minimumLapseIntervalDays,
        leechThreshold: form.leechThreshold,
        leechAction: form.leechAction,
        newMix: form.newMix,
        interdayLearnMix: form.interdayLearnMix,
        reviewSortOrder: effectiveReviewSortOrder,
        buryNew: form.buryNew,
        buryReviews: form.buryReviews,
        buryInterdayLearning: form.buryInterdayLearning,
        showTimer: form.showTimer,
        capAnswerTimeSecs: form.capAnswerTimeSecs,
        disableAutoplay: form.disableAutoplay,
        maxIntervalDays: form.maxIntervalDays,
        startingEaseFactor: form.startingEaseFactor,
        easyIntervalBonus: form.easyIntervalBonus,
        intervalModifier: form.intervalModifier,
        hardIntervalMultiplier: form.hardIntervalMultiplier,
        lapseNewIntervalMultiplier: form.lapseNewIntervalMultiplier,
        rolloverHour: form.rolloverHour,
        learnAheadMinutes: form.learnAheadMinutes,
        schedulerAlgorithm: form.schedulerAlgorithm,
        fsrsWeights: form.fsrsWeights,
        fsrsDesiredRetention: form.fsrsDesiredRetention,
        fsrsHistoricalRetention: form.fsrsHistoricalRetention,
        fsrsEnableShortTermWithSteps: form.fsrsEnableShortTermWithSteps,
        fsrsIgnoreRevlogsBefore: form.fsrsIgnoreRevlogsBefore,
        enableLoadBalancer: form.enableLoadBalancer,
        easyDaysPercentages: form.easyDaysPercentages,
      },
    });
  };

  const handleResetDefaults = () => {
    if (updateOptionsMutation.isLoading || submitInFlightRef.current) return;
    submitInFlightRef.current = true;
    updateOptionsMutation.mutate({
      studySetId,
      resetToDefaults: true,
      timezoneOffsetMinutes: new Date().getTimezoneOffset(),
    });
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      size={{ base: "full", md: "2xl" }}
      scrollBehavior="inside"
      motionPreset="none"
    >
      <ModalOverlay />
      <ModalContent>
        <ModalHeader>
          <HStack justify="space-between" pr={8}>
            <Text fontWeight={800}>Deck Options (Anki V3)</Text>
            <Badge
              colorScheme={isFsrs ? "purple" : "orange"}
              rounded="md"
              fontSize="xs"
            >
              {isFsrs ? "FSRS-6 Scheduler" : "SM-2 Scheduler"}
            </Badge>
          </HStack>
        </ModalHeader>
        <ModalCloseButton rounded="full" top={3.5} right={3.5} />

        <ModalBody pb={6}>
          <Stack spacing={4}>
            {/* Preset Selector Bar */}
            <AnkiPresetSelector
              studySetId={studySetId}
              selectedPresetId={selectedPresetId}
              currentOptions={{
                ...form,
                learningStepsMinutes: parsedLearnPreview,
                relearningStepsMinutes: parsedRelearnPreview,
              }}
              hasSubdecks={hasSubdecks}
              onSelectPreset={handleSelectPreset}
              onPresetSaved={handlePresetSaved}
              onAppliedToSubdecks={onSaved}
            />

            {/* Daily Limits (Preset / This Deck / Today Only) */}
            <Box
              p={4}
              rounded="xl"
              bg={sectionBg}
              borderWidth="1px"
              borderColor={borderColor}
            >
              <HStack justify="space-between" mb={2} flexWrap="wrap" gap={2}>
                <Text fontWeight={700} fontSize="md">
                  Daily Limits
                </Text>
                <Text fontSize="xs" color={mutedText}>
                  Studied today: <b>{newStudiedToday}</b> new •{" "}
                  <b>{reviewsStudiedToday}</b> review
                </Text>
              </HStack>

              <Tabs
                size="sm"
                variant="soft-rounded"
                colorScheme={isFsrs ? "purple" : "orange"}
                defaultIndex={1}
              >
                <TabList mb={3} flexWrap="wrap" gap={1}>
                  <Tab>
                    Preset
                    <Badge ml={1.5} colorScheme="gray" fontSize="2xs">
                      {selectedPresetName}
                    </Badge>
                  </Tab>
                  <Tab>This Deck</Tab>
                  <Tab>
                    Today Only
                    {(todayNewText.trim() !== "" ||
                      todayReviewText.trim() !== "") && (
                      <Badge ml={1.5} colorScheme="green" fontSize="2xs">
                        Active
                      </Badge>
                    )}
                  </Tab>
                </TabList>

                <TabPanels>
                  {/* Preset Limits */}
                  <TabPanel p={0}>
                    <Stack spacing={3}>
                      <SimpleGrid columns={{ base: 1, sm: 2 }} spacing={4}>
                        <FormControl>
                          <FormLabel fontSize="sm" fontWeight={600}>
                            New cards/day (Preset)
                          </FormLabel>
                          <NumberInput
                            min={0}
                            max={9999}
                            value={form.newCardsPerDay}
                            onChange={(_, n) =>
                              setForm((p) => ({
                                ...p,
                                newCardsPerDay: Number.isFinite(n) ? n : 0,
                              }))
                            }
                          >
                            <NumberInputField />
                            <NumberInputStepper>
                              <NumberIncrementStepper />
                              <NumberDecrementStepper />
                            </NumberInputStepper>
                          </NumberInput>
                          <FormHelperText fontSize="xs">
                            Use &ldquo;Update Preset&rdquo; above to sync across
                            linked decks.
                          </FormHelperText>
                        </FormControl>

                        <FormControl>
                          <FormLabel fontSize="sm" fontWeight={600}>
                            Maximum reviews/day (Preset)
                          </FormLabel>
                          <NumberInput
                            min={0}
                            max={9999}
                            value={form.maxReviewsPerDay}
                            onChange={(_, n) =>
                              setForm((p) => ({
                                ...p,
                                maxReviewsPerDay: Number.isFinite(n) ? n : 0,
                              }))
                            }
                          >
                            <NumberInputField />
                            <NumberInputStepper>
                              <NumberIncrementStepper />
                              <NumberDecrementStepper />
                            </NumberInputStepper>
                          </NumberInput>
                          <FormHelperText fontSize="xs">
                            Anki default: {DEFAULT_DECK_OPTIONS.maxReviewsPerDay}
                          </FormHelperText>
                        </FormControl>
                      </SimpleGrid>
                    </Stack>
                  </TabPanel>

                  {/* This Deck Limits */}
                  <TabPanel p={0}>
                    <SimpleGrid columns={{ base: 1, sm: 2 }} spacing={4}>
                      <FormControl>
                        <FormLabel fontSize="sm" fontWeight={600}>
                          New cards/day
                        </FormLabel>
                        <NumberInput
                          min={0}
                          max={9999}
                          value={form.newCardsPerDay}
                          onChange={(_, n) =>
                            setForm((p) => ({
                              ...p,
                              newCardsPerDay: Number.isFinite(n) ? n : 0,
                            }))
                          }
                        >
                          <NumberInputField />
                          <NumberInputStepper>
                            <NumberIncrementStepper />
                            <NumberDecrementStepper />
                          </NumberInputStepper>
                        </NumberInput>
                        <FormHelperText fontSize="xs">
                          Anki default: {DEFAULT_DECK_OPTIONS.newCardsPerDay}
                        </FormHelperText>
                      </FormControl>

                      <FormControl>
                        <FormLabel fontSize="sm" fontWeight={600}>
                          Maximum reviews/day
                        </FormLabel>
                        <NumberInput
                          min={0}
                          max={9999}
                          value={form.maxReviewsPerDay}
                          onChange={(_, n) =>
                            setForm((p) => ({
                              ...p,
                              maxReviewsPerDay: Number.isFinite(n) ? n : 0,
                            }))
                          }
                        >
                          <NumberInputField />
                          <NumberInputStepper>
                            <NumberIncrementStepper />
                            <NumberDecrementStepper />
                          </NumberInputStepper>
                        </NumberInput>
                        <FormHelperText fontSize="xs">
                          Anki default: {DEFAULT_DECK_OPTIONS.maxReviewsPerDay}
                        </FormHelperText>
                      </FormControl>
                    </SimpleGrid>
                  </TabPanel>

                  {/* Today Only Limits */}
                  <TabPanel p={0}>
                    <SimpleGrid columns={{ base: 1, sm: 2 }} spacing={4}>
                      <FormControl>
                        <FormLabel fontSize="sm" fontWeight={600}>
                          New cards today only
                        </FormLabel>
                        <Input
                          type="number"
                          min={0}
                          max={9999}
                          placeholder={`Default (${form.newCardsPerDay})`}
                          value={todayNewText}
                          onChange={(e) => setTodayNewText(e.target.value)}
                        />
                        <FormHelperText fontSize="xs">
                          Leave empty to use deck default; resets at{" "}
                          {form.rolloverHour}:00.
                        </FormHelperText>
                      </FormControl>

                      <FormControl>
                        <FormLabel fontSize="sm" fontWeight={600}>
                          Max reviews today only
                        </FormLabel>
                        <Input
                          type="number"
                          min={0}
                          max={9999}
                          placeholder={`Default (${form.maxReviewsPerDay})`}
                          value={todayReviewText}
                          onChange={(e) => setTodayReviewText(e.target.value)}
                        />
                        <FormHelperText fontSize="xs">
                          Overrides review limit just for today.
                        </FormHelperText>
                      </FormControl>
                    </SimpleGrid>
                  </TabPanel>
                </TabPanels>
              </Tabs>

              {reviewLimitWarning && (
                <Alert status="warning" rounded="lg" fontSize="xs" mt={3} py={2}>
                  <AlertIcon />
                  <AlertDescription>
                    Your maximum reviews/day ({form.maxReviewsPerDay}) is less
                    than 10× your new cards/day (
                    {Math.min(9999, form.newCardsPerDay * 10)}). This may cause
                    a review backlog.
                  </AlertDescription>
                </Alert>
              )}

              <Divider my={3} />

              <SimpleGrid columns={{ base: 1, sm: 2 }} spacing={3}>
                <FormControl
                  display="flex"
                  alignItems="center"
                  justifyContent="space-between"
                >
                  <FormLabel mb={0} fontSize="xs" fontWeight={600}>
                    New cards ignore review limit
                  </FormLabel>
                  <Switch
                    size="sm"
                    colorScheme={isFsrs ? "purple" : "orange"}
                    isChecked={form.newCardsIgnoreReviewLimit}
                    onChange={(e) =>
                      setForm((p) => ({
                        ...p,
                        newCardsIgnoreReviewLimit: e.target.checked,
                      }))
                    }
                  />
                </FormControl>

                <FormControl
                  display="flex"
                  alignItems="center"
                  justifyContent="space-between"
                >
                  <FormLabel mb={0} fontSize="xs" fontWeight={600}>
                    Apply all parent limits
                  </FormLabel>
                  <Switch
                    size="sm"
                    colorScheme={isFsrs ? "purple" : "orange"}
                    isChecked={form.applyAllParentLimits}
                    onChange={(e) =>
                      setForm((p) => ({
                        ...p,
                        applyAllParentLimits: e.target.checked,
                      }))
                    }
                  />
                </FormControl>
              </SimpleGrid>
            </Box>

            <Accordion allowMultiple defaultIndex={[0, 4]}>
              {/* New Cards */}
              <AccordionItem borderColor={borderColor}>
                <AccordionButton px={2}>
                  <Box flex="1" textAlign="left" fontWeight={700}>
                    New Cards
                  </Box>
                  <AccordionIcon />
                </AccordionButton>
                <AccordionPanel pb={4} px={2}>
                  <Stack spacing={3}>
                    <SimpleGrid columns={{ base: 1, sm: 2 }} spacing={4}>
                      <FormControl>
                        <FormLabel fontSize="sm">Learning steps</FormLabel>
                        <Input
                          value={learnStepsText}
                          onChange={(e) => setLearnStepsText(e.target.value)}
                          placeholder="15s 1m 10m (or blank for FSRS)"
                        />
                        <FormHelperText fontSize="xs">
                          Supports s/m/h/d (e.g. 15s 30s 1m 10m). Leave blank to
                          let FSRS schedule short-term steps.
                        </FormHelperText>
                      </FormControl>

                      <FormControl>
                        <FormLabel fontSize="sm">
                          New card insertion order
                        </FormLabel>
                        <Select
                          value={form.newCardInsertionOrder}
                          onChange={(e) =>
                            setForm((p) => ({
                              ...p,
                              newCardInsertionOrder: e.target
                                .value as AnkiNewInsertionOrder,
                            }))
                          }
                        >
                          <option value="sequential">
                            Sequential (oldest cards first)
                          </option>
                          <option value="random">Random</option>
                        </Select>
                      </FormControl>

                      {!isFsrs && (
                        <>
                          <FormControl>
                            <FormLabel fontSize="sm">
                              Graduating interval (days)
                            </FormLabel>
                            <NumberInput
                              min={1}
                              max={36500}
                              value={form.graduatingIntervalDays}
                              onChange={(_, n) =>
                                setForm((p) => ({
                                  ...p,
                                  graduatingIntervalDays: Number.isFinite(n)
                                    ? Math.max(1, n)
                                    : 1,
                                }))
                              }
                            >
                              <NumberInputField />
                              <NumberInputStepper>
                                <NumberIncrementStepper />
                                <NumberDecrementStepper />
                              </NumberInputStepper>
                            </NumberInput>
                          </FormControl>

                          <FormControl>
                            <FormLabel fontSize="sm">
                              Easy interval (days)
                            </FormLabel>
                            <NumberInput
                              min={1}
                              max={36500}
                              value={form.easyIntervalDays}
                              onChange={(_, n) =>
                                setForm((p) => ({
                                  ...p,
                                  easyIntervalDays: Number.isFinite(n)
                                    ? Math.max(1, n)
                                    : 4,
                                }))
                              }
                            >
                              <NumberInputField />
                              <NumberInputStepper>
                                <NumberIncrementStepper />
                                <NumberDecrementStepper />
                              </NumberInputStepper>
                            </NumberInput>
                          </FormControl>
                        </>
                      )}
                    </SimpleGrid>

                    {hasLongLearnStep && (
                      <Alert status="warning" rounded="lg" fontSize="xs" py={2}>
                        <AlertIcon />
                        <AlertDescription>
                          With FSRS enabled, learning steps of 1 day or longer
                          are not recommended.
                        </AlertDescription>
                      </Alert>
                    )}
                  </Stack>
                </AccordionPanel>
              </AccordionItem>

              {/* Lapses */}
              <AccordionItem borderColor={borderColor}>
                <AccordionButton px={2}>
                  <Box flex="1" textAlign="left" fontWeight={700}>
                    Lapses
                  </Box>
                  <AccordionIcon />
                </AccordionButton>
                <AccordionPanel pb={4} px={2}>
                  <Stack spacing={3}>
                    <SimpleGrid columns={{ base: 1, sm: 2 }} spacing={4}>
                      <FormControl>
                        <FormLabel fontSize="sm">Relearning steps</FormLabel>
                        <Input
                          value={relearnStepsText}
                          onChange={(e) => setRelearnStepsText(e.target.value)}
                          placeholder="10m (or blank for FSRS)"
                        />
                        <FormHelperText fontSize="xs">
                          Supports s/m/h/d (e.g. 30s 10m). Leave blank to let
                          FSRS schedule short-term steps.
                        </FormHelperText>
                      </FormControl>

                      {!isFsrs && (
                        <FormControl>
                          <FormLabel fontSize="sm">
                            Minimum interval (days)
                          </FormLabel>
                          <NumberInput
                            min={1}
                            max={36500}
                            value={form.minimumLapseIntervalDays}
                            onChange={(_, n) =>
                              setForm((p) => ({
                                ...p,
                                minimumLapseIntervalDays: Number.isFinite(n)
                                  ? Math.max(1, n)
                                  : 1,
                              }))
                            }
                          >
                            <NumberInputField />
                            <NumberInputStepper>
                              <NumberIncrementStepper />
                              <NumberDecrementStepper />
                            </NumberInputStepper>
                          </NumberInput>
                        </FormControl>
                      )}

                      <FormControl>
                        <FormLabel fontSize="sm">Leech threshold</FormLabel>
                        <NumberInput
                          min={0}
                          max={999}
                          value={form.leechThreshold}
                          onChange={(_, n) =>
                            setForm((p) => ({
                              ...p,
                              leechThreshold: Number.isFinite(n)
                                ? Math.max(0, n)
                                : 8,
                            }))
                          }
                        >
                          <NumberInputField />
                          <NumberInputStepper>
                            <NumberIncrementStepper />
                            <NumberDecrementStepper />
                          </NumberInputStepper>
                        </NumberInput>
                        <FormHelperText fontSize="xs">
                          0 disables leech detection (default: 8 lapses).
                        </FormHelperText>
                      </FormControl>

                      <FormControl>
                        <FormLabel fontSize="sm">Leech action</FormLabel>
                        <Select
                          value={form.leechAction}
                          onChange={(e) =>
                            setForm((p) => ({
                              ...p,
                              leechAction: e.target.value as AnkiLeechAction,
                            }))
                          }
                        >
                          <option value="suspend">Suspend Card</option>
                          <option value="tag_only">
                            Keep Active (Tag Only)
                          </option>
                        </Select>
                      </FormControl>
                    </SimpleGrid>

                    {hasLongRelearnStep && (
                      <Alert status="warning" rounded="lg" fontSize="xs" py={2}>
                        <AlertIcon />
                        <AlertDescription>
                          With FSRS enabled, relearning steps of 1 day or longer
                          are not recommended.
                        </AlertDescription>
                      </Alert>
                    )}
                  </Stack>
                </AccordionPanel>
              </AccordionItem>

              {/* Display Order */}
              <AccordionItem borderColor={borderColor}>
                <AccordionButton px={2}>
                  <Box flex="1" textAlign="left" fontWeight={700}>
                    Display Order
                  </Box>
                  <AccordionIcon />
                </AccordionButton>
                <AccordionPanel pb={4} px={2}>
                  <SimpleGrid columns={{ base: 1, sm: 2 }} spacing={4}>
                    <FormControl>
                      <FormLabel fontSize="sm">New card gather order</FormLabel>
                      <Select
                        value={uiGatherOrder}
                        onChange={(e) =>
                          handleGatherOrderChange(
                            e.target.value as AnkiNewGatherOrder,
                          )
                        }
                      >
                        <option value="deck">Deck</option>
                        <option value="deck_random_notes">
                          Deck, then random notes
                        </option>
                        <option value="lowest_position">
                          Ascending position
                        </option>
                        <option value="highest_position">
                          Descending position
                        </option>
                        <option value="random_notes">Random notes</option>
                        <option value="random_cards">Random cards</option>
                      </Select>
                    </FormControl>

                    <FormControl>
                      <FormLabel fontSize="sm">New card sort order</FormLabel>
                      <Select
                        value={form.newCardSortOrder}
                        onChange={(e) =>
                          setForm((p) => ({
                            ...p,
                            newCardSortOrder: e.target
                              .value as AnkiNewSortOrder,
                          }))
                        }
                      >
                        <option value="card_type">
                          Card type, then order gathered
                        </option>
                        <option value="gather">Order gathered</option>
                        <option
                          value="card_type_random"
                          disabled={disabledSortOrders.has("card_type_random")}
                        >
                          Card type, then random
                        </option>
                        <option
                          value="random_note_card_type"
                          disabled={disabledSortOrders.has(
                            "random_note_card_type",
                          )}
                        >
                          Random note, then card type
                        </option>
                        <option
                          value="random"
                          disabled={disabledSortOrders.has("random")}
                        >
                          Random
                        </option>
                      </Select>
                    </FormControl>

                    <FormControl>
                      <FormLabel fontSize="sm">New/review order</FormLabel>
                      <Select
                        value={form.newMix}
                        onChange={(e) =>
                          setForm((p) => ({
                            ...p,
                            newMix: e.target.value as AnkiReviewMix,
                          }))
                        }
                      >
                        <option value="mix">Mix with reviews</option>
                        <option value="after_reviews">
                          Show after reviews
                        </option>
                        <option value="before_reviews">
                          Show before reviews
                        </option>
                      </Select>
                    </FormControl>

                    <FormControl>
                      <FormLabel fontSize="sm">
                        Interday learning/review order
                      </FormLabel>
                      <Select
                        value={form.interdayLearnMix}
                        onChange={(e) =>
                          setForm((p) => ({
                            ...p,
                            interdayLearnMix: e.target.value as AnkiReviewMix,
                          }))
                        }
                      >
                        <option value="mix">Mix with reviews</option>
                        <option value="after_reviews">
                          Show after reviews
                        </option>
                        <option value="before_reviews">
                          Show before reviews
                        </option>
                      </Select>
                    </FormControl>

                    <FormControl>
                      <FormLabel fontSize="sm">Review sort order</FormLabel>
                      <Select
                        value={form.reviewSortOrder}
                        onChange={(e) =>
                          setForm((p) => ({
                            ...p,
                            reviewSortOrder: e.target
                              .value as AnkiReviewSortOrder,
                          }))
                        }
                      >
                        <option value="due_asc">Due date, then random</option>
                        <option value="day_then_deck">
                          Due date, then deck
                        </option>
                        <option value="deck_then_day">
                          Deck, then due date
                        </option>
                        <option value="interval_asc">
                          Ascending intervals
                        </option>
                        <option value="interval_desc">
                          Descending intervals
                        </option>
                        <option value="ease_asc">
                          {isFsrs ? "Descending difficulty" : "Ascending ease"}
                        </option>
                        <option value="ease_desc">
                          {isFsrs ? "Ascending difficulty" : "Descending ease"}
                        </option>
                        {isFsrs && (
                          <>
                            <option value="retrievability_asc">
                              Ascending retrievability
                            </option>
                            <option value="retrievability_desc">
                              Descending retrievability
                            </option>
                          </>
                        )}
                        <option value="relative_overdueness">
                          Relative overdueness
                        </option>
                        <option value="random">Random</option>
                        <option value="added">Order added</option>
                        <option value="reverse_added">
                          Reverse order added
                        </option>
                      </Select>
                    </FormControl>
                  </SimpleGrid>
                </AccordionPanel>
              </AccordionItem>

              {/* Burying */}
              <AccordionItem borderColor={borderColor}>
                <AccordionButton px={2}>
                  <Box flex="1" textAlign="left" fontWeight={700}>
                    Burying
                  </Box>
                  <AccordionIcon />
                </AccordionButton>
                <AccordionPanel pb={4} px={2}>
                  <Stack spacing={3}>
                    <FormControl
                      display="flex"
                      alignItems="center"
                      justifyContent="space-between"
                    >
                      <FormLabel mb={0} fontSize="sm">
                        Bury new siblings until the next day
                      </FormLabel>
                      <Switch
                        colorScheme={isFsrs ? "purple" : "orange"}
                        isChecked={form.buryNew}
                        onChange={(e) =>
                          setForm((p) => ({ ...p, buryNew: e.target.checked }))
                        }
                      />
                    </FormControl>

                    <FormControl
                      display="flex"
                      alignItems="center"
                      justifyContent="space-between"
                    >
                      <FormLabel mb={0} fontSize="sm">
                        Bury review siblings until the next day
                      </FormLabel>
                      <Switch
                        colorScheme={isFsrs ? "purple" : "orange"}
                        isChecked={form.buryReviews}
                        onChange={(e) =>
                          setForm((p) => ({
                            ...p,
                            buryReviews: e.target.checked,
                          }))
                        }
                      />
                    </FormControl>

                    <FormControl
                      display="flex"
                      alignItems="center"
                      justifyContent="space-between"
                    >
                      <FormLabel mb={0} fontSize="sm">
                        Bury interday learning siblings until the next day
                      </FormLabel>
                      <Switch
                        colorScheme={isFsrs ? "purple" : "orange"}
                        isChecked={form.buryInterdayLearning}
                        onChange={(e) =>
                          setForm((p) => ({
                            ...p,
                            buryInterdayLearning: e.target.checked,
                          }))
                        }
                      />
                    </FormControl>
                  </Stack>
                </AccordionPanel>
              </AccordionItem>

              {/* FSRS-6 & Load Balancer */}
              <AccordionItem borderColor={borderColor}>
                <AccordionButton px={2}>
                  <HStack flex="1" textAlign="left" spacing={2}>
                    <Text fontWeight={700}>FSRS &amp; Load Balancer</Text>
                    {isFsrs && (
                      <Badge colorScheme="purple" fontSize="2xs" rounded="md">
                        Active
                      </Badge>
                    )}
                  </HStack>
                  <AccordionIcon />
                </AccordionButton>
                <AccordionPanel pb={4} px={2}>
                  <AnkiFsrsOptionsSection
                    studySetId={studySetId}
                    options={form}
                    onChange={handleFsrsPatch}
                    onRescheduled={onSaved}
                  />
                </AccordionPanel>
              </AccordionItem>

              {/* Timer & Audio */}
              <AccordionItem borderColor={borderColor}>
                <AccordionButton px={2}>
                  <Box flex="1" textAlign="left" fontWeight={700}>
                    Timer &amp; Audio
                  </Box>
                  <AccordionIcon />
                </AccordionButton>
                <AccordionPanel pb={4} px={2}>
                  <Stack spacing={4}>
                    <SimpleGrid columns={{ base: 1, sm: 2 }} spacing={4}>
                      <FormControl
                        display="flex"
                        alignItems="center"
                        justifyContent="space-between"
                      >
                        <FormLabel mb={0} fontSize="sm">
                          Show on-screen answer timer
                        </FormLabel>
                        <Switch
                          colorScheme={isFsrs ? "purple" : "orange"}
                          isChecked={form.showTimer}
                          onChange={(e) =>
                            setForm((p) => ({
                              ...p,
                              showTimer: e.target.checked,
                            }))
                          }
                        />
                      </FormControl>

                      <FormControl
                        display="flex"
                        alignItems="center"
                        justifyContent="space-between"
                      >
                        <FormLabel mb={0} fontSize="sm">
                          Disable automatic audio play
                        </FormLabel>
                        <Switch
                          colorScheme={isFsrs ? "purple" : "orange"}
                          isChecked={form.disableAutoplay}
                          onChange={(e) =>
                            setForm((p) => ({
                              ...p,
                              disableAutoplay: e.target.checked,
                            }))
                          }
                        />
                      </FormControl>
                    </SimpleGrid>

                    <FormControl maxW="240px">
                      <FormLabel fontSize="sm">
                        Maximum answer seconds (for Stats)
                      </FormLabel>
                      <NumberInput
                        min={5}
                        max={3600}
                        value={form.capAnswerTimeSecs}
                        onChange={(_, n) =>
                          setForm((p) => ({
                            ...p,
                            capAnswerTimeSecs: Number.isFinite(n)
                              ? Math.max(5, n)
                              : 60,
                          }))
                        }
                      >
                        <NumberInputField />
                        <NumberInputStepper>
                          <NumberIncrementStepper />
                          <NumberDecrementStepper />
                        </NumberInputStepper>
                      </NumberInput>
                    </FormControl>
                  </Stack>
                </AccordionPanel>
              </AccordionItem>

              {/* Advanced */}
              <AccordionItem borderColor={borderColor}>
                <AccordionButton px={2}>
                  <Box flex="1" textAlign="left" fontWeight={700}>
                    {isFsrs
                      ? "Advanced (Max Interval & Day Cutoff)"
                      : "Advanced (SM-2 Multipliers & Day Cutoff)"}
                  </Box>
                  <AccordionIcon />
                </AccordionButton>
                <AccordionPanel pb={4} px={2}>
                  <SimpleGrid columns={{ base: 1, sm: 2 }} spacing={4}>
                    {!isFsrs && (
                      <>
                        <FormControl>
                          <FormLabel fontSize="sm">
                            Starting ease (2.5 = 250%)
                          </FormLabel>
                          <NumberInput
                            min={1.3}
                            max={5.0}
                            step={0.05}
                            precision={2}
                            value={Number(
                              (form.startingEaseFactor / 1000).toFixed(2),
                            )}
                            onChange={(_, n) =>
                              setForm((p) => ({
                                ...p,
                                startingEaseFactor: Number.isFinite(n)
                                  ? Math.round(n * 1000)
                                  : 2500,
                              }))
                            }
                          >
                            <NumberInputField />
                            <NumberInputStepper>
                              <NumberIncrementStepper />
                              <NumberDecrementStepper />
                            </NumberInputStepper>
                          </NumberInput>
                        </FormControl>

                        <FormControl>
                          <FormLabel fontSize="sm">
                            Easy bonus (default 1.30)
                          </FormLabel>
                          <NumberInput
                            min={1.0}
                            max={5.0}
                            step={0.05}
                            precision={2}
                            value={form.easyIntervalBonus}
                            onChange={(_, n) =>
                              setForm((p) => ({
                                ...p,
                                easyIntervalBonus: Number.isFinite(n) ? n : 1.3,
                              }))
                            }
                          >
                            <NumberInputField />
                            <NumberInputStepper>
                              <NumberIncrementStepper />
                              <NumberDecrementStepper />
                            </NumberInputStepper>
                          </NumberInput>
                        </FormControl>

                        <FormControl>
                          <FormLabel fontSize="sm">
                            Interval modifier (default 1.00)
                          </FormLabel>
                          <NumberInput
                            min={0.05}
                            max={10.0}
                            step={0.05}
                            precision={2}
                            value={form.intervalModifier}
                            onChange={(_, n) =>
                              setForm((p) => ({
                                ...p,
                                intervalModifier: Number.isFinite(n) ? n : 1.0,
                              }))
                            }
                          >
                            <NumberInputField />
                            <NumberInputStepper>
                              <NumberIncrementStepper />
                              <NumberDecrementStepper />
                            </NumberInputStepper>
                          </NumberInput>
                        </FormControl>

                        <FormControl>
                          <FormLabel fontSize="sm">
                            Hard interval (default 1.20)
                          </FormLabel>
                          <NumberInput
                            min={0.05}
                            max={2.5}
                            step={0.05}
                            precision={2}
                            value={form.hardIntervalMultiplier}
                            onChange={(_, n) =>
                              setForm((p) => ({
                                ...p,
                                hardIntervalMultiplier: Number.isFinite(n)
                                  ? n
                                  : 1.2,
                              }))
                            }
                          >
                            <NumberInputField />
                            <NumberInputStepper>
                              <NumberIncrementStepper />
                              <NumberDecrementStepper />
                            </NumberInputStepper>
                          </NumberInput>
                        </FormControl>

                        <FormControl>
                          <FormLabel fontSize="sm">
                            New interval on lapse (0.00 - 1.00)
                          </FormLabel>
                          <NumberInput
                            min={0}
                            max={1.0}
                            step={0.05}
                            precision={2}
                            value={form.lapseNewIntervalMultiplier}
                            onChange={(_, n) =>
                              setForm((p) => ({
                                ...p,
                                lapseNewIntervalMultiplier: Number.isFinite(n)
                                  ? n
                                  : 0,
                              }))
                            }
                          >
                            <NumberInputField />
                            <NumberInputStepper>
                              <NumberIncrementStepper />
                              <NumberDecrementStepper />
                            </NumberInputStepper>
                          </NumberInput>
                        </FormControl>
                      </>
                    )}

                    <FormControl>
                      <FormLabel fontSize="sm">
                        Maximum interval (days)
                      </FormLabel>
                      <NumberInput
                        min={1}
                        max={36500}
                        value={form.maxIntervalDays}
                        onChange={(_, n) =>
                          setForm((p) => ({
                            ...p,
                            maxIntervalDays: Number.isFinite(n)
                              ? Math.max(1, n)
                              : 36500,
                          }))
                        }
                      >
                        <NumberInputField />
                        <NumberInputStepper>
                          <NumberIncrementStepper />
                          <NumberDecrementStepper />
                        </NumberInputStepper>
                      </NumberInput>
                    </FormControl>

                    <FormControl>
                      <FormLabel fontSize="sm">
                        Next day starts at (hour)
                      </FormLabel>
                      <NumberInput
                        min={0}
                        max={23}
                        value={form.rolloverHour}
                        onChange={(_, n) =>
                          setForm((p) => ({
                            ...p,
                            rolloverHour: Number.isFinite(n) ? n : 4,
                          }))
                        }
                      >
                        <NumberInputField />
                        <NumberInputStepper>
                          <NumberIncrementStepper />
                          <NumberDecrementStepper />
                        </NumberInputStepper>
                      </NumberInput>
                    </FormControl>

                    <FormControl>
                      <FormLabel fontSize="sm">
                        Learn ahead limit (minutes)
                      </FormLabel>
                      <NumberInput
                        min={0}
                        max={180}
                        value={form.learnAheadMinutes}
                        onChange={(_, n) =>
                          setForm((p) => ({
                            ...p,
                            learnAheadMinutes: Number.isFinite(n) ? n : 20,
                          }))
                        }
                      >
                        <NumberInputField />
                        <NumberInputStepper>
                          <NumberIncrementStepper />
                          <NumberDecrementStepper />
                        </NumberInputStepper>
                      </NumberInput>
                    </FormControl>
                  </SimpleGrid>
                </AccordionPanel>
              </AccordionItem>
            </Accordion>
          </Stack>
        </ModalBody>

        <Divider />
        <ModalFooter justifyContent="space-between" flexWrap="wrap" gap={2}>
          <Button
            variant="ghost"
            colorScheme="red"
            size="sm"
            onClick={handleResetDefaults}
            isLoading={updateOptionsMutation.isLoading}
            isDisabled={updateOptionsMutation.isLoading}
          >
            Reset Defaults
          </Button>
          <HStack spacing={2} flexWrap="wrap">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            {hasSubdecks && (
              <Button
                variant="outline"
                colorScheme={isFsrs ? "purple" : "orange"}
                onClick={() => handleSave(true)}
                isLoading={updateOptionsMutation.isLoading}
                isDisabled={updateOptionsMutation.isLoading}
              >
                Save to All Subdecks
              </Button>
            )}
            <Button
              colorScheme={isFsrs ? "purple" : "orange"}
              onClick={() => handleSave(false)}
              isLoading={updateOptionsMutation.isLoading}
              isDisabled={updateOptionsMutation.isLoading}
            >
              Save Options
            </Button>
          </HStack>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
};

export default AnkiDeckOptionsModal;
