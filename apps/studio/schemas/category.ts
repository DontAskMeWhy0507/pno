import { defineField, defineType } from "sanity";

export const category = defineType({
  name: "category",
  title: "Category",
  type: "document",
  fields: [
    defineField({
      name: "title",
      title: "Title",
      type: "string",
      description:
        "Category label, e.g. Health & Longevity, Data & Tech, Productivity, IELTS & Learning",
      validation: (Rule) => Rule.required().min(2).max(80),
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
      name: "color",
      title: "Color Token",
      type: "string",
      description: "Chakra UI badge color token",
      initialValue: "blue",
      options: {
        list: [
          { title: "Blue", value: "blue" },
          { title: "Teal", value: "teal" },
          { title: "Green", value: "green" },
          { title: "Purple", value: "purple" },
          { title: "Orange", value: "orange" },
          { title: "Red", value: "red" },
          { title: "Cyan", value: "cyan" },
          { title: "Pink", value: "pink" },
          { title: "Yellow", value: "yellow" },
          { title: "Gray", value: "gray" },
        ],
        layout: "dropdown",
      },
    }),
    defineField({
      name: "description",
      title: "Description",
      type: "text",
      rows: 3,
      description: "Optional short description shown in the blog catalog.",
    }),
  ],
  preview: {
    select: {
      title: "title",
      subtitle: "slug.current",
    },
  },
});
