import React from "react";

import { outfit } from "@pno/lib/chakra-theme";

import {
  Badge,
  Box,
  Button,
  Link as ChakraLink,
  Container,
  Flex,
  Grid,
  HStack,
  Heading,
  Icon,
  Input,
  InputGroup,
  InputLeftElement,
  Select,
  Stack,
  Text,
  VStack,
  useColorModeValue,
} from "@chakra-ui/react";

import {
  IconArrowUp,
  IconBook2,
  IconHeartbeat,
  IconListTree,
  IconSearch,
} from "@tabler/icons-react";

import {
  HealthAtAGlanceStrip,
  SectionVisualBanner,
} from "./HealthVisualizations";
import type { TocItem } from "./MarkdownGuideRenderer";
import { MarkdownGuideRenderer, extractToc } from "./MarkdownGuideRenderer";

export interface HealthGuideMetadata {
  summary: string;
  updatedAt: string;
  userFacing?: boolean;
}

export interface HealthGuideAppProps {
  markdown: string;
  metadata: HealthGuideMetadata;
}

interface SectionChunk {
  id: string;
  title: string;
  markdown: string;
}

function splitTopLevelSections(markdown: string): {
  intro: string;
  sections: SectionChunk[];
} {
  const lines = markdown.split(/\r?\n/);
  const introLines: string[] = [];
  const sections: SectionChunk[] = [];
  let current: { title: string; id: string; lines: string[] } | null = null;

  for (const line of lines) {
    const h2Match = /^##\s+(.+)$/.exec(line.trim());
    if (h2Match && h2Match[1]) {
      const title = h2Match[1].trim();
      if (title.toLowerCase() === "table of contents") {
        // Keep TOC in intro when not searching, or handle normally
        if (!current) {
          introLines.push(line);
          continue;
        }
      }
      if (current) {
        sections.push({
          id: current.id,
          title: current.title,
          markdown: current.lines.join("\n"),
        });
      }
      current = {
        title,
        id: title
          .toLowerCase()
          .replace(/[`*_~]/g, "")
          .replace(/[^\w\s-]/g, "")
          .trim()
          .replace(/\s+/g, "-"),
        lines: [line],
      };
    } else if (current) {
      current.lines.push(line);
    } else {
      introLines.push(line);
    }
  }

  if (current) {
    sections.push({
      id: current.id,
      title: current.title,
      markdown: current.lines.join("\n"),
    });
  }

  return { intro: introLines.join("\n"), sections };
}

export const HealthGuideApp: React.FC<HealthGuideAppProps> = ({
  markdown,
  metadata,
}) => {
  const [searchQuery, setSearchQuery] = React.useState("");
  const [activeId, setActiveId] = React.useState<string>("");
  const [scrollProgress, setScrollProgress] = React.useState(0);
  const toc: TocItem[] = React.useMemo(() => extractToc(markdown), [markdown]);
  const { intro, sections } = React.useMemo(
    () => splitTopLevelSections(markdown),
    [markdown],
  );

  React.useEffect(() => {
    const onScroll = () => {
      const docHeight =
        document.documentElement.scrollHeight - window.innerHeight;
      if (docHeight > 0) {
        setScrollProgress(
          Math.min(100, Math.max(0, (window.scrollY / docHeight) * 100)),
        );
      }
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  React.useEffect(() => {
    const headingElements = toc
      .map((item) => document.getElementById(item.id))
      .filter((el): el is HTMLElement => el !== null);
    if (headingElements.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.find((e) => e.isIntersecting);
        if (visible?.target.id) {
          setActiveId(visible.target.id);
        }
      },
      { rootMargin: "-96px 0px -65% 0px", threshold: 0.1 },
    );

    headingElements.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [toc, searchQuery]);

  const cardBg = useColorModeValue("white", "gray.800");
  const borderColor = useColorModeValue("gray.200", "gray.700");
  const mutedColor = useColorModeValue("gray.600", "gray.400");
  const tocHoverBg = useColorModeValue("red.50", "whiteAlpha.100");
  const tocActiveBg = useColorModeValue("red.50", "rgba(254, 178, 178, 0.14)");
  const tocActiveColor = useColorModeValue("red.600", "red.300");
  const heroBg = useColorModeValue(
    "linear(to-br, red.50, orange.50)",
    "linear(to-br, gray.800, gray.850)",
  );

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredSections = React.useMemo(() => {
    if (!normalizedQuery) return null;
    return sections.filter(
      (sec) =>
        sec.title.toLowerCase().includes(normalizedQuery) ||
        sec.markdown.toLowerCase().includes(normalizedQuery),
    );
  }, [normalizedQuery, sections]);

  const formattedDate = React.useMemo(() => {
    const parsed = new Date(metadata.updatedAt);
    if (Number.isNaN(parsed.getTime())) return metadata.updatedAt;
    return parsed.toLocaleDateString("en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  }, [metadata.updatedAt]);

  const scrollToTop = () => {
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  return (
    <>
      <Box
        position="fixed"
        top={0}
        left={0}
        h="3px"
        w={`${scrollProgress}%`}
        bgGradient="linear(to-r, red.500, orange.400)"
        zIndex={1200}
        transition="width 100ms ease-out"
        pointerEvents="none"
      />
      <Container
        maxW="full"
        py={{ base: 6, md: 10 }}
        px={{ base: 4, md: 8 }}
      >
        <VStack spacing={6} align="stretch">
          {/* Hero Header */}
          <Box
            bgGradient={heroBg}
            borderWidth="1.5px"
            borderColor={borderColor}
            rounded="2xl"
            p={{ base: 5, md: 8 }}
            shadow="sm"
          >
            <Stack spacing={4}>
              <Flex
                justify="space-between"
                align={{ base: "flex-start", sm: "center" }}
                direction={{ base: "column", sm: "row" }}
                gap={3}
              >
                <HStack spacing={2.5} flexWrap="wrap">
                  <Badge
                    colorScheme="red"
                    px={3}
                    py={1}
                    rounded="full"
                    fontSize="xs"
                    fontWeight={700}
                  >
                    <HStack spacing={1.5}>
                      <Icon as={IconHeartbeat} boxSize={3.5} />
                      <span>Health &amp; Longevity Master Guide</span>
                    </HStack>
                  </Badge>
                  <Badge
                    colorScheme="gray"
                    variant="subtle"
                    px={2.5}
                    py={1}
                    rounded="full"
                    fontSize="xs"
                  >
                    Updated {formattedDate}
                  </Badge>
                </HStack>
                <Text fontSize="xs" color={mutedColor} fontWeight={600}>
                  8 Sections • 11 Consolidated Sources
                </Text>
              </Flex>

              <Heading
                as="h1"
                fontFamily={outfit.style.fontFamily}
                fontSize={{ base: "2xl", md: "3xl" }}
                fontWeight={800}
                lineHeight={1.2}
              >
                Health, Longevity, Nutrition &amp; Behavioral Psychology
              </Heading>

              <Text fontSize={{ base: "sm", md: "md" }} color={mutedColor}>
                {metadata.summary}
              </Text>

              <Flex
                gap={3}
                direction={{ base: "column", md: "row" }}
                align={{ base: "stretch", md: "center" }}
                pt={1}
              >
                <InputGroup maxW={{ md: "420px" }} size="md">
                  <InputLeftElement pointerEvents="none" color="gray.400">
                    <IconSearch size={17} />
                  </InputLeftElement>
                  <Input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter sections (e.g. sleep, caffeine, eczema, Zone 2)..."
                    bg={cardBg}
                    rounded="xl"
                    borderWidth="1.5px"
                    borderColor={borderColor}
                  />
                </InputGroup>

                {/* Mobile Section Jump */}
                <Box display={{ base: "block", lg: "none" }}>
                  <Select
                    placeholder="Jump to section..."
                    bg={cardBg}
                    rounded="xl"
                    borderWidth="1.5px"
                    borderColor={borderColor}
                    onChange={(e) => {
                      if (!e.target.value) return;
                      const el = document.getElementById(e.target.value);
                      el?.scrollIntoView({ behavior: "smooth" });
                    }}
                  >
                    {toc
                      .filter((item) => item.level === 2)
                      .map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.title}
                        </option>
                      ))}
                  </Select>
                </Box>
              </Flex>
            </Stack>
          </Box>

          {/* At-a-Glance Visual KPI Strip */}
          <HealthAtAGlanceStrip />

          {/* Main Content + Sticky TOC */}
          <Grid
            templateColumns={{ base: "1fr", lg: "280px 1fr" }}
            gap={6}
            alignItems="start"
          >
            {/* Desktop Sticky TOC */}
            <Box
              display={{ base: "none", lg: "block" }}
              position="sticky"
              top="92px"
              maxH="calc(100dvh - 112px)"
              overflowY="auto"
              bg={cardBg}
              borderWidth="1.5px"
              borderColor={borderColor}
              rounded="2xl"
              p={4}
              shadow="sm"
            >
              <HStack
                spacing={2}
                mb={3}
                pb={2}
                borderBottomWidth="1px"
                borderColor={borderColor}
              >
                <Icon as={IconListTree} boxSize={4} color="red.500" />
                <Text
                  fontFamily={outfit.style.fontFamily}
                  fontWeight={700}
                  fontSize="sm"
                >
                  Table of Contents
                </Text>
              </HStack>
              <VStack align="stretch" spacing={0.5}>
                {toc.map((item) => {
                  const isActive = activeId === item.id;
                  return (
                    <ChakraLink
                      key={item.id}
                      href={`#${item.id}`}
                      px={2.5}
                      py={1.5}
                      pl={item.level === 3 ? 5 : 2.5}
                      rounded="lg"
                      fontSize={item.level === 2 ? "xs" : "2xs"}
                      fontWeight={isActive || item.level === 2 ? 700 : 500}
                      bg={isActive ? tocActiveBg : "transparent"}
                      color={
                        isActive
                          ? tocActiveColor
                          : item.level === 2
                            ? undefined
                            : mutedColor
                      }
                      _hover={{
                        bg: isActive ? tocActiveBg : tocHoverBg,
                        textDecoration: "none",
                      }}
                      noOfLines={2}
                    >
                      {item.title}
                    </ChakraLink>
                  );
                })}
              </VStack>
              <Button
                mt={4}
                size="xs"
                w="full"
                variant="outline"
                rounded="lg"
                leftIcon={<IconArrowUp size={14} />}
                onClick={scrollToTop}
              >
                Back to top
              </Button>
            </Box>

            {/* Guide Body */}
            <Box
              bg={cardBg}
              borderWidth="1.5px"
              borderColor={borderColor}
              rounded="2xl"
              p={{ base: 5, md: 8 }}
              shadow="sm"
              minW={0}
            >
              {filteredSections ? (
                <Stack spacing={4}>
                  <HStack justify="space-between" flexWrap="wrap" gap={2}>
                    <HStack spacing={2}>
                      <Icon as={IconBook2} boxSize={4} color="red.500" />
                      <Text fontSize="sm" fontWeight={700}>
                        Showing {filteredSections.length} matching section
                        {filteredSections.length === 1 ? "" : "s"} for &ldquo;
                        {searchQuery.trim()}&rdquo;
                      </Text>
                    </HStack>
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => setSearchQuery("")}
                    >
                      Clear filter
                    </Button>
                  </HStack>
                  {filteredSections.length === 0 ? (
                    <Text color={mutedColor} py={6} textAlign="center">
                      No sections matched &ldquo;{searchQuery.trim()}&rdquo;.
                      Try keywords like <strong>sleep</strong>,{" "}
                      <strong>caffeine</strong>, <strong>autophagy</strong>,{" "}
                      <strong>eczema</strong>, or <strong>Zone 2</strong>.
                    </Text>
                  ) : (
                    filteredSections.map((sec) => (
                      <Box key={sec.id}>
                        <SectionVisualBanner sectionId={sec.id} />
                        <MarkdownGuideRenderer markdown={sec.markdown} />
                      </Box>
                    ))
                  )}
                </Stack>
              ) : (
                <>
                  {intro ? <MarkdownGuideRenderer markdown={intro} /> : null}
                  {sections.map((sec) => (
                    <Box key={sec.id}>
                      <SectionVisualBanner sectionId={sec.id} />
                      <MarkdownGuideRenderer markdown={sec.markdown} />
                    </Box>
                  ))}
                </>
              )}
            </Box>
          </Grid>
        </VStack>
      </Container>
    </>
  );
};

export default HealthGuideApp;
