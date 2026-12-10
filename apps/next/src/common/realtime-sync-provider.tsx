import { useSession } from "next-auth/react";
import React from "react";

import { type RouterOutputs, api } from "@pno/trpc";

import { menuEventChannel } from "../events/menu";
import {
  type FavoriteItem,
  isValidFavoriteItem,
  loadFavorites,
  replaceLocalFavorites,
} from "../lib/favorites";
import { readRecentCache } from "../lib/local-query-cache";
import { broadcastSync, subscribeSync } from "../lib/sync-bus";

type RecentOutput = RouterOutputs["recent"]["get"];

const LAST_ACTIVE_USER_KEY = "pno_active_user_id_v1";

const SHARED_FEATURE_EXACT_KEYS = [
  "pno_personal_tracker_v2",
  "pno_favorites_v1",
  "pno_courses_progress_v1",
  "pno_courses_custom_v1",
  "pno_courses_deleted_v1",
  "ielts_exams_list_v3",
  "ielts_deleted_exam_ids_v3",
  "ielts_collections_list_v1",
  "ielts_deleted_collections_v2",
  "ielts_writing_exams_custom",
  "ielts_writing_exams_deleted",
  "ielts_speaking_exams_custom",
  "ielts_speaking_exams_deleted",
  "ielts_cloud_migrated_v1",
];

const SHARED_FEATURE_PREFIXES = [
  "ielts_exam_progress_v1_",
  "ielts_writing_progress_v1_",
  "ielts_speaking_progress_v1_",
  "pno_blocks_highscore_",
  "pno_gravity_highscore_",
];

function clearSharedFeatureLocalCaches(): void {
  if (
    typeof window === "undefined" ||
    typeof window.localStorage === "undefined"
  ) {
    return;
  }
  try {
    for (const key of SHARED_FEATURE_EXACT_KEYS) {
      window.localStorage.removeItem(key);
    }
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (!k) continue;
      if (SHARED_FEATURE_PREFIXES.some((prefix) => k.startsWith(prefix))) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      window.localStorage.removeItem(k);
    }
  } catch {
    // Ignore storage errors
  }
}

export default function RealtimeSyncProvider() {
  const { data: session, status } = useSession();
  const userId = session?.user?.id;
  const utils = api.useContext();

  const [isVisible, setIsVisible] = React.useState(() =>
    typeof document === "undefined"
      ? true
      : document.visibilityState === "visible",
  );

  const seededRecentUserRef = React.useRef<string | null>(null);
  const prevQuizVersionRef = React.useRef<string | null>(null);
  const prevAnkiVersionRef = React.useRef<string | null>(null);
  const prevIeltsVersionRef = React.useRef<string | null>(null);
  const prevCoursesVersionRef = React.useRef<string | null>(null);
  const prevTrackerVersionRef = React.useRef<string | null>(null);
  const prevFavoritesVersionRef = React.useRef<string | null>(null);
  const migratedFavoritesUserRef = React.useRef<string | null>(null);
  const lastFavoritesHydratedAtRef = React.useRef<number>(0);
  const pendingFavoritesOpsRef = React.useRef<number>(0);

  React.useEffect(() => {
    prevQuizVersionRef.current = null;
    prevAnkiVersionRef.current = null;
    prevIeltsVersionRef.current = null;
    prevCoursesVersionRef.current = null;
    prevTrackerVersionRef.current = null;
    prevFavoritesVersionRef.current = null;
    lastFavoritesHydratedAtRef.current = 0;
  }, [userId]);

  React.useEffect(() => {
    if (status !== "authenticated" || !userId) return;
    if (
      typeof window === "undefined" ||
      typeof window.localStorage === "undefined"
    ) {
      return;
    }
    try {
      const prevUserId = window.localStorage.getItem(LAST_ACTIVE_USER_KEY);
      if (prevUserId && prevUserId !== userId) {
        clearSharedFeatureLocalCaches();
        menuEventChannel.emit("favoritesChanged");
        void utils.courses.bootstrap.invalidate();
        void utils.ielts.bootstrap.invalidate();
        void utils.tracker.get.invalidate();
        void utils.favorites.get.invalidate();
      }
      window.localStorage.setItem(LAST_ACTIVE_USER_KEY, userId);
    } catch {
      // Ignore storage errors
    }
  }, [status, userId, utils]);

  React.useEffect(() => {
    if (typeof document === "undefined") return;
    const onVisibilityChange = () => {
      setIsVisible(document.visibilityState === "visible");
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  // Layer 1: Seed recent.get cache from localStorage on client mount (post-hydration)
  React.useEffect(() => {
    if (status !== "authenticated" || !userId) return;
    if (seededRecentUserRef.current === userId) return;
    seededRecentUserRef.current = userId;

    if (!utils.recent.get.getData()) {
      const cached = readRecentCache<RecentOutput>(userId);
      if (cached?.data) {
        utils.recent.get.setData(undefined, cached.data);
        void utils.recent.get.invalidate();
      }
    }
  }, [status, userId, utils]);

  // Global Favorites cloud sync bridge
  const favoritesQuery = api.favorites.get.useQuery(undefined, {
    enabled: status === "authenticated",
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    staleTime: 10_000,
  });

  const normalizeFavoritesList = React.useCallback(
    (raw: unknown): FavoriteItem[] | null => {
      if (!Array.isArray(raw)) return null;
      return raw.filter(isValidFavoriteItem).map((item) => ({
        ...item,
        addedAt: typeof item.addedAt === "number" ? item.addedAt : Date.now(),
      }));
    },
    [],
  );

  const saveFavoritesMutation = api.favorites.save.useMutation({
    onMutate: () => {
      pendingFavoritesOpsRef.current += 1;
    },
    onSuccess: (data) => {
      broadcastSync("favorites");
      if (pendingFavoritesOpsRef.current <= 1) {
        const valid = normalizeFavoritesList(data?.items);
        if (valid) replaceLocalFavorites(valid);
      }
    },
    onSettled: () => {
      pendingFavoritesOpsRef.current = Math.max(
        0,
        pendingFavoritesOpsRef.current - 1,
      );
    },
  });
  const addFavoriteMutation = api.favorites.add.useMutation({
    onMutate: () => {
      pendingFavoritesOpsRef.current += 1;
    },
    onSuccess: (data) => {
      broadcastSync("favorites");
      if (pendingFavoritesOpsRef.current <= 1) {
        const valid = normalizeFavoritesList(data?.items);
        if (valid) replaceLocalFavorites(valid);
      }
    },
    onSettled: () => {
      pendingFavoritesOpsRef.current = Math.max(
        0,
        pendingFavoritesOpsRef.current - 1,
      );
    },
  });
  const removeFavoriteMutation = api.favorites.remove.useMutation({
    onMutate: () => {
      pendingFavoritesOpsRef.current += 1;
    },
    onSuccess: (data) => {
      broadcastSync("favorites");
      if (pendingFavoritesOpsRef.current <= 1) {
        const valid = normalizeFavoritesList(data?.items);
        if (valid) replaceLocalFavorites(valid);
      }
    },
    onSettled: () => {
      pendingFavoritesOpsRef.current = Math.max(
        0,
        pendingFavoritesOpsRef.current - 1,
      );
    },
  });

  const saveFavoritesRef = React.useRef(saveFavoritesMutation.mutate);
  saveFavoritesRef.current = saveFavoritesMutation.mutate;
  const addFavoriteRef = React.useRef(addFavoriteMutation.mutate);
  addFavoriteRef.current = addFavoriteMutation.mutate;
  const removeFavoriteRef = React.useRef(removeFavoriteMutation.mutate);
  removeFavoriteRef.current = removeFavoriteMutation.mutate;

  React.useEffect(() => {
    if (status !== "authenticated" || !userId || !favoritesQuery.isFetched) {
      return;
    }
    if (pendingFavoritesOpsRef.current > 0) {
      return;
    }
    if (favoritesQuery.dataUpdatedAt === lastFavoritesHydratedAtRef.current) {
      return;
    }
    lastFavoritesHydratedAtRef.current = favoritesQuery.dataUpdatedAt;

    const cloudRow = favoritesQuery.data;
    if (!cloudRow) {
      if (migratedFavoritesUserRef.current !== userId) {
        migratedFavoritesUserRef.current = userId;
        const local = loadFavorites();
        if (local.length > 0) {
          saveFavoritesRef.current({ items: local, mode: "merge" });
        }
      }
      return;
    }

    const valid = normalizeFavoritesList(cloudRow.items);
    if (valid) {
      replaceLocalFavorites(valid);
    }
  }, [
    status,
    userId,
    favoritesQuery.isFetched,
    favoritesQuery.data,
    favoritesQuery.dataUpdatedAt,
    normalizeFavoritesList,
  ]);

  React.useEffect(() => {
    if (status !== "authenticated") return;
    const onLocalAdd = (item: FavoriteItem) => {
      addFavoriteRef.current(item);
    };
    const onLocalRemove = (id: string) => {
      removeFavoriteRef.current({ id });
    };
    const onLocalWrite = (items: FavoriteItem[]) => {
      saveFavoritesRef.current({ items, mode: "merge" });
    };
    menuEventChannel.on("favoritesLocalAdd", onLocalAdd);
    menuEventChannel.on("favoritesLocalRemove", onLocalRemove);
    menuEventChannel.on("favoritesLocalWrite", onLocalWrite);
    return () => {
      menuEventChannel.off("favoritesLocalAdd", onLocalAdd);
      menuEventChannel.off("favoritesLocalRemove", onLocalRemove);
      menuEventChannel.off("favoritesLocalWrite", onLocalWrite);
    };
  }, [status]);

  // Layer 3: Cross-device lightweight version pulse while tab is visible
  const versionsQuery = api.sync.versions.useQuery(undefined, {
    enabled: status === "authenticated" && isVisible,
    refetchInterval: isVisible ? 10_000 : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    staleTime: 5_000,
  });

  React.useEffect(() => {
    const versions = versionsQuery.data;
    if (!versions) return;

    if (
      prevQuizVersionRef.current !== null &&
      prevQuizVersionRef.current !== versions.quizVersion
    ) {
      void utils.recent.get.invalidate();
      void utils.studySets.byId.invalidate();
      void utils.anki.getDeckTree.invalidate();
    }
    prevQuizVersionRef.current = versions.quizVersion;

    if (
      prevAnkiVersionRef.current !== null &&
      prevAnkiVersionRef.current !== versions.ankiVersion
    ) {
      void utils.anki.getDeckTree.invalidate();
      void utils.anki.getReviewQueue.invalidate();
      void utils.recent.get.invalidate();
    }
    prevAnkiVersionRef.current = versions.ankiVersion;

    if (
      prevIeltsVersionRef.current !== null &&
      prevIeltsVersionRef.current !== versions.ieltsVersion
    ) {
      void utils.ielts.bootstrap.invalidate();
    }
    prevIeltsVersionRef.current = versions.ieltsVersion;

    if (
      prevCoursesVersionRef.current !== null &&
      prevCoursesVersionRef.current !== versions.coursesVersion
    ) {
      void utils.courses.bootstrap.invalidate();
    }
    prevCoursesVersionRef.current = versions.coursesVersion;

    if (
      prevTrackerVersionRef.current !== null &&
      prevTrackerVersionRef.current !== versions.trackerVersion
    ) {
      void utils.tracker.get.invalidate();
    }
    prevTrackerVersionRef.current = versions.trackerVersion;

    if (
      prevFavoritesVersionRef.current !== null &&
      prevFavoritesVersionRef.current !== versions.favoritesVersion
    ) {
      void utils.favorites.get.invalidate();
    }
    prevFavoritesVersionRef.current = versions.favoritesVersion;
  }, [versionsQuery.data, utils]);

  // Layer 3: Cross-tab instant sync via BroadcastChannel
  React.useEffect(() => {
    if (status !== "authenticated") return;
    return subscribeSync((msg) => {
      if (msg.scope === "quiz" || msg.scope === "all") {
        void utils.recent.get.invalidate();
        void utils.anki.getDeckTree.invalidate();
        void utils.anki.getReviewQueue.invalidate();
        if (msg.entityId) {
          void utils.studySets.byId.invalidate({ studySetId: msg.entityId });
        } else {
          void utils.studySets.byId.invalidate();
        }
      }
      if (msg.scope === "ielts" || msg.scope === "all") {
        void utils.ielts.bootstrap.invalidate();
      }
      if (msg.scope === "courses" || msg.scope === "all") {
        void utils.courses.bootstrap.invalidate();
      }
      if (msg.scope === "tracker" || msg.scope === "all") {
        void utils.tracker.get.invalidate();
      }
      if (msg.scope === "favorites" || msg.scope === "all") {
        void utils.favorites.get.invalidate();
      }
    });
  }, [status, utils]);

  return null;
}
