export interface RenderCardOptions {
  qfmt: string;                          // Front template
  afmt: string;                          // Back template
  fields: Record<string, string>;        // Field name -> content
  clozeOrdinal?: number;                 // e.g. 1 for c1, 2 for c2
  mediaUrlPrefix?: string;               // e.g. "/api/anki/media/setId"
}

export interface RenderedCard {
  questionHtml: string;
  answerHtml: string;
  audioFiles: string[];
  imageFiles: string[];
}

export function extractClozeOrdinals(text: string): number[] {
  const ordinals = new Set<number>();
  const regex = /\{\{c(\d+)::/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    if (match[1]) {
      const num = parseInt(match[1], 10);
      if (!isNaN(num)) {
        ordinals.add(num);
      }
    }
  }
  return Array.from(ordinals).sort((a, b) => a - b);
}

function renderCloze(text: string, targetOrdinal: number, isBack: boolean): string {
  // Brace-aware parser supporting multiline cloze text and nested `{...}` (e.g. LaTeX `\frac{1}{2}`)
  let out = "";
  let i = 0;
  while (i < text.length) {
    const openMatch = text.slice(i).match(/^\{\{c(\d+)::/);
    if (!openMatch) {
      out += text[i];
      i += 1;
      continue;
    }

    const ord = parseInt(openMatch[1]!, 10);
    const bodyStart = i + openMatch[0].length;
    let j = bodyStart;
    let depth = 2; // inside `{{`
    let closeEnd = -1;
    let hintSep = -1;

    while (j < text.length) {
      if (text[j] === "{" && text[j + 1] === "{") {
        depth += 2;
        j += 2;
        continue;
      }
      if (text[j] === "}" && text[j + 1] === "}") {
        if (depth === 2) {
          closeEnd = j;
          break;
        }
        depth = Math.max(2, depth - 2);
        j += 2;
        continue;
      }
      if (text[j] === "{" ) {
        depth += 1;
      } else if (text[j] === "}" && depth > 2) {
        depth -= 1;
      } else if (
        depth === 2 &&
        hintSep === -1 &&
        text[j] === ":" &&
        text[j + 1] === ":"
      ) {
        hintSep = j;
      }
      j += 1;
    }

    if (closeEnd === -1) {
      out += text[i];
      i += 1;
      continue;
    }

    const content =
      hintSep !== -1 ? text.slice(bodyStart, hintSep) : text.slice(bodyStart, closeEnd);
    const hint =
      hintSep !== -1 ? text.slice(hintSep + 2, closeEnd) : undefined;

    if (ord === targetOrdinal) {
      if (isBack) {
        out += `<span class="cloze anki-cloze">${content}</span>`;
      } else {
        out += `<span class="cloze anki-cloze">${hint ? `[${hint}]` : "[...]"}</span>`;
      }
    } else {
      out += content;
    }

    i = closeEnd + 2;
  }
  return out;
}

function extractActiveClozeAnswers(text: string, targetOrdinal: number): string {
  const answers: string[] = [];
  let i = 0;
  while (i < text.length) {
    const openMatch = text.slice(i).match(/^\{\{c(\d+)::/);
    if (!openMatch) {
      i += 1;
      continue;
    }
    const ord = parseInt(openMatch[1]!, 10);
    const bodyStart = i + openMatch[0].length;
    let j = bodyStart;
    let depth = 2;
    let closeEnd = -1;
    let hintSep = -1;
    while (j < text.length) {
      if (text[j] === "{" && text[j + 1] === "{") {
        depth += 2;
        j += 2;
        continue;
      }
      if (text[j] === "}" && text[j + 1] === "}") {
        if (depth === 2) {
          closeEnd = j;
          break;
        }
        depth = Math.max(2, depth - 2);
        j += 2;
        continue;
      }
      if (text[j] === "{") depth += 1;
      else if (text[j] === "}" && depth > 2) depth -= 1;
      else if (depth === 2 && hintSep === -1 && text[j] === ":" && text[j + 1] === ":") {
        hintSep = j;
      }
      j += 1;
    }
    if (closeEnd === -1) {
      i += 1;
      continue;
    }
    if (ord === targetOrdinal) {
      const content =
        hintSep !== -1 ? text.slice(bodyStart, hintSep) : text.slice(bodyStart, closeEnd);
      answers.push(content);
    }
    i = closeEnd + 2;
  }
  return answers.join(" ");
}

function isFieldEmpty(val: string | undefined): boolean {
  if (!val) return true;
  if (
    /<img\b/i.test(val) ||
    /<audio\b/i.test(val) ||
    /\[sound:[^\]]+\]/i.test(val) ||
    /\banki-audio\b/i.test(val) ||
    /\bdata-src\s*=/i.test(val)
  ) {
    return false;
  }
  const stripped = val.replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").trim();
  return stripped.length === 0;
}

function resolveConditionals(template: string, fields: Record<string, string>): string {
  let result = template;
  let iterations = 0;
  const maxIterations = 5;

  while (iterations < maxIterations) {
    let changed = false;

    // Positive conditional: {{#Field}}...{{/Field}}
    result = result.replace(/\{\{#([^{}#/:]+)\}\}([\s\S]*?)\{\{\/\1\}\}/g, (_match, rawField, inner) => {
      changed = true;
      const fieldName = rawField.trim();
      const val = fields[fieldName] ?? fields[rawField];
      return isFieldEmpty(val) ? "" : inner;
    });

    // Inverted conditional: {{^Field}}...{{/Field}}
    result = result.replace(/\{\{\^([^{}#/:]+)\}\}([\s\S]*?)\{\{\/\1\}\}/g, (_match, rawField, inner) => {
      changed = true;
      const fieldName = rawField.trim();
      const val = fields[fieldName] ?? fields[rawField];
      return isFieldEmpty(val) ? inner : "";
    });

    if (!changed) break;
    iterations++;
  }

  return result;
}

function replaceFields(
  template: string,
  fields: Record<string, string>,
  clozeOrdinal?: number,
  isBack: boolean = false
): string {
  let rendered = resolveConditionals(template, fields);

  // Replace {{cloze:FieldName}}
  rendered = rendered.replace(/\{\{cloze:([^{}#/:]+)\}\}/g, (_match, rawField) => {
    const fieldName = rawField.trim();
    const val = fields[fieldName] ?? fields[rawField] ?? "";
    if (clozeOrdinal !== undefined) {
      return renderCloze(val, clozeOrdinal, isBack);
    }
    return val;
  });

  // Replace {{type:cloze:FieldName}} and {{type:FieldName}}
  rendered = rendered.replace(
    /\{\{type:(?:(cloze):)?([^{}#/:]+)\}\}/g,
    (_match, clozePrefix, rawField) => {
      const fieldName = rawField.trim();
      const val = fields[fieldName] ?? fields[rawField] ?? "";
      if (!isBack) {
        return `<span class="anki-type-ans" data-anki-type-field="${escapeHtmlAttr(fieldName)}"></span>`;
      }
      if (clozePrefix && clozeOrdinal !== undefined) {
        const activeAns = extractActiveClozeAnswers(val, clozeOrdinal);
        return `<div class="anki-type-result">${activeAns || val}</div>`;
      }
      return `<div class="anki-type-result">${val}</div>`;
    },
  );

  // Replace {{hint:FieldName}} with sanitizer-safe toggle link + hidden container
  rendered = rendered.replace(/\{\{hint:([^{}#/:]+)\}\}/g, (_match, rawField) => {
    const fieldName = rawField.trim();
    const val = fields[fieldName] ?? fields[rawField] ?? "";
    if (isFieldEmpty(val)) return "";
    return `<a href="#" class="hint" data-anki-hint-toggle="1">${escapeHtmlAttr(fieldName)}</a><div class="hint anki-hint-content" style="display:none">${val}</div>`;
  });

  // Replace standard {{FieldName}}
  rendered = rendered.replace(/\{\{([^{}#/:]+)\}\}/g, (_match, rawField) => {
    const fieldName = rawField.trim();
    return fields[fieldName] ?? fields[rawField] ?? "";
  });

  return rendered;
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function encodeMediaPath(mediaUrlPrefix: string, filename: string): string {
  const clean = filename.replace(/\\/g, "/").split("/").pop() ?? filename;
  const encoded = encodeURIComponent(clean);
  return mediaUrlPrefix ? `${mediaUrlPrefix.replace(/\/$/, "")}/${encoded}` : encoded;
}

export function sanitizeAnkiHtml(
  rawHtml: string,
  mediaUrlPrefix: string = ""
): {
  html: string;
  audioFiles: string[];
  imageFiles: string[];
} {
  const audioSet = new Set<string>();
  const imageSet = new Set<string>();

  // 1. Strip dangerous paired & void tags to prevent stored XSS and CSS injection
  let html = rawHtml
    .replace(
      /<(script|iframe|object|applet|style|svg|math|form|template|noscript)\b[\s\S]*?(?:<\/\1\s*>|$)/gi,
      "",
    )
    .replace(
      /<(embed|link|meta|base|input|button|textarea|select)\b[^>]*\/?>/gi,
      "",
    );

  // 2. Strip inline event handlers (whitespace or `/`), srcdoc, and dangerous URI schemes
  html = html
    .replace(/(?:[\s/])+on[a-zA-Z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(?:[\s/])+srcdoc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(
      /\b(href|src|xlink:href|action|formaction)\s*=\s*(?:"\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^"]*"|'\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^']*'|(?:javascript|vbscript|data\s*:\s*text\/html)[^\s>]*)/gi,
      '$1="#"',
    );

  // 3. Extract and replace [sound:filename.ext] with HTML-escaped attributes
  html = html.replace(/\[sound:([^\]]+)\]/g, (_match, filename: string) => {
    const cleanFile = filename.trim();
    if (!cleanFile) return "";
    if (/^(?:javascript|vbscript|data\s*:\s*text\/html)/i.test(cleanFile)) {
      return "";
    }
    const isDirectUrl =
      cleanFile.startsWith("http://") ||
      cleanFile.startsWith("https://") ||
      cleanFile.startsWith("/") ||
      cleanFile.startsWith("data:audio/");
    if (!isDirectUrl) {
      audioSet.add(cleanFile);
    }
    const src = isDirectUrl ? cleanFile : encodeMediaPath(mediaUrlPrefix, cleanFile);
    const labelName = cleanFile.replace(/\\/g, "/").split("/").pop() ?? cleanFile;
    return `<div data-anki-sound="${escapeHtmlAttr(labelName)}" class="anki-audio" data-src="${escapeHtmlAttr(src)}"></div>`;
  });

  // 3b. Normalize native <audio src="..."> and <audio><source src="..."></audio> tags
  html = html.replace(
    /<audio\b([^>]*?)>([\s\S]*?)<\/audio>/gi,
    (_match, attrs, inner) => {
      const attrMatch =
        String(attrs).match(/\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')/i) ??
        String(inner).match(/<source\b[^>]*?\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
      const cleanSrc = String(attrMatch?.[1] ?? attrMatch?.[2] ?? "").trim();
      if (!cleanSrc || /^(?:javascript|vbscript|data\s*:\s*text\/html)/i.test(cleanSrc)) {
        return "";
      }
      const isDirectUrl =
        cleanSrc.startsWith("http://") ||
        cleanSrc.startsWith("https://") ||
        cleanSrc.startsWith("/") ||
        cleanSrc.startsWith("data:audio/");
      if (!isDirectUrl) {
        audioSet.add(cleanSrc);
      }
      const src = isDirectUrl ? cleanSrc : encodeMediaPath(mediaUrlPrefix, cleanSrc);
      const labelName = cleanSrc.replace(/\\/g, "/").split("/").pop() ?? cleanSrc;
      return `<div data-anki-sound="${escapeHtmlAttr(labelName)}" class="anki-audio" data-src="${escapeHtmlAttr(src)}"></div>`;
    },
  );

  // 4. Extract and rewrite <img src="..."> cleanly
  html = html.replace(
    /<img\b([^>]*?)\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')([^>]*?)\/?\s*>/gi,
    (_match, pre, dSrc, sSrc, post) => {
      const cleanSrc = String(dSrc ?? sSrc ?? "").trim();
      if (/^(?:javascript|vbscript|data\s*:\s*text\/html)/i.test(cleanSrc)) {
        return "";
      }
      const altMatch = `${pre} ${post}`.match(
        /\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i,
      );
      const altAttr = altMatch
        ? ` alt="${escapeHtmlAttr(altMatch[1] ?? altMatch[2] ?? "")}"`
        : "";
      if (
        !cleanSrc.startsWith("http://") &&
        !cleanSrc.startsWith("https://") &&
        !cleanSrc.startsWith("data:image/") &&
        !cleanSrc.startsWith("/")
      ) {
        imageSet.add(cleanSrc);
        const newSrc = encodeMediaPath(mediaUrlPrefix, cleanSrc);
        return `<img src="${escapeHtmlAttr(newSrc)}"${altAttr} class="anki-img" />`;
      }
      return `<img src="${escapeHtmlAttr(cleanSrc)}"${altAttr} class="anki-img" />`;
    },
  );

  return {
    html,
    audioFiles: Array.from(audioSet),
    imageFiles: Array.from(imageSet),
  };
}

/**
 * Strips duplicated FrontSide + <hr id="answer"> from rendered back HTML
 * so storage and card rendering never repeat the front content or front audio.
 */
export function stripFrontSidePrefix(
  frontHtml: string,
  backHtml: string,
): string {
  const trimmedFront = frontHtml.trim();
  let cleaned = backHtml.trimStart();

  if (trimmedFront) {
    if (cleaned.startsWith(trimmedFront)) {
      cleaned = cleaned
        .slice(trimmedFront.length)
        .replace(/^\s*(?:<hr\b[^>]*\/?>|<br\s*\/?>)+\s*/i, "");
      return cleaned.trim();
    }

    // Handle cases where FrontSide was followed immediately by <hr id="answer">
    const hrMatch = cleaned.match(/<hr\b[^>]*id\s*=\s*["']?answer["']?[^>]*\/?>/i);
    if (hrMatch && hrMatch.index !== undefined) {
      const beforeHr = cleaned.slice(0, hrMatch.index).trim();
      if (
        beforeHr === trimmedFront ||
        beforeHr.startsWith(trimmedFront) ||
        beforeHr.includes(trimmedFront)
      ) {
        return cleaned
          .slice(hrMatch.index + hrMatch[0].length)
          .replace(/^\s*(?:<br\s*\/?>)+\s*/i, "")
          .trim();
      }
    }
  }

  return cleaned.trim();
}

/**
 * Extracts all playable audio URLs in exact HTML document order from both
 * `.anki-audio` placeholders (`data-src`) and `<audio>` / `<source>` tags.
 */
export function extractAnkiAudioSources(html: string): string[] {
  if (!html) return [];
  const matches: string[] = [];
  const addUrl = (url: string | undefined) => {
    const clean = url?.trim();
    if (!clean) return;
    if (/^(?:javascript|vbscript|data\s*:\s*text\/html)/i.test(clean)) return;
    if (!matches.includes(clean)) matches.push(clean);
  };

  const regex =
    /(?:data-src|<audio\b[^>]*?\bsrc|<source\b[^>]*?\bsrc)\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    addUrl(match[1] ?? match[2]);
  }
  return matches;
}

export function renderAnkiCard(options: RenderCardOptions): RenderedCard {
  const mediaPrefix = options.mediaUrlPrefix ?? "";

  // Render question
  const rawQuestion = replaceFields(options.qfmt, options.fields, options.clozeOrdinal, false);

  // Render answer, replacing {{FrontSide}} safely without $-pattern interpolation
  let afmt = options.afmt;
  if (/\{\{\s*FrontSide\s*\}\}/.test(afmt)) {
    afmt = afmt.replace(/\{\{\s*FrontSide\s*\}\}/g, () => rawQuestion);
  }
  const rawAnswer = replaceFields(afmt, options.fields, options.clozeOrdinal, true);

  const cleanQ = sanitizeAnkiHtml(rawQuestion, mediaPrefix);
  const cleanA = sanitizeAnkiHtml(rawAnswer, mediaPrefix);

  const audioFiles = Array.from(new Set([...cleanQ.audioFiles, ...cleanA.audioFiles]));
  const imageFiles = Array.from(new Set([...cleanQ.imageFiles, ...cleanA.imageFiles]));

  return {
    questionHtml: cleanQ.html,
    answerHtml: cleanA.html,
    audioFiles,
    imageFiles,
  };
}
