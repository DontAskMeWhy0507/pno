import { eventBus } from "../lib/event-bus";
import type { FavoriteItem } from "../lib/favorites";

export const menuEventChannel = eventBus<{
  createFolder: (setId?: string) => void;
  openImportDialog: (edit?: boolean) => void;
  openAnkiImportDialog: () => void;
  openAnkiConnectSync: (deckName?: string) => void;
  openCreateAnkiDeck: () => void;
  openCommandMenu: () => void;
  openFavorites: () => void;
  favoritesChanged: () => void;
  favoritesLocalWrite: (items: FavoriteItem[]) => void;
  ieltsNavigate: (path: string) => void;
  folderWithSetCreated: (setId: string) => void;
  openChangelog: () => void;
  openCreateClassNotice: () => void;
  createClass: () => void;
  openSignup: (args: { message?: string; callbackUrl?: string }) => void;
  commandMenuClosed: () => void;
  openIeltsManage: () => void;
  openIeltsAddTest: () => void;
  openIeltsTestBank: () => void;
  openIeltsNewCollection: () => void;
  ieltsSearchChange: (query: string) => void;
  coursesNavigate: (path: string) => void;
  coursesSearchChange: (query: string) => void;
}>();
