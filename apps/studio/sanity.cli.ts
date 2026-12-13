import { defineCliConfig } from "sanity/cli";

const projectId =
  (typeof process !== "undefined"
    ? process.env.SANITY_STUDIO_PROJECT_ID ||
      process.env.NEXT_PUBLIC_SANITY_PROJECT_ID
    : undefined) || "480e3kzp";

const dataset =
  (typeof process !== "undefined"
    ? process.env.SANITY_STUDIO_DATASET ||
      process.env.NEXT_PUBLIC_SANITY_DATASET
    : undefined) || "production";

export default defineCliConfig({
  api: {
    projectId,
    dataset,
  },
  studioHost: "pno-blog",
});
