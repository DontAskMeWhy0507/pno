export type AnkiQueue =
  | "New"
  | "Learning"
  | "Review"
  | "DayLearn"
  | "Suspended"
  | "UserBuried"
  | "SchedBuried"
  | "PreviewRepeat";

export type AnkiCardType = "New" | "Learning" | "Review" | "Relearning";

export interface SearchableAnkiCardRating {
  daysAgo: number;
  rating: 1 | 2 | 3 | 4;
}

export interface SearchableAnkiCard {
  deckTitle: string;
  tags: readonly string[];
  queue: AnkiQueue;
  cardType: AnkiCardType;
  interval: number;
  lapses: number;
  easeFactor: number;
  reps: number;
  dueDaysFromToday: number;
  addedDaysAgo: number;
  frontText?: string;
  backText?: string;
  recentRatings?: ReadonlyArray<SearchableAnkiCardRating>;
}

export type AnkiPropName = "ivl" | "lapses" | "ease" | "reps" | "due";
export type AnkiPropOperator = "=" | "==" | "!=" | "<" | "<=" | ">" | ">=";

export type AnkiSearchNode =
  | { type: "all" }
  | { type: "and"; children: AnkiSearchNode[] }
  | { type: "or"; children: AnkiSearchNode[] }
  | { type: "not"; child: AnkiSearchNode }
  | { type: "deck"; value: string }
  | { type: "tag"; value: string }
  | { type: "is"; state: string }
  | { type: "prop"; prop: AnkiPropName; op: AnkiPropOperator; value: number }
  | { type: "rated"; days: number; rating?: 1 | 2 | 3 | 4 }
  | { type: "added"; days: number }
  | { type: "text"; value: string };

type Token =
  | { kind: "LPAREN" }
  | { kind: "RPAREN" }
  | { kind: "NOT" }
  | { kind: "OR" }
  | { kind: "AND" }
  | { kind: "QUOTED"; value: string }
  | { kind: "TERM"; value: string };

function tokenize(query: string): Token[] {
  const tokens: Token[] = [];
  const len = query.length;
  let i = 0;

  while (i < len) {
    const ch = query[i]!;

    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    if (ch === "(") {
      tokens.push({ kind: "LPAREN" });
      i++;
      continue;
    }

    if (ch === ")") {
      tokens.push({ kind: "RPAREN" });
      i++;
      continue;
    }

    if (ch === "-") {
      const next = query[i + 1];
      if (next !== undefined && !/\s/.test(next) && next !== ")") {
        tokens.push({ kind: "NOT" });
        i++;
        continue;
      }
      tokens.push({ kind: "TERM", value: "-" });
      i++;
      continue;
    }

    if (ch === '"') {
      i++;
      let value = "";
      while (i < len && query[i] !== '"') {
        if (query[i] === "\\" && i + 1 < len) {
          i++;
          value += query[i]!;
        } else {
          value += query[i]!;
        }
        i++;
      }
      if (i < len && query[i] === '"') i++;
      tokens.push({ kind: "QUOTED", value });
      continue;
    }

    // Read an unquoted term, seamlessly consuming any inline quoted segment (e.g. deck:"My Deck::Sub Deck")
    let value = "";
    let hadQuote = false;
    while (i < len) {
      const c = query[i]!;
      if (/\s/.test(c) || c === "(" || c === ")") break;
      if (c === '"') {
        hadQuote = true;
        i++;
        while (i < len && query[i] !== '"') {
          if (query[i] === "\\" && i + 1 < len) {
            i++;
            value += query[i]!;
          } else {
            value += query[i]!;
          }
          i++;
        }
        if (i < len && query[i] === '"') i++;
      } else {
        value += c;
        i++;
      }
    }

    if (!hadQuote && value.toUpperCase() === "OR") {
      tokens.push({ kind: "OR" });
    } else if (!hadQuote && value.toUpperCase() === "AND") {
      tokens.push({ kind: "AND" });
    } else if (value.length > 0) {
      tokens.push({ kind: "TERM", value });
    }
  }

  return tokens;
}

const PROP_REGEX =
  /^prop:(ivl|lapses|ease|reps|due)(<=|>=|!=|==|=|<|>)(-?\d+(?:\.\d+)?)$/i;
const RATED_REGEX = /^rated:(\d+)(?::([1-4]))?$/i;
const ADDED_REGEX = /^added:(\d+)$/i;

function parseTermToken(term: string): AnkiSearchNode {
  const lower = term.toLowerCase();

  if (lower.startsWith("deck:")) {
    return { type: "deck", value: term.slice(5) };
  }

  if (lower.startsWith("tag:")) {
    return { type: "tag", value: term.slice(4) };
  }

  if (lower.startsWith("is:")) {
    return { type: "is", state: lower.slice(3) };
  }

  const propMatch = PROP_REGEX.exec(term);
  if (propMatch) {
    const prop = propMatch[1]!.toLowerCase() as AnkiPropName;
    const op = propMatch[2]! as AnkiPropOperator;
    const value = Number(propMatch[3]!);
    if (Number.isFinite(value)) {
      return { type: "prop", prop, op, value };
    }
  }

  const ratedMatch = RATED_REGEX.exec(term);
  if (ratedMatch) {
    const days = Number(ratedMatch[1]!);
    const rating = ratedMatch[2]
      ? (Number(ratedMatch[2]) as 1 | 2 | 3 | 4)
      : undefined;
    if (Number.isFinite(days)) {
      return rating !== undefined
        ? { type: "rated", days, rating }
        : { type: "rated", days };
    }
  }

  const addedMatch = ADDED_REGEX.exec(term);
  if (addedMatch) {
    const days = Number(addedMatch[1]!);
    if (Number.isFinite(days)) {
      return { type: "added", days };
    }
  }

  return { type: "text", value: term };
}

/**
 * Parses an Anki search query string into a reusable AST.
 * Supports `deck:`, `tag:`, `is:`, `prop:`, `rated:`, `added:`,
 * negation (`-`), `OR`, parentheses, and quoted text phrases.
 */
export function parseAnkiSearchQuery(query: string): AnkiSearchNode {
  const trimmed = query.trim();
  if (!trimmed) return { type: "all" };

  const tokens = tokenize(trimmed);
  if (tokens.length === 0) return { type: "all" };

  let pos = 0;

  const peek = (): Token | undefined => tokens[pos];
  const consume = (): Token | undefined => tokens[pos++];

  function parseAnd(): AnkiSearchNode {
    const children: AnkiSearchNode[] = [];

    while (pos < tokens.length) {
      const tok = peek();
      if (!tok || tok.kind === "RPAREN") break;
      if (tok.kind === "AND") {
        consume();
        continue;
      }
      if (tok.kind === "OR") {
        // Stray leading OR -> treat as literal text
        consume();
        children.push({ type: "text", value: "OR" });
        continue;
      }
      const node = parseOr();
      if (node) {
        children.push(node);
      }
    }

    if (children.length === 0) return { type: "all" };
    if (children.length === 1) return children[0]!;
    return { type: "and", children };
  }

  function parseOr(): AnkiSearchNode | null {
    const first = parseUnary();
    if (!first) return null;

    const branches: AnkiSearchNode[] = [first];
    while (peek()?.kind === "OR") {
      consume();
      const next = parseUnary();
      if (next) {
        branches.push(next);
      }
    }

    if (branches.length === 1) return branches[0]!;
    return { type: "or", children: branches };
  }

  function parseUnary(): AnkiSearchNode | null {
    if (peek()?.kind === "NOT") {
      consume();
      const child = parseUnary();
      if (!child) return null;
      return { type: "not", child };
    }
    return parsePrimary();
  }

  function parsePrimary(): AnkiSearchNode | null {
    const tok = peek();
    if (!tok) return null;

    if (tok.kind === "LPAREN") {
      consume();
      const inner = parseAnd();
      if (peek()?.kind === "RPAREN") {
        consume();
      }
      return inner;
    }

    if (tok.kind === "QUOTED") {
      consume();
      return { type: "text", value: tok.value };
    }

    if (tok.kind === "TERM") {
      consume();
      return parseTermToken(tok.value);
    }

    return null;
  }

  const root = parseAnd();
  return root;
}

function normalizeHierarchy(raw: string): string {
  return raw
    .split("::")
    .map((segment) => segment.trim().toLowerCase())
    .filter((segment) => segment.length > 0)
    .join("::");
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchesWildcard(candidate: string, pattern: string): boolean {
  const regexStr =
    "^" + pattern.split("*").map(escapeRegExp).join(".*") + "$";
  return new RegExp(regexStr, "i").test(candidate);
}

function matchesHierarchyPrefix(candidateRaw: string, queryRaw: string): boolean {
  const candidate = normalizeHierarchy(candidateRaw);
  const query = normalizeHierarchy(queryRaw);
  if (!query) return false;
  if (query.includes("*")) {
    return matchesWildcard(candidate, query);
  }
  return candidate === query || candidate.startsWith(`${query}::`);
}

function compareNumeric(
  lhs: number,
  op: AnkiPropOperator,
  rhs: number,
): boolean {
  switch (op) {
    case "=":
    case "==":
      return lhs === rhs;
    case "!=":
      return lhs !== rhs;
    case "<":
      return lhs < rhs;
    case "<=":
      return lhs <= rhs;
    case ">":
      return lhs > rhs;
    case ">=":
      return lhs >= rhs;
  }
}

function evaluateNode(card: SearchableAnkiCard, node: AnkiSearchNode): boolean {
  switch (node.type) {
    case "all":
      return true;

    case "and":
      for (const child of node.children) {
        if (!evaluateNode(card, child)) return false;
      }
      return true;

    case "or":
      for (const child of node.children) {
        if (evaluateNode(card, child)) return true;
      }
      return false;

    case "not":
      return !evaluateNode(card, node.child);

    case "deck":
      return matchesHierarchyPrefix(card.deckTitle, node.value);

    case "tag": {
      const q = node.value.trim().toLowerCase();
      if (q === "none") {
        return card.tags.length === 0;
      }
      for (const tag of card.tags) {
        if (matchesHierarchyPrefix(tag, q)) return true;
      }
      return false;
    }

    case "is": {
      switch (node.state) {
        case "new":
          return card.queue === "New";
        case "learn":
          return card.queue === "Learning" || card.queue === "DayLearn";
        case "relearn":
          return card.cardType === "Relearning";
        case "review":
          return card.queue === "Review";
        case "due":
          return (
            (card.queue === "Review" ||
              card.queue === "Learning" ||
              card.queue === "DayLearn" ||
              card.queue === "PreviewRepeat") &&
            card.dueDaysFromToday <= 0
          );
        case "buried":
          return (
            card.queue === "SchedBuried" || card.queue === "UserBuried"
          );
        case "buried-sibling":
        case "sched-buried":
          return card.queue === "SchedBuried";
        case "buried-manually":
        case "user-buried":
          return card.queue === "UserBuried";
        case "suspended":
          return card.queue === "Suspended";
        case "leech":
          return card.tags.some((t) => t.trim().toLowerCase() === "leech");
        default:
          return false;
      }
    }

    case "prop": {
      let lhs: number;
      switch (node.prop) {
        case "ivl":
          lhs = card.interval;
          break;
        case "lapses":
          lhs = card.lapses;
          break;
        case "ease":
          lhs = node.value > 100 ? card.easeFactor : card.easeFactor / 1000;
          break;
        case "reps":
          lhs = card.reps;
          break;
        case "due":
          lhs = card.dueDaysFromToday;
          break;
      }
      return compareNumeric(lhs, node.op, node.value);
    }

    case "rated": {
      const ratings = card.recentRatings;
      if (!ratings || ratings.length === 0 || node.days <= 0) return false;
      for (const entry of ratings) {
        if (
          entry.daysAgo >= 0 &&
          entry.daysAgo < node.days &&
          (node.rating === undefined || entry.rating === node.rating)
        ) {
          return true;
        }
      }
      return false;
    }

    case "added":
      return (
        node.days > 0 && card.addedDaysAgo >= 0 && card.addedDaysAgo < node.days
      );

    case "text": {
      const needle = node.value.toLowerCase();
      if (!needle) return true;
      const front = (card.frontText ?? "").toLowerCase();
      const back = (card.backText ?? "").toLowerCase();
      return front.includes(needle) || back.includes(needle);
    }
  }
}

/**
 * Evaluates an Anki search query (raw string or pre-parsed AST) against a card.
 */
export function matchesAnkiSearchQuery(
  card: SearchableAnkiCard,
  queryOrAst: string | AnkiSearchNode,
): boolean {
  const ast =
    typeof queryOrAst === "string"
      ? parseAnkiSearchQuery(queryOrAst)
      : queryOrAst;
  return evaluateNode(card, ast);
}
