import type { GetStaticPaths, GetStaticProps } from "next";
import React from "react";

import { HeadSeo } from "@pno/components/head-seo";

import { PageWrapper } from "../../common/page-wrapper";
import { WithFooter } from "../../components/with-footer";
import { getLayout } from "../../layouts/main-layout";
import { BlogPostApp } from "../../modules/blog/BlogPostApp";
import {
  fetchAllBlogSlugs,
  fetchBlogPostBySlug,
} from "../../modules/blog/sanity";
import type { BlogPostDetail } from "../../modules/blog/types";

interface BlogPostPageProps {
  post: BlogPostDetail;
}

const BlogPostPage = ({ post }: BlogPostPageProps) => {
  return (
    <>
      <HeadSeo title={post.title} description={post.excerpt || undefined} />
      <WithFooter>
        <BlogPostApp key={post.id} post={post} />
      </WithFooter>
    </>
  );
};

BlogPostPage.getLayout = getLayout;
BlogPostPage.PageWrapper = PageWrapper;

export default BlogPostPage;

export const getStaticPaths: GetStaticPaths = async () => {
  const slugs = await fetchAllBlogSlugs();

  return {
    paths: slugs.map((slug) => ({ params: { slug } })),
    fallback: "blocking",
  };
};

export const getStaticProps: GetStaticProps<BlogPostPageProps> = async (
  context,
) => {
  const slug = context.params?.slug;
  if (typeof slug !== "string") {
    return { notFound: true, revalidate: 300 };
  }

  const post = await fetchBlogPostBySlug(slug);
  if (!post) {
    return { notFound: true, revalidate: 300 };
  }

  return {
    props: {
      post,
    },
    revalidate: 300,
  };
};
