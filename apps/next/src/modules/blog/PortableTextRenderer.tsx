import {
  PortableText,
  type PortableTextComponents,
  type PortableTextMarkComponentProps,
  type PortableTextTypeComponentProps,
} from "@portabletext/react";
import type {
  PortableTextBlock,
  PortableTextMarkDefinition,
  TypedObject,
} from "@portabletext/types";
import React from "react";

import { outfit } from "@pno/lib/chakra-theme";

import {
  Alert,
  AlertDescription,
  AlertIcon,
  AlertTitle,
  Box,
  Button,
  Link as ChakraLink,
  Code,
  HStack,
  Heading,
  Icon,
  Image,
  ListItem,
  OrderedList,
  Table,
  TableContainer,
  Tbody,
  Td,
  Text,
  Th,
  Thead,
  Tr,
  UnorderedList,
  useColorModeValue,
} from "@chakra-ui/react";

import { IconCheck, IconCode, IconCopy } from "@tabler/icons-react";

import { SectionVisualBanner } from "../health/HealthVisualizations";
import { getSanityImageUrl } from "./image";
import type {
  CalloutValue,
  CodeBlockValue,
  PortableTextBlockNode,
  SanityImageValue,
  SimpleTableValue,
} from "./types";
import {
  extractTocFromPortableText,
  sanitizeHref,
  slugifyHeading,
} from "./utils";

interface LinkMarkDef extends PortableTextMarkDefinition {
  _type: "link";
  href?: string;
  openInNewTab?: boolean;
}

type CustomImageNode = SanityImageValue & TypedObject;
type CustomCodeBlockNode = CodeBlockValue & TypedObject;
type CustomCalloutNode = CalloutValue & TypedObject;
type CustomSimpleTableNode = SimpleTableValue & TypedObject;

interface HeadingIdLookup {
  blockIds: WeakMap<object, string>;
  keyIds: Map<string, string>;
}

function extractPlainTextFromBlock(block: PortableTextBlock): string {
  if (!Array.isArray(block.children)) return "";
  return block.children
    .map((child) =>
      child &&
      typeof child === "object" &&
      "text" in child &&
      typeof child.text === "string"
        ? child.text
        : "",
    )
    .join("");
}

function buildHeadingIdLookup(
  blocks: PortableTextBlockNode[],
): HeadingIdLookup {
  const blockIds = new WeakMap<object, string>();
  const keyIds = new Map<string, string>();

  // Reuse extractTocFromPortableText so h2/h3 IDs stay 100% identical to the TOC.
  const tocItems = extractTocFromPortableText(blocks);
  const usedIds = new Set<string>(tocItems.map((item) => item.id));
  const h4Seen = new Map<string, number>();

  let tocIdx = 0;
  for (const block of blocks) {
    if (!block || block._type !== "block") continue;
    if (block.style !== "h2" && block.style !== "h3") continue;

    const text = extractPlainTextFromBlock(
      block as unknown as PortableTextBlock,
    ).trim();
    if (!text) continue;
    if (text.replace(/\s+/g, " ").toLowerCase() === "table of contents") {
      const tocSkipId = "table-of-contents";
      blockIds.set(block, tocSkipId);
      if (typeof block._key === "string" && block._key) {
        keyIds.set(block._key, tocSkipId);
      }
      continue;
    }

    const tocItem = tocItems[tocIdx];
    tocIdx += 1;
    if (!tocItem) continue;

    blockIds.set(block, tocItem.id);
    if (typeof block._key === "string" && block._key) {
      keyIds.set(block._key, tocItem.id);
    }
  }

  // Assign deterministic non-colliding IDs to h4 headings without altering h2/h3 IDs.
  for (const block of blocks) {
    if (!block || block._type !== "block" || block.style !== "h4") continue;
    const text = extractPlainTextFromBlock(
      block as unknown as PortableTextBlock,
    ).trim();
    if (!text) continue;
    if (text.replace(/\s+/g, " ").toLowerCase() === "table of contents") {
      const tocSkipId = "table-of-contents";
      blockIds.set(block, tocSkipId);
      if (typeof block._key === "string" && block._key) {
        keyIds.set(block._key, tocSkipId);
      }
      continue;
    }

    const base = slugifyHeading(text) || "section";
    let count = (h4Seen.get(base) ?? 0) + 1;
    let candidate = count === 1 ? base : `${base}-${count}`;
    while (usedIds.has(candidate)) {
      count += 1;
      candidate = `${base}-${count}`;
    }
    h4Seen.set(base, count);
    usedIds.add(candidate);

    blockIds.set(block, candidate);
    if (typeof block._key === "string" && block._key) {
      keyIds.set(block._key, candidate);
    }
  }

  return { blockIds, keyIds };
}

function resolveHeadingId(
  block: PortableTextBlock,
  lookup: HeadingIdLookup,
): string {
  const byRef = lookup.blockIds.get(block);
  if (byRef) return byRef;

  if (typeof block._key === "string" && block._key) {
    const byKey = lookup.keyIds.get(block._key);
    if (byKey) return byKey;
  }

  return slugifyHeading(extractPlainTextFromBlock(block)) || "section";
}

const PortableCodeBlock: React.FC<{ value: CodeBlockValue }> = ({ value }) => {
  const [copied, setCopied] = React.useState(false);
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const bg = useColorModeValue("gray.900", "gray.950");
  const headerBg = useColorModeValue("gray.800", "gray.900");
  const borderColor = useColorModeValue("gray.700", "gray.800");

  React.useEffect(() => {
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  const codeText = typeof value.code === "string" ? value.code : "";
  const label = value.filename?.trim() || value.language?.trim() || "code";

  const handleCopy = async () => {
    if (typeof navigator === "undefined" || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(codeText);
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard permission errors in restricted contexts.
    }
  };

  return (
    <Box
      my={5}
      bg={bg}
      color="gray.100"
      borderWidth="1px"
      borderColor={borderColor}
      rounded="xl"
      overflow="hidden"
      shadow="sm"
    >
      <HStack
        justify="space-between"
        px={4}
        py={2}
        bg={headerBg}
        borderBottomWidth="1px"
        borderColor={borderColor}
      >
        <HStack spacing={2} minW={0}>
          <Icon as={IconCode} boxSize={4} color="blue.300" flexShrink={0} />
          <Text
            fontSize="xs"
            fontFamily="mono"
            fontWeight={600}
            color="gray.300"
            noOfLines={1}
          >
            {label}
          </Text>
        </HStack>
        <Button
          size="xs"
          variant="ghost"
          color="gray.200"
          _hover={{ bg: "whiteAlpha.200" }}
          leftIcon={copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
          onClick={handleCopy}
        >
          {copied ? "Copied" : "Copy"}
        </Button>
      </HStack>
      <Box
        as="pre"
        overflowX="auto"
        p={4}
        m={0}
        fontSize="xs"
        fontFamily="mono"
        lineHeight={1.65}
      >
        <Box as="code">{codeText}</Box>
      </Box>
    </Box>
  );
};

export interface PortableTextRendererProps {
  value: PortableTextBlockNode[];
  highlightQuery?: string;
  showHealthVisuals?: boolean;
}

export const PortableTextRenderer: React.FC<PortableTextRendererProps> = ({
  value,
  highlightQuery,
  showHealthVisuals,
}) => {
  const blocks = React.useMemo(
    () => (Array.isArray(value) ? value : []),
    [value],
  );

  const headingLookup = React.useMemo(
    () => buildHeadingIdLookup(blocks),
    [blocks],
  );

  const normalizedHighlight = (highlightQuery ?? "").trim().toLowerCase();

  const borderColor = useColorModeValue("gray.200", "gray.700");
  const tableHeaderBg = useColorModeValue("gray.50", "gray.800");
  const tableStripeBg = useColorModeValue("gray.50", "whiteAlpha.50");
  const blockquoteBg = useColorModeValue("gray.50", "whiteAlpha.50");
  const headingColor = useColorModeValue("gray.900", "white");
  const mutedColor = useColorModeValue("gray.600", "gray.400");
  const linkColor = useColorModeValue("blue.600", "blue.300");
  const highlightBg = useColorModeValue("blue.50", "rgba(66, 153, 225, 0.16)");

  const isHeadingHighlighted = React.useCallback(
    (block: PortableTextBlock): boolean => {
      if (!normalizedHighlight) return false;
      const text = extractPlainTextFromBlock(block).toLowerCase();
      return text.includes(normalizedHighlight);
    },
    [normalizedHighlight],
  );

  const components = React.useMemo<PortableTextComponents>(
    () => ({
      block: {
        normal: ({ children }) => (
          <Text my={3.5} lineHeight={1.8} maxW="72ch">
            {children}
          </Text>
        ),
        h1: ({ children, value: block }) => (
          <Heading
            id={resolveHeadingId(block, headingLookup)}
            as="h1"
            fontFamily={outfit.style.fontFamily}
            fontSize={{ base: "2xl", md: "3xl", lg: "4xl" }}
            fontWeight={800}
            lineHeight={1.2}
            color={headingColor}
            mb={4}
            scrollMarginTop="90px"
          >
            {children}
          </Heading>
        ),
        h2: ({ children, value: block }) => {
          const id = resolveHeadingId(block, headingLookup);
          const highlighted = isHeadingHighlighted(block);
          return (
            <>
              <Heading
                id={id}
                as="h2"
                fontFamily={outfit.style.fontFamily}
                fontSize={{ base: "xl", md: "2xl" }}
                fontWeight={800}
                color={headingColor}
                mt={8}
                mb={3}
                pb={2}
                px={highlighted ? 3 : 0}
                py={highlighted ? 1.5 : undefined}
                rounded={highlighted ? "lg" : undefined}
                bg={highlighted ? highlightBg : undefined}
                borderBottomWidth="1px"
                borderColor={borderColor}
                scrollMarginTop="90px"
                transition="background-color 150ms ease"
              >
                {children}
              </Heading>
              {showHealthVisuals ? (
                <SectionVisualBanner sectionId={id} />
              ) : null}
            </>
          );
        },
        h3: ({ children, value: block }) => {
          const id = resolveHeadingId(block, headingLookup);
          const highlighted = isHeadingHighlighted(block);
          return (
            <Heading
              id={id}
              as="h3"
              fontFamily={outfit.style.fontFamily}
              fontSize={{ base: "lg", md: "xl" }}
              fontWeight={700}
              color={headingColor}
              mt={6}
              mb={2}
              px={highlighted ? 3 : 0}
              py={highlighted ? 1 : 0}
              rounded={highlighted ? "lg" : undefined}
              bg={highlighted ? highlightBg : undefined}
              scrollMarginTop="90px"
              transition="background-color 150ms ease"
            >
              {children}
            </Heading>
          );
        },
        h4: ({ children, value: block }) => {
          const id = resolveHeadingId(block, headingLookup);
          const highlighted = isHeadingHighlighted(block);
          return (
            <Heading
              id={id}
              as="h4"
              fontFamily={outfit.style.fontFamily}
              fontSize="md"
              fontWeight={700}
              color={headingColor}
              mt={4}
              mb={1.5}
              px={highlighted ? 2.5 : 0}
              py={highlighted ? 1 : 0}
              rounded={highlighted ? "md" : undefined}
              bg={highlighted ? highlightBg : undefined}
              scrollMarginTop="90px"
              transition="background-color 150ms ease"
            >
              {children}
            </Heading>
          );
        },
        blockquote: ({ children }) => (
          <Box
            as="blockquote"
            borderLeftWidth="4px"
            borderColor="blue.400"
            bg={blockquoteBg}
            px={4}
            py={3}
            roundedRight="xl"
            my={4}
            color={mutedColor}
            fontSize="sm"
            lineHeight="tall"
          >
            {children}
          </Box>
        ),
      },
      list: {
        bullet: ({ children }) => (
          <UnorderedList spacing={2} pl={5} my={2.5}>
            {children}
          </UnorderedList>
        ),
        number: ({ children }) => (
          <OrderedList spacing={2} pl={5} my={2.5}>
            {children}
          </OrderedList>
        ),
      },
      listItem: {
        bullet: ({ children }) => (
          <ListItem lineHeight={1.8} maxW="72ch">{children}</ListItem>
        ),
        number: ({ children }) => (
          <ListItem lineHeight={1.8} maxW="72ch">{children}</ListItem>
        ),
      },
      marks: {
        strong: ({ children }) => (
          <Text as="strong" fontWeight={700}>
            {children}
          </Text>
        ),
        em: ({ children }) => (
          <Text as="em" fontStyle="italic">
            {children}
          </Text>
        ),
        underline: ({ children }) => (
          <Text as="u" textDecoration="underline">
            {children}
          </Text>
        ),
        "strike-through": ({ children }) => (
          <Text as="s" textDecoration="line-through">
            {children}
          </Text>
        ),
        code: ({ children }) => (
          <Code
            fontSize="0.88em"
            px={1.5}
            py={0.5}
            rounded="md"
            colorScheme="gray"
            whiteSpace="pre-wrap"
            wordBreak="break-word"
          >
            {children}
          </Code>
        ),
        link: ({
          children,
          value: markValue,
        }: PortableTextMarkComponentProps<LinkMarkDef>) => {
          const safeHref = sanitizeHref(markValue?.href);
          if (!safeHref) {
            return <Text as="span">{children}</Text>;
          }

          const isAnchor = safeHref.startsWith("#");
          const shouldOpenNewTab =
            !isAnchor &&
            (markValue?.openInNewTab ??
              (safeHref.startsWith("http://") ||
                safeHref.startsWith("https://")));

          return (
            <ChakraLink
              href={safeHref}
              color={linkColor}
              fontWeight={600}
              textDecoration="underline"
              textUnderlineOffset="2px"
              {...(shouldOpenNewTab
                ? { target: "_blank", rel: "noopener noreferrer" }
                : {})}
            >
              {children}
            </ChakraLink>
          );
        },
      },
      types: {
        image: ({
          value: imageValue,
        }: PortableTextTypeComponentProps<CustomImageNode>) => {
          const src = getSanityImageUrl(imageValue, 1200);
          if (!src) return null;

          return (
            <Box as="figure" my={6}>
              <Image
                src={src}
                alt={imageValue.alt || ""}
                w="full"
                maxH="560px"
                objectFit="cover"
                rounded="xl"
                borderWidth="1px"
                borderColor={borderColor}
                loading="lazy"
              />
              {imageValue.caption ? (
                <Text
                  as="figcaption"
                  mt={2}
                  fontSize="xs"
                  color={mutedColor}
                  textAlign="center"
                >
                  {imageValue.caption}
                </Text>
              ) : null}
            </Box>
          );
        },
        codeBlock: ({
          value: codeValue,
        }: PortableTextTypeComponentProps<CustomCodeBlockNode>) => (
          <PortableCodeBlock value={codeValue} />
        ),
        callout: ({
          value: calloutValue,
        }: PortableTextTypeComponentProps<CustomCalloutNode>) => {
          const status =
            calloutValue.tone === "warning"
              ? "warning"
              : calloutValue.tone === "tip"
                ? "success"
                : "info";

          return (
            <Alert
              status={status}
              variant="left-accent"
              rounded="xl"
              my={5}
              alignItems="flex-start"
            >
              <AlertIcon mt={0.5} />
              <Box>
                {calloutValue.title ? (
                  <AlertTitle fontSize="sm" fontWeight={700} mb={1}>
                    {calloutValue.title}
                  </AlertTitle>
                ) : null}
                <AlertDescription
                  fontSize="sm"
                  lineHeight="tall"
                  whiteSpace="pre-wrap"
                >
                  {calloutValue.text}
                </AlertDescription>
              </Box>
            </Alert>
          );
        },
        simpleTable: ({
          value: tableValue,
        }: PortableTextTypeComponentProps<CustomSimpleTableNode>) => {
          const rows = Array.isArray(tableValue?.rows) ? tableValue.rows : [];
          if (rows.length === 0) return null;

          const headerRow = rows[0];
          const bodyRows = rows.slice(1);
          const headerCells = Array.isArray(headerRow?.cells)
            ? headerRow.cells
            : [];

          return (
            <TableContainer
              my={5}
              borderWidth="1px"
              borderColor={borderColor}
              rounded="xl"
              overflowX="auto"
            >
              <Table size="sm" variant="simple">
                {headerCells.length > 0 ? (
                  <Thead bg={tableHeaderBg}>
                    <Tr>
                      {headerCells.map((cell, idx) => (
                        <Th
                          key={`th-${idx}`}
                          py={3}
                          fontSize="xs"
                          textTransform="none"
                          letterSpacing="normal"
                          fontWeight={700}
                          whiteSpace="normal"
                        >
                          {cell}
                        </Th>
                      ))}
                    </Tr>
                  </Thead>
                ) : null}
                {bodyRows.length > 0 ? (
                  <Tbody>
                    {bodyRows.map((row, rIdx) => {
                      const cells = Array.isArray(row?.cells) ? row.cells : [];
                      const colCount = Math.max(
                        headerCells.length,
                        cells.length,
                      );
                      return (
                        <Tr
                          key={row._key || `tr-${rIdx}`}
                          bg={rIdx % 2 === 1 ? tableStripeBg : undefined}
                        >
                          {Array.from({ length: colCount }, (_, cIdx) => (
                            <Td
                              key={`td-${rIdx}-${cIdx}`}
                              py={3.5}
                              px={4}
                              fontSize="sm"
                              lineHeight={1.65}
                              whiteSpace="pre-line"
                              verticalAlign="top"
                              minW={cIdx === 0 ? "120px" : "180px"}
                            >
                              {cells[cIdx] ?? ""}
                            </Td>
                          ))}
                        </Tr>
                      );
                    })}
                  </Tbody>
                ) : null}
              </Table>
            </TableContainer>
          );
        },
      },
    }),
    [
      blockquoteBg,
      borderColor,
      headingColor,
      headingLookup,
      highlightBg,
      isHeadingHighlighted,
      linkColor,
      mutedColor,
      showHealthVisuals,
      tableHeaderBg,
      tableStripeBg,
    ],
  );

  if (blocks.length === 0) {
    return null;
  }

  return (
    <Box
      fontSize={{ base: "15px", md: "16px" }}
      lineHeight={1.75}
      sx={{
        "& > h1:first-of-type": { mt: 0 },
      }}
    >
      <PortableText
        value={blocks as unknown as PortableTextBlock[]}
        components={components}
        onMissingComponent={false}
      />
    </Box>
  );
};

export default PortableTextRenderer;
