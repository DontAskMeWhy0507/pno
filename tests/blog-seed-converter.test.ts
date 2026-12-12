import fs from "fs";
import path from "path";

import { extractTocFromPortableText } from "../apps/next/src/modules/blog/utils";
import { prepareHealthMarkdownForSeed } from "../apps/studio/scripts/seed-health-post";
import { markdownToPortableText } from "../apps/studio/src/markdown-to-portable-text";

describe("markdownToPortableText", () => {
  test("converts headings h1, h2, h3, and h4", () => {
    const md = [
      "# Main Title",
      "## Section One",
      "### Subsection A",
      "#### Detail Point",
    ].join("\n\n");

    const blocks = markdownToPortableText(md);
    expect(blocks.map((b) => ({ _type: b._type, style: b.style }))).toEqual([
      { _type: "block", style: "h1" },
      { _type: "block", style: "h2" },
      { _type: "block", style: "h3" },
      { _type: "block", style: "h4" },
    ]);

    expect(blocks[0]?.children?.[0]?.text).toBe("Main Title");
    expect(blocks[1]?.children?.[0]?.text).toBe("Section One");
    expect(blocks[2]?.children?.[0]?.text).toBe("Subsection A");
    expect(blocks[3]?.children?.[0]?.text).toBe("Detail Point");
  });

  test("converts inline bold, italic, code, and links into spans and markDefs", () => {
    const md =
      "Use **bold**, *italic*, `inlineCode`, and [Sanity Docs](https://www.sanity.io/docs) or [Top](#top).";

    const blocks = markdownToPortableText(md);
    expect(blocks).toHaveLength(1);

    const block = blocks[0]!;
    expect(block._type).toBe("block");
    expect(block.style).toBe("normal");
    expect(block.children).toBeDefined();

    const spans = block.children!;
    expect(spans.some((s) => s.text === "bold" && s.marks?.includes("strong"))).toBe(true);
    expect(spans.some((s) => s.text === "italic" && s.marks?.includes("em"))).toBe(true);
    expect(spans.some((s) => s.text === "inlineCode" && s.marks?.includes("code"))).toBe(true);

    const extSpan = spans.find((s) => s.text === "Sanity Docs");
    expect(extSpan).toBeDefined();
    expect(extSpan?.marks?.length).toBe(1);
    const extMarkKey = extSpan!.marks![0]!;
    const extMarkDef = block.markDefs?.find((m) => m._key === extMarkKey);
    expect(extMarkDef).toEqual({
      _key: extMarkKey,
      _type: "link",
      href: "https://www.sanity.io/docs",
      openInNewTab: true,
    });

    const anchorSpan = spans.find((s) => s.text === "Top");
    expect(anchorSpan).toBeDefined();
    const anchorMarkKey = anchorSpan!.marks![0]!;
    const anchorMarkDef = block.markDefs?.find((m) => m._key === anchorMarkKey);
    expect(anchorMarkDef).toEqual({
      _key: anchorMarkKey,
      _type: "link",
      href: "#top",
      openInNewTab: false,
    });
  });

  test("converts bullet and numbered lists including nested levels", () => {
    const md = [
      "* First bullet with **strong** text",
      "  * Nested bullet",
      "- Dash bullet",
      "",
      "1. First ordered",
      "2. Second ordered",
    ].join("\n");

    const blocks = markdownToPortableText(md);
    expect(blocks).toHaveLength(5);

    expect(blocks[0]?.listItem).toBe("bullet");
    expect(blocks[0]?.level).toBe(1);
    expect(blocks[0]?.children?.some((c) => c.text === "strong" && c.marks?.includes("strong"))).toBe(true);

    expect(blocks[1]?.listItem).toBe("bullet");
    expect(blocks[1]?.level).toBe(2);

    expect(blocks[2]?.listItem).toBe("bullet");
    expect(blocks[2]?.level).toBe(1);

    expect(blocks[3]?.listItem).toBe("number");
    expect(blocks[3]?.level).toBe(1);
    expect(blocks[3]?.children?.[0]?.text).toBe("First ordered");

    expect(blocks[4]?.listItem).toBe("number");
    expect(blocks[4]?.level).toBe(1);
    expect(blocks[4]?.children?.[0]?.text).toBe("Second ordered");
  });

  test("converts fenced code blocks to codeBlock objects", () => {
    const md = [
      "```ts",
      "const hello = 'world';",
      "console.log(hello);",
      "```",
    ].join("\n");

    const blocks = markdownToPortableText(md);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({
      _type: "codeBlock",
      language: "ts",
      code: "const hello = 'world';\nconsole.log(hello);",
    });
  });

  test("converts markdown tables to simpleTable and blockquotes to blockquote style", () => {
    const md = [
      "> Sleep is the #1 priority for recovery.",
      "> Keep the room cool and dark.",
      "",
      "| Nutrient | Target | Notes |",
      "| :--- | :--- | :--- |",
      "| **Protein** | 1.2–1.6 g/kg | Every meal |",
      "| Fiber | 30 g/day | Whole foods |",
    ].join("\n");

    const blocks = markdownToPortableText(md);
    expect(blocks).toHaveLength(2);

    expect(blocks[0]?._type).toBe("block");
    expect(blocks[0]?.style).toBe("blockquote");
    expect(blocks[0]?.children?.map((c) => c.text).join("")).toBe(
      "Sleep is the #1 priority for recovery. Keep the room cool and dark.",
    );

    expect(blocks[1]).toMatchObject({
      _type: "simpleTable",
      rows: [
        { cells: ["Nutrient", "Target", "Notes"] },
        { cells: ["Protein", "1.2–1.6 g/kg", "Every meal"] },
        { cells: ["Fiber", "30 g/day", "Whole foods"] },
      ],
    });
  });

  test("converts GitHub-style alert blockquotes to callout blocks", () => {
    const md = [
      "> [!NOTE]",
      "> Consolidates all 11 source notes.",
    ].join("\n");

    const blocks = markdownToPortableText(md);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({
      _type: "callout",
      tone: "info",
      title: "Note",
      text: "Consolidates all 11 source notes.",
    });
  });

  test("does not misparse a paragraph containing | followed by --- horizontal rule as a table, and preserves <br> newlines in table cells", () => {
    const md = [
      "Morning | Evening routine summary",
      "---",
      "",
      "| Phase | Actions |",
      "| :--- | :--- |",
      "| **Phase 1** | Wake   at 6 AM<br>• Sunlight<br/>•   Water<br />• Delay caffeine |",
    ].join("\n");

    const blocks = markdownToPortableText(md);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?._type).toBe("block");
    expect(blocks[0]?.style).toBe("normal");
    expect(blocks[0]?.children?.map((c) => c.text).join("")).toBe(
      "Morning | Evening routine summary",
    );

    expect(blocks[1]).toMatchObject({
      _type: "simpleTable",
      rows: [
        { cells: ["Phase", "Actions"] },
        {
          cells: [
            "Phase 1",
            "Wake at 6 AM\n• Sunlight\n• Water\n• Delay caffeine",
          ],
        },
      ],
    });
  });

  test("prepareHealthMarkdownForSeed strips H1 and static Table of Contents before conversion", () => {
    const guidePath = path.resolve(
      __dirname,
      "../apps/next/src/modules/health/comprehensive-health-master-guide.md",
    );
    const markdown = fs.readFileSync(guidePath, "utf-8");
    const { title, bodyMarkdown } = prepareHealthMarkdownForSeed(markdown);

    expect(title).toBe(
      "Comprehensive Master Guide: Health, Longevity, Nutrition & Behavioral Psychology",
    );
    expect(bodyMarkdown).not.toMatch(/^#\s+/m);
    expect(bodyMarkdown).not.toMatch(/^##\s+Table of Contents\s*$/im);

    const blocks = markdownToPortableText(bodyMarkdown);

    expect(blocks.some((b) => b._type === "block" && b.style === "h1")).toBe(false);
    expect(blocks.some((b) => b._type === "simpleTable")).toBe(true);
    expect(blocks.some((b) => b._type === "callout")).toBe(true);
    expect(blocks.some((b) => b._type === "block" && b.listItem === "number")).toBe(true);
    expect(blocks.some((b) => b._type === "block" && b.listItem === "bullet")).toBe(true);

    const toc = extractTocFromPortableText(blocks);
    expect(toc.length).toBeGreaterThan(10);
    expect(
      toc.some((item) => item.title.toLowerCase() === "table of contents"),
    ).toBe(false);
    expect(
      toc.some(
        (item) => item.level === 2 && item.title.includes("Sleep Architecture"),
      ),
    ).toBe(true);
    expect(toc.some((item) => item.id.startsWith("1-"))).toBe(true);
    expect(toc.some((item) => item.id.startsWith("2-"))).toBe(true);
  });
});
