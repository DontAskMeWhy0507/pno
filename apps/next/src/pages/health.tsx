import fs from "fs";
import type { GetStaticProps } from "next";
import path from "path";
import React from "react";

import { HeadSeo } from "@pno/components/head-seo";

import { PageWrapper } from "../common/page-wrapper";
import { WithFooter } from "../components/with-footer";
import { getLayout } from "../layouts/main-layout";
import type { HealthGuideMetadata } from "../modules/health/HealthGuideApp";
import { HealthGuideApp } from "../modules/health/HealthGuideApp";

interface HealthPageProps {
  markdown: string;
  metadata: HealthGuideMetadata;
}

const HealthPage = ({ markdown, metadata }: HealthPageProps) => {
  return (
    <>
      <HeadSeo
        title="Health, Longevity & Nutrition Master Guide"
        description={metadata.summary}
      />
      <WithFooter>
        <HealthGuideApp markdown={markdown} metadata={metadata} />
      </WithFooter>
    </>
  );
};

HealthPage.getLayout = getLayout;
HealthPage.PageWrapper = PageWrapper;

export default HealthPage;

export const getStaticProps: GetStaticProps<HealthPageProps> = async () => {
  const healthDir = path.join(process.cwd(), "src", "modules", "health");
  const [markdown, metadataRaw] = await Promise.all([
    fs.promises.readFile(
      path.join(healthDir, "comprehensive-health-master-guide.md"),
      "utf8",
    ),
    fs.promises.readFile(
      path.join(healthDir, "comprehensive-health-master-guide.metadata.json"),
      "utf8",
    ),
  ]);
  const metadata = JSON.parse(metadataRaw) as HealthGuideMetadata;

  return {
    props: {
      markdown,
      metadata,
    },
  };
};
