import type { GetStaticProps } from "next";
import React from "react";

import { HeadSeo } from "@pno/components/head-seo";

import { PageWrapper } from "../../common/page-wrapper";
import { WithFooter } from "../../components/with-footer";
import { getLayout } from "../../layouts/main-layout";
import { BlogCatalogApp } from "../../modules/blog/BlogCatalogApp";
import { fetchAllBlogPosts } from "../../modules/blog/sanity";
import type { BlogPostSummary } from "../../modules/blog/types";

interface BlogIndexPageProps {
  posts: BlogPostSummary[];
  studioUrl: string | null;
}

const BlogIndexPage = ({ posts, studioUrl }: BlogIndexPageProps) => {
  return (
    <>
      <HeadSeo
        title="Blog"
        description="Long-form protocols, research notes, and evidence-based guides."
      />
      <WithFooter>
        <BlogCatalogApp posts={posts} studioUrl={studioUrl} />
      </WithFooter>
    </>
  );
};

BlogIndexPage.getLayout = getLayout;
BlogIndexPage.PageWrapper = PageWrapper;

export default BlogIndexPage;

export const getStaticProps: GetStaticProps<BlogIndexPageProps> = async () => {
  const posts = await fetchAllBlogPosts();
  const studioUrl = process.env.NEXT_PUBLIC_SANITY_STUDIO_URL?.trim() || null;

  return {
    props: {
      posts,
      studioUrl,
    },
    revalidate: 300,
  };
};
