import dynamic from "next/dynamic";
import React from "react";

import { HeadSeo } from "@pno/components/head-seo";

import { PageWrapper } from "../common/page-wrapper";
import { Loading } from "../components/loading";
import { WithFooter } from "../components/with-footer";
import { getLayout } from "../layouts/main-layout";

const TrackerApp = dynamic(() => import("../modules/tracker/TrackerApp"), {
  ssr: false,
  loading: () => <Loading />,
});

const TrackerPage = () => {
  return (
    <>
      <HeadSeo title="Personal Tracker" />
      <WithFooter>
        <TrackerApp />
      </WithFooter>
    </>
  );
};

TrackerPage.getLayout = getLayout;
TrackerPage.PageWrapper = PageWrapper;

export default TrackerPage;
