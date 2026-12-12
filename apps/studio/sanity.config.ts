import { defineConfig } from "sanity";
import { structureTool } from "sanity/structure";

import { schemaTypes } from "./schemas";

const projectId =
  (typeof process !== "undefined"
    ? process.env.SANITY_STUDIO_PROJECT_ID ||
      process.env.NEXT_PUBLIC_SANITY_PROJECT_ID
    : undefined) || "your-project-id";

const dataset =
  (typeof process !== "undefined"
    ? process.env.SANITY_STUDIO_DATASET ||
      process.env.NEXT_PUBLIC_SANITY_DATASET
    : undefined) || "production";

export default defineConfig({
  name: "pno-blog-studio",
  title: "PNO Blog Studio",
  projectId,
  dataset,
  plugins: [structureTool()],
  schema: {
    types: schemaTypes,
  },
});
