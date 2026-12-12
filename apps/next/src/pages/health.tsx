import type { GetServerSideProps } from "next";

import { HEALTH_GUIDE_SLUG } from "../modules/blog/fallback";

const HealthRedirectPage = () => null;

export default HealthRedirectPage;

export const getServerSideProps: GetServerSideProps = () =>
  Promise.resolve({
    redirect: {
      destination: `/blog/${HEALTH_GUIDE_SLUG}`,
      permanent: true,
    },
  });
