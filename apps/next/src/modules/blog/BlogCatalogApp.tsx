import NextLink from "next/link";
import { useRouter } from "next/router";
import React from "react";

import { outfit } from "@pno/lib/chakra-theme";

import {
  Badge,
  Box,
  Button,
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
  SimpleGrid,
  Stack,
  Text,
  Tooltip,
  VStack,
  useColorModeValue,
  useDisclosure,
} from "@chakra-ui/react";

import {
  IconArrowRight,
  IconArticle,
  IconBook2,
  IconCalendar,
  IconClock,
  IconExternalLink,
  IconPlus,
  IconSearch,
  IconSparkles,
  IconX,
} from "@tabler/icons-react";

import { BlogQuickEditorModal } from "./BlogQuickEditorModal";
import { getSanityImageUrl } from "./image";
import type { BlogPostSummary } from "./types";
import { useBlogEditorAccess } from "./useBlogEditorAccess";
import {
  formatBlogDate,
  resolveCategoryColorScheme,
  sanitizeHref,
} from "./utils";

export interface BlogCatalogAppProps {
  posts: BlogPostSummary[];
  studioUrl: string | null;
}

interface CategoryFilterOption {
  slug: string;
  title: string;
  color: string;
  count: number;
}

export const BlogCatalogApp: React.FC<BlogCatalogAppProps> = ({
  posts,
  studioUrl,
}) => {
  const router = useRouter();
  const editorAccess = useBlogEditorAccess();
  const {
    isOpen: isEditorOpen,
    onOpen: onEditorOpen,
    onClose: onEditorClose,
  } = useDisclosure();
  const [searchQuery, setSearchQuery] = React.useState("");
  const [selectedCategory, setSelectedCategory] = React.useState<string>("all");

  const cardBg = useColorModeValue("white", "gray.800");
  const borderColor = useColorModeValue("gray.200", "gray.700");
  const mutedColor = useColorModeValue("gray.600", "gray.400");
  const heroBg = useColorModeValue(
    "linear(to-br, blue.50, teal.50)",
    "linear(to-br, gray.800, gray.900)",
  );
  const placeholderBg = useColorModeValue(
    "linear(to-br, blue.50, cyan.50)",
    "linear(to-br, whiteAlpha.100, whiteAlpha.50)",
  );

  const safeStudioUrl = React.useMemo(
    () => (studioUrl ? sanitizeHref(studioUrl) : null),
    [studioUrl],
  );

  const categories = React.useMemo<CategoryFilterOption[]>(() => {
    const map = new Map<string, CategoryFilterOption>();
    for (const post of posts) {
      const slug = post.category?.slug || "general";
      const existing = map.get(slug);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(slug, {
          slug,
          title: post.category?.title || "General",
          color: resolveCategoryColorScheme(post.category?.color),
          count: 1,
        });
      }
    }
    return Array.from(map.values());
  }, [posts]);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredPosts = React.useMemo(() => {
    return posts.filter((post) => {
      if (
        selectedCategory !== "all" &&
        (post.category?.slug || "general") !== selectedCategory
      ) {
        return false;
      }
      if (!normalizedQuery) return true;

      const haystack = [
        post.title,
        post.excerpt,
        post.category?.title ?? "",
        ...post.tags,
      ]
        .join(" ")
        .toLowerCase();

      return haystack.includes(normalizedQuery);
    });
  }, [posts, selectedCategory, normalizedQuery]);

  const featuredPost = React.useMemo(
    () => filteredPosts.find((post) => post.featured) ?? null,
    [filteredPosts],
  );

  const gridPosts = React.useMemo(
    () =>
      featuredPost
        ? filteredPosts.filter((post) => post.id !== featuredPost.id)
        : filteredPosts,
    [filteredPosts, featuredPost],
  );

  const hasActiveFilters =
    selectedCategory !== "all" || normalizedQuery.length > 0;

  const clearFilters = () => {
    setSelectedCategory("all");
    setSearchQuery("");
  };

  const featuredCoverUrl = featuredPost
    ? getSanityImageUrl(featuredPost.coverImage, 1200)
    : null;

  return (
    <Container maxW="full" px={{ base: 4, md: 8 }} py={{ base: 6, md: 8 }}>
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
                  colorScheme="blue"
                  px={3}
                  py={1}
                  rounded="full"
                  fontSize="xs"
                  fontWeight={700}
                >
                  <HStack spacing={1.5}>
                    <Icon as={IconArticle} boxSize={3.5} />
                    <span>Knowledge &amp; Editorial</span>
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
                  {posts.length} {posts.length === 1 ? "Article" : "Articles"}
                </Badge>
              </HStack>

              <HStack spacing={2} flexWrap="wrap">
                {editorAccess.canEdit ? (
                  editorAccess.writeConfigured ? (
                    <Button
                      size="sm"
                      colorScheme="blue"
                      rounded="xl"
                      fontWeight={700}
                      leftIcon={<IconPlus size={16} />}
                      onClick={onEditorOpen}
                    >
                      Quick Note
                    </Button>
                  ) : (
                    <Tooltip label="Add SANITY_API_WRITE_TOKEN to enable inline Quick Notes">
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
                  )
                ) : null}
                {safeStudioUrl ? (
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
                    Open Studio
                  </Button>
                ) : null}
              </HStack>
            </Flex>

            <Heading
              as="h1"
              fontFamily={outfit.style.fontFamily}
              fontSize={{ base: "2xl", md: "3xl" }}
              fontWeight={800}
              lineHeight={1.2}
            >
              Blog, Research Notes &amp; Evidence-Based Guides
            </Heading>

            <Text
              fontSize={{ base: "sm", md: "md" }}
              color={mutedColor}
              maxW="3xl"
            >
              Long-form protocols, learning strategies, and curated deep dives
              covering health, longevity, cognitive performance, and data craft.
            </Text>

            {/* Search & Category Filter Row */}
            <Flex
              gap={3}
              direction={{ base: "column", lg: "row" }}
              align={{ base: "stretch", lg: "center" }}
              justify="space-between"
              pt={1}
            >
              <HStack spacing={2} flexWrap="wrap">
                <Button
                  size="sm"
                  rounded="xl"
                  borderWidth="1.5px"
                  borderColor={
                    selectedCategory === "all" ? undefined : borderColor
                  }
                  bg={selectedCategory === "all" ? undefined : cardBg}
                  variant={selectedCategory === "all" ? "solid" : "outline"}
                  colorScheme={selectedCategory === "all" ? "blue" : "gray"}
                  fontWeight={700}
                  onClick={() => setSelectedCategory("all")}
                >
                  All ({posts.length})
                </Button>

                {categories.map((cat) => {
                  const isActive = selectedCategory === cat.slug;
                  return (
                    <Button
                      key={cat.slug}
                      size="sm"
                      rounded="xl"
                      borderWidth="1.5px"
                      borderColor={isActive ? undefined : borderColor}
                      bg={isActive ? undefined : cardBg}
                      variant={isActive ? "solid" : "outline"}
                      colorScheme={isActive ? cat.color : "gray"}
                      fontWeight={700}
                      onClick={() => setSelectedCategory(cat.slug)}
                    >
                      {cat.title} ({cat.count})
                    </Button>
                  );
                })}
              </HStack>

              <HStack spacing={2}>
                <InputGroup maxW={{ lg: "340px" }} size="md">
                  <InputLeftElement pointerEvents="none" color="gray.400">
                    <IconSearch size={17} />
                  </InputLeftElement>
                  <Input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search articles, tags, or topics..."
                    bg={cardBg}
                    rounded="xl"
                    borderWidth="1.5px"
                    borderColor={borderColor}
                  />
                </InputGroup>
                {hasActiveFilters ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    leftIcon={<IconX size={15} />}
                    onClick={clearFilters}
                  >
                    Clear
                  </Button>
                ) : null}
              </HStack>
            </Flex>
          </Stack>
        </Box>

        {/* Empty State */}
        {filteredPosts.length === 0 ? (
          <Box
            bg={cardBg}
            borderWidth="1.5px"
            borderColor={borderColor}
            rounded="2xl"
            p={{ base: 8, md: 12 }}
            textAlign="center"
            shadow="xs"
          >
            <Icon as={IconBook2} boxSize={10} color="gray.400" mb={3} />
            <Heading
              as="h2"
              fontFamily={outfit.style.fontFamily}
              fontSize="lg"
              fontWeight={700}
              mb={1.5}
            >
              No matching articles found
            </Heading>
            <Text fontSize="sm" color={mutedColor} mb={4}>
              Try adjusting your search keywords or selecting a different
              category filter.
            </Text>
            {hasActiveFilters ? (
              <Button
                size="sm"
                colorScheme="blue"
                rounded="xl"
                onClick={clearFilters}
              >
                Reset filters
              </Button>
            ) : null}
          </Box>
        ) : (
          <>
            {/* Featured Post Banner */}
            {featuredPost ? (
              <Box
                as={NextLink}
                href={`/blog/${encodeURIComponent(featuredPost.slug)}`}
                display="block"
                bg={cardBg}
                borderWidth="1.5px"
                borderColor={borderColor}
                rounded="2xl"
                overflow="hidden"
                shadow="sm"
                transition="all 160ms ease"
                _hover={{
                  transform: "translateY(-2px)",
                  shadow: "md",
                  borderColor: "blue.400",
                  textDecoration: "none",
                }}
              >
                <Grid
                  templateColumns={{ base: "1fr", lg: "1.15fr 1fr" }}
                  alignItems="stretch"
                >
                  <Box
                    minH={{ base: "200px", md: "260px" }}
                    bgGradient={placeholderBg}
                    position="relative"
                    overflow="hidden"
                  >
                    {featuredCoverUrl ? (
                      <Image
                        src={featuredCoverUrl}
                        alt={featuredPost.coverImage?.alt || featuredPost.title}
                        w="full"
                        h="full"
                        objectFit="cover"
                      />
                    ) : (
                      <Flex
                        h="full"
                        minH={{ base: "200px", md: "260px" }}
                        align="center"
                        justify="center"
                        direction="column"
                        p={6}
                        gap={3}
                      >
                        <Flex
                          w={14}
                          h={14}
                          rounded="2xl"
                          bg={cardBg}
                          borderWidth="1px"
                          borderColor={borderColor}
                          align="center"
                          justify="center"
                          shadow="sm"
                        >
                          <Icon
                            as={IconSparkles}
                            boxSize={7}
                            color={`${resolveCategoryColorScheme(
                              featuredPost.category?.color,
                            )}.500`}
                          />
                        </Flex>
                        <Badge
                          colorScheme={resolveCategoryColorScheme(
                            featuredPost.category?.color,
                          )}
                          px={3}
                          py={1}
                          rounded="full"
                          fontSize="xs"
                        >
                          {featuredPost.category?.title || "General"}
                        </Badge>
                      </Flex>
                    )}
                  </Box>

                  <Flex
                    direction="column"
                    justify="space-between"
                    p={{ base: 5, md: 7 }}
                    gap={4}
                  >
                    <Stack spacing={3}>
                      <HStack spacing={2} flexWrap="wrap">
                        <Badge
                          colorScheme="yellow"
                          variant="solid"
                          px={2.5}
                          py={0.5}
                          rounded="full"
                          fontSize="2xs"
                          fontWeight={700}
                        >
                          Featured
                        </Badge>
                        <Badge
                          colorScheme={resolveCategoryColorScheme(
                            featuredPost.category?.color,
                          )}
                          variant="subtle"
                          px={2.5}
                          py={0.5}
                          rounded="full"
                          fontSize="2xs"
                          fontWeight={700}
                        >
                          {featuredPost.category?.title || "General"}
                        </Badge>
                        {featuredPost.publishedAt ? (
                          <HStack spacing={1} fontSize="xs" color={mutedColor}>
                            <Icon as={IconCalendar} boxSize={3.5} />
                            <span>
                              {formatBlogDate(featuredPost.publishedAt)}
                            </span>
                          </HStack>
                        ) : null}
                        <HStack spacing={1} fontSize="xs" color={mutedColor}>
                          <Icon as={IconClock} boxSize={3.5} />
                          <span>
                            {featuredPost.readingTimeMinutes} min read
                          </span>
                        </HStack>
                      </HStack>

                      <Heading
                        as="h2"
                        fontFamily={outfit.style.fontFamily}
                        fontSize={{ base: "xl", md: "2xl" }}
                        fontWeight={800}
                        lineHeight={1.25}
                      >
                        {featuredPost.title}
                      </Heading>

                      {featuredPost.excerpt ? (
                        <Text fontSize="sm" color={mutedColor} noOfLines={3}>
                          {featuredPost.excerpt}
                        </Text>
                      ) : null}

                      {featuredPost.tags.length > 0 ? (
                        <HStack spacing={1.5} flexWrap="wrap">
                          {featuredPost.tags.slice(0, 4).map((tag) => (
                            <Badge
                              key={tag}
                              colorScheme="gray"
                              variant="outline"
                              rounded="md"
                              fontSize="2xs"
                              px={2}
                              py={0.5}
                            >
                              {tag}
                            </Badge>
                          ))}
                        </HStack>
                      ) : null}
                    </Stack>

                    <HStack
                      color="blue.500"
                      _dark={{ color: "blue.300" }}
                      fontWeight={700}
                      fontSize="sm"
                      spacing={1.5}
                    >
                      <span>Read full article</span>
                      <Icon as={IconArrowRight} boxSize={4} />
                    </HStack>
                  </Flex>
                </Grid>
              </Box>
            ) : null}

            {/* Article Cards Grid */}
            {gridPosts.length > 0 ? (
              <SimpleGrid
                columns={{ base: 1, md: 2, lg: 3, xl: 4 }}
                spacing={5}
              >
                {gridPosts.map((post) => {
                  const coverUrl = getSanityImageUrl(post.coverImage, 800);
                  const categoryColor = resolveCategoryColorScheme(
                    post.category?.color,
                  );

                  return (
                    <Flex
                      key={post.id}
                      as={NextLink}
                      href={`/blog/${encodeURIComponent(post.slug)}`}
                      direction="column"
                      justify="space-between"
                      bg={cardBg}
                      borderWidth="1.5px"
                      borderColor={borderColor}
                      rounded="2xl"
                      overflow="hidden"
                      shadow="sm"
                      transition="all 160ms ease"
                      _hover={{
                        transform: "translateY(-2px)",
                        shadow: "md",
                        borderColor: "blue.400",
                        textDecoration: "none",
                      }}
                    >
                      <Box>
                        <Box
                          h="160px"
                          bgGradient={placeholderBg}
                          overflow="hidden"
                          borderBottomWidth="1px"
                          borderColor={borderColor}
                        >
                          {coverUrl ? (
                            <Image
                              src={coverUrl}
                              alt={post.coverImage?.alt || post.title}
                              w="full"
                              h="full"
                              objectFit="cover"
                              loading="lazy"
                            />
                          ) : (
                            <Flex
                              h="full"
                              align="center"
                              justify="center"
                              direction="column"
                              gap={2}
                              p={4}
                            >
                              <Icon
                                as={IconBook2}
                                boxSize={8}
                                color={`${categoryColor}.500`}
                              />
                              <Badge
                                colorScheme={categoryColor}
                                variant="subtle"
                                rounded="full"
                                fontSize="2xs"
                                px={2.5}
                              >
                                {post.category?.title || "General"}
                              </Badge>
                            </Flex>
                          )}
                        </Box>

                        <Stack spacing={2.5} p={4}>
                          <HStack
                            justify="space-between"
                            align="center"
                            spacing={2}
                            flexWrap="wrap"
                          >
                            <Badge
                              colorScheme={categoryColor}
                              variant="subtle"
                              rounded="full"
                              fontSize="2xs"
                              fontWeight={700}
                              px={2.5}
                              py={0.5}
                            >
                              {post.category?.title || "General"}
                            </Badge>
                            <HStack
                              spacing={1}
                              fontSize="xs"
                              color={mutedColor}
                            >
                              <Icon as={IconClock} boxSize={3.5} />
                              <span>{post.readingTimeMinutes} min read</span>
                            </HStack>
                          </HStack>

                          <Heading
                            as="h3"
                            fontFamily={outfit.style.fontFamily}
                            fontSize="md"
                            fontWeight={800}
                            lineHeight={1.3}
                            noOfLines={2}
                          >
                            {post.title}
                          </Heading>

                          {post.excerpt ? (
                            <Text
                              fontSize="xs"
                              color={mutedColor}
                              lineHeight={1.6}
                              noOfLines={3}
                            >
                              {post.excerpt}
                            </Text>
                          ) : null}
                        </Stack>
                      </Box>

                      <Box px={4} pb={4} pt={1}>
                        {post.tags.length > 0 ? (
                          <HStack spacing={1} flexWrap="wrap" mb={3}>
                            {post.tags.slice(0, 3).map((tag) => (
                              <Badge
                                key={tag}
                                colorScheme="gray"
                                variant="outline"
                                rounded="md"
                                fontSize="2xs"
                                px={1.5}
                              >
                                {tag}
                              </Badge>
                            ))}
                          </HStack>
                        ) : null}

                        <Flex
                          justify="space-between"
                          align="center"
                          pt={2.5}
                          borderTopWidth="1px"
                          borderColor={borderColor}
                          fontSize="xs"
                        >
                          <Text color={mutedColor}>
                            {post.publishedAt
                              ? formatBlogDate(post.publishedAt)
                              : "Article"}
                          </Text>
                          <HStack
                            spacing={1}
                            color="blue.500"
                            _dark={{ color: "blue.300" }}
                            fontWeight={700}
                          >
                            <span>Read</span>
                            <Icon as={IconArrowRight} boxSize={3.5} />
                          </HStack>
                        </Flex>
                      </Box>
                    </Flex>
                  );
                })}
              </SimpleGrid>
            ) : null}
          </>
        )}
      </VStack>

      <BlogQuickEditorModal
        isOpen={isEditorOpen}
        onClose={onEditorClose}
        onSaved={(result) => {
          void router.push(`/blog/${encodeURIComponent(result.slug)}`);
        }}
      />
    </Container>
  );
};

export default BlogCatalogApp;
