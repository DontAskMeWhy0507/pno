import React from "react";

import { Link } from "@pno/components";
import { HeadSeo } from "@pno/components/head-seo";
import { outfit } from "@pno/lib/chakra-theme";

import {
  Badge,
  Box,
  Container,
  Flex,
  Grid,
  HStack,
  Heading,
  Icon,
  LinkBox,
  LinkOverlay,
  SimpleGrid,
  Stack,
  Text,
  VStack,
  useColorModeValue,
} from "@chakra-ui/react";

import {
  IconArrowRight,
  IconArticle,
  IconBook,
  IconBrain,
  IconCalendarStats,
  IconCards,
  IconChecklist,
  IconCode,
  IconCube,
  IconDatabase,
  IconDeviceGamepad2,
  IconFlame,
  IconHeadphones,
  IconHeartbeat,
  IconListCheck,
  IconMicrophone,
  IconPencil,
  IconSchool,
  IconSparkles,
  IconTerminal2,
} from "@tabler/icons-react";

import { PageWrapper } from "../common/page-wrapper";
import { Footer } from "../components/footer";
import { getLayout } from "../layouts/main-layout";

interface WorkspaceFeature {
  icon: React.ElementType;
  label: string;
}

interface WorkspaceCardConfig {
  id: string;
  title: string;
  href: string;
  badge: string;
  colorScheme: string;
  accentColor: string;
  hoverBorderColor: string;
  icon: React.ElementType;
  iconGradient: string;
  ctaGradient: string;
  ctaHoverGradient: string;
  ctaLabel: string;
  description: React.ReactNode;
  features: WorkspaceFeature[];
}

const WORKSPACES: WorkspaceCardConfig[] = [
  {
    id: "tracker",
    title: "Tracker",
    href: "/tracker",
    badge: "Daily Focus • Training • Calendar",
    colorScheme: "green",
    accentColor: "green.400",
    hoverBorderColor: "green.400",
    icon: IconChecklist,
    iconGradient:
      "linear-gradient(to bottom right var(--in-oklab), var(--chakra-colors-green-500), var(--chakra-colors-teal-500))",
    ctaGradient:
      "linear-gradient(to right var(--in-oklab), var(--chakra-colors-green-500), var(--chakra-colors-teal-600))",
    ctaHoverGradient:
      "linear-gradient(to right var(--in-oklab), var(--chakra-colors-green-600), var(--chakra-colors-teal-700))",
    ctaLabel: "Open Tracker",
    description:
      "Minimalist Personal Tracker: pick 1–3 daily priorities, log workout sets with a built-in rest timer, track weekly habits, and review your monthly calendar.",
    features: [
      { icon: IconListCheck, label: "1–3 Daily Priorities" },
      { icon: IconFlame, label: "Set & Rest Timer" },
      { icon: IconChecklist, label: "Weekly Checklist" },
      { icon: IconCalendarStats, label: "Monthly Calendar" },
    ],
  },
  {
    id: "quiz",
    title: "Quiz",
    href: "/home",
    badge: "Flashcards • Anki • Games",
    colorScheme: "blue",
    accentColor: "blue.400",
    hoverBorderColor: "blue.400",
    icon: IconCards,
    iconGradient:
      "linear-gradient(to bottom right var(--in-oklab), var(--chakra-colors-blue-400), #4f46e5)",
    ctaGradient:
      "linear-gradient(to right var(--in-oklab), var(--chakra-colors-blue-400), #4f46e5)",
    ctaHoverGradient:
      "linear-gradient(to right var(--in-oklab), var(--chakra-colors-blue-500), #4338ca)",
    ctaLabel: "Open Quiz",
    description: (
      <>
        Create and study vocabulary sets, import directly from Quizlet &amp;
        Anki (<code>.apkg</code>), review with spaced repetition (SRS), and play
        interactive modes.
      </>
    ),
    features: [
      { icon: IconCards, label: "Flashcards & Anki SRS" },
      { icon: IconBrain, label: "Adaptive Learn & Test" },
      { icon: IconDeviceGamepad2, label: "Match Game" },
      { icon: IconCube, label: "Blocks Puzzle Game" },
    ],
  },
  {
    id: "ielts",
    title: "IELTS",
    href: "/ielts",
    badge: "4 Skills • Computer-Delivered",
    colorScheme: "purple",
    accentColor: "purple.400",
    hoverBorderColor: "purple.400",
    icon: IconSchool,
    iconGradient:
      "linear-gradient(to bottom right var(--in-oklab), var(--chakra-colors-purple-500), var(--chakra-colors-blue-600))",
    ctaGradient:
      "linear-gradient(to right var(--in-oklab), var(--chakra-colors-purple-500), var(--chakra-colors-blue-600))",
    ctaHoverGradient:
      "linear-gradient(to right var(--in-oklab), var(--chakra-colors-purple-600), var(--chakra-colors-blue-700))",
    ctaLabel: "Open IELTS",
    description:
      "Full 4-skill Computer-Delivered IELTS practice suite with countdown timers, 4-color passage highlights, Band 9.0 scoring, live Speaking recording, and cloud sync.",
    features: [
      { icon: IconBook, label: "Reading Split-Pane" },
      { icon: IconHeadphones, label: "Listening Audio" },
      { icon: IconPencil, label: "Writing Task 1 & 2" },
      { icon: IconMicrophone, label: "Speaking & Recorder" },
    ],
  },
  {
    id: "courses",
    title: "Data Courses",
    href: "/courses",
    badge: "16 Courses • Interactive",
    colorScheme: "teal",
    accentColor: "teal.400",
    hoverBorderColor: "teal.400",
    icon: IconCode,
    iconGradient:
      "linear-gradient(to bottom right var(--in-oklab), var(--chakra-colors-teal-500), var(--chakra-colors-blue-500))",
    ctaGradient:
      "linear-gradient(to right var(--in-oklab), var(--chakra-colors-teal-600), var(--chakra-colors-blue-500))",
    ctaHoverGradient:
      "linear-gradient(to right var(--in-oklab), var(--chakra-colors-teal-700), var(--chakra-colors-blue-600))",
    ctaLabel: "Open Data Courses",
    description:
      "Interactive XómData tracks covering Python, SQL, R, Git, JavaScript & Excel with live SQL/JS/Python sandboxes and instant quizzes.",
    features: [
      { icon: IconCode, label: "Python, R & JS" },
      { icon: IconDatabase, label: "Live SQL Sandbox" },
      { icon: IconTerminal2, label: "Git & Excel" },
      { icon: IconBook, label: "Interactive Quizzes" },
    ],
  },
  {
    id: "blog",
    title: "PNO Blog",
    href: "/blog",
    badge: "Health • Tech • Productivity",
    colorScheme: "orange",
    accentColor: "orange.400",
    hoverBorderColor: "orange.400",
    icon: IconArticle,
    iconGradient:
      "linear-gradient(to bottom right var(--in-oklab), var(--chakra-colors-orange-500), var(--chakra-colors-red-500))",
    ctaGradient:
      "linear-gradient(to right var(--in-oklab), var(--chakra-colors-orange-500), var(--chakra-colors-red-500))",
    ctaHoverGradient:
      "linear-gradient(to right var(--in-oklab), var(--chakra-colors-orange-600), var(--chakra-colors-red-600))",
    ctaLabel: "Open Blog",
    description:
      "Long-form articles, research notes, and evidence-based guides spanning Health & Longevity, Technology, Productivity, and Personal Systems.",
    features: [
      { icon: IconHeartbeat, label: "Health & Longevity" },
      { icon: IconTerminal2, label: "Tech & Engineering" },
      { icon: IconBrain, label: "Productivity & Focus" },
      { icon: IconBook, label: "Deep-Dive Guides" },
    ],
  },
];

const PnoPortalPage = () => {
  const cardBg = useColorModeValue("white", "gray.800");
  const cardBorder = useColorModeValue("gray.200", "gray.700");
  const subTextColor = useColorModeValue("gray.600", "gray.400");
  const pillBg = useColorModeValue("gray.100", "gray.750");

  return (
    <>
      <HeadSeo
        title="PNO — Tracker, Quiz, IELTS & Data Courses Platform"
        hideTitleSuffix
      />
      <Flex direction="column" minH="calc(100dvh - 80px)">
        <Flex
          as="main"
          pos="relative"
          zIndex={1}
          flex="1"
          direction="column"
          pt={{ base: 4, md: 8, lg: 10 }}
          pb={{ base: 8, md: 12, lg: 14 }}
        >
          <Container
            maxW={{ base: "7xl", "2xl": "86rem" }}
            px={{ base: 4, sm: 6, xl: 8 }}
          >
            <VStack spacing={{ base: 6, md: 8, xl: 10 }}>
              {/* Header */}
              <VStack
                spacing={{ base: 3, md: 4 }}
                textAlign="center"
                maxW="4xl"
              >
                <Badge
                  colorScheme="blue"
                  px={3}
                  py={1}
                  rounded="full"
                  fontSize="xs"
                  fontWeight={700}
                  letterSpacing="wider"
                  textTransform="uppercase"
                >
                  <HStack
                    spacing={1.5}
                    display="inline-flex"
                    alignItems="center"
                  >
                    <Icon as={IconSparkles} boxSize={3.5} />
                    <span>PNO Learning Ecosystem</span>
                  </HStack>
                </Badge>
                <Heading
                  as="h1"
                  fontFamily={outfit.style.fontFamily}
                  fontSize="clamp(1.75rem, 1.2rem + 1.8vw, 3rem)"
                  fontWeight={800}
                  lineHeight={1.15}
                  letterSpacing="-0.02em"
                  style={{ textWrap: "balance" }}
                >
                  Choose your study workspace on{" "}
                  <Text
                    as="span"
                    bgGradient="linear(to-r, blue.400, purple.500)"
                    bgClip="text"
                  >
                    PNO
                  </Text>
                </Heading>
                <Text
                  fontSize={{ base: "sm", md: "md", xl: "lg" }}
                  color={subTextColor}
                  fontWeight={500}
                  maxW="2xl"
                >
                  Master vocabulary with Flashcards &amp; Anki SRS, practice
                  4-skill IELTS, or learn Python, SQL, R, Git, JS &amp; Excel
                  interactively.
                </Text>
              </VStack>

              {/* 4 Choice Cards: TRACKER, QUIZ, IELTS, DATA COURSES */}
              <Grid
                templateColumns={{ base: "1fr", md: "repeat(2, 1fr)" }}
                columnGap={{ base: 5, md: 6, xl: 7 }}
                rowGap={{ base: 6, lg: 6 }}
                w="full"
              >
                {WORKSPACES.map((ws) => (
                  <LinkBox
                    key={ws.id}
                    as="article"
                    role="group"
                    className="workspace-card-subgrid"
                    bg={cardBg}
                    borderWidth="2px"
                    borderColor={cardBorder}
                    _hover={{
                      borderColor: ws.hoverBorderColor,
                      transform: "translateY(-4px)",
                      shadow: "xl",
                    }}
                    _active={{
                      transform: "translateY(-1px)",
                    }}
                    _focusWithin={{
                      borderColor: ws.hoverBorderColor,
                      shadow: "xl",
                    }}
                    transition="transform 180ms cubic-bezier(0.16, 1, 0.3, 1), box-shadow 180ms ease, border-color 180ms ease"
                    sx={{
                      "@media (prefers-reduced-motion: reduce)": {
                        transition: "border-color 150ms ease, box-shadow 150ms ease",
                        "&:hover, &:active": { transform: "none" },
                      },
                    }}
                    rounded={{ base: "2xl", sm: "3xl" }}
                    p={{ base: 5, sm: 7, xl: 8 }}
                    shadow="md"
                    display="grid"
                    gridTemplateRows="auto auto 1fr auto"
                    rowGap={5}
                  >
                    <Flex
                      justify="space-between"
                      align="center"
                      flexWrap="wrap"
                      gap={2}
                    >
                      <Flex
                        w={14}
                        h={14}
                        rounded="2xl"
                        bgImage={ws.iconGradient}
                        color="white"
                        align="center"
                        justify="center"
                        shadow="md"
                      >
                        <Icon as={ws.icon} boxSize={7} />
                      </Flex>
                      <Badge
                        colorScheme={ws.colorScheme}
                        px={3}
                        py={1}
                        rounded="lg"
                        fontSize="xs"
                        fontWeight={700}
                      >
                        {ws.badge}
                      </Badge>
                    </Flex>

                    <Stack spacing={1.5}>
                      <Heading
                        as="h2"
                        fontFamily={outfit.style.fontFamily}
                        fontSize={{ base: "2xl", sm: "3xl" }}
                        fontWeight={800}
                      >
                        <LinkOverlay as={Link} href={ws.href}>
                          {ws.title}
                        </LinkOverlay>
                      </Heading>
                      <Text
                        color={subTextColor}
                        fontSize="sm"
                        lineHeight="tall"
                      >
                        {ws.description}
                      </Text>
                    </Stack>

                    <SimpleGrid
                      columns={{ base: 1, sm: 2 }}
                      spacing={2.5}
                      alignSelf="start"
                    >
                      {ws.features.map((item) => (
                        <HStack
                          key={item.label}
                          bg={pillBg}
                          px={3}
                          py={2.5}
                          rounded="xl"
                          spacing={2}
                        >
                          <Icon
                            as={item.icon}
                            boxSize={4}
                            color={ws.accentColor}
                            flexShrink={0}
                          />
                          <Text fontSize="xs" fontWeight={600} noOfLines={1}>
                            {item.label}
                          </Text>
                        </HStack>
                      ))}
                    </SimpleGrid>

                    <Flex
                      mt={1}
                      h={12}
                      w="full"
                      alignSelf="end"
                      bgImage={ws.ctaGradient}
                      _groupHover={{
                        bgImage: ws.ctaHoverGradient,
                      }}
                      color="white"
                      rounded="2xl"
                      fontWeight={700}
                      fontSize="md"
                      align="center"
                      justify="center"
                      gap={2}
                      shadow="inset 0 1px 0 0 rgb(255 255 255/.2)"
                      transition="all 0.15s ease"
                    >
                      <span>{ws.ctaLabel}</span>
                      <IconArrowRight size={18} />
                    </Flex>
                  </LinkBox>
                ))}
              </Grid>
            </VStack>
          </Container>
        </Flex>

        <Box pos="relative" zIndex={1}>
          <Footer />
        </Box>
      </Flex>
    </>
  );
};

PnoPortalPage.getLayout = getLayout;
PnoPortalPage.PageWrapper = PageWrapper;

export default PnoPortalPage;
