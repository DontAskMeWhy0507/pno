import React, { useEffect, useState } from "react";
import {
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
  Radio,
  RadioGroup,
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
import { parseStepsString } from "@pno/lib/src/anki/srs";
import { api } from "@pno/trpc";

export interface AnkiCustomStudyModalProps {
  isOpen: boolean;
  onClose: () => void;
  studySetId: string;
  deckTitle: string;
  fsrsEnabled?: boolean;
  currentNewLimit?: number;
  currentReviewLimit?: number;
  onCreated?: (result: {
    studySetId?: string;
    title?: string;
    cardCount?: number;
  }) => void;
}

type CustomStudyPreset =
  | "increase_new"
  | "increase_review"
  | "review_forgotten"
  | "review_ahead"
  | "preview_new"
  | "study_by_state";

type FilteredSearchOrder =
  | "oldest_reviewed"
  | "random"
  | "intervals_asc"
  | "intervals_desc"
  | "lapses_desc"
  | "added"
  | "reverse_added"
  | "due"
  | "retrievability_asc"
  | "retrievability_desc"
  | "relative_overdueness";

function quoteDeckQuery(deckTitle: string): string {
  const escaped = deckTitle.replace(/"/g, '\\"');
  return `deck:"${escaped}"`;
}

export const AnkiCustomStudyModal: React.FC<AnkiCustomStudyModalProps> = ({
  isOpen,
  onClose,
  studySetId,
  deckTitle,
  fsrsEnabled = false,
  currentNewLimit = 20,
  currentReviewLimit = 200,
  onCreated,
}) => {
  const toast = useToast();
  const utils = api.useUtils();
  const sectionBg = useColorModeValue("gray.50", "gray.800");
  const borderColor = useColorModeValue("gray.200", "gray.700");
  const mutedText = useColorModeValue("gray.600", "gray.400");

  const [tabIndex, setTabIndex] = useState(0);

  // Tab 1: Custom Study presets
  const [preset, setPreset] = useState<CustomStudyPreset>("increase_new");
  const [increaseNewBy, setIncreaseNewBy] = useState(20);
  const [increaseReviewBy, setIncreaseReviewBy] = useState(50);
  const [forgottenDays, setForgottenDays] = useState(1);
  const [aheadDays, setAheadDays] = useState(1);
  const [previewNewDays, setPreviewNewDays] = useState(1);
  const [cardStateFilter, setCardStateFilter] = useState<
    "new" | "due" | "review" | "all"
  >("due");
  const [tagFilter, setTagFilter] = useState("");
  const [stateCardLimit, setStateCardLimit] = useState(100);

  // Tab 2: Filtered Deck Builder
  const [filteredName, setFilteredName] = useState(
    () => `Filtered: ${deckTitle}`,
  );
  const [search1, setSearch1] = useState(
    () => `${quoteDeckQuery(deckTitle)} is:due`,
  );
  const [limit1, setLimit1] = useState(100);
  const [order1, setOrder1] = useState<FilteredSearchOrder>("due");

  const [enableSecondFilter, setEnableSecondFilter] = useState(false);
  const [search2, setSearch2] = useState(
    () => `${quoteDeckQuery(deckTitle)} is:new`,
  );
  const [limit2, setLimit2] = useState(20);
  const [order2, setOrder2] = useState<FilteredSearchOrder>("added");

  const [reschedule, setReschedule] = useState(true);
  const [customStepsText, setCustomStepsText] = useState("1m 10m");
  const [previewAgainSecs, setPreviewAgainSecs] = useState(60);
  const [previewHardSecs, setPreviewHardSecs] = useState(600);
  const [previewGoodSecs, setPreviewGoodSecs] = useState(0);

  useEffect(() => {
    if (!isOpen) return;
    setFilteredName(`Filtered: ${deckTitle}`);
    setSearch1(`${quoteDeckQuery(deckTitle)} is:due`);
    setSearch2(`${quoteDeckQuery(deckTitle)} is:new`);
  }, [isOpen, deckTitle]);

  const createFilteredMutation = api.anki.createFilteredDeck.useMutation({
    onSuccess: async (data) => {
      await utils.anki.getDeckTree.invalidate();
      toast({
        title: `Filtered deck "${data.title}" ready`,
        description: `${data.cardCount} ${data.cardCount === 1 ? "card" : "cards"} gathered.`,
        status: "success",
        duration: 3000,
      });
      onCreated?.({
        studySetId: data.studySetId,
        title: data.title,
        cardCount: data.cardCount,
      });
      onClose();
    },
    onError: (err) => {
      toast({
        title: "Failed to create filtered deck",
        description: err.message,
        status: "error",
        duration: 3500,
      });
    },
  });

  const updateDeckOptionsMutation = api.anki.updateDeckOptions.useMutation({
    onSuccess: async () => {
      await Promise.all([
        utils.anki.getDeckTree.invalidate(),
        utils.anki.getReviewQueue.invalidate(
          { studySetId },
          { refetchType: "active" },
        ),
      ]);
      toast({
        title: "Today's daily limit updated",
        status: "success",
        duration: 2500,
      });
      onCreated?.({ studySetId, title: deckTitle });
      onClose();
    },
    onError: (err) => {
      toast({
        title: "Failed to update today's limit",
        description: err.message,
        status: "error",
        duration: 3500,
      });
    },
  });

  const isSubmitting =
    createFilteredMutation.isLoading || updateDeckOptionsMutation.isLoading;

  const handleSubmitCustomStudy = () => {
    const tz = new Date().getTimezoneOffset();

    if (preset === "increase_new") {
      updateDeckOptionsMutation.mutate({
        studySetId,
        timezoneOffsetMinutes: tz,
        todayOnly: {
          newCardsPerDay: Math.min(9999, currentNewLimit + increaseNewBy),
        },
      });
      return;
    }

    if (preset === "increase_review") {
      updateDeckOptionsMutation.mutate({
        studySetId,
        timezoneOffsetMinutes: tz,
        todayOnly: {
          maxReviewsPerDay: Math.min(
            9999,
            currentReviewLimit + increaseReviewBy,
          ),
        },
      });
      return;
    }

    const deckExpr = quoteDeckQuery(deckTitle);

    if (preset === "review_forgotten") {
      createFilteredMutation.mutate({
        title: "Custom Study Session",
        searchQuery: `${deckExpr} rated:${forgottenDays}:1`,
        limit: 100,
        order: "random",
        reschedule: true,
        replaceExistingByTitle: true,
        timezoneOffsetMinutes: tz,
      });
      return;
    }

    if (preset === "review_ahead") {
      createFilteredMutation.mutate({
        title: "Custom Study Session",
        searchQuery: `${deckExpr} is:review prop:due<=${aheadDays}`,
        limit: 100,
        order: "due",
        reschedule: true,
        replaceExistingByTitle: true,
        timezoneOffsetMinutes: tz,
      });
      return;
    }

    if (preset === "preview_new") {
      createFilteredMutation.mutate({
        title: "Custom Study Session",
        searchQuery: `${deckExpr} is:new added:${previewNewDays}`,
        limit: 100,
        order: "added",
        reschedule: false,
        replaceExistingByTitle: true,
        timezoneOffsetMinutes: tz,
      });
      return;
    }

    // study_by_state
    const clauses: string[] = [deckExpr];
    if (cardStateFilter === "new") clauses.push("is:new");
    else if (cardStateFilter === "due") clauses.push("is:due");
    else if (cardStateFilter === "review") clauses.push("is:review");

    const trimmedTag = tagFilter.trim();
    if (trimmedTag) {
      clauses.push(`tag:${trimmedTag}`);
    }

    createFilteredMutation.mutate({
      title: "Custom Study Session",
      searchQuery: clauses.join(" "),
      limit: Math.max(1, Math.min(99999, stateCardLimit)),
      order: cardStateFilter === "new" ? "added" : "random",
      reschedule: cardStateFilter !== "new",
      replaceExistingByTitle: true,
      timezoneOffsetMinutes: tz,
    });
  };

  const handleSubmitFilteredDeck = () => {
    const title = filteredName.trim();
    if (!title) {
      toast({
        title: "Deck name is required",
        status: "warning",
        duration: 2000,
      });
      return;
    }

    const searchTerms = [
      {
        search: search1.trim(),
        limit: Math.max(1, Math.min(99999, limit1)),
        order: order1,
      },
      ...(enableSecondFilter
        ? [
            {
              search: search2.trim(),
              limit: Math.max(1, Math.min(99999, limit2)),
              order: order2,
            },
          ]
        : []),
    ];

    const parsedSteps = !reschedule
      ? parseStepsString(customStepsText)
      : undefined;

    createFilteredMutation.mutate({
      title,
      searchTerms,
      reschedule,
      ...(parsedSteps && parsedSteps.length > 0
        ? { customStepsMinutes: parsedSteps }
        : {}),
      ...(!reschedule
        ? {
            previewAgainSecs,
            previewHardSecs,
            previewGoodSecs,
          }
        : {}),
      allowEmpty: true,
      timezoneOffsetMinutes: new Date().getTimezoneOffset(),
    });
  };

  const renderOrderOptions = () => (
    <>
      <option value="due">Order due</option>
      <option value="oldest_reviewed">Oldest seen first</option>
      <option value="random">Random</option>
      <option value="intervals_asc">Increasing intervals</option>
      <option value="intervals_desc">Decreasing intervals</option>
      <option value="lapses_desc">Most lapses</option>
      <option value="added">Order added</option>
      <option value="reverse_added">Latest added first</option>
      <option value="relative_overdueness">Relative overdueness</option>
      {fsrsEnabled && (
        <>
          <option value="retrievability_asc">Ascending retrievability</option>
          <option value="retrievability_desc">Descending retrievability</option>
        </>
      )}
    </>
  );

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      size={{ base: "full", md: "xl" }}
      scrollBehavior="inside"
      motionPreset="none"
    >
      <ModalOverlay />
      <ModalContent>
        <ModalHeader>
          <Text fontWeight={800}>Custom Study &amp; Filtered Deck</Text>
          <Text fontSize="xs" fontWeight={400} color={mutedText} mt={0.5}>
            Deck: {deckTitle}
          </Text>
        </ModalHeader>
        <ModalCloseButton rounded="full" top={3.5} right={3.5} />

        <ModalBody pb={6}>
          <Tabs
            index={tabIndex}
            onChange={setTabIndex}
            variant="soft-rounded"
            colorScheme="orange"
            size="sm"
          >
            <TabList mb={4}>
              <Tab>Custom Study</Tab>
              <Tab>Filtered Deck Builder</Tab>
            </TabList>

            <TabPanels>
              {/* Tab 1: 6 Anki Custom Study Presets */}
              <TabPanel p={0}>
                <RadioGroup
                  value={preset}
                  onChange={(val) => setPreset(val as CustomStudyPreset)}
                >
                  <Stack spacing={3}>
                    {/* 1. Increase today's new card limit */}
                    <Box
                      p={3}
                      rounded="xl"
                      bg={sectionBg}
                      borderWidth="1px"
                      borderColor={
                        preset === "increase_new" ? "orange.400" : borderColor
                      }
                    >
                      <Radio value="increase_new" colorScheme="orange">
                        <Text fontSize="sm" fontWeight={600}>
                          Increase today&apos;s new card limit
                        </Text>
                      </Radio>
                      {preset === "increase_new" && (
                        <HStack mt={2.5} pl={6} spacing={3}>
                          <Text fontSize="xs" color={mutedText}>
                            Increase by
                          </Text>
                          <NumberInput
                            size="sm"
                            maxW="100px"
                            min={1}
                            max={9999}
                            value={increaseNewBy}
                            onChange={(_, n) =>
                              setIncreaseNewBy(Number.isFinite(n) ? n : 20)
                            }
                          >
                            <NumberInputField />
                            <NumberInputStepper>
                              <NumberIncrementStepper />
                              <NumberDecrementStepper />
                            </NumberInputStepper>
                          </NumberInput>
                          <Text fontSize="xs" color={mutedText}>
                            cards (new today limit:{" "}
                            {currentNewLimit + increaseNewBy})
                          </Text>
                        </HStack>
                      )}
                    </Box>

                    {/* 2. Increase today's review card limit */}
                    <Box
                      p={3}
                      rounded="xl"
                      bg={sectionBg}
                      borderWidth="1px"
                      borderColor={
                        preset === "increase_review"
                          ? "orange.400"
                          : borderColor
                      }
                    >
                      <Radio value="increase_review" colorScheme="orange">
                        <Text fontSize="sm" fontWeight={600}>
                          Increase today&apos;s review card limit
                        </Text>
                      </Radio>
                      {preset === "increase_review" && (
                        <HStack mt={2.5} pl={6} spacing={3}>
                          <Text fontSize="xs" color={mutedText}>
                            Increase by
                          </Text>
                          <NumberInput
                            size="sm"
                            maxW="100px"
                            min={1}
                            max={9999}
                            value={increaseReviewBy}
                            onChange={(_, n) =>
                              setIncreaseReviewBy(Number.isFinite(n) ? n : 50)
                            }
                          >
                            <NumberInputField />
                            <NumberInputStepper>
                              <NumberIncrementStepper />
                              <NumberDecrementStepper />
                            </NumberInputStepper>
                          </NumberInput>
                          <Text fontSize="xs" color={mutedText}>
                            cards (new today limit:{" "}
                            {currentReviewLimit + increaseReviewBy})
                          </Text>
                        </HStack>
                      )}
                    </Box>

                    {/* 3. Review forgotten cards */}
                    <Box
                      p={3}
                      rounded="xl"
                      bg={sectionBg}
                      borderWidth="1px"
                      borderColor={
                        preset === "review_forgotten"
                          ? "orange.400"
                          : borderColor
                      }
                    >
                      <Radio value="review_forgotten" colorScheme="orange">
                        <Text fontSize="sm" fontWeight={600}>
                          Review forgotten cards
                        </Text>
                      </Radio>
                      {preset === "review_forgotten" && (
                        <HStack mt={2.5} pl={6} spacing={3}>
                          <Text fontSize="xs" color={mutedText}>
                            Rated Again in the last
                          </Text>
                          <NumberInput
                            size="sm"
                            maxW="90px"
                            min={1}
                            max={30}
                            value={forgottenDays}
                            onChange={(_, n) =>
                              setForgottenDays(
                                Number.isFinite(n)
                                  ? Math.max(1, Math.min(30, n))
                                  : 1,
                              )
                            }
                          >
                            <NumberInputField />
                            <NumberInputStepper>
                              <NumberIncrementStepper />
                              <NumberDecrementStepper />
                            </NumberInputStepper>
                          </NumberInput>
                          <Text fontSize="xs" color={mutedText}>
                            days
                          </Text>
                        </HStack>
                      )}
                    </Box>

                    {/* 4. Review ahead */}
                    <Box
                      p={3}
                      rounded="xl"
                      bg={sectionBg}
                      borderWidth="1px"
                      borderColor={
                        preset === "review_ahead" ? "orange.400" : borderColor
                      }
                    >
                      <Radio value="review_ahead" colorScheme="orange">
                        <Text fontSize="sm" fontWeight={600}>
                          Review ahead
                        </Text>
                      </Radio>
                      {preset === "review_ahead" && (
                        <HStack mt={2.5} pl={6} spacing={3}>
                          <Text fontSize="xs" color={mutedText}>
                            Review ahead by
                          </Text>
                          <NumberInput
                            size="sm"
                            maxW="90px"
                            min={1}
                            max={365}
                            value={aheadDays}
                            onChange={(_, n) =>
                              setAheadDays(
                                Number.isFinite(n)
                                  ? Math.max(1, Math.min(365, n))
                                  : 1,
                              )
                            }
                          >
                            <NumberInputField />
                            <NumberInputStepper>
                              <NumberIncrementStepper />
                              <NumberDecrementStepper />
                            </NumberInputStepper>
                          </NumberInput>
                          <Text fontSize="xs" color={mutedText}>
                            days
                          </Text>
                        </HStack>
                      )}
                    </Box>

                    {/* 5. Preview new cards */}
                    <Box
                      p={3}
                      rounded="xl"
                      bg={sectionBg}
                      borderWidth="1px"
                      borderColor={
                        preset === "preview_new" ? "orange.400" : borderColor
                      }
                    >
                      <Radio value="preview_new" colorScheme="orange">
                        <Text fontSize="sm" fontWeight={600}>
                          Preview new cards
                        </Text>
                      </Radio>
                      {preset === "preview_new" && (
                        <HStack mt={2.5} pl={6} spacing={3}>
                          <Text fontSize="xs" color={mutedText}>
                            Added in the last
                          </Text>
                          <NumberInput
                            size="sm"
                            maxW="90px"
                            min={1}
                            max={365}
                            value={previewNewDays}
                            onChange={(_, n) =>
                              setPreviewNewDays(
                                Number.isFinite(n)
                                  ? Math.max(1, Math.min(365, n))
                                  : 1,
                              )
                            }
                          >
                            <NumberInputField />
                            <NumberInputStepper>
                              <NumberIncrementStepper />
                              <NumberDecrementStepper />
                            </NumberInputStepper>
                          </NumberInput>
                          <Text fontSize="xs" color={mutedText}>
                            days (does not reschedule)
                          </Text>
                        </HStack>
                      )}
                    </Box>

                    {/* 6. Study by card state or tag */}
                    <Box
                      p={3}
                      rounded="xl"
                      bg={sectionBg}
                      borderWidth="1px"
                      borderColor={
                        preset === "study_by_state" ? "orange.400" : borderColor
                      }
                    >
                      <Radio value="study_by_state" colorScheme="orange">
                        <Text fontSize="sm" fontWeight={600}>
                          Study by card state or tag
                        </Text>
                      </Radio>
                      {preset === "study_by_state" && (
                        <SimpleGrid
                          columns={{ base: 1, sm: 3 }}
                          spacing={3}
                          mt={2.5}
                          pl={6}
                        >
                          <FormControl>
                            <FormLabel fontSize="xs">State</FormLabel>
                            <Select
                              size="sm"
                              value={cardStateFilter}
                              onChange={(e) =>
                                setCardStateFilter(
                                  e.target.value as
                                    | "new"
                                    | "due"
                                    | "review"
                                    | "all",
                                )
                              }
                            >
                              <option value="due">Due cards</option>
                              <option value="new">New cards</option>
                              <option value="review">Review cards</option>
                              <option value="all">All cards</option>
                            </Select>
                          </FormControl>

                          <FormControl>
                            <FormLabel fontSize="xs">Tag (optional)</FormLabel>
                            <Input
                              size="sm"
                              placeholder="e.g. leech"
                              value={tagFilter}
                              onChange={(e) => setTagFilter(e.target.value)}
                            />
                          </FormControl>

                          <FormControl>
                            <FormLabel fontSize="xs">Card limit</FormLabel>
                            <NumberInput
                              size="sm"
                              min={1}
                              max={9999}
                              value={stateCardLimit}
                              onChange={(_, n) =>
                                setStateCardLimit(
                                  Number.isFinite(n) ? Math.max(1, n) : 100,
                                )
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
                      )}
                    </Box>
                  </Stack>
                </RadioGroup>
              </TabPanel>

              {/* Tab 2: Filtered Deck Builder */}
              <TabPanel p={0}>
                <Stack spacing={4}>
                  <FormControl>
                    <FormLabel fontSize="sm" fontWeight={600}>
                      Filtered Deck Name
                    </FormLabel>
                    <Input
                      size="sm"
                      value={filteredName}
                      onChange={(e) => setFilteredName(e.target.value)}
                      placeholder="Filtered Study Session"
                    />
                  </FormControl>

                  {/* Search 1 */}
                  <Box
                    p={3.5}
                    rounded="xl"
                    bg={sectionBg}
                    borderWidth="1px"
                    borderColor={borderColor}
                  >
                    <Text fontSize="xs" fontWeight={700} mb={2}>
                      Search Filter 1
                    </Text>
                    <Stack spacing={3}>
                      <FormControl>
                        <FormLabel fontSize="xs">Search query</FormLabel>
                        <Input
                          size="sm"
                          fontFamily="mono"
                          value={search1}
                          onChange={(e) => setSearch1(e.target.value)}
                          placeholder='deck:"My Deck" is:due'
                        />
                        <FormHelperText fontSize="xs">
                          Supports deck:, tag:, is:new, is:due, is:review,
                          rated:1:1, prop:due&lt;=3, added:7
                        </FormHelperText>
                      </FormControl>

                      <SimpleGrid columns={{ base: 1, sm: 2 }} spacing={3}>
                        <FormControl>
                          <FormLabel fontSize="xs">Limit to</FormLabel>
                          <NumberInput
                            size="sm"
                            min={1}
                            max={99999}
                            value={limit1}
                            onChange={(_, n) =>
                              setLimit1(
                                Number.isFinite(n) ? Math.max(1, n) : 100,
                              )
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
                          <FormLabel fontSize="xs">Cards selected by</FormLabel>
                          <Select
                            size="sm"
                            value={order1}
                            onChange={(e) =>
                              setOrder1(e.target.value as FilteredSearchOrder)
                            }
                          >
                            {renderOrderOptions()}
                          </Select>
                        </FormControl>
                      </SimpleGrid>
                    </Stack>
                  </Box>

                  {/* Optional Search 2 */}
                  <FormControl
                    display="flex"
                    alignItems="center"
                    justifyContent="space-between"
                  >
                    <FormLabel mb={0} fontSize="sm">
                      Enable second search filter
                    </FormLabel>
                    <Switch
                      colorScheme="orange"
                      isChecked={enableSecondFilter}
                      onChange={(e) => setEnableSecondFilter(e.target.checked)}
                    />
                  </FormControl>

                  {enableSecondFilter && (
                    <Box
                      p={3.5}
                      rounded="xl"
                      bg={sectionBg}
                      borderWidth="1px"
                      borderColor={borderColor}
                    >
                      <Text fontSize="xs" fontWeight={700} mb={2}>
                        Search Filter 2
                      </Text>
                      <Stack spacing={3}>
                        <FormControl>
                          <FormLabel fontSize="xs">Search query</FormLabel>
                          <Input
                            size="sm"
                            fontFamily="mono"
                            value={search2}
                            onChange={(e) => setSearch2(e.target.value)}
                          />
                        </FormControl>

                        <SimpleGrid columns={{ base: 1, sm: 2 }} spacing={3}>
                          <FormControl>
                            <FormLabel fontSize="xs">Limit to</FormLabel>
                            <NumberInput
                              size="sm"
                              min={1}
                              max={99999}
                              value={limit2}
                              onChange={(_, n) =>
                                setLimit2(
                                  Number.isFinite(n) ? Math.max(1, n) : 20,
                                )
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
                            <FormLabel fontSize="xs">
                              Cards selected by
                            </FormLabel>
                            <Select
                              size="sm"
                              value={order2}
                              onChange={(e) =>
                                setOrder2(e.target.value as FilteredSearchOrder)
                              }
                            >
                              {renderOrderOptions()}
                            </Select>
                          </FormControl>
                        </SimpleGrid>
                      </Stack>
                    </Box>
                  )}

                  <Divider />

                  {/* Reschedule toggle & custom steps */}
                  <FormControl
                    display="flex"
                    alignItems="center"
                    justifyContent="space-between"
                  >
                    <Box pr={3}>
                      <FormLabel mb={0} fontSize="sm" fontWeight={600}>
                        Reschedule cards based on my answers in this deck
                      </FormLabel>
                      <Text fontSize="xs" color={mutedText}>
                        Turn off to cram or preview without affecting due dates.
                      </Text>
                    </Box>
                    <Switch
                      colorScheme="orange"
                      isChecked={reschedule}
                      onChange={(e) => setReschedule(e.target.checked)}
                    />
                  </FormControl>

                  {!reschedule && (
                    <Box
                      p={3.5}
                      rounded="xl"
                      bg={sectionBg}
                      borderWidth="1px"
                      borderColor={borderColor}
                    >
                      <Stack spacing={3}>
                        <FormControl>
                          <FormLabel fontSize="xs" fontWeight={600}>
                            Custom steps (optional)
                          </FormLabel>
                          <Input
                            size="sm"
                            value={customStepsText}
                            onChange={(e) => setCustomStepsText(e.target.value)}
                            placeholder="1m 10m"
                          />
                        </FormControl>
                        <SimpleGrid columns={3} spacing={3}>
                          <FormControl>
                            <FormLabel fontSize="xs">Again delay (s)</FormLabel>
                            <NumberInput
                              size="sm"
                              min={1}
                              max={86400}
                              value={previewAgainSecs}
                              onChange={(_, n) =>
                                setPreviewAgainSecs(
                                  Number.isFinite(n) ? Math.max(1, n) : 60,
                                )
                              }
                            >
                              <NumberInputField />
                            </NumberInput>
                          </FormControl>
                          <FormControl>
                            <FormLabel fontSize="xs">Hard delay (s)</FormLabel>
                            <NumberInput
                              size="sm"
                              min={1}
                              max={86400}
                              value={previewHardSecs}
                              onChange={(_, n) =>
                                setPreviewHardSecs(
                                  Number.isFinite(n) ? Math.max(1, n) : 600,
                                )
                              }
                            >
                              <NumberInputField />
                            </NumberInput>
                          </FormControl>
                          <FormControl>
                            <FormLabel fontSize="xs">
                              Good delay (s, 0=end)
                            </FormLabel>
                            <NumberInput
                              size="sm"
                              min={0}
                              max={86400}
                              value={previewGoodSecs}
                              onChange={(_, n) =>
                                setPreviewGoodSecs(
                                  Number.isFinite(n) ? Math.max(0, n) : 0,
                                )
                              }
                            >
                              <NumberInputField />
                            </NumberInput>
                          </FormControl>
                        </SimpleGrid>
                      </Stack>
                    </Box>
                  )}
                </Stack>
              </TabPanel>
            </TabPanels>
          </Tabs>
        </ModalBody>

        <Divider />
        <ModalFooter>
          <HStack spacing={2}>
            <Button variant="ghost" onClick={onClose} isDisabled={isSubmitting}>
              Cancel
            </Button>
            <Button
              colorScheme="orange"
              onClick={
                tabIndex === 0
                  ? handleSubmitCustomStudy
                  : handleSubmitFilteredDeck
              }
              isLoading={isSubmitting}
              isDisabled={isSubmitting}
            >
              {tabIndex === 0
                ? preset === "increase_new" || preset === "increase_review"
                  ? "Update Today's Limit"
                  : "Start Custom Study"
                : "Build Filtered Deck"}
            </Button>
          </HStack>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
};

export default AnkiCustomStudyModal;
