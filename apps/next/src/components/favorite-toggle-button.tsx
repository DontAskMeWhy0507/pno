import React from "react";

import { IconButton, Tooltip } from "@chakra-ui/react";
import { IconStar, IconStarFilled } from "@tabler/icons-react";

import { useFavorites, type FavoriteItem } from "../lib/favorites";

export interface FavoriteToggleButtonProps {
  item: Omit<FavoriteItem, "addedAt">;
  size?: "xs" | "sm" | "md";
  stopPropagation?: boolean;
}

export const FavoriteToggleButton: React.FC<FavoriteToggleButtonProps> = ({
  item,
  size = "xs",
  stopPropagation = true,
}) => {
  const { isFavorited, toggleFavorite } = useFavorites();
  const favorited = isFavorited(item.id);

  return (
    <Tooltip label={favorited ? "Remove from favorites" : "Add to favorites"}>
      <IconButton
        pos="relative"
        zIndex={20}
        aria-label={
          favorited
            ? `Remove ${item.title} from favorites`
            : `Add ${item.title} to favorites`
        }
        aria-pressed={favorited}
        icon={
          favorited ? (
            <IconStarFilled size={size === "xs" ? 16 : 18} />
          ) : (
            <IconStar size={size === "xs" ? 16 : 18} />
          )
        }
        size={size}
        variant="ghost"
        rounded="full"
        color={favorited ? "yellow.400" : "gray.400"}
        _hover={{
          color: "yellow.400",
          bg: "blackAlpha.50",
        }}
        _dark={{
          _hover: {
            color: "yellow.300",
            bg: "whiteAlpha.100",
          },
        }}
        flexShrink={0}
        onClick={(e) => {
          if (stopPropagation) {
            e.preventDefault();
            e.stopPropagation();
          }
          toggleFavorite(item);
        }}
      />
    </Tooltip>
  );
};
