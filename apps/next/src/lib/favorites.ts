import React from "react";

import { menuEventChannel } from "../events/menu";

export type FavoriteKind = "quiz" | "anki" | "folder" | "ielts" | "course";

export interface FavoriteItem {
  id: string;
  kind: FavoriteKind;
  title: string;
  subtitle?: string;
  href: string;
  addedAt: number;
}

const STORAGE_KEY = "pno_favorites_v1";

export function isValidFavoriteItem(x: unknown): x is FavoriteItem {
  if (!x || typeof x !== "object") return false;
  const obj = x as Record<string, unknown>;
  return (
    typeof obj.id === "string" &&
    typeof obj.kind === "string" &&
    typeof obj.title === "string" &&
    typeof obj.href === "string"
  );
}

export function loadFavorites(): FavoriteItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidFavoriteItem);
  } catch {
    return [];
  }
}

function persistFavorites(items: FavoriteItem[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
    // Ignore storage quota errors
  }
  menuEventChannel.emit("favoritesChanged");
}

export function replaceLocalFavorites(items: FavoriteItem[]) {
  const valid = items.filter(isValidFavoriteItem);
  persistFavorites(valid);
}

export function toggleFavorite(item: Omit<FavoriteItem, "addedAt">): {
  added: boolean;
  items: FavoriteItem[];
} {
  const current = loadFavorites();
  const exists = current.some((f) => f.id === item.id);
  if (exists) {
    const next = current.filter((f) => f.id !== item.id);
    persistFavorites(next);
    menuEventChannel.emit("favoritesLocalRemove", item.id);
    return { added: false, items: next };
  }
  const addedItem: FavoriteItem = { ...item, addedAt: Date.now() };
  const next = [addedItem, ...current];
  persistFavorites(next);
  menuEventChannel.emit("favoritesLocalAdd", addedItem);
  return { added: true, items: next };
}

export function removeFavorite(id: string): FavoriteItem[] {
  const next = loadFavorites().filter((f) => f.id !== id);
  persistFavorites(next);
  menuEventChannel.emit("favoritesLocalRemove", id);
  return next;
}

export function useFavorites() {
  const [items, setItems] = React.useState<FavoriteItem[]>([]);

  React.useEffect(() => {
    const sync = () => setItems(loadFavorites());
    sync();
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) sync();
    };
    menuEventChannel.on("favoritesChanged", sync);
    window.addEventListener("storage", onStorage);
    return () => {
      menuEventChannel.off("favoritesChanged", sync);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const favoriteIds = React.useMemo(
    () => new Set(items.map((i) => i.id)),
    [items],
  );

  return {
    favorites: items,
    favoriteIds,
    isFavorited: React.useCallback(
      (id: string) => favoriteIds.has(id),
      [favoriteIds],
    ),
    toggleFavorite,
    removeFavorite,
  };
}
