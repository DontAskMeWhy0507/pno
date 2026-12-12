export interface PortableTextSeedSpan {
  _type: "span";
  _key: string;
  text: string;
  marks: string[];
}

export interface PortableTextSeedMarkDef {
  _key: string;
  _type: "link";
  href: string;
  openInNewTab?: boolean;
}

export interface PortableTextSeedTextBlock {
  _type: "block";
  _key: string;
  style: "normal" | "h1" | "h2" | "h3" | "h4" | "blockquote";
  listItem?: "bullet" | "number";
  level?: number;
  markDefs: PortableTextSeedMarkDef[];
  children: PortableTextSeedSpan[];
}

export interface PortableTextSeedCodeBlock {
  _type: "codeBlock";
  _key: string;
  language?: string;
  filename?: string;
  code: string;
}

export interface PortableTextSeedCalloutBlock {
  _type: "callout";
  _key: string;
  tone: "info" | "tip" | "warning";
  title?: string;
  text: string;
}

export interface PortableTextSeedTableRow {
  _type: "tableRow";
  _key: string;
  cells: string[];
}

export interface PortableTextSeedTableBlock {
  _type: "simpleTable";
  _key: string;
  rows: PortableTextSeedTableRow[];
}

export type PortableTextSeedBlock =
  | PortableTextSeedTextBlock
  | PortableTextSeedCodeBlock
  | PortableTextSeedCalloutBlock
  | PortableTextSeedTableBlock;

type KeyGenerator = (prefix: string) => string;

function createKeyGenerator(): KeyGenerator {
  let counter = 0;
  return (prefix: string) => {
    counter += 1;
    return `${prefix}_${counter}`;
  };
}

function sameMarks(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function pushSpan(
  spans: PortableTextSeedSpan[],
  text: string,
  marks: string[],
  nextKey: KeyGenerator,
): void {
  if (!text) return;
  const last = spans[spans.length - 1];
  if (last && sameMarks(last.marks, marks)) {
    last.text += text;
    return;
  }
  spans.push({
    _type: "span",
    _key: nextKey("spn"),
    text,
    marks: [...marks],
  });
}

function findClosingDelimiter(
  text: string,
  start: number,
  delimiter: string,
): number {
  let i = start;
  while (i < text.length) {
    if (text[i] === "\\") {
      i += 2;
      continue;
    }
    if (text.startsWith(delimiter, i)) {
      if (delimiter.length === 1 && text[i + 1] === delimiter) {
        i += 2;
        continue;
      }
      const prev = text[i - 1] ?? "";
      if (i > start && !/\s/.test(prev)) {
        return i;
      }
    }
    i += 1;
  }
  return -1;
}

function findClosingUnderscore(text: string, start: number): number {
  let i = start;
  while (i < text.length) {
    if (text[i] === "\\") {
      i += 2;
      continue;
    }
    if (text[i] === "_" && text[i + 1] !== "_") {
      const prev = text[i - 1] ?? "";
      const next = text[i + 1] ?? "";
      if (i > start && !/\s/.test(prev) && !/[A-Za-z0-9]/.test(next)) {
        return i;
      }
    }
    i += 1;
  }
  return -1;
}

interface ParsedLinkMatch {
  label: string;
  href: string;
  endIndex: number;
}

function tryParseMarkdownLink(
  text: string,
  start: number,
): ParsedLinkMatch | null {
  if (text[start] !== "[") return null;

  let i = start + 1;
  let bracketDepth = 1;
  while (i < text.length && bracketDepth > 0) {
    if (text[i] === "\\") {
      i += 2;
      continue;
    }
    if (text[i] === "[") {
      bracketDepth += 1;
    } else if (text[i] === "]") {
      bracketDepth -= 1;
      if (bracketDepth === 0) break;
    }
    i += 1;
  }

  if (bracketDepth !== 0 || text[i] !== "]") return null;
  const label = text.slice(start + 1, i);
  if (text[i + 1] !== "(") return null;

  let j = i + 2;
  let parenDepth = 1;
  while (j < text.length && parenDepth > 0) {
    if (text[j] === "\\") {
      j += 2;
      continue;
    }
    if (text[j] === "(") {
      parenDepth += 1;
    } else if (text[j] === ")") {
      parenDepth -= 1;
      if (parenDepth === 0) break;
    }
    j += 1;
  }

  if (parenDepth !== 0 || text[j] !== ")") return null;
  const href = text.slice(i + 2, j).trim();
  if (!href) return null;

  return {
    label,
    href,
    endIndex: j + 1,
  };
}

function parseInlineTokens(
  text: string,
  activeMarks: string[],
  spans: PortableTextSeedSpan[],
  markDefs: PortableTextSeedMarkDef[],
  nextKey: KeyGenerator,
): void {
  let pos = 0;

  while (pos < text.length) {
    const ch = text[pos];
    if (ch === undefined) break;

    if (ch === "\\" && pos + 1 < text.length) {
      pushSpan(spans, text[pos + 1] ?? "", activeMarks, nextKey);
      pos += 2;
      continue;
    }

    if (ch === "`") {
      const closeIdx = text.indexOf("`", pos + 1);
      if (closeIdx > pos + 1) {
        const codeText = text.slice(pos + 1, closeIdx);
        pushSpan(spans, codeText, [...activeMarks, "code"], nextKey);
        pos = closeIdx + 1;
        continue;
      }
    }

    if (ch === "[") {
      const link = tryParseMarkdownLink(text, pos);
      if (link) {
        const markKey = nextKey("lnk");
        markDefs.push({
          _key: markKey,
          _type: "link",
          href: link.href,
          openInNewTab: /^https?:\/\//i.test(link.href),
        });
        parseInlineTokens(
          link.label,
          [...activeMarks, markKey],
          spans,
          markDefs,
          nextKey,
        );
        pos = link.endIndex;
        continue;
      }
    }

    if (text.startsWith("**", pos) || text.startsWith("__", pos)) {
      const delim = text.slice(pos, pos + 2);
      const nextChar = text[pos + 2] ?? "";
      if (nextChar && !/\s/.test(nextChar)) {
        const closeIdx = findClosingDelimiter(text, pos + 2, delim);
        if (closeIdx > pos + 2) {
          parseInlineTokens(
            text.slice(pos + 2, closeIdx),
            [...activeMarks, "strong"],
            spans,
            markDefs,
            nextKey,
          );
          pos = closeIdx + 2;
          continue;
        }
      }
    }

    if (text.startsWith("~~", pos)) {
      const nextChar = text[pos + 2] ?? "";
      if (nextChar && !/\s/.test(nextChar)) {
        const closeIdx = findClosingDelimiter(text, pos + 2, "~~");
        if (closeIdx > pos + 2) {
          parseInlineTokens(
            text.slice(pos + 2, closeIdx),
            [...activeMarks, "strike-through"],
            spans,
            markDefs,
            nextKey,
          );
          pos = closeIdx + 2;
          continue;
        }
      }
    }

    if (ch === "*" && text[pos + 1] !== "*") {
      const nextChar = text[pos + 1] ?? "";
      if (nextChar && !/\s/.test(nextChar)) {
        const closeIdx = findClosingDelimiter(text, pos + 1, "*");
        if (closeIdx > pos + 1) {
          parseInlineTokens(
            text.slice(pos + 1, closeIdx),
            [...activeMarks, "em"],
            spans,
            markDefs,
            nextKey,
          );
          pos = closeIdx + 1;
          continue;
        }
      }
    }

    if (ch === "_" && text[pos + 1] !== "_") {
      const prevChar = text[pos - 1] ?? "";
      const nextChar = text[pos + 1] ?? "";
      if (
        !/[A-Za-z0-9]/.test(prevChar) &&
        nextChar &&
        !/\s/.test(nextChar)
      ) {
        const closeIdx = findClosingUnderscore(text, pos + 1);
        if (closeIdx > pos + 1) {
          parseInlineTokens(
            text.slice(pos + 1, closeIdx),
            [...activeMarks, "em"],
            spans,
            markDefs,
            nextKey,
          );
          pos = closeIdx + 1;
          continue;
        }
      }
    }

    const nextSpecial = text.slice(pos + 1).search(/[\\`[*_~]/);
    if (nextSpecial === -1) {
      pushSpan(spans, text.slice(pos), activeMarks, nextKey);
      break;
    }

    pushSpan(spans, text.slice(pos, pos + 1 + nextSpecial), activeMarks, nextKey);
    pos += 1 + nextSpecial;
  }
}

function parseInline(
  text: string,
  nextKey: KeyGenerator,
): { children: PortableTextSeedSpan[]; markDefs: PortableTextSeedMarkDef[] } {
  const normalized = text.replace(/<br\s*\/?>/gi, "\n");
  const spans: PortableTextSeedSpan[] = [];
  const markDefs: PortableTextSeedMarkDef[] = [];
  parseInlineTokens(normalized, [], spans, markDefs, nextKey);

  if (spans.length === 0) {
    spans.push({
      _type: "span",
      _key: nextKey("spn"),
      text: "",
      marks: [],
    });
  }

  return { children: spans, markDefs };
}

function stripInlineMarkdown(text: string): string {
  const { children } = parseInline(text, () => "tmp");
  return children.map((span) => span.text).join("").trim();
}

function isHorizontalRule(line: string): boolean {
  return /^(-{3,}|\*{3,}|_{3,})\s*$/.test(line.trim());
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return false;
  return /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(trimmed);
}

function splitTableRowCells(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);

  const rawCells: string[] = [];
  let current = "";
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] === "\\" && trimmed[i + 1] === "|") {
      current += "|";
      i += 1;
      continue;
    }
    if (trimmed[i] === "|") {
      rawCells.push(current);
      current = "";
      continue;
    }
    current += trimmed[i] ?? "";
  }
  rawCells.push(current);

  return rawCells.map((cell) =>
    stripInlineMarkdown(cell.replace(/<br\s*\/?>/gi, "\n"))
      .split("\n")
      .map((line) => line.replace(/[ \t]+/g, " ").trim())
      .join("\n")
      .trim(),
  );
}

function parseCodeFenceHeader(info: string): {
  language?: string;
  filename?: string;
} {
  const trimmed = info.trim();
  if (!trimmed) return {};

  const parts = trimmed.split(/\s+/);
  const language = parts[0]?.trim() || undefined;
  let filename: string | undefined;

  for (const part of parts.slice(1)) {
    const match = /^(?:filename|title)=(?:"([^"]+)"|'([^']+)'|(\S+))$/.exec(
      part,
    );
    if (match) {
      filename = match[1] || match[2] || match[3];
    }
  }

  return {
    ...(language ? { language } : {}),
    ...(filename ? { filename } : {}),
  };
}

function resolveCalloutTone(tag: string): {
  tone: "info" | "tip" | "warning";
  title: string;
} {
  const upper = tag.toUpperCase();
  if (upper === "TIP") return { tone: "tip", title: "Tip" };
  if (upper === "WARNING" || upper === "CAUTION") {
    return {
      tone: "warning",
      title: upper === "CAUTION" ? "Caution" : "Warning",
    };
  }
  if (upper === "IMPORTANT") return { tone: "info", title: "Important" };
  return { tone: "info", title: "Note" };
}

function isBlockStarter(lines: string[], index: number): boolean {
  const line = lines[index] ?? "";
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (isHorizontalRule(trimmed)) return true;
  if (trimmed.startsWith("```")) return true;
  if (/^#{1,4}\s+/.test(trimmed)) return true;
  if (/^\s*>/.test(line)) return true;
  if (/^\s*([*+-]|\d+\.)\s+/.test(line)) return true;
  const nextLine = lines[index + 1];
  if (
    line.includes("|") &&
    nextLine !== undefined &&
    isTableSeparatorLine(nextLine)
  ) {
    return true;
  }
  return false;
}

export function markdownToPortableText(
  markdown: string,
): PortableTextSeedBlock[] {
  if (!markdown || !markdown.trim()) {
    return [];
  }

  const nextKey = createKeyGenerator();
  const lines = markdown.split(/\r?\n/);
  const blocks: PortableTextSeedBlock[] = [];

  let i = 0;
  while (i < lines.length) {
    const rawLine = lines[i] ?? "";
    const trimmed = rawLine.trim();

    if (!trimmed || isHorizontalRule(trimmed)) {
      i += 1;
      continue;
    }

    // 1. Fenced code block
    const fenceMatch = /^```(.*)$/.exec(trimmed);
    if (fenceMatch) {
      const header = parseCodeFenceHeader(fenceMatch[1] ?? "");
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length) {
        const codeLine = lines[i] ?? "";
        if (/^```\s*$/.test(codeLine.trim())) {
          i += 1;
          break;
        }
        codeLines.push(codeLine);
        i += 1;
      }

      blocks.push({
        _type: "codeBlock",
        _key: nextKey("code"),
        ...header,
        code: codeLines.join("\n"),
      });
      continue;
    }

    // 2. Headings h1..h4
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch && headingMatch[1] && headingMatch[2]) {
      const level = headingMatch[1].length;
      const style: PortableTextSeedTextBlock["style"] =
        level === 1 ? "h1" : level === 2 ? "h2" : level === 3 ? "h3" : "h4";
      const { children, markDefs } = parseInline(headingMatch[2].trim(), nextKey);
      blocks.push({
        _type: "block",
        _key: nextKey("blk"),
        style,
        markDefs,
        children,
      });
      i += 1;
      continue;
    }

    // 3. Blockquotes & GitHub-style Callouts (> [!NOTE] ...)
    if (/^\s*>/.test(rawLine)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i] ?? "")) {
        const stripped = (lines[i] ?? "").replace(/^\s*>\s?/, "");
        quoteLines.push(stripped);
        i += 1;
      }

      const firstQuoteLine = (quoteLines[0] ?? "").trim();
      const alertMatch =
        /^\[!(NOTE|TIP|WARNING|IMPORTANT|CAUTION)\]\s*(.*)$/i.exec(
          firstQuoteLine,
        );
      if (alertMatch && alertMatch[1]) {
        const { tone, title } = resolveCalloutTone(alertMatch[1]);
        const bodyParts = [
          (alertMatch[2] ?? "").trim(),
          ...quoteLines.slice(1).map((l) => l.trim()),
        ].filter(Boolean);
        blocks.push({
          _type: "callout",
          _key: nextKey("call"),
          tone,
          title,
          text: stripInlineMarkdown(bodyParts.join("\n")),
        });
        continue;
      }

      const text = quoteLines.map((l) => l.trim()).filter(Boolean).join(" ");
      const { children, markDefs } = parseInline(text, nextKey);
      blocks.push({
        _type: "block",
        _key: nextKey("blk"),
        style: "blockquote",
        markDefs,
        children,
      });
      continue;
    }

    // 4. Markdown table
    const nextLine = lines[i + 1];
    if (
      rawLine.includes("|") &&
      nextLine !== undefined &&
      isTableSeparatorLine(nextLine)
    ) {
      const rows: PortableTextSeedTableRow[] = [];
      rows.push({
        _type: "tableRow",
        _key: nextKey("row"),
        cells: splitTableRowCells(rawLine),
      });
      i += 2; // Skip header and separator

      while (i < lines.length) {
        const rowLine = lines[i] ?? "";
        if (!rowLine.trim() || !rowLine.includes("|")) {
          break;
        }
        rows.push({
          _type: "tableRow",
          _key: nextKey("row"),
          cells: splitTableRowCells(rowLine),
        });
        i += 1;
      }

      blocks.push({
        _type: "simpleTable",
        _key: nextKey("tbl"),
        rows,
      });
      continue;
    }

    // 5. Bullet & Numbered Lists
    const bulletMatch = /^(\s*)([*+-])\s+(.+)$/.exec(rawLine);
    const orderedMatch = /^(\s*)(\d+)\.\s+(.+)$/.exec(rawLine);
    const listMatch = bulletMatch || orderedMatch;
    if (listMatch && listMatch[1] !== undefined && listMatch[3] !== undefined) {
      const listItem: "bullet" | "number" = bulletMatch ? "bullet" : "number";
      const indent = listMatch[1].replace(/\t/g, "  ").length;
      const level = Math.min(5, Math.floor(indent / 2) + 1);
      const itemLines = [listMatch[3].trim()];
      i += 1;

      while (i < lines.length) {
        const contLine = lines[i] ?? "";
        const contTrimmed = contLine.trim();
        if (!contTrimmed) break;
        if (isBlockStarter(lines, i)) break;
        if (/^\s+/.test(contLine)) {
          itemLines.push(contTrimmed);
          i += 1;
          continue;
        }
        break;
      }

      const { children, markDefs } = parseInline(itemLines.join(" "), nextKey);
      blocks.push({
        _type: "block",
        _key: nextKey("blk"),
        style: "normal",
        listItem,
        level,
        markDefs,
        children,
      });
      continue;
    }

    // 6. Standard paragraph
    const paraLines = [trimmed];
    i += 1;
    while (i < lines.length && !isBlockStarter(lines, i)) {
      const nextParaLine = (lines[i] ?? "").trim();
      if (!nextParaLine) break;
      paraLines.push(nextParaLine);
      i += 1;
    }

    const { children, markDefs } = parseInline(paraLines.join(" "), nextKey);
    blocks.push({
      _type: "block",
      _key: nextKey("blk"),
      style: "normal",
      markDefs,
      children,
    });
  }

  return blocks;
}
