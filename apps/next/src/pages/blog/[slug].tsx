import type { GetServerSideProps } from "next";
import React from "react";

import { getServerAuthSession } from "@pno/auth";
import { HeadSeo } from "@pno/components/head-seo";

import { PageWrapper } from "../../common/page-wrapper";
import { getLayout } from "../../layouts/main-layout";
import { JournalWorkspaceApp } from "../../modules/blog/JournalWorkspaceApp";
import {
  type JournalCategoryDto,
  type JournalNoteDetail,
  type JournalNoteSummary,
  getJournalNoteById,
  getJournalNoteBySlug,
  listJournalWorkspace,
} from "../../modules/blog/journal";

interface BlogSlugPageProps {
  authenticated: boolean;
  initialNotes: JournalNoteSummary[];
  initialCategories: JournalCategoryDto[];
  initialActiveNote: JournalNoteDetail | null;
  initialSlug: string | null;
  notFoundSlug: boolean;
}

const BlogSlugPage = (props: BlogSlugPageProps) => {
  return (
    <>
      <HeadSeo
        title={props.initialActiveNote?.title || "Journal & Notes"}
        description={
          props.initialActiveNote?.excerpt ||
          "Private Notion-style journal with instant auto-save."
        }
      />
      <JournalWorkspaceApp {...props} />
    </>
  );
};

BlogSlugPage.getLayout = getLayout;
BlogSlugPage.PageWrapper = PageWrapper;

export default BlogSlugPage;

export const getServerSideProps: GetServerSideProps<BlogSlugPageProps> = async (
  context,
) => {
  const slug =
    typeof context.params?.slug === "string" ? context.params.slug : null;
  const session = await getServerAuthSession({
    req: context.req,
    res: context.res,
  });
  const userId = session?.user?.id;
  if (!userId) {
    return {
      props: {
        authenticated: false,
        initialNotes: [],
        initialCategories: [],
        initialActiveNote: null,
        initialSlug: slug,
        notFoundSlug: false,
      },
    };
  }

  const { notes, categories } = await listJournalWorkspace(userId);
  const requested = slug ? await getJournalNoteBySlug(userId, slug) : null;
  const notFoundSlug = Boolean(slug && !requested);
  const initialActiveNote =
    requested ?? (notes[0] ? await getJournalNoteById(userId, notes[0].id) : null);

  return {
    props: {
      authenticated: true,
      initialNotes: notes,
      initialCategories: categories,
      initialActiveNote,
      initialSlug: slug,
      notFoundSlug,
    },
  };
};
