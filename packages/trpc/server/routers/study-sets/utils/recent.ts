import type { PrismaClient } from "@pno/prisma/client";

export const getRecentStudySets = async (
  prisma: PrismaClient,
  userId: string,
  exclude?: string[],
) => {
  const [recentContainers, currentUser] = await Promise.all([
    prisma.container.findMany({
      where: {
        userId: userId,
        type: "StudySet",
        ...(exclude && exclude.length > 0
          ? {
              NOT: {
                entityId: {
                  in: exclude,
                },
              },
            }
          : {}),
      },
      select: {
        entityId: true,
        viewedAt: true,
      },
      orderBy: {
        viewedAt: "desc",
      },
      take: 32,
    }),
    prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, username: true, image: true },
    }),
  ]);
  const containerIds = recentContainers.map((e) => e.entityId);
  if (containerIds.length === 0) return [];

  const viewedAtById = new Map(
    recentContainers.map((e) => [e.entityId, e.viewedAt]),
  );
  const orderById = new Map(containerIds.map((id, idx) => [id, idx]));

  const [rawSets, termCounts] = await Promise.all([
    prisma.studySet.findMany({
      where: {
        id: {
          in: containerIds,
        },
      },
      select: {
        id: true,
        userId: true,
        createdAt: true,
        type: true,
        title: true,
        description: true,
        tags: true,
        visibility: true,
        wordLanguage: true,
        definitionLanguage: true,
        ankiTemplate: true,
      },
    }),
    prisma.term.groupBy({
      by: ["studySetId"],
      where: {
        studySetId: { in: containerIds },
        ephemeral: false,
      },
      _count: { _all: true },
    }),
  ]);

  const termCountById = new Map(
    termCounts.map((row) => [row.studySetId, row._count._all]),
  );

  const otherUserIds = Array.from(
    new Set(rawSets.filter((s) => s.userId !== userId).map((s) => s.userId)),
  );
  const collabSetIds = rawSets
    .filter((s) => s.type === "Collab")
    .map((s) => s.id);
  const classSetIdsToCheck = rawSets
    .filter((s) => s.userId !== userId && s.visibility === "Class")
    .map((s) => s.id);

  const [allowedClassRows, collabRows, otherUsers] = await Promise.all([
    classSetIdsToCheck.length > 0
      ? prisma.allowedClassesOnStudySets.findMany({
          where: {
            studySetId: { in: classSetIdsToCheck },
            class: {
              members: {
                some: {
                  userId,
                  deletedAt: null,
                },
              },
            },
          },
          select: { studySetId: true },
        })
      : Promise.resolve([] as Array<{ studySetId: string }>),
    collabSetIds.length > 0
      ? prisma.studySetCollaborator.findMany({
          where: { studySetId: { in: collabSetIds } },
          select: {
            studySetId: true,
            user: { select: { image: true } },
          },
        })
      : Promise.resolve(
          [] as Array<{ studySetId: string; user: { image: string | null } }>,
        ),
    otherUserIds.length > 0
      ? prisma.user.findMany({
          where: { id: { in: otherUserIds } },
          select: { id: true, username: true, image: true },
        })
      : Promise.resolve(
          [] as Array<{
            id: string;
            username: string | null;
            image: string | null;
          }>,
        ),
  ]);

  const userById = new Map<
    string,
    { username: string | null; image: string | null }
  >();
  if (currentUser) {
    userById.set(currentUser.id, {
      username: currentUser.username,
      image: currentUser.image,
    });
  }
  for (const u of otherUsers) {
    userById.set(u.id, { username: u.username, image: u.image });
  }

  const allowedClassSetIds =
    classSetIdsToCheck.length > 0
      ? new Set(allowedClassRows.map((a) => a.studySetId))
      : null;

  const collabBySetId = new Map<string, string[]>();
  for (const row of collabRows) {
    const list = collabBySetId.get(row.studySetId) ?? [];
    list.push(row.user.image || "");
    collabBySetId.set(row.studySetId, list);
  }

  return rawSets
    .filter((s) => {
      if (s.userId === userId) return true;
      if (s.visibility === "Private") return false;
      if (s.visibility === "Class") {
        return allowedClassSetIds?.has(s.id) ?? false;
      }
      return true;
    })
    .sort((a, b) => (orderById.get(a.id) ?? 0) - (orderById.get(b.id) ?? 0))
    .slice(0, 16)
    .map((set) => {
      const collabAvatars = collabBySetId.get(set.id) ?? [];
      const owner = userById.get(set.userId);
      return {
        ...set,
        _count: {
          terms: termCountById.get(set.id) ?? 0,
          collaborators: collabAvatars.length,
        },
        viewedAt: viewedAtById.get(set.id)!,
        user: {
          username: owner?.username ?? "",
          image: owner?.image ?? "",
        },
        collaborators: {
          total: collabAvatars.length,
          avatars: collabAvatars.slice(0, 5),
        },
      };
    });
};

export const getRecentDrafts = async (prisma: PrismaClient, userId: string) => {
  const candidates = await prisma.studySet.findMany({
    where: {
      userId: userId,
      created: false,
    },
    select: {
      id: true,
      userId: true,
      title: true,
      type: true,
      description: true,
      savedAt: true,
      createdAt: true,
      tags: true,
      visibility: true,
      wordLanguage: true,
      definitionLanguage: true,
      ankiTemplate: true,
      user: {
        select: {
          username: true,
          image: true,
        },
      },
      _count: {
        select: {
          terms: true,
        },
      },
    },
    orderBy: {
      savedAt: "desc",
    },
    take: 16,
  });

  if (candidates.length === 0) return [];

  const untitledIds = candidates
    .filter((s) => s.title === "" && s._count.terms > 0)
    .map((s) => s.id);

  let nonEmptyUntitledIds = new Set<string>();
  if (untitledIds.length > 0) {
    const terms = await prisma.term.findMany({
      where: {
        studySetId: { in: untitledIds },
        OR: [{ word: { not: "" } }, { definition: { not: "" } }],
      },
      select: { studySetId: true },
      distinct: ["studySetId"],
    });
    nonEmptyUntitledIds = new Set(terms.map((t) => t.studySetId));
  }

  return candidates
    .filter((s) => s.title !== "" || nonEmptyUntitledIds.has(s.id))
    .map((set) => ({
      ...set,
      user: {
        username: set.user.username!,
        image: set.user.image!,
      },
    }));
};
