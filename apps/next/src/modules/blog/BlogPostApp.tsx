import NextLink from "next/link";
import { useRouter } from "next/router";
import React from "react";

import { outfit } from "@pno/lib/chakra-theme";

import {
  AlertDialog,
  AlertDialogBody,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogOverlay,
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
  Image,
  Input,
  InputGroup,
  InputLeftElement,
  Select,
  Stack,
  Text,
  Tooltip,
  VStack,
  useColorModeValue,
  useDisclosure,
  useToast,
} from "@chakra-ui/react";

import {
  IconArrowLeft,
  IconArrowUp,
  IconBook2,
  IconCalendar,
  IconClock,
  IconEdit,
  IconExternalLink,
  IconListTree,
  IconSearch,
  IconTrash,
  IconX,
} from "@tabler/icons-react";

import {
  HealthAtAGlanceStrip,
  SectionVisualBanner,
} from "../health/HealthVisualizations";
import { MarkdownGuideRenderer } from "../health/MarkdownGuideRenderer";
import { BlogQuickEditorModal } from "./BlogQuickEditorModal";
import { PortableTextRenderer } from "./PortableTextRenderer";
import { getSanityImageUrl } from "./image";
import type { BlogPostDetail } from "./types";
import { useBlogEditorAccess } from "./useBlogEditorAccess";
import {
  HEALTH_GUIDE_SLUG,
  formatBlogDate,
  resolveCategoryColorScheme,
  sanitizeHref,
  slugifyHeading,
} from "./utils";

export interface BlogPostAppProps {
  post: BlogPostDetail;
  studioUrl?: string | null;
}

interface MarkdownSectionChunk {
  id: string;
  title: string;
  markdown: string;
}

function splitMarkdownSections(markdown: string): {
  intro: string;
  sections: MarkdownSectionChunk[];
} {
  const lines = markdown.split(/\r?\n/);
  const introLines: string[] = [];
  const sections: MarkdownSectionChunk[] = [];
  let current: { title: string; id: string; lines: string[] } | null = null;

  for (const line of lines) {
    const h2Match = /^##\s+(.+)$/.exec(line.trim());
    if (h2Match && h2Match[1]) {
      const title = h2Match[1].trim();
      if (title.toLowerCase() === "table of contents" && !current) {
        introLines.push(line);
        continue;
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
        id: slugifyHeading(title),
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

export const BlogPostApp: React.FC<BlogPostAppProps> = ({
  post,
  studioUrl,
}) => {
  const router = useRouter();
  const toast = useToast();
  const editorAccess = useBlogEditorAccess();
  const {
    isOpen: isEditOpen,
    onOpen: onEditOpen,
    onClose: onEditClose,
  } = useDisclosure();
  const {
    isOpen: isDeleteOpen,
    onOpen: onDeleteOpen,
    onClose: onDeleteClose,
  } = useDisclosure();
  const cancelDeleteRef = React.useRef<HTMLButtonElement | null>(null);
  const [isDeleting, setIsDeleting] = React.useState(false);

  const [searchQuery, setSearchQuery] = React.useState("");
  const [activeId, setActiveId] = React.useState<string>("");
  const [scrollProgress, setScrollProgress] = React.useState(0);

  const safeStudioUrl = React.useMemo(
    () => (studioUrl ? sanitizeHref(studioUrl) : null),
    [studioUrl],
  );

  const handleDeletePost = async () => {
    if (isDeleting) return;
    setIsDeleting(true);
    try {
      const res = await fetch("/api/blog/posts", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: post.id }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error || "Failed to delete post");
      }
      onDeleteClose();
      toast({
        title: "Post deleted",
        status: "success",
        duration: 2500,
      });
      await router.push("/blog");
    } catch (err) {
      toast({
        title: "Could not delete post",
        description: err instanceof Error ? err.message : undefined,
        status: "error",
        duration: 4000,
      });
    } finally {
      setIsDeleting(false);
    }
  };

  const toc = React.useMemo(() => post.toc ?? [], [post.toc]);
  const hasToc = toc.length > 0;
  const normalizedQuery = searchQuery.trim().toLowerCase();

  const markdownSplit = React.useMemo(
    () =>
      post.format === "markdown" && post.markdown
        ? splitMarkdownSections(post.markdown)
        : null,
    [post.format, post.markdown],
  );

  const filteredMarkdownSections = React.useMemo(() => {
    if (!markdownSplit || !normalizedQuery) return null;
    return markdownSplit.sections.filter(
      (sec) =>
        sec.title.toLowerCase().includes(normalizedQuery) ||
        sec.markdown.toLowerCase().includes(normalizedQuery),
    );
  }, [markdownSplit, normalizedQuery]);

  const filteredToc = React.useMemo(() => {
    if (!normalizedQuery) return toc;
    return toc.filter((item) =>
      item.title.toLowerCase().includes(normalizedQuery),
    );
  }, [toc, normalizedQuery]);

  React.useEffect(() => {
    const onScroll = () => {
      const docHeight =
        document.documentElement.scrollHeight - window.innerHeight;
      if (docHeight > 0) {
        setScrollProgress(
          Math.min(100, Math.max(0, (window.scrollY / docHeight) * 100)),
        );
      } else {
        setScrollProgress(0);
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
        const visible = entries.find((entry) => entry.isIntersecting);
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
  const tocHoverBg = useColorModeValue("blue.50", "whiteAlpha.100");
  const tocActiveBg = useColorModeValue("blue.50", "rgba(66, 153, 225, 0.16)");
  const tocActiveColor = useColorModeValue("blue.600", "blue.300");
  const heroBg = useColorModeValue(
    "linear(to-br, blue.50, teal.50)",
    "linear(to-br, gray.800, gray.900)",
  );

  const categoryColor = resolveCategoryColorScheme(post.category?.color);
  const coverUrl = getSanityImageUrl(post.coverImage, 1400);
  const publishedLabel = formatBlogDate(post.publishedAt);
  const updatedLabel = formatBlogDate(post.updatedAt);

  const scrollToHeading = (id: string) => {
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: "smooth" });
      setActiveId(id);
    }
  };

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
        bgGradient="linear(to-r, blue.500, teal.400)"
        zIndex={1200}
        transition="width 100ms ease-out"
        pointerEvents="none"
      />
      <Container maxW="full" px={{ base: 4, md: 8 }} py={{ base: 6, md: 10 }}>
        <VStack spacing={6} align="stretch">
          {/* Top Navigation Bar */}
          <HStack justify="space-between" flexWrap="wrap" gap={3}>
            <Button
              as={NextLink}
              href="/blog"
              size="sm"
              variant="outline"
              bg={cardBg}
              borderColor={borderColor}
              borderWidth="1.5px"
              rounded="xl"
              fontWeight={700}
              leftIcon={<IconArrowLeft size={16} />}
            >
              Back to Blog
            </Button>

            <HStack spacing={2} flexWrap="wrap">
              {post.tags.map((tag) => (
                <Badge
                  key={tag}
                  colorScheme="gray"
                  variant="subtle"
                  rounded="full"
                  px={2.5}
                  py={0.5}
                  fontSize="xs"
                >
                  {tag}
                </Badge>
              ))}
              {editorAccess.canEdit &&
              editorAccess.writeConfigured &&
              post.format === "markdown" &&
              post.id !== HEALTH_GUIDE_SLUG ? (
                <>
                  <Button
                    size="sm"
                    colorScheme="blue"
                    rounded="xl"
                    fontWeight={700}
                    leftIcon={<IconEdit size={15} />}
                    onClick={onEditOpen}
                  >
                    Edit
                  </Button>
                  <Button
                    size="sm"
                    colorScheme="red"
                    variant="outline"
                    bg={cardBg}
                    rounded="xl"
                    fontWeight={700}
                    leftIcon={<IconTrash size={15} />}
                    onClick={onDeleteOpen}
                  >
                    Delete
                  </Button>
                </>
              ) : editorAccess.canEdit &&
                !editorAccess.writeConfigured &&
                post.format === "markdown" &&
                post.id !== HEALTH_GUIDE_SLUG ? (
                <Tooltip label="Add SANITY_API_WRITE_TOKEN to enable inline editing">
                  <Badge
                    colorScheme="orange"
                    variant="subtle"
                    px={2.5}
                    py={1}
                    rounded="full"
                    fontSize="xs"
                  >
                    Inline write token missing
                  </Badge>
                </Tooltip>
              ) : editorAccess.canEdit &&
                post.format === "portableText" &&
                safeStudioUrl ? (
                <Button
                  as="a"
                  href={safeStudioUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  size="sm"
                  colorScheme="blue"
                  variant="outline"
                  bg={cardBg}
                  rounded="xl"
                  fontWeight={700}
                  rightIcon={<IconExternalLink size={15} />}
                >
                  Open in Studio
                </Button>
              ) : null}
            </HStack>
          </HStack>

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
                    colorScheme={categoryColor}
                    px={3}
                    py={1}
                    rounded="full"
                    fontSize="xs"
                    fontWeight={700}
                  >
                    {post.category?.title || "General"}
                  </Badge>

                  {publishedLabel ? (
                    <Badge
                      colorScheme="gray"
                      variant="subtle"
                      px={2.5}
                      py={1}
                      rounded="full"
                      fontSize="xs"
                    >
                      <HStack spacing={1.5}>
                        <Icon as={IconCalendar} boxSize={3.5} />
                        <span>{publishedLabel}</span>
                      </HStack>
                    </Badge>
                  ) : null}

                  <Badge
                    colorScheme="gray"
                    variant="subtle"
                    px={2.5}
                    py={1}
                    rounded="full"
                    fontSize="xs"
                  >
                    <HStack spacing={1.5}>
                      <Icon as={IconClock} boxSize={3.5} />
                      <span>{post.readingTimeMinutes} min read</span>
                    </HStack>
                  </Badge>
                </HStack>

                {updatedLabel && updatedLabel !== publishedLabel ? (
                  <Text fontSize="xs" color={mutedColor} fontWeight={600}>
                    Updated {updatedLabel}
                  </Text>
                ) : null}
              </Flex>

              <Heading
                as="h1"
                fontFamily={outfit.style.fontFamily}
                fontSize={{ base: "2xl", md: "3xl", lg: "4xl" }}
                fontWeight={800}
                lineHeight={1.2}
              >
                {post.title}
              </Heading>

              {post.excerpt ? (
                <Text
                  fontSize={{ base: "sm", md: "md" }}
                  color={mutedColor}
                  maxW="4xl"
                >
                  {post.excerpt}
                </Text>
              ) : null}

              {hasToc ? (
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
                      placeholder="Filter sections or headings..."
                      bg={cardBg}
                      rounded="xl"
                      borderWidth="1.5px"
                      borderColor={borderColor}
                    />
                  </InputGroup>

                  {normalizedQuery ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      alignSelf={{ base: "flex-start", md: "center" }}
                      leftIcon={<IconX size={15} />}
                      onClick={() => setSearchQuery("")}
                    >
                      Clear filter
                    </Button>
                  ) : null}

                  {/* Mobile Section Jump */}
                  <Box display={{ base: "block", lg: "none" }}>
                    <Select
                      placeholder="Jump to section..."
                      bg={cardBg}
                      rounded="xl"
                      borderWidth="1.5px"
                      borderColor={borderColor}
                      value=""
                      onChange={(e) => {
                        if (!e.target.value) return;
                        scrollToHeading(e.target.value);
                      }}
                    >
                      {filteredToc.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.level === 3 ? `  — ${item.title}` : item.title}
                        </option>
                      ))}
                    </Select>
                  </Box>
                </Flex>
              ) : null}
            </Stack>
          </Box>

          {/* Cover Image */}
          {coverUrl ? (
            <Box
              as="figure"
              bg={cardBg}
              borderWidth="1.5px"
              borderColor={borderColor}
              rounded="2xl"
              overflow="hidden"
              shadow="sm"
            >
              <Image
                src={coverUrl}
                alt={post.coverImage?.alt || post.title}
                w="full"
                maxH={{ base: "260px", md: "440px" }}
                objectFit="cover"
              />
              {post.coverImage?.caption ? (
                <Text
                  as="figcaption"
                  px={4}
                  py={2.5}
                  fontSize="xs"
                  color={mutedColor}
                  borderTopWidth="1px"
                  borderColor={borderColor}
                >
                  {post.coverImage.caption}
                </Text>
              ) : null}
            </Box>
          ) : null}

          {/* Optional Health Visuals Strip */}
          {post.showHealthVisuals ? <HealthAtAGlanceStrip /> : null}

          {/* Main Content + Sticky TOC */}
          <Grid
            templateColumns={hasToc ? { base: "1fr", lg: "280px 1fr" } : "1fr"}
            gap={6}
            alignItems="start"
          >
            {hasToc ? (
              <Box
                display={{ base: "none", lg: "block" }}
                position="sticky"
                top="20px"
                maxH="calc(100dvh - 40px)"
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
                  <Icon as={IconListTree} boxSize={4} color="blue.500" />
                  <Text
                    fontFamily={outfit.style.fontFamily}
                    fontWeight={700}
                    fontSize="sm"
                  >
                    Table of Contents
                  </Text>
                </HStack>

                {filteredToc.length === 0 ? (
                  <Text fontSize="xs" color={mutedColor} py={2}>
                    No headings match &ldquo;{searchQuery.trim()}&rdquo;.
                  </Text>
                ) : (
                  <VStack align="stretch" spacing={0.5}>
                    {filteredToc.map((item) => {
                      const isActive = activeId === item.id;
                      return (
                        <ChakraLink
                          key={item.id}
                          href={`#${item.id}`}
                          onClick={(e) => {
                            e.preventDefault();
                            scrollToHeading(item.id);
                          }}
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
                          transition="background-color 150ms ease, color 150ms ease"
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
                )}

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
            ) : null}

            {/* Article Body */}
            <Box
              className="blog-prose"
              bg={cardBg}
              borderWidth="1.5px"
              borderColor={borderColor}
              rounded="2xl"
              p={{ base: 5, md: 8 }}
              shadow="sm"
              minW={0}
            >
              {post.format === "markdown" && markdownSplit ? (
                filteredMarkdownSections ? (
                  <Stack spacing={4}>
                    <HStack justify="space-between" flexWrap="wrap" gap={2}>
                      <HStack spacing={2}>
                        <Icon as={IconBook2} boxSize={4} color="blue.500" />
                        <Text fontSize="sm" fontWeight={700}>
                          Showing {filteredMarkdownSections.length} matching
                          section
                          {filteredMarkdownSections.length === 1 ? "" : "s"} for
                          &ldquo;{searchQuery.trim()}&rdquo;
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
                    {filteredMarkdownSections.length === 0 ? (
                      <Text color={mutedColor} py={6} textAlign="center">
                        No sections matched &ldquo;{searchQuery.trim()}&rdquo;.
                      </Text>
                    ) : (
                      filteredMarkdownSections.map((sec, idx) => (
                        <Box key={`${sec.id}-${idx}`}>
                          {post.showHealthVisuals ? (
                            <SectionVisualBanner sectionId={sec.id} />
                          ) : null}
                          <MarkdownGuideRenderer markdown={sec.markdown} />
                        </Box>
                      ))
                    )}
                  </Stack>
                ) : (
                  <>
                    {markdownSplit.intro ? (
                      <MarkdownGuideRenderer markdown={markdownSplit.intro} />
                    ) : null}
                    {markdownSplit.sections.map((sec, idx) => (
                      <Box key={`${sec.id}-${idx}`}>
                        {post.showHealthVisuals ? (
                          <SectionVisualBanner sectionId={sec.id} />
                        ) : null}
                        <MarkdownGuideRenderer markdown={sec.markdown} />
                      </Box>
                    ))}
                  </>
                )
              ) : (
                <Stack spacing={4}>
                  {normalizedQuery && hasToc ? (
                    <Box
                      p={3.5}
                      rounded="xl"
                      borderWidth="1px"
                      borderColor={borderColor}
                      bg={tocActiveBg}
                    >
                      <HStack
                        justify="space-between"
                        flexWrap="wrap"
                        gap={2}
                        mb={filteredToc.length > 0 ? 2 : 0}
                      >
                        <HStack spacing={2}>
                          <Icon as={IconBook2} boxSize={4} color="blue.500" />
                          <Text fontSize="sm" fontWeight={700}>
                            {filteredToc.length} matching heading
                            {filteredToc.length === 1 ? "" : "s"} for &ldquo;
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
                      {filteredToc.length > 0 ? (
                        <HStack spacing={1.5} flexWrap="wrap">
                          {filteredToc.map((item) => (
                            <Button
                              key={item.id}
                              size="xs"
                              variant="outline"
                              bg={cardBg}
                              rounded="lg"
                              onClick={() => scrollToHeading(item.id)}
                            >
                              {item.title}
                            </Button>
                          ))}
                        </HStack>
                      ) : null}
                    </Box>
                  ) : null}

                  <PortableTextRenderer
                    value={post.body ?? []}
                    highlightQuery={searchQuery}
                    showHealthVisuals={post.showHealthVisuals}
                  />
                </Stack>
              )}
            </Box>
          </Grid>
        </VStack>
      </Container>

      {post.format === "markdown" ? (
        <BlogQuickEditorModal
          isOpen={isEditOpen}
          onClose={onEditClose}
          initialPost={post}
          onSaved={(result) => {
            if (result.slug === post.slug) {
              void router.replace(router.asPath);
            } else {
              void router.push(`/blog/${encodeURIComponent(result.slug)}`);
            }
          }}
        />
      ) : null}

      <AlertDialog
        isOpen={isDeleteOpen}
        leastDestructiveRef={cancelDeleteRef}
        onClose={onDeleteClose}
      >
        <AlertDialogOverlay>
          <AlertDialogContent rounded="2xl">
            <AlertDialogHeader fontSize="lg" fontWeight={800}>
              Delete Post
            </AlertDialogHeader>
            <AlertDialogBody fontSize="sm">
              Are you sure you want to permanently delete &ldquo;{post.title}
              &rdquo;? This action cannot be undone.
            </AlertDialogBody>
            <AlertDialogFooter gap={2}>
              <Button
                ref={cancelDeleteRef}
                onClick={onDeleteClose}
                rounded="xl"
              >
                Cancel
              </Button>
              <Button
                colorScheme="red"
                rounded="xl"
                isLoading={isDeleting}
                onClick={() => void handleDeletePost()}
              >
                Delete
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialogOverlay>
      </AlertDialog>
    </>
  );
};

export default BlogPostApp;
