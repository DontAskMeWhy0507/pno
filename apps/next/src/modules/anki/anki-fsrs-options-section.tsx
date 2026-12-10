import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  AlertIcon,
  Badge,
  Box,
  Button,
  Checkbox,
  Divider,
  FormControl,
  FormHelperText,
  FormLabel,
  HStack,
  Input,
  NumberDecrementStepper,
  NumberIncrementStepper,
  NumberInput,
  NumberInputField,
  NumberInputStepper,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Text,
  Textarea,
  useColorModeValue,
  useToast,
} from "@chakra-ui/react";
import { FSRS6_DEFAULT_PARAMETERS } from "@pno/lib/src/anki/fsrs";
import type { AnkiDeckOptions } from "@pno/lib/src/anki/srs";
import { api } from "@pno/trpc";

export interface AnkiFsrsOptionsSectionProps {
  studySetId: string;
  options: AnkiDeckOptions;
  onChange: (patch: Partial<AnkiDeckOptions>) => void;
  onRescheduled?: () => void;
}

const WEEKDAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

function formatWeightsText(weights: number[]): string {
  if (!weights || weights.length === 0) return "";
  return weights.map((w) => Number(w.toFixed(4)).toString()).join(", ");
}

function parseWeightsText(raw: string): {
  valid: boolean;
  weights: number[];
  error?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: true, weights: [] };
  }
  const tokens = trimmed
    .split(/[\s,]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  const nums: number[] = [];
  for (const token of tokens) {
    const n = Number(token);
    if (!Number.isFinite(n)) {
      return {
        valid: false,
        weights: [],
        error: `Invalid number "${token}" in FSRS parameters.`,
      };
    }
    nums.push(n);
  }
  if (
    nums.length !== 0 &&
    nums.length !== 17 &&
    nums.length !== 19 &&
    nums.length !== 21
  ) {
    return {
      valid: false,
      weights: [],
      error: `Expected 0, 17, 19, or 21 numbers (currently ${nums.length}).`,
    };
  }
  return { valid: true, weights: nums };
}

export const AnkiFsrsOptionsSection: React.FC<AnkiFsrsOptionsSectionProps> = ({
  studySetId,
  options,
  onChange,
  onRescheduled,
}) => {
  const toast = useToast();
  const utils = api.useUtils();
  const cardBg = useColorModeValue("white", "gray.900");
  const borderColor = useColorModeValue("gray.200", "gray.700");
  const mutedText = useColorModeValue("gray.600", "gray.400");

  const isFsrs = options.schedulerAlgorithm === "fsrs";

  const [weightsText, setWeightsText] = useState(() =>
    formatWeightsText(options.fsrsWeights),
  );
  const [weightsUnlocked, setWeightsUnlocked] = useState(false);
  const clickCountRef = useRef(0);
  const clickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [rescheduleDueDates, setRescheduleDueDates] = useState(true);
  const [evaluating, setEvaluating] = useState(false);
  const [evalResult, setEvalResult] = useState<{
    logLoss: number;
    rmseBins: number;
    reviewCount: number;
    cardCount: number;
  } | null>(null);
  const [optResult, setOptResult] = useState<{
    logLoss: number;
    rmseBins: number;
    defaultLogLoss: number;
    defaultRmseBins: number;
    reviewCount: number;
    cardCount: number;
  } | null>(null);

  // Sync textarea when weights change externally (e.g. preset switch or reset)
  const weightsKey = useMemo(
    () => formatWeightsText(options.fsrsWeights),
    [options.fsrsWeights],
  );
  useEffect(() => {
    setWeightsText(weightsKey);
  }, [weightsKey]);

  useEffect(() => {
    return () => {
      if (clickTimerRef.current) clearTimeout(clickTimerRef.current);
    };
  }, []);

  const parsedWeights = useMemo(
    () => parseWeightsText(weightsText),
    [weightsText],
  );

  const retentionSeverity: "error" | "warning" | null = useMemo(() => {
    const r = options.fsrsDesiredRetention;
    if (r < 0.7 || r > 0.97) return "error";
    if (r < 0.8 || r > 0.95) return "warning";
    return null;
  }, [options.fsrsDesiredRetention]);

  const optimizeMutation = api.anki.optimizeFsrs.useMutation({
    onSuccess: (data) => {
      onChange({ fsrsWeights: data.weights });
      setWeightsText(formatWeightsText(data.weights));
      setOptResult({
        logLoss: data.logLoss,
        rmseBins: data.rmseBins,
        defaultLogLoss: data.defaultLogLoss,
        defaultRmseBins: data.defaultRmseBins,
        reviewCount: data.reviewCount,
        cardCount: data.cardCount,
      });
      setEvalResult(null);
      toast({
        title: "FSRS-6 weights optimized",
        description: `Evaluated ${data.reviewCount} reviews across ${data.cardCount} cards. Save options to persist.`,
        status: "success",
        duration: 3500,
      });
    },
    onError: (err) => {
      toast({
        title: "Failed to optimize FSRS weights",
        description: err.message,
        status: "error",
        duration: 3500,
      });
    },
  });

  const rescheduleMutation = api.anki.rescheduleFsrs.useMutation({
    onSuccess: (data) => {
      toast({
        title: "FSRS cards updated",
        description: `Updated ${data.updatedCount}/${data.totalCards} cards (${data.rescheduledCount} rescheduled).`,
        status: "success",
        duration: 3500,
      });
      onRescheduled?.();
      void Promise.all([
        utils.anki.getReviewQueue.invalidate(
          { studySetId },
          { refetchType: "active" },
        ),
        utils.anki.getStats.invalidate(
          { studySetId },
          { refetchType: "active" },
        ),
        utils.anki.getDeckTree.invalidate(undefined, { refetchType: "none" }),
      ]);
    },
    onError: (err) => {
      toast({
        title: "Failed to reschedule cards",
        description: err.message,
        status: "error",
        duration: 3500,
      });
    },
  });

  const handleEvaluate = async () => {
    if (!parsedWeights.valid) {
      toast({
        title: "Invalid FSRS parameters",
        description: parsedWeights.error,
        status: "warning",
        duration: 3000,
      });
      return;
    }
    setEvaluating(true);
    try {
      const res = await utils.anki.evaluateFsrs.fetch({
        studySetId,
        weights: parsedWeights.weights,
        ignoreRevlogsBefore: options.fsrsIgnoreRevlogsBefore,
        timezoneOffsetMinutes: new Date().getTimezoneOffset(),
      });
      setEvalResult(res);
    } catch (err) {
      toast({
        title: "Evaluation failed",
        description: err instanceof Error ? err.message : "Unknown error",
        status: "error",
        duration: 3000,
      });
    } finally {
      setEvaluating(false);
    }
  };

  const handleOptimize = () => {
    optimizeMutation.mutate({
      studySetId,
      ignoreRevlogsBefore: options.fsrsIgnoreRevlogsBefore,
      timezoneOffsetMinutes: new Date().getTimezoneOffset(),
      enableShortTerm: options.fsrsEnableShortTermWithSteps,
    });
  };

  const handleResetWeights = () => {
    onChange({ fsrsWeights: [] });
    setWeightsText("");
    setEvalResult(null);
    setOptResult(null);
    toast({
      title: "FSRS weights reset to FSRS-6 defaults",
      status: "info",
      duration: 2000,
    });
  };

  const handleReschedule = () => {
    if (!parsedWeights.valid) {
      toast({
        title: "Invalid FSRS parameters",
        description: parsedWeights.error,
        status: "warning",
        duration: 3000,
      });
      return;
    }
    rescheduleMutation.mutate({
      studySetId,
      rescheduleCards: rescheduleDueDates,
      weights: parsedWeights.weights,
      desiredRetention: options.fsrsDesiredRetention,
      historicalRetention: options.fsrsHistoricalRetention,
      ignoreRevlogsBefore: options.fsrsIgnoreRevlogsBefore,
      timezoneOffsetMinutes: new Date().getTimezoneOffset(),
    });
  };

  const handleWeightsTextareaClick = () => {
    if (weightsUnlocked) return;
    clickCountRef.current += 1;
    if (clickTimerRef.current) clearTimeout(clickTimerRef.current);
    if (clickCountRef.current >= 3) {
      setWeightsUnlocked(true);
      clickCountRef.current = 0;
      return;
    }
    clickTimerRef.current = setTimeout(() => {
      clickCountRef.current = 0;
    }, 600);
  };

  const handleWeightsChange = (nextText: string) => {
    setWeightsText(nextText);
    const parsed = parseWeightsText(nextText);
    if (parsed.valid) {
      onChange({ fsrsWeights: parsed.weights });
    }
  };

  const easyDays =
    Array.isArray(options.easyDaysPercentages) &&
    options.easyDaysPercentages.length === 7
      ? options.easyDaysPercentages
      : [1, 1, 1, 1, 1, 1, 1];

  const handleEasyDayChange = (dayIndex: number, value: number) => {
    const next = [...easyDays];
    next[dayIndex] = value;
    onChange({ easyDaysPercentages: next });
  };

  return (
    <Stack spacing={4}>
      {/* Enable FSRS Toggle */}
      <FormControl
        display="flex"
        alignItems="center"
        justifyContent="space-between"
      >
        <Box pr={3}>
          <HStack spacing={2}>
            <FormLabel mb={0} fontSize="sm" fontWeight={700}>
              Enable FSRS
            </FormLabel>
            <Badge
              colorScheme={isFsrs ? "purple" : "gray"}
              fontSize="2xs"
              rounded="md"
            >
              FSRS-6
            </Badge>
          </HStack>
          <Text fontSize="xs" color={mutedText}>
            Free Spaced Repetition Scheduler — adapts intervals to your memory
            curve instead of fixed SM-2 multipliers.
          </Text>
        </Box>
        <Switch
          colorScheme="purple"
          isChecked={isFsrs}
          onChange={(e) => {
            const nextAlgo = e.target.checked ? "fsrs" : "sm2";
            const patch: Partial<AnkiDeckOptions> = {
              schedulerAlgorithm: nextAlgo,
            };
            if (
              nextAlgo === "sm2" &&
              (options.reviewSortOrder === "retrievability_asc" ||
                options.reviewSortOrder === "retrievability_desc")
            ) {
              patch.reviewSortOrder = "due_asc";
            }
            onChange(patch);
          }}
        />
      </FormControl>

      {isFsrs && (
        <>
          <Divider />

          {/* Desired Retention & Historical Retention */}
          <SimpleGrid columns={{ base: 1, sm: 2 }} spacing={4}>
            <FormControl>
              <FormLabel fontSize="sm" fontWeight={600}>
                Desired retention (
                {Math.round(options.fsrsDesiredRetention * 100)}%)
              </FormLabel>
              <NumberInput
                min={0.7}
                max={0.99}
                step={0.01}
                precision={2}
                value={options.fsrsDesiredRetention}
                onChange={(_, n) =>
                  onChange({
                    fsrsDesiredRetention: Number.isFinite(n)
                      ? Math.max(0.7, Math.min(0.99, n))
                      : 0.9,
                  })
                }
              >
                <NumberInputField />
                <NumberInputStepper>
                  <NumberIncrementStepper />
                  <NumberDecrementStepper />
                </NumberInputStepper>
              </NumberInput>
              <FormHelperText fontSize="xs">
                Target recall probability (0.70–0.99, default 0.90).
              </FormHelperText>
            </FormControl>

            <FormControl>
              <FormLabel fontSize="sm" fontWeight={600}>
                Historical retention (
                {Math.round(options.fsrsHistoricalRetention * 100)}%)
              </FormLabel>
              <NumberInput
                min={0.7}
                max={0.99}
                step={0.01}
                precision={2}
                value={options.fsrsHistoricalRetention}
                onChange={(_, n) =>
                  onChange({
                    fsrsHistoricalRetention: Number.isFinite(n)
                      ? Math.max(0.7, Math.min(0.99, n))
                      : 0.9,
                  })
                }
              >
                <NumberInputField />
                <NumberInputStepper>
                  <NumberIncrementStepper />
                  <NumberDecrementStepper />
                </NumberInputStepper>
              </NumberInput>
              <FormHelperText fontSize="xs">
                Estimated retention for prior SM-2 cards without revlogs.
              </FormHelperText>
            </FormControl>
          </SimpleGrid>

          {retentionSeverity && (
            <Alert
              status={retentionSeverity}
              rounded="lg"
              fontSize="xs"
              py={2}
            >
              <AlertIcon />
              <AlertDescription>
                {retentionSeverity === "error"
                  ? "Desired retention below 0.70 or above 0.97 is extreme and can cause severe workload spikes or poor retention."
                  : "Desired retention outside 0.80–0.95 is usually not recommended unless you have a specific goal."}
              </AlertDescription>
            </Alert>
          )}

          {/* FSRS-6 Parameters (Weights) */}
          <FormControl isInvalid={!parsedWeights.valid}>
            <HStack justify="space-between" mb={1}>
              <FormLabel mb={0} fontSize="sm" fontWeight={600}>
                FSRS-6 parameters (weights)
              </FormLabel>
              <Badge
                colorScheme={weightsUnlocked ? "red" : "gray"}
                fontSize="2xs"
                rounded="md"
              >
                {weightsUnlocked
                  ? "Unlocked (Manual Edit)"
                  : "Locked — Triple-click to edit"}
              </Badge>
            </HStack>
            <Textarea
              size="sm"
              rows={3}
              fontFamily="mono"
              fontSize="xs"
              isReadOnly={!weightsUnlocked}
              opacity={weightsUnlocked ? 1 : 0.85}
              cursor={weightsUnlocked ? "text" : "pointer"}
              value={weightsText}
              placeholder={`Default FSRS-6 (21 params): ${formatWeightsText([...FSRS6_DEFAULT_PARAMETERS])}`}
              onClick={handleWeightsTextareaClick}
              onChange={(e) => handleWeightsChange(e.target.value)}
            />
            {!parsedWeights.valid ? (
              <Text fontSize="xs" color="red.500" mt={1}>
                {parsedWeights.error}
              </Text>
            ) : (
              <FormHelperText fontSize="xs">
                Comma-separated floats (0 for defaults, or 17 / 19 / 21
                parameters).
              </FormHelperText>
            )}
          </FormControl>

          {weightsUnlocked && (
            <Alert status="warning" rounded="lg" fontSize="xs" py={2}>
              <AlertIcon />
              <AlertDescription>
                Manual parameter editing is for advanced users. Incorrect
                weights can degrade scheduling; prefer{" "}
                <b>Optimize Weights</b> or <b>Reset Weights</b>.
              </AlertDescription>
            </Alert>
          )}

          {/* Optimizer / Evaluate / Reset / Reschedule Actions */}
          <Stack spacing={2.5}>
            <HStack spacing={2} flexWrap="wrap">
              <Button
                size="sm"
                colorScheme="purple"
                onClick={handleOptimize}
                isLoading={optimizeMutation.isLoading}
                isDisabled={
                  optimizeMutation.isLoading ||
                  evaluating ||
                  rescheduleMutation.isLoading
                }
              >
                Optimize Weights
              </Button>
              <Button
                size="sm"
                variant="outline"
                colorScheme="purple"
                onClick={handleEvaluate}
                isLoading={evaluating}
                isDisabled={
                  evaluating ||
                  optimizeMutation.isLoading ||
                  rescheduleMutation.isLoading
                }
              >
                Evaluate
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={handleResetWeights}
                isDisabled={
                  optimizeMutation.isLoading ||
                  evaluating ||
                  rescheduleMutation.isLoading
                }
              >
                Reset Weights
              </Button>
              <Button
                size="sm"
                variant="outline"
                colorScheme="orange"
                onClick={handleReschedule}
                isLoading={rescheduleMutation.isLoading}
                isDisabled={
                  rescheduleMutation.isLoading ||
                  optimizeMutation.isLoading ||
                  evaluating
                }
              >
                Reschedule Cards
              </Button>
            </HStack>

            <Checkbox
              size="sm"
              colorScheme="purple"
              isChecked={rescheduleDueDates}
              onChange={(e) => setRescheduleDueDates(e.target.checked)}
            >
              <Text fontSize="xs" color={mutedText}>
                Reschedule review due dates when clicking Reschedule Cards
                (otherwise only recompute memory states)
              </Text>
            </Checkbox>

            {optResult && (
              <Box
                p={3}
                rounded="lg"
                bg={cardBg}
                borderWidth="1px"
                borderColor="purple.300"
                fontSize="xs"
              >
                <Text fontWeight={700} mb={1} color="purple.500">
                  Optimization Results ({optResult.reviewCount} reviews /{" "}
                  {optResult.cardCount} cards)
                </Text>
                <SimpleGrid columns={2} spacing={2}>
                  <Text>
                    LogLoss:{" "}
                    <b>{optResult.defaultLogLoss.toFixed(4)}</b> →{" "}
                    <b>{optResult.logLoss.toFixed(4)}</b>
                  </Text>
                  <Text>
                    RMSE (bins):{" "}
                    <b>{(optResult.defaultRmseBins * 100).toFixed(2)}%</b> →{" "}
                    <b>{(optResult.rmseBins * 100).toFixed(2)}%</b>
                  </Text>
                </SimpleGrid>
              </Box>
            )}

            {evalResult && (
              <Box
                p={3}
                rounded="lg"
                bg={cardBg}
                borderWidth="1px"
                borderColor={borderColor}
                fontSize="xs"
              >
                <Text fontWeight={700} mb={1}>
                  Evaluation ({evalResult.reviewCount} reviews /{" "}
                  {evalResult.cardCount} cards)
                </Text>
                <SimpleGrid columns={2} spacing={2}>
                  <Text>
                    LogLoss: <b>{evalResult.logLoss.toFixed(4)}</b>
                  </Text>
                  <Text>
                    RMSE (bins):{" "}
                    <b>{(evalResult.rmseBins * 100).toFixed(2)}%</b>
                  </Text>
                </SimpleGrid>
              </Box>
            )}
          </Stack>

          <Divider />

          {/* Ignore Reviews Before & Short-term Steps */}
          <SimpleGrid columns={{ base: 1, sm: 2 }} spacing={4}>
            <FormControl>
              <FormLabel fontSize="sm">Ignore reviews before</FormLabel>
              <Input
                type="date"
                size="sm"
                value={options.fsrsIgnoreRevlogsBefore ?? ""}
                onChange={(e) =>
                  onChange({
                    fsrsIgnoreRevlogsBefore: e.target.value.trim() || null,
                  })
                }
              />
              <FormHelperText fontSize="xs">
                Optional cutoff date for optimization and memory replay.
              </FormHelperText>
            </FormControl>

            <FormControl
              display="flex"
              alignItems="center"
              justifyContent="space-between"
            >
              <Box pr={2}>
                <FormLabel mb={0} fontSize="sm">
                  Enable short-term scheduling with steps
                </FormLabel>
                <Text fontSize="xs" color={mutedText}>
                  Update FSRS memory state on same-day learning steps.
                </Text>
              </Box>
              <Switch
                colorScheme="purple"
                isChecked={options.fsrsEnableShortTermWithSteps}
                onChange={(e) =>
                  onChange({ fsrsEnableShortTermWithSteps: e.target.checked })
                }
              />
            </FormControl>
          </SimpleGrid>
        </>
      )}

      <Divider />

      {/* Load Balancer & Easy Days */}
      <Stack spacing={3}>
        <FormControl
          display="flex"
          alignItems="center"
          justifyContent="space-between"
        >
          <Box pr={3}>
            <FormLabel mb={0} fontSize="sm" fontWeight={600}>
              Load Balancer
            </FormLabel>
            <Text fontSize="xs" color={mutedText}>
              Distributes review due dates within the fuzz range to avoid heavy
              days.
            </Text>
          </Box>
          <Switch
            colorScheme="purple"
            isChecked={options.enableLoadBalancer}
            onChange={(e) =>
              onChange({ enableLoadBalancer: e.target.checked })
            }
          />
        </FormControl>

        <Box>
          <Text fontSize="sm" fontWeight={600} mb={1}>
            Easy Days
          </Text>
          <Text fontSize="xs" color={mutedText} mb={2}>
            Reduce review load on specific days of the week.
          </Text>
          <SimpleGrid columns={{ base: 2, sm: 4, md: 7 }} spacing={2}>
            {WEEKDAY_LABELS.map((day, idx) => (
              <FormControl key={day}>
                <FormLabel fontSize="xs" mb={1} textAlign="center">
                  {day}
                </FormLabel>
                <Select
                  size="xs"
                  value={String(easyDays[idx] ?? 1)}
                  onChange={(e) =>
                    handleEasyDayChange(idx, Number(e.target.value))
                  }
                >
                  <option value="0">Minimum</option>
                  <option value="0.5">Reduced</option>
                  <option value="1">Normal</option>
                </Select>
              </FormControl>
            ))}
          </SimpleGrid>
        </Box>
      </Stack>
    </Stack>
  );
};

export default AnkiFsrsOptionsSection;
