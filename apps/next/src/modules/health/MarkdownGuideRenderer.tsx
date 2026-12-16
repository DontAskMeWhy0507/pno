import React from "react";

import { sanitizeHref } from "../blog/utils";

import {
  Alert,
  AlertIcon,
  Box,
  Button,
  Link as ChakraLink,
  Code,
  Divider,
  Heading,
  HStack,
  Icon,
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

export interface TocItem {
  id: string;
  level: number;
  title: string;
}

export function slugifyHeading(text: string): string {
  return text
    .replace(/[đĐ]/g, "d")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[`*_~]/g, "")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");
}

export function extractToc(markdown: string): TocItem[] {
  const items: TocItem[] = [];
  const lines = markdown.split(/\r?\n/);
  for (const line of lines) {
    const match = /^(#{2,3})\s+(.+)$/.exec(line.trim());
    if (!match || !match[1] || !match[2]) continue;
    const level = match[1].length;
    const rawTitle = match[2].trim();
    if (rawTitle.toLowerCase() === "table of contents") continue;
    items.push({
      id: slugifyHeading(rawTitle),
      level,
      title: rawTitle.replace(/[`*_]/g, ""),
    });
  }
  return items;
}

import { outfit } from "@pno/lib/chakra-theme";

const MarkdownCodeBlock: React.FC<{ code: string; language?: string }> = ({
  code,
  language,
}) => {
  const [copied, setCopied] = React.useState(false);
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const bg = useColorModeValue("gray.900", "gray.950");
  const headerBg = useColorModeValue("gray.800", "gray.900");
  const borderColor = useColorModeValue("gray.700", "gray.800");

  React.useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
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
            {language || "code"}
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
        <Box as="code">{code}</Box>
      </Box>
    </Box>
  );
};

function renderMathExpression(expr: string, key: string): React.ReactNode {
  const normalized = expr
    .replace(/\\text\{([^}]*)\}/g, "$1")
    .replace(/\\rightarrow|\\to\b/g, "→")
    .replace(/\\leftarrow\b/g, "←")
    .replace(/\\leftrightarrow\b/g, "↔")
    .replace(/\\times\b/g, "×")
    .replace(/\\approx\b/g, "≈")
    .replace(/\\le\b/g, "≤")
    .replace(/\\ge\b/g, "≥")
    .replace(/\^\{\s*\\circ\s*\}/g, "°")
    .replace(/\^\s*\\circ\b/g, "°")
    .replace(/\\circ\b/g, "°")
    .replace(/\\%/g, "%")
    .replace(/\\--|--/g, "–")
    .replace(/\s+/g, " ")
    .trim();
  const supParts = normalized.split(/\^\{([^}]+)\}/g);
  return (
    <Text
      as="span"
      key={key}
      fontFamily="mono"
      fontSize="0.92em"
      fontWeight={600}
    >
      {supParts.map((part, idx) =>
        idx % 2 === 1 ? (
          <Box as="sup" key={`${key}-sup-${idx}`} fontSize="0.72em">
            {part}
          </Box>
        ) : (
          <React.Fragment key={`${key}-txt-${idx}`}>{part}</React.Fragment>
        ),
      )}
    </Text>
  );
}

function renderInline(text: string, keyPrefix = ""): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  // Split on <br> or <br/> first so table cells with <br> render line breaks
  const brParts = text.split(/<br\s*\/?>/gi);
  brParts.forEach((part, brIdx) => {
    if (brIdx > 0) {
      nodes.push(<br key={`${keyPrefix}-br-${brIdx}`} />);
    }
    nodes.push(...renderInlineSegment(part, `${keyPrefix}-p${brIdx}`));
  });
  return nodes;
}

function renderInlineSegment(
  segment: string,
  keyPrefix: string,
): React.ReactNode[] {
  // Handle nested italic pattern like *Clinical Trial (*The Health Suite*):*
  const normalizedSegment = segment.replace(
    /\*([^*]+)\(\*([^*]+)\*\):?\*/g,
    (_, outer: string, inner: string) => `*${outer}(${inner}):*`,
  );
  const tokenRegex =
    /(\[[^\]]+\]\([^)]+\)|`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\$\$[^$]+\$\$|\$[^$]+\$|https?:\/\/[^\s)>]+)/g;
  const result: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let tokenIdx = 0;

  while ((match = tokenRegex.exec(normalizedSegment)) !== null) {
    if (match.index > lastIndex) {
      result.push(normalizedSegment.slice(lastIndex, match.index));
    }

    const token = match[0];
    const key = `${keyPrefix}-${tokenIdx++}`;

    if (token.startsWith("[") && token.includes("](")) {
      const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (
        linkMatch &&
        linkMatch[1] !== undefined &&
        linkMatch[2] !== undefined
      ) {
        const label = linkMatch[1];
        const href = linkMatch[2];
        const safeHref = sanitizeHref(href);
        if (!safeHref) {
          result.push(label);
        } else {
          const isAnchor = safeHref.startsWith("#");
          result.push(
            <ChakraLink
              key={key}
              href={safeHref}
              color="red.500"
              _dark={{ color: "red.300" }}
              fontWeight={600}
              textDecoration="underline"
              textUnderlineOffset="2px"
              isExternal={!isAnchor}
            >
              {renderInlineSegment(label, `${key}-lbl`)}
            </ChakraLink>,
          );
        }
      } else {
        result.push(token);
      }
    } else if (token.startsWith("`") && token.endsWith("`")) {
      result.push(
        <Code
          key={key}
          fontSize="0.88em"
          px={1.5}
          py={0.5}
          rounded="md"
          colorScheme="gray"
          whiteSpace="pre-wrap"
          wordBreak="break-word"
        >
          {token.slice(1, -1)}
        </Code>,
      );
    } else if (token.startsWith("**") && token.endsWith("**")) {
      result.push(
        <Text as="strong" key={key} fontWeight={700}>
          {renderInlineSegment(token.slice(2, -2), `${key}-b`)}
        </Text>,
      );
    } else if (token.startsWith("*") && token.endsWith("*")) {
      result.push(
        <Text as="em" key={key} fontStyle="italic">
          {renderInlineSegment(token.slice(1, -1), `${key}-i`)}
        </Text>,
      );
    } else if (token.startsWith("$$") && token.endsWith("$$")) {
      result.push(renderMathExpression(token.slice(2, -2), key));
    } else if (token.startsWith("$") && token.endsWith("$")) {
      result.push(renderMathExpression(token.slice(1, -1), key));
    } else if (token.startsWith("http://") || token.startsWith("https://")) {
      // Strip trailing punctuation if any
      const cleanUrl = token.replace(/[.,;)]+$/, "");
      const trailing = token.slice(cleanUrl.length);
      const safeUrl = sanitizeHref(cleanUrl);
      if (safeUrl) {
        result.push(
          <ChakraLink
            key={key}
            href={safeUrl}
            color="rose.500"
            _dark={{ color: "rose.300" }}
            textDecoration="underline"
            textUnderlineOffset="2px"
            wordBreak="break-all"
            isExternal
          >
            {safeUrl}
          </ChakraLink>,
        );
      } else {
        result.push(cleanUrl);
      }
      if (trailing) result.push(trailing);
    } else {
      result.push(token);
    }

    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < normalizedSegment.length) {
    result.push(normalizedSegment.slice(lastIndex));
  }

  return result;
}

interface ListNode {
  ordered: boolean;
  items: {
    content: string;
    children: ListNode[];
  }[];
}

function getIndent(line: string): number {
  const m = /^(\s*)/.exec(line);
  return m?.[1]?.length ?? 0;
}

function parseListLine(
  line: string,
): { indent: number; ordered: boolean; content: string } | null {
  const ulMatch = /^(\s*)[*-]\s+(.+)$/.exec(line);
  if (ulMatch && ulMatch[1] !== undefined && ulMatch[2] !== undefined) {
    return {
      indent: ulMatch[1].length,
      ordered: false,
      content: ulMatch[2],
    };
  }
  const olMatch = /^(\s*)\d+\.\s+(.+)$/.exec(line);
  if (olMatch && olMatch[1] !== undefined && olMatch[2] !== undefined) {
    return {
      indent: olMatch[1].length,
      ordered: true,
      content: olMatch[2],
    };
  }
  return null;
}

function parseListBlock(
  lines: string[],
  startIndex: number,
  baseIndent: number,
): { node: ListNode; nextIndex: number } {
  const firstLine = lines[startIndex] ?? "";
  const first = parseListLine(firstLine)!;
  const node: ListNode = { ordered: first.ordered, items: [] };
  let i = startIndex;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (!line.trim()) {
      break;
    }
    const parsed = parseListLine(line);
    if (!parsed) {
      // Continuation line with deeper indent
      const lastItem = node.items[node.items.length - 1];
      if (getIndent(line) > baseIndent && lastItem) {
        lastItem.content += " " + line.trim();
        i++;
        continue;
      }
      break;
    }
    if (parsed.indent < baseIndent) {
      break;
    }
    if (parsed.indent > baseIndent) {
      const child = parseListBlock(lines, i, parsed.indent);
      const lastItem = node.items[node.items.length - 1];
      if (lastItem) {
        lastItem.children.push(child.node);
      }
      i = child.nextIndex;
      continue;
    }
    if (parsed.ordered !== node.ordered) {
      break;
    }
    node.items.push({ content: parsed.content, children: [] });
    i++;
  }

  return { node, nextIndex: i };
}

function renderListNode(node: ListNode, key: string): React.ReactNode {
  const ListComp = node.ordered ? OrderedList : UnorderedList;
  return (
    <ListComp key={key} spacing={2} pl={5} my={2.5}>
      {node.items.map((item, idx) => (
        <ListItem key={`${key}-li-${idx}`} lineHeight={1.8} maxW="72ch">
          <Text as="span">
            {renderInline(item.content, `${key}-li-${idx}`)}
          </Text>
          {item.children.map((child, cIdx) =>
            renderListNode(child, `${key}-li-${idx}-c${cIdx}`),
          )}
        </ListItem>
      ))}
    </ListComp>
  );
}

function splitTableRow(row: string): string[] {
  const trimmed = row.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

export interface MarkdownGuideRendererProps {
  markdown: string;
}

export const MarkdownGuideRenderer: React.FC<MarkdownGuideRendererProps> = ({
  markdown,
}) => {
  const borderColor = useColorModeValue("gray.200", "gray.700");
  const tableHeaderBg = useColorModeValue("gray.50", "gray.800");
  const tableStripeBg = useColorModeValue("gray.50", "whiteAlpha.50");
  const blockquoteBg = useColorModeValue("gray.50", "whiteAlpha.50");
  const headingColor = useColorModeValue("gray.900", "white");
  const mutedColor = useColorModeValue("gray.600", "gray.400");

  const lines = markdown.split(/\r?\n/);
  const elements: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    const fenceMatch = /^(```|~~~)(.*)$/.exec(trimmed);
    if (fenceMatch && fenceMatch[1]) {
      const fence = fenceMatch[1];
      const lang = (fenceMatch[2] ?? "").trim();
      const codeStart = i;
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith(fence)) {
        codeLines.push(lines[i] ?? "");
        i++;
      }
      if (i < lines.length) i++; // Skip closing fence
      elements.push(
        <MarkdownCodeBlock
          key={`code-${codeStart}`}
          code={codeLines.join("\n")}
          language={lang}
        />,
      );
      continue;
    }

    // Display math block ($$...$$)
    if (trimmed.startsWith("$$")) {
      const mathStart = i;
      let mathExpr = "";
      if (trimmed.endsWith("$$") && trimmed.length > 4) {
        mathExpr = trimmed.slice(2, -2).trim();
        i++;
      } else {
        const mathLines: string[] = [trimmed.slice(2)];
        i++;
        while (i < lines.length) {
          const cur = (lines[i] ?? "").trim();
          if (cur.endsWith("$$")) {
            mathLines.push(cur.slice(0, -2));
            i++;
            break;
          }
          mathLines.push(lines[i] ?? "");
          i++;
        }
        mathExpr = mathLines.join(" ").trim();
      }
      elements.push(
        <Box
          key={`math-${mathStart}`}
          my={4}
          px={4}
          py={3}
          rounded="xl"
          borderWidth="1px"
          borderColor={borderColor}
          bg={tableHeaderBg}
          textAlign="center"
          overflowX="auto"
        >
          {renderMathExpression(mathExpr, `math-block-${mathStart}`)}
        </Box>,
      );
      continue;
    }

    // Horizontal rule
    if (/^---+$/.test(trimmed)) {
      elements.push(
        <Divider key={`hr-${i}`} my={6} borderColor={borderColor} />,
      );
      i++;
      continue;
    }

    // Headings
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch && headingMatch[1] && headingMatch[2]) {
      const level = headingMatch[1].length;
      const rawTitle = headingMatch[2].trim();
      const id = slugifyHeading(rawTitle);

      if (level === 1) {
        elements.push(
          <Heading
            key={`h1-${i}`}
            id={id}
            as="h1"
            fontFamily={outfit.style.fontFamily}
            fontSize={{ base: "2xl", md: "3xl", lg: "4xl" }}
            fontWeight={800}
            lineHeight={1.2}
            color={headingColor}
            mb={4}
            scrollMarginTop="96px"
          >
            {renderInline(rawTitle, `h1-${i}`)}
          </Heading>,
        );
      } else if (level === 2) {
        elements.push(
          <Heading
            key={`h2-${i}`}
            id={id}
            as="h2"
            fontFamily={outfit.style.fontFamily}
            fontSize={{ base: "xl", md: "2xl" }}
            fontWeight={800}
            color={headingColor}
            mt={6}
            mb={3}
            pb={2}
            borderBottomWidth="1px"
            borderColor={borderColor}
            scrollMarginTop="96px"
          >
            {renderInline(rawTitle, `h2-${i}`)}
          </Heading>,
        );
      } else if (level === 3) {
        elements.push(
          <Heading
            key={`h3-${i}`}
            id={id}
            as="h3"
            fontFamily={outfit.style.fontFamily}
            fontSize={{ base: "lg", md: "xl" }}
            fontWeight={700}
            color={headingColor}
            mt={5}
            mb={2}
            scrollMarginTop="96px"
          >
            {renderInline(rawTitle, `h3-${i}`)}
          </Heading>,
        );
      } else {
        elements.push(
          <Heading
            key={`h4-${i}`}
            id={id}
            as="h4"
            fontFamily={outfit.style.fontFamily}
            fontSize="md"
            fontWeight={700}
            color={headingColor}
            mt={4}
            mb={1.5}
            scrollMarginTop="96px"
          >
            {renderInline(rawTitle, `h4-${i}`)}
          </Heading>,
        );
      }
      i++;
      continue;
    }

    // Blockquote / GitHub Alert
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      const startIdx = i;
      while (i < lines.length && (lines[i] ?? "").trim().startsWith(">")) {
        quoteLines.push((lines[i] ?? "").trim().replace(/^>\s?/, ""));
        i++;
      }
      const alertMatch = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]$/i.exec(
        quoteLines[0]?.trim() || "",
      );
      if (alertMatch && alertMatch[1]) {
        const type = alertMatch[1].toUpperCase();
        const status =
          type === "WARNING" || type === "CAUTION"
            ? "warning"
            : type === "TIP"
              ? "success"
              : "info";
        const body = quoteLines.slice(1).join(" ");
        elements.push(
          <Alert
            key={`alert-${startIdx}`}
            status={status}
            variant="left-accent"
            rounded="xl"
            my={4}
            alignItems="flex-start"
          >
            <AlertIcon mt={0.5} />
            <Box fontSize="sm" lineHeight="tall">
              {renderInline(body, `alert-${startIdx}`)}
            </Box>
          </Alert>,
        );
      } else {
        elements.push(
          <Box
            key={`quote-${startIdx}`}
            borderLeftWidth="4px"
            borderColor="red.400"
            bg={blockquoteBg}
            px={4}
            py={3}
            roundedRight="xl"
            my={4}
            color={mutedColor}
            fontSize="sm"
            lineHeight="tall"
          >
            {renderInline(quoteLines.join(" "), `quote-${startIdx}`)}
          </Box>,
        );
      }
      continue;
    }

    // Markdown Table
    if (
      trimmed.startsWith("|") &&
      i + 1 < lines.length &&
      /^\|[\s:|-]+\|?$/.test((lines[i + 1] ?? "").trim())
    ) {
      const tableStart = i;
      const headers = splitTableRow(line);
      i += 2; // Skip header & separator
      const rows: string[][] = [];
      while (i < lines.length && (lines[i] ?? "").trim().startsWith("|")) {
        rows.push(splitTableRow(lines[i] ?? ""));
        i++;
      }
      elements.push(
        <TableContainer
          key={`table-${tableStart}`}
          my={5}
          borderWidth="1px"
          borderColor={borderColor}
          rounded="xl"
          overflowX="auto"
        >
          <Table size="sm" variant="simple">
            <Thead bg={tableHeaderBg}>
              <Tr>
                {headers.map((h, hIdx) => (
                  <Th
                    key={`th-${tableStart}-${hIdx}`}
                    py={3}
                    fontSize="xs"
                    textTransform="none"
                    letterSpacing="normal"
                    fontWeight={700}
                    whiteSpace="normal"
                  >
                    {renderInline(h, `th-${tableStart}-${hIdx}`)}
                  </Th>
                ))}
              </Tr>
            </Thead>
            <Tbody>
              {rows.map((row, rIdx) => (
                <Tr
                  key={`tr-${tableStart}-${rIdx}`}
                  bg={rIdx % 2 === 1 ? tableStripeBg : undefined}
                >
                  {headers.map((_, cIdx) => (
                    <Td
                      key={`td-${tableStart}-${rIdx}-${cIdx}`}
                      py={3.5}
                      px={4}
                      fontSize="sm"
                      lineHeight={1.65}
                      whiteSpace="normal"
                      verticalAlign="top"
                      minW={cIdx === 0 ? "120px" : "180px"}
                    >
                      {renderInline(
                        row[cIdx] ?? "",
                        `td-${tableStart}-${rIdx}-${cIdx}`,
                      )}
                    </Td>
                  ))}
                </Tr>
              ))}
            </Tbody>
          </Table>
        </TableContainer>,
      );
      continue;
    }

    // Lists
    const listStart = parseListLine(line);
    if (listStart) {
      const startIdx = i;
      const { node, nextIndex } = parseListBlock(lines, i, listStart.indent);
      elements.push(renderListNode(node, `list-${startIdx}`));
      i = nextIndex;
      continue;
    }

    // Paragraph (collect contiguous non-empty, non-block lines)
    const paraLines: string[] = [];
    const paraStart = i;
    while (i < lines.length) {
      const cur = lines[i] ?? "";
      const curTrimmed = cur.trim();
      if (
        !curTrimmed ||
        /^(```|~~~)/.test(curTrimmed) ||
        curTrimmed.startsWith("$$") ||
        /^---+$/.test(curTrimmed) ||
        /^#{1,4}\s+/.test(curTrimmed) ||
        curTrimmed.startsWith(">") ||
        parseListLine(cur) ||
        (curTrimmed.startsWith("|") &&
          i + 1 < lines.length &&
          /^\|[\s:|-]+\|?$/.test((lines[i + 1] ?? "").trim()))
      ) {
        break;
      }
      paraLines.push(curTrimmed);
      i++;
    }

    if (paraLines.length > 0) {
      elements.push(
        <Text key={`p-${paraStart}`} my={3.5} lineHeight={1.8} maxW="72ch">
          {renderInline(paraLines.join(" "), `p-${paraStart}`)}
        </Text>,
      );
    } else {
      i++;
    }
  }

  return (
    <Box
      fontSize={{ base: "15px", md: "16px" }}
      lineHeight={1.75}
      sx={{
        "& > h1:first-of-type": { mt: 0 },
      }}
    >
      {elements}
    </Box>
  );
};
