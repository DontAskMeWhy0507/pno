import React from "react";

import { outfit } from "@pno/lib/chakra-theme";

import {
  Badge,
  Box,
  Flex,
  Grid,
  HStack,
  Icon,
  Progress,
  SimpleGrid,
  Stack,
  Text,
  VStack,
  useColorModeValue,
} from "@chakra-ui/react";

import {
  IconActivity,
  IconArrowRight,
  IconBrain,
  IconClock,
  IconDroplet,
  IconFlame,
  IconMoon,
  IconSalad,
  IconShieldCheck,
  IconSun,
} from "@tabler/icons-react";

/**
 * Top 4-card quick summary strip shown below the Hero header.
 */
export const HealthAtAGlanceStrip: React.FC = () => {
  const cardBg = useColorModeValue("white", "gray.800");
  const borderColor = useColorModeValue("gray.200", "gray.700");
  const mutedColor = useColorModeValue("gray.600", "gray.400");

  const stats = [
    {
      icon: IconMoon,
      color: "purple.500",
      bg: "purple.50",
      darkBg: "rgba(159, 122, 234, 0.14)",
      label: "Sleep Window",
      value: "10–11 PM • 7–8h",
      sub: "16–21°C dark, quiet room",
    },
    {
      icon: IconSun,
      color: "orange.500",
      bg: "orange.50",
      darkBg: "rgba(237, 137, 54, 0.14)",
      label: "Morning Sunlight",
      value: "15–30 min",
      sub: "Delay caffeine 60–120 min",
    },
    {
      icon: IconSalad,
      color: "green.500",
      bg: "green.50",
      darkBg: "rgba(72, 187, 120, 0.14)",
      label: "Eating Window",
      value: "Close by 6:00 PM",
      sub: "16:8 fast or eTRE • 1.2–1.6g/kg protein",
    },
    {
      icon: IconActivity,
      color: "red.500",
      bg: "red.50",
      darkBg: "rgba(245, 101, 101, 0.14)",
      label: "Weekly Training",
      value: "~6 hrs / week",
      sub: "3× Strength + 150m Zone 2 + HIIT",
    },
  ];

  return (
    <SimpleGrid columns={{ base: 1, sm: 2, xl: 4 }} spacing={4}>
      {stats.map((s) => (
        <Box
          key={s.label}
          bg={cardBg}
          borderWidth="1.5px"
          borderColor={borderColor}
          rounded="2xl"
          p={4}
          shadow="xs"
        >
          <HStack spacing={3} align="flex-start">
            <Flex
              w={10}
              h={10}
              rounded="xl"
              bg={s.bg}
              _dark={{ bg: s.darkBg }}
              color={s.color}
              align="center"
              justify="center"
              flexShrink={0}
            >
              <Icon as={s.icon} boxSize={5} />
            </Flex>
            <Stack spacing={0.5} minW={0}>
              <Text
                fontSize="xs"
                fontWeight={700}
                textTransform="uppercase"
                letterSpacing="wider"
                color={mutedColor}
              >
                {s.label}
              </Text>
              <Text
                fontFamily={outfit.style.fontFamily}
                fontSize="md"
                fontWeight={800}
              >
                {s.value}
              </Text>
              <Text fontSize="xs" color={mutedColor} noOfLines={2}>
                {s.sub}
              </Text>
            </Stack>
          </HStack>
        </Box>
      ))}
    </SimpleGrid>
  );
};

/**
 * Section 1: 24-Hour Biological Blueprint Visual Timeline
 */
const DailyBlueprintVisual: React.FC = () => {
  const cardBg = useColorModeValue("gray.50", "whiteAlpha.50");
  const innerBg = useColorModeValue("white", "gray.800");
  const borderColor = useColorModeValue("gray.200", "gray.700");
  const mutedColor = useColorModeValue("gray.600", "gray.400");

  const phases = [
    {
      time: "06:00 – 10:00",
      title: "Phase 1: Waking & Deep Work",
      badge: "Cortisol Peak",
      colorScheme: "orange",
      accent: "orange.400",
      steps: [
        "Outdoor light (5–30m)",
        "1L water + sea salt",
        "Delay caffeine 60–120m",
        "Hardest Deep Work (hrs 1–4)",
      ],
    },
    {
      time: "10:00 – 18:00",
      title: "Phase 2: Midday & Sunset",
      badge: "Metabolic Anchor",
      colorScheme: "teal",
      accent: "teal.400",
      steps: [
        "Low-carb lunch + 5–30m walk",
        "Cutoff caffeine by 1–2 PM",
        "NSDR / ≤20m nap (< 3 PM)",
        "Early dinner ~6 PM + sunset light",
      ],
    },
    {
      time: "18:00 – 06:00",
      title: "Phase 3: Wind-Down & Repair",
      badge: "Melatonin & N3/REM",
      colorScheme: "purple",
      accent: "purple.400",
      steps: [
        "Dim amber/red lights",
        "Warm shower 60–90m pre-bed",
        "Screens off 60m + Brain Dump",
        "Sleep 10–11 PM (16–21°C cave)",
      ],
    },
  ];

  return (
    <Box
      my={5}
      p={4}
      bg={cardBg}
      borderWidth="1px"
      borderColor={borderColor}
      rounded="2xl"
    >
      <HStack justify="space-between" mb={3} flexWrap="wrap" gap={2}>
        <HStack spacing={2}>
          <Icon as={IconClock} boxSize={4} color="orange.500" />
          <Text
            fontFamily={outfit.style.fontFamily}
            fontWeight={700}
            fontSize="sm"
          >
            24-Hour Circadian Blueprint Visual
          </Text>
        </HStack>
        <Text fontSize="xs" color={mutedColor}>
          Aligning Cortisol, Adenosine &amp; Melatonin
        </Text>
      </HStack>

      <SimpleGrid columns={{ base: 1, md: 3 }} spacing={3}>
        {phases.map((p) => (
          <Box
            key={p.title}
            p={3.5}
            rounded="xl"
            borderWidth="1px"
            borderColor={borderColor}
            borderTopWidth="3px"
            borderTopColor={p.accent}
            bg={innerBg}
          >
            <HStack justify="space-between" mb={1.5}>
              <Text fontSize="xs" fontWeight={800} color={p.accent}>
                {p.time}
              </Text>
              <Badge colorScheme={p.colorScheme} fontSize="2xs" rounded="md">
                {p.badge}
              </Badge>
            </HStack>
            <Text fontWeight={700} fontSize="sm" mb={2}>
              {p.title}
            </Text>
            <VStack align="stretch" spacing={1}>
              {p.steps.map((st) => (
                <Text key={st} fontSize="xs" color={mutedColor}>
                  • {st}
                </Text>
              ))}
            </VStack>
          </Box>
        ))}
      </SimpleGrid>
    </Box>
  );
};

/**
 * Section 2: Nightly Sleep Repair Schedule + 8.5h vs 5.5h Fat Loss Comparison
 */
const SleepArchitectureVisual: React.FC = () => {
  const cardBg = useColorModeValue("gray.50", "whiteAlpha.50");
  const innerBg = useColorModeValue("white", "gray.800");
  const borderColor = useColorModeValue("gray.200", "gray.700");
  const mutedColor = useColorModeValue("gray.600", "gray.400");

  const windows = [
    {
      time: "11:00 PM – 01:00 AM",
      stage: "Glymphatic & Liver Reset",
      desc: "CSF clears brain metabolic waste; liver resets insulin sensitivity.",
      color: "blue.400",
    },
    {
      time: "01:00 AM – 03:00 AM",
      stage: "Deep Sleep (N3) • HGH Peak",
      desc: "Pituitary releases HGH for muscle/tissue repair & immune cytokines.",
      color: "purple.400",
    },
    {
      time: "03:00 AM – 05:00 AM",
      stage: "REM • Emotional & CV Rest",
      desc: "Long-term memory filing, stress stripping, lowest HR & blood pressure.",
      color: "teal.400",
    },
  ];

  return (
    <Box
      my={5}
      p={4}
      bg={cardBg}
      borderWidth="1px"
      borderColor={borderColor}
      rounded="2xl"
    >
      <HStack spacing={2} mb={3}>
        <Icon as={IconMoon} boxSize={4} color="purple.500" />
        <Text
          fontFamily={outfit.style.fontFamily}
          fontWeight={700}
          fontSize="sm"
        >
          Nightly Repair Windows &amp; Sleep Fat-Burn Impact
        </Text>
      </HStack>

      <SimpleGrid columns={{ base: 1, md: 3 }} spacing={3} mb={4}>
        {windows.map((w) => (
          <Box
            key={w.time}
            p={3}
            rounded="xl"
            bg={innerBg}
            borderWidth="1px"
            borderColor={borderColor}
            borderLeftWidth="4px"
            borderLeftColor={w.color}
          >
            <Text fontSize="xs" fontWeight={800} color={w.color}>
              {w.time}
            </Text>
            <Text fontSize="sm" fontWeight={700} mt={0.5} mb={1}>
              {w.stage}
            </Text>
            <Text fontSize="xs" color={mutedColor} lineHeight={1.5}>
              {w.desc}
            </Text>
          </Box>
        ))}
      </SimpleGrid>

      <Box
        p={3.5}
        rounded="xl"
        bg={innerBg}
        borderWidth="1px"
        borderColor={borderColor}
      >
        <Text fontSize="xs" fontWeight={700} mb={2.5}>
          Clinical Trial (Same Calorie-Restricted Diet): 8.5h vs. 5.5h Sleep
        </Text>
        <Stack spacing={2.5}>
          <Box>
            <Flex justify="space-between" fontSize="xs" mb={1}>
              <Text fontWeight={700} color="green.500">
                8.5h Sleep Group — Weight lost primarily from pure body fat
              </Text>
              <Text fontWeight={700}>Optimal Fat Burn</Text>
            </Flex>
            <Progress value={90} colorScheme="green" size="sm" rounded="full" />
          </Box>
          <Box>
            <Flex justify="space-between" fontSize="xs" mb={1}>
              <Text fontWeight={700} color="red.500">
                5.5h Sleep Group — 55% less fat loss &amp; 60% more lean muscle
                lost
              </Text>
              <Text fontWeight={700}>-55% Fat Loss</Text>
            </Flex>
            <Progress value={40} colorScheme="red" size="sm" rounded="full" />
          </Box>
        </Stack>
      </Box>
    </Box>
  );
};

/**
 * Section 3: Longevity Food Interventions Chart + eTRE Daylight Eating Bar
 */
const NutritionLongevityVisual: React.FC = () => {
  const cardBg = useColorModeValue("gray.50", "whiteAlpha.50");
  const innerBg = useColorModeValue("white", "gray.800");
  const borderColor = useColorModeValue("gray.200", "gray.700");
  const mutedColor = useColorModeValue("gray.600", "gray.400");

  const interventions = [
    {
      label: "Chili Peppers (≥4×/wk)",
      effect: "-34% CV death / -23% all-cause",
      pct: 85,
      color: "red",
    },
    {
      label: "Daily Nuts (28 g/day)",
      effect: "-20% mortality (119k NEJM cohort)",
      pct: 68,
      color: "orange",
    },
    {
      label: "Black Coffee (3–4 cups/day)",
      effect: "-17% mortality (stop before 1–2 PM)",
      pct: 58,
      color: "yellow",
    },
    {
      label: "Milk / Yogurt (1–2/day)",
      effect: "-17% mortality risk (unsweetened)",
      pct: 58,
      color: "blue",
    },
    {
      label: "EVOO / Veg Oil vs. Lard/Butter",
      effect: "-17% cardiovascular events",
      pct: 58,
      color: "green",
    },
    {
      label: "Tea (>3×/week)",
      effect: "-15% mortality (+1.26 yrs at age 50)",
      pct: 50,
      color: "teal",
    },
  ];

  return (
    <Box
      my={5}
      p={4}
      bg={cardBg}
      borderWidth="1px"
      borderColor={borderColor}
      rounded="2xl"
    >
      <HStack justify="space-between" mb={3} flexWrap="wrap" gap={2}>
        <HStack spacing={2}>
          <Icon as={IconSalad} boxSize={4} color="green.500" />
          <Text
            fontFamily={outfit.style.fontFamily}
            fontWeight={700}
            fontSize="sm"
          >
            Evidence-Based Longevity Effect Sizes &amp; eTRE Window
          </Text>
        </HStack>
        <Text fontSize="xs" color={mutedColor}>
          Relative Risk Reductions
        </Text>
      </HStack>

      <SimpleGrid columns={{ base: 1, md: 2 }} spacing={3} mb={4}>
        {interventions.map((item) => (
          <Box
            key={item.label}
            p={3}
            rounded="xl"
            bg={innerBg}
            borderWidth="1px"
            borderColor={borderColor}
          >
            <Flex justify="space-between" fontSize="xs" mb={1.5} gap={2}>
              <Text fontWeight={700}>{item.label}</Text>
              <Text fontWeight={700} color={`${item.color}.500`}>
                {item.effect}
              </Text>
            </Flex>
            <Progress
              value={item.pct}
              colorScheme={item.color}
              size="xs"
              rounded="full"
            />
          </Box>
        ))}
      </SimpleGrid>

      <Box
        p={3.5}
        rounded="xl"
        bg={innerBg}
        borderWidth="1px"
        borderColor={borderColor}
      >
        <Text fontSize="xs" fontWeight={700} mb={2}>
          Early Time-Restricted Eating (eTRE) Daylight Window
        </Text>
        <Flex
          align="center"
          gap={2}
          flexWrap="wrap"
          fontSize="xs"
          fontWeight={700}
        >
          <Badge colorScheme="orange" px={2.5} py={1} rounded="lg">
            07:00 AM • Sunlight &amp; Breakfast
          </Badge>
          <Icon as={IconArrowRight} boxSize={3.5} color={mutedColor} />
          <Badge colorScheme="green" px={2.5} py={1} rounded="lg">
            01:00 PM • Standard Lunch
          </Badge>
          <Icon as={IconArrowRight} boxSize={3.5} color={mutedColor} />
          <Badge colorScheme="purple" px={2.5} py={1} rounded="lg">
            06:00 PM • Light Dinner → 12–16h Fast
          </Badge>
        </Flex>
      </Box>
    </Box>
  );
};

/**
 * Section 4: Weekly ~6-Hour Fitness Volume Breakdown
 */
const FitnessVolumeVisual: React.FC = () => {
  const cardBg = useColorModeValue("gray.50", "whiteAlpha.50");
  const innerBg = useColorModeValue("white", "gray.800");
  const borderColor = useColorModeValue("gray.200", "gray.700");
  const mutedColor = useColorModeValue("gray.600", "gray.400");

  const blocks = [
    {
      title: "3× Strength Sessions",
      badge: "Muscle & Longevity",
      color: "red",
      detail:
        "Strength: ≤5 reps heavy (3–5m rest) • Hypertrophy: 8–30 reps to failure",
    },
    {
      title: "150–200 min Zone 2",
      badge: "Mitochondria & Glucose",
      color: "blue",
      detail:
        "Conversational steady pace; stabilizes blood sugar & insulin sensitivity",
    },
    {
      title: "~75 min Vigorous / HIIT",
      badge: ">70% Max HR",
      color: "orange",
      detail: "Short intense bursts + active recovery; talking is difficult",
    },
    {
      title: "Daily NEAT & Mobility",
      badge: "Every 30m + Post-Meal",
      color: "teal",
      detail:
        "Walk 5–10m after meals, stand every 30m, dynamic warm-up & 30–90s static cool-down",
    },
  ];

  return (
    <Box
      my={5}
      p={4}
      bg={cardBg}
      borderWidth="1px"
      borderColor={borderColor}
      rounded="2xl"
    >
      <HStack spacing={2} mb={3}>
        <Icon as={IconFlame} boxSize={4} color="red.500" />
        <Text
          fontFamily={outfit.style.fontFamily}
          fontWeight={700}
          fontSize="sm"
        >
          Optimal Weekly Training Mix (~6 Hours / Week)
        </Text>
      </HStack>
      <SimpleGrid columns={{ base: 1, sm: 2 }} spacing={3}>
        {blocks.map((b) => (
          <Box
            key={b.title}
            p={3.5}
            rounded="xl"
            bg={innerBg}
            borderWidth="1px"
            borderColor={borderColor}
          >
            <HStack justify="space-between" mb={1}>
              <Text fontSize="sm" fontWeight={800}>
                {b.title}
              </Text>
              <Badge colorScheme={b.color} fontSize="2xs" rounded="md">
                {b.badge}
              </Badge>
            </HStack>
            <Text fontSize="xs" color={mutedColor} lineHeight={1.55}>
              {b.detail}
            </Text>
          </Box>
        ))}
      </SimpleGrid>
    </Box>
  );
};

/**
 * Section 5: Bryan Johnson Macro Breakdown Bar
 */
const BlueprintMacrosVisual: React.FC = () => {
  const cardBg = useColorModeValue("gray.50", "whiteAlpha.50");
  const innerBg = useColorModeValue("white", "gray.800");
  const borderColor = useColorModeValue("gray.200", "gray.700");
  const mutedColor = useColorModeValue("gray.600", "gray.400");

  return (
    <Box
      my={5}
      p={4}
      bg={cardBg}
      borderWidth="1px"
      borderColor={borderColor}
      rounded="2xl"
    >
      <HStack justify="space-between" mb={3} flexWrap="wrap" gap={2}>
        <HStack spacing={2}>
          <Icon as={IconShieldCheck} boxSize={4} color="teal.500" />
          <Text
            fontFamily={outfit.style.fontFamily}
            fontWeight={700}
            fontSize="sm"
          >
            Blueprint Daily Nutrition (~2,250 kcal • ~10% Restriction)
          </Text>
        </HStack>
        <Badge colorScheme="teal" rounded="md" fontSize="2xs">
          Every Calorie Fights For Its Life
        </Badge>
      </HStack>

      <Box
        p={3.5}
        rounded="xl"
        bg={innerBg}
        borderWidth="1px"
        borderColor={borderColor}
      >
        <Flex
          h={4}
          w="full"
          rounded="full"
          overflow="hidden"
          mb={3}
          bg={borderColor}
        >
          <Box w="23%" bg="red.400" title="Protein: 130g (~520 kcal)" />
          <Box w="37%" bg="blue.400" title="Carbs: 206g (~824 kcal)" />
          <Box w="40%" bg="orange.400" title="Fat: 101g (~909 kcal)" />
        </Flex>
        <SimpleGrid columns={{ base: 1, sm: 3 }} spacing={2}>
          <HStack spacing={2}>
            <Box w={3} h={3} rounded="full" bg="red.400" flexShrink={0} />
            <Text fontSize="xs" fontWeight={700}>
              Protein: 130 g
            </Text>
            <Text fontSize="xs" color={mutedColor}>
              (~23%)
            </Text>
          </HStack>
          <HStack spacing={2}>
            <Box w={3} h={3} rounded="full" bg="blue.400" flexShrink={0} />
            <Text fontSize="xs" fontWeight={700}>
              Carbs: 206 g
            </Text>
            <Text fontSize="xs" color={mutedColor}>
              (~37%)
            </Text>
          </HStack>
          <HStack spacing={2}>
            <Box w={3} h={3} rounded="full" bg="orange.400" flexShrink={0} />
            <Text fontSize="xs" fontWeight={700}>
              Fat: 101 g
            </Text>
            <Text fontSize="xs" color={mutedColor}>
              (~40%)
            </Text>
          </HStack>
        </SimpleGrid>
      </Box>
    </Box>
  );
};

/**
 * Section 6: Eczema 3-Step Skincare Flow
 */
const EczemaProtocolVisual: React.FC = () => {
  const cardBg = useColorModeValue("gray.50", "whiteAlpha.50");
  const innerBg = useColorModeValue("white", "gray.800");
  const borderColor = useColorModeValue("gray.200", "gray.700");
  const mutedColor = useColorModeValue("gray.600", "gray.400");

  const steps = [
    {
      num: "1",
      title: "Wet / Lukewarm Bath",
      desc: "Shower ≤10 min in lukewarm water (or moisten with warm washcloth).",
      color: "blue.400",
    },
    {
      num: "2",
      title: "Apply to Damp Skin",
      desc: "Apply emollient + ceramide cream immediately while skin is still moist.",
      color: "teal.400",
    },
    {
      num: "3",
      title: "Occlusive Topcoat",
      desc: "Seal hydration in with an ointment or Vaseline®; pinch & pat instead of scratching.",
      color: "purple.400",
    },
  ];

  return (
    <Box
      my={5}
      p={4}
      bg={cardBg}
      borderWidth="1px"
      borderColor={borderColor}
      rounded="2xl"
    >
      <HStack spacing={2} mb={3}>
        <Icon as={IconDroplet} boxSize={4} color="blue.500" />
        <Text
          fontFamily={outfit.style.fontFamily}
          fontWeight={700}
          fontSize="sm"
        >
          Eczema 3-Step Moisture Lock Flow
        </Text>
      </HStack>
      <Grid templateColumns={{ base: "1fr", md: "repeat(3, 1fr)" }} gap={3}>
        {steps.map((s) => (
          <Box
            key={s.num}
            p={3.5}
            rounded="xl"
            bg={innerBg}
            borderWidth="1px"
            borderColor={borderColor}
          >
            <HStack spacing={2} mb={1.5}>
              <Flex
                w={6}
                h={6}
                rounded="full"
                bg={s.color}
                color="white"
                fontSize="xs"
                fontWeight={800}
                align="center"
                justify="center"
              >
                {s.num}
              </Flex>
              <Text fontSize="sm" fontWeight={700}>
                {s.title}
              </Text>
            </HStack>
            <Text fontSize="xs" color={mutedColor} lineHeight={1.55}>
              {s.desc}
            </Text>
          </Box>
        ))}
      </Grid>
    </Box>
  );
};

/**
 * Section 7: Behavioral Psychology Quantitative Highlights
 */
const BehavioralPsychVisual: React.FC = () => {
  const cardBg = useColorModeValue("gray.50", "whiteAlpha.50");
  const innerBg = useColorModeValue("white", "gray.800");
  const borderColor = useColorModeValue("gray.200", "gray.700");
  const mutedColor = useColorModeValue("gray.600", "gray.400");

  return (
    <Box
      my={5}
      p={4}
      bg={cardBg}
      borderWidth="1px"
      borderColor={borderColor}
      rounded="2xl"
    >
      <HStack spacing={2} mb={3}>
        <Icon as={IconBrain} boxSize={4} color="purple.500" />
        <Text
          fontFamily={outfit.style.fontFamily}
          fontWeight={700}
          fontSize="sm"
        >
          Key Behavioral Evidence Metrics
        </Text>
      </HStack>
      <SimpleGrid columns={{ base: 1, md: 2 }} spacing={3}>
        <Box
          p={3.5}
          rounded="xl"
          bg={innerBg}
          borderWidth="1px"
          borderColor={borderColor}
        >
          <HStack justify="space-between" mb={1}>
            <Text fontSize="sm" fontWeight={800} color="green.500">
              Implementation Intentions (&ldquo;If… then…&rdquo;)
            </Text>
            <Badge colorScheme="green" fontSize="2xs">
              Grade A • d = 0.65
            </Badge>
          </HStack>
          <Text fontSize="xs" color={mutedColor} lineHeight={1.55}>
            Across <strong>94 studies</strong>, 1–2 min &ldquo;If [cue], then
            [action]&rdquo; plans reliably improve starting action, resisting
            distractions, and disengaging from impossible tasks.
          </Text>
        </Box>
        <Box
          p={3.5}
          rounded="xl"
          bg={innerBg}
          borderWidth="1px"
          borderColor={borderColor}
        >
          <HStack justify="space-between" mb={1}>
            <Text fontSize="sm" fontWeight={800} color="red.500">
              Pessimism &amp; Mortality Risk
            </Text>
            <Badge colorScheme="red" fontSize="2xs">
              Grade B • 20-Yr Twin Study
            </Badge>
          </HStack>
          <Text fontSize="xs" color={mutedColor} lineHeight={1.55}>
            Each 1-SD increase in pessimism raised all-cause mortality{" "}
            <strong>+13%</strong> and cardiovascular mortality{" "}
            <strong>+20%</strong> (2,978 twins). Treat catastrophic thoughts as
            mental fatigue symptoms.
          </Text>
        </Box>
      </SimpleGrid>
    </Box>
  );
};

export const SectionVisualBanner: React.FC<{ sectionId: string }> = ({
  sectionId,
}) => {
  if (sectionId.startsWith("1-")) return <DailyBlueprintVisual />;
  if (sectionId.startsWith("2-")) return <SleepArchitectureVisual />;
  if (sectionId.startsWith("3-")) return <NutritionLongevityVisual />;
  if (sectionId.startsWith("4-")) return <FitnessVolumeVisual />;
  if (sectionId.startsWith("5-")) return <BlueprintMacrosVisual />;
  if (sectionId.startsWith("6-")) return <EczemaProtocolVisual />;
  if (sectionId.startsWith("7-")) return <BehavioralPsychVisual />;
  return null;
};
