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
  listJournalWorkspace,
} from "../../modules/blog/journal";

interface BlogIndexPageProps {
  authenticated: boolean;
  initialNotes: JournalNoteSummary[];
  initialCategories: JournalCategoryDto[];
  initialActiveNote: JournalNoteDetail | null;
}

const BlogIndexPage = (props: BlogIndexPageProps) => {
  return (
    <>
      <HeadSeo
        title="Journal & Notes"
        description="Private Notion-style journal with instant auto-save and Markdown live preview."
      />
      <JournalWorkspaceApp {...props} />
    </>
  );
};

BlogIndexPage.getLayout = getLayout;
BlogIndexPage.PageWrapper = PageWrapper;

export default BlogIndexPage;

export const getServerSideProps: GetServerSideProps<BlogIndexPageProps> = async (
  context,
) => {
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
      },
    };
  }

  const { notes, categories } = await listJournalWorkspace(userId);
  const initialActiveNote = notes[0]
    ? await getJournalNoteById(userId, notes[0].id)
    : null;

  return {
    props: {
      authenticated: true,
      initialNotes: notes,
      initialCategories: categories,
      initialActiveNote,
    },
  };
};
