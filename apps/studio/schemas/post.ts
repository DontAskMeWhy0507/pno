import { defineArrayMember, defineField, defineType } from "sanity";
import { MarkdownUploadInput } from "../src/MarkdownUploadInput";

function resolvePostFormat(
  doc: Record<string, unknown> | undefined,
): "markdown" | "portableText" {
  if (doc?.contentFormat === "markdown" || doc?.contentFormat === "portableText") {
    return doc.contentFormat;
  }
  if (doc?.markdownContent || doc?.markdownFile) {
    return "markdown";
  }
  if (Array.isArray(doc?.body) && doc.body.length > 0) {
    return "portableText";
  }
  return "markdown";
}

export const post = defineType({
  name: "post",
  title: "Post",
  type: "document",
  fields: [
    defineField({
      name: "title",
      title: "Title",
      type: "string",
      validation: (Rule) => Rule.required().min(3).max(200),
    }),
    defineField({
      name: "slug",
      title: "Slug",
      type: "slug",
      options: {
        source: "title",
        maxLength: 96,
      },
      validation: (Rule) => Rule.required(),
    }),
    defineField({
      name: "excerpt",
      title: "Excerpt",
      type: "text",
      rows: 3,
      description: "1-3 sentence summary shown on catalog cards & article header.",
      validation: (Rule) => Rule.required().max(600),
    }),
    defineField({
      name: "coverImage",
      title: "Cover Image",
      type: "image",
      options: {
        hotspot: true,
      },
      fields: [
        defineField({
          name: "alt",
          title: "Alt Text",
          type: "string",
          description: "Accessible description of the cover image.",
        }),
      ],
    }),
    defineField({
      name: "category",
      title: "Category",
      type: "reference",
      to: [{ type: "category" }],
      validation: (Rule) => Rule.required(),
    }),
    defineField({
      name: "tags",
      title: "Tags",
      type: "array",
      of: [defineArrayMember({ type: "string" })],
      options: {
        layout: "tags",
      },
    }),
    defineField({
      name: "publishedAt",
      title: "Published At",
      type: "datetime",
      initialValue: () => new Date().toISOString(),
      validation: (Rule) => Rule.required(),
    }),
    defineField({
      name: "updatedAt",
      title: "Updated At",
      type: "datetime",
      description: "Optional manual override; falls back to Sanity _updatedAt.",
    }),
    defineField({
      name: "featured",
      title: "Featured",
      type: "boolean",
      initialValue: false,
      description: "Pin this post in the featured hero slot on /blog.",
    }),
    defineField({
      name: "showHealthVisuals",
      title: "Show Health Visuals",
      type: "boolean",
      initialValue: false,
      description:
        "Enables HealthAtAGlanceStrip and section visual banners for the Health Master Guide.",
    }),
    defineField({
      name: "contentFormat",
      title: "Content Format",
      type: "string",
      initialValue: "markdown",
      options: {
        list: [
          { title: "Markdown (.md file or text)", value: "markdown" },
          { title: "Rich Text (Portable Text)", value: "portableText" },
        ],
        layout: "radio",
      },
      description:
        "Choose Markdown to upload/paste .md files directly, or Rich Text for block-by-block editing.",
    }),
    defineField({
      name: "markdownContent",
      title: "Markdown Content (.md)",
      type: "text",
      rows: 22,
      hidden: ({ document }) => resolvePostFormat(document) !== "markdown",
      components: {
        input: MarkdownUploadInput,
      },
      description:
        "Paste raw Markdown or drop a .md file above. Supports headings (auto TOC), tables, code blocks, callouts, and LaTeX math.",
      validation: (Rule) =>
        Rule.custom((value, context) => {
          const doc = context.document as Record<string, unknown> | undefined;
          if (resolvePostFormat(doc) !== "markdown") return true;
          const hasText = typeof value === "string" && value.trim().length > 0;
          const hasFile = Boolean(doc?.markdownFile);
          return (
            hasText ||
            hasFile ||
            "Provide Markdown content or attach a .md file."
          );
        }),
    }),
    defineField({
      name: "markdownFile",
      title: "Or Attach .md File (Optional)",
      type: "file",
      options: {
        accept: ".md,.markdown,.txt,text/markdown,text/plain",
      },
      hidden: ({ document }) => resolvePostFormat(document) !== "markdown",
      description:
        "Optional attached .md file used if Markdown Content above is left blank.",
    }),
    defineField({
      name: "body",
      title: "Body (Rich Text)",
      type: "array",
      hidden: ({ document }) => resolvePostFormat(document) !== "portableText",
      validation: (Rule) =>
        Rule.custom((value, context) => {
          const doc = context.document as Record<string, unknown> | undefined;
          if (resolvePostFormat(doc) !== "portableText") return true;
          return (
            (Array.isArray(value) && value.length > 0) ||
            "Body blocks are required in Rich Text mode."
          );
        }),
      of: [
        defineArrayMember({
          type: "block",
          styles: [
            { title: "Normal", value: "normal" },
            { title: "H1", value: "h1" },
            { title: "H2", value: "h2" },
            { title: "H3", value: "h3" },
            { title: "H4", value: "h4" },
            { title: "Quote", value: "blockquote" },
          ],
          lists: [
            { title: "Bullet", value: "bullet" },
            { title: "Numbered", value: "number" },
          ],
          marks: {
            decorators: [
              { title: "Strong", value: "strong" },
              { title: "Emphasis", value: "em" },
              { title: "Code", value: "code" },
              { title: "Underline", value: "underline" },
              { title: "Strike", value: "strike-through" },
            ],
            annotations: [
              {
                name: "link",
                type: "object",
                title: "Link",
                fields: [
                  defineField({
                    name: "href",
                    title: "URL",
                    type: "url",
                    validation: (Rule) =>
                      Rule.required().uri({
                        allowRelative: true,
                        scheme: ["http", "https", "mailto"],
                      }),
                  }),
                  defineField({
                    name: "openInNewTab",
                    title: "Open in new tab",
                    type: "boolean",
                    initialValue: true,
                  }),
                ],
              },
            ],
          },
        }),
        defineArrayMember({
          type: "image",
          options: {
            hotspot: true,
          },
          fields: [
            defineField({
              name: "alt",
              title: "Alt Text",
              type: "string",
            }),
            defineField({
              name: "caption",
              title: "Caption",
              type: "string",
            }),
          ],
        }),
        defineArrayMember({
          name: "codeBlock",
          title: "Code Block",
          type: "object",
          fields: [
            defineField({
              name: "language",
              title: "Language",
              type: "string",
            }),
            defineField({
              name: "filename",
              title: "Filename",
              type: "string",
            }),
            defineField({
              name: "code",
              title: "Code",
              type: "text",
              rows: 8,
              validation: (Rule) => Rule.required(),
            }),
          ],
          preview: {
            select: {
              language: "language",
              filename: "filename",
              code: "code",
            },
            prepare({ language, filename, code }) {
              return {
                title: filename || language || "Code Block",
                subtitle: typeof code === "string" ? code.slice(0, 60) : "",
              };
            },
          },
        }),
        defineArrayMember({
          name: "callout",
          title: "Callout",
          type: "object",
          fields: [
            defineField({
              name: "tone",
              title: "Tone",
              type: "string",
              initialValue: "info",
              options: {
                list: [
                  { title: "Info", value: "info" },
                  { title: "Tip", value: "tip" },
                  { title: "Warning", value: "warning" },
                ],
                layout: "radio",
              },
            }),
            defineField({
              name: "title",
              title: "Title",
              type: "string",
            }),
            defineField({
              name: "text",
              title: "Text",
              type: "text",
              rows: 3,
              validation: (Rule) => Rule.required(),
            }),
          ],
          preview: {
            select: {
              title: "title",
              tone: "tone",
              text: "text",
            },
            prepare({ title, tone, text }) {
              return {
                title: title || `Callout (${tone || "info"})`,
                subtitle: typeof text === "string" ? text.slice(0, 60) : "",
              };
            },
          },
        }),
        defineArrayMember({
          name: "simpleTable",
          title: "Table",
          type: "object",
          fields: [
            defineField({
              name: "rows",
              title: "Rows",
              description: "The first row is rendered as the table header.",
              type: "array",
              of: [
                defineArrayMember({
                  name: "tableRow",
                  title: "Row",
                  type: "object",
                  fields: [
                    defineField({
                      name: "cells",
                      title: "Cells",
                      type: "array",
                      of: [defineArrayMember({ type: "string" })],
                    }),
                  ],
                  preview: {
                    select: {
                      cells: "cells",
                    },
                    prepare({ cells }) {
                      const list = Array.isArray(cells) ? cells : [];
                      return {
                        title: list.join(" | ") || "Empty row",
                      };
                    },
                  },
                }),
              ],
            }),
          ],
          preview: {
            select: {
              rows: "rows",
            },
            prepare({ rows }) {
              const count = Array.isArray(rows) ? rows.length : 0;
              return {
                title: "Table",
                subtitle: `${count} row${count === 1 ? "" : "s"}`,
              };
            },
          },
        }),
      ],
    }),
  ],
  orderings: [
    {
      title: "Published Date, New",
      name: "publishedAtDesc",
      by: [{ field: "publishedAt", direction: "desc" }],
    },
  ],
  preview: {
    select: {
      title: "title",
      subtitle: "category.title",
      media: "coverImage",
    },
  },
});
