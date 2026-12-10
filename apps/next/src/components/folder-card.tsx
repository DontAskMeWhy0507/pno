import React from "react";

import type { Folder } from "@pno/prisma/client";

import { IconFolder } from "@tabler/icons-react";

import { plural } from "../utils/string";
import { GenericCard } from "./generic-card";

export interface FolderCardProps {
  folder: Pick<Folder, "id" | "title" | "slug">;
  numSets: number;
  user: {
    username: string | null;
    image: string | null;
  };
  removable?: boolean;
  onRemove?: () => void;
}

export const FolderCard: React.FC<FolderCardProps> = ({
  folder,
  numSets,
  user,
  removable = false,
  onRemove,
}) => {
  const folderUrl = `/@${user.username}/folders/${folder.slug ?? folder.id}`;
  return (
    <GenericCard
      title={folder.title}
      numItems={numSets}
      url={folderUrl}
      itemsLabel={"set"}
      user={user}
      leftIcon={<IconFolder size={16} />}
      reverseTitle
      removable={removable}
      onRemove={onRemove}
      favoriteItem={{
        id: `folder:${folder.id}`,
        kind: "folder",
        title: folder.title,
        subtitle: plural(numSets, "set"),
        href: folderUrl,
      }}
    />
  );
};
