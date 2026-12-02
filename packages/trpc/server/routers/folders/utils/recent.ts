import type { PrismaClient } from "@pno/prisma/client";

export const getRecentFolders = async (
  prisma: PrismaClient,
  userId: string,
  exclude?: string[],
) => {
  const recentContainers = await prisma.container.findMany({
    where: {
      userId,
      type: "Folder",
      NOT: {
        entityId: {
          in: exclude ?? [],
        },
      },
    },
    orderBy: {
      viewedAt: "desc",
    },
    take: 16,
  });
  const entityIds = recentContainers.map((e) => e.entityId);
  if (entityIds.length === 0) return [];

  const [folders, folderSetCounts] = await Promise.all([
    prisma.folder.findMany({
      where: {
        id: {
          in: entityIds,
        },
      },
      include: {
        user: {
          select: {
            username: true,
            image: true,
          },
        },
      },
    }),
    prisma.studySetsOnFolders.groupBy({
      by: ["folderId"],
      where: {
        folderId: { in: entityIds },
      },
      _count: { _all: true },
    }),
  ]);

  const viewedAtById = new Map(
    recentContainers.map((e) => [e.entityId, e.viewedAt]),
  );
  const countByFolderId = new Map(
    folderSetCounts.map((row) => [row.folderId, row._count._all]),
  );

  return folders.map((x) => ({
    ...x,
    _count: {
      studySets: countByFolderId.get(x.id) ?? 0,
    },
    viewedAt: viewedAtById.get(x.id)!,
    user: {
      username: x.user.username!,
      image: x.user.image,
    },
  }));
};
