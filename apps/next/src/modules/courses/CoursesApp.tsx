import { useSession } from "next-auth/react";
import React from "react";

import { api } from "@pno/trpc";

import {
  Alert,
  AlertIcon,
  Box,
  Button,
  Center,
  Spinner,
  Stack,
  Text,
  useDisclosure,
  useToast,
} from "@chakra-ui/react";

import { menuEventChannel } from "../../events/menu";
import { broadcastSync } from "../../lib/sync-bus";
import { CourseEditor } from "./components/CourseEditor";
import { CoursePlayer } from "./components/CoursePlayer";
import { CoursesCatalog } from "./components/CoursesCatalog";
import { SmartImportModal } from "./components/SmartImportModal";
import type {
  CourseDetail,
  CoursesManifest,
  CoursesProgressStore,
  QuizLessonProgress,
} from "./types";
import {
  buildCoursesPath,
  deleteCourseLocal,
  getCourseProgress,
  hydrateCoursesFromCloud,
  loadCoursesProgress,
  loadCustomCourses,
  loadDeletedCourseIds,
  mergeManifestWithCustom,
  normalizeCourseDetail,
  parseCoursesLocation,
  restoreDeletedCoursesLocal,
  saveCustomCourseLocal,
  savePracticeDraft,
  saveQuizState,
  setLastVisitedLesson,
  toggleLessonCompleted,
} from "./utils/storage";

const DATA_VERSION = process.env.NEXT_PUBLIC_DATA_VERSION;

function withDataVersion(url: string): string {
  return DATA_VERSION ? `${url}?v=${encodeURIComponent(DATA_VERSION)}` : url;
}

export default function CoursesApp() {
  const toast = useToast();
  const { data: session, status } = useSession();
  const userId = session?.user?.id ?? null;
  const {
    isOpen: isImportOpen,
    onOpen: onImportOpen,
    onClose: onImportClose,
  } = useDisclosure();

  const [baseManifest, setBaseManifest] =
    React.useState<CoursesManifest | null>(null);
  const [manifestError, setManifestError] = React.useState<string | null>(null);

  const [customCourses, setCustomCourses] = React.useState<
    Record<string, CourseDetail>
  >(() => loadCustomCourses());
  const [deletedIds, setDeletedIds] = React.useState<string[]>(() =>
    loadDeletedCourseIds(),
  );

  const [courseCache, setCourseCache] = React.useState<
    Record<string, CourseDetail>
  >({});
  const [loadingCourseId, setLoadingCourseId] = React.useState<string | null>(
    null,
  );
  const [courseError, setCourseError] = React.useState<string | null>(null);

  const [editingTarget, setEditingTarget] = React.useState<{
    course: CourseDetail;
    isNew: boolean;
  } | null>(null);

  const [route, setRoute] = React.useState<{
    courseId?: string;
    lessonId?: string;
  }>(() =>
    typeof window !== "undefined"
      ? parseCoursesLocation(window.location.pathname)
      : {},
  );

  const [searchQuery, setSearchQuery] = React.useState("");
  const [progress, setProgress] = React.useState<CoursesProgressStore>(() =>
    loadCoursesProgress(),
  );
  const progressRef = React.useRef(progress);
  progressRef.current = progress;
  const progressSyncTimersRef = React.useRef<Map<string, number>>(new Map());
  const migratedUserRef = React.useRef<string | null>(null);
  const [syncStatus, setSyncStatus] = React.useState<
    "synced" | "saving" | "offline"
  >("synced");

  const upsertCourseMutation = api.courses.upsertCourse.useMutation({
    onMutate: () => setSyncStatus("saving"),
    onSuccess: () => {
      setSyncStatus("synced");
      broadcastSync("courses");
    },
    onError: () => setSyncStatus("offline"),
  });

  const deleteCourseMutation = api.courses.deleteCourse.useMutation({
    onMutate: () => setSyncStatus("saving"),
    onSuccess: () => {
      setSyncStatus("synced");
      broadcastSync("courses");
    },
    onError: () => setSyncStatus("offline"),
  });

  const restoreDefaultsMutation = api.courses.restoreDefaults.useMutation({
    onMutate: () => setSyncStatus("saving"),
    onSuccess: () => {
      setSyncStatus("synced");
      broadcastSync("courses");
    },
    onError: () => setSyncStatus("offline"),
  });

  const saveProgressMutation = api.courses.saveProgress.useMutation({
    onMutate: () => setSyncStatus("saving"),
    onSuccess: () => {
      setSyncStatus("synced");
      broadcastSync("courses");
    },
    onError: () => setSyncStatus("offline"),
  });

  React.useEffect(() => {
    const timers = progressSyncTimersRef.current;
    return () => {
      for (const id of timers.values()) {
        window.clearTimeout(id);
      }
      timers.clear();
    };
  }, []);

  api.courses.bootstrap.useQuery(undefined, {
    enabled: status === "authenticated",
    retry: false,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    staleTime: 10_000,
    onSuccess: (data) => {
      const localCustomBefore = loadCustomCourses();
      const localProgBefore = loadCoursesProgress();

      const hydrated = hydrateCoursesFromCloud(
        data.customCourses,
        data.progressList,
      );
      setCustomCourses(hydrated.custom);
      setDeletedIds(hydrated.deleted);
      progressRef.current = hydrated.progress;
      setProgress(hydrated.progress);
      setSyncStatus("synced");

      if (userId && migratedUserRef.current !== userId) {
        migratedUserRef.current = userId;
        const cloudDeletedSet = new Set(
          data.customCourses.filter((c) => c.deleted).map((c) => c.courseId),
        );
        const cloudCourseUpdatedMap = new Map<string, number>();
        for (const c of data.customCourses) {
          if (c.deleted) continue;
          const ts =
            c.data &&
            typeof c.data === "object" &&
            typeof (c.data as { updatedAt?: unknown }).updatedAt === "number"
              ? (c.data as { updatedAt: number }).updatedAt
              : 0;
          cloudCourseUpdatedMap.set(c.courseId, ts);
        }

        for (const [cid, localCourse] of Object.entries(localCustomBefore)) {
          if (cloudDeletedSet.has(cid)) continue;
          const cloudTs = cloudCourseUpdatedMap.get(cid);
          if (cloudTs === undefined || (localCourse.updatedAt ?? 0) > cloudTs) {
            upsertCourseMutation.mutate({
              courseId: localCourse.id,
              title: localCourse.title,
              track: localCourse.track,
              level: localCourse.level,
              data: localCourse as unknown as Record<string, unknown>,
            });
          }
        }

        const cloudProgUpdatedMap = new Map<string, number>();
        for (const p of data.progressList) {
          const ts =
            p.state &&
            typeof p.state === "object" &&
            typeof (p.state as { updatedAt?: unknown }).updatedAt === "number"
              ? (p.state as { updatedAt: number }).updatedAt
              : 0;
          cloudProgUpdatedMap.set(p.courseId, ts);
        }

        for (const [cid, localProg] of Object.entries(
          localProgBefore.courses,
        )) {
          if (cloudDeletedSet.has(cid)) continue;
          const cloudTs = cloudProgUpdatedMap.get(cid);
          if (cloudTs === undefined || (localProg.updatedAt ?? 0) > cloudTs) {
            saveProgressMutation.mutate({
              courseId: cid,
              state: localProg as unknown as Record<string, unknown>,
            });
          }
        }
      }
    },
    onError: () => {
      setSyncStatus("offline");
    },
  });

  // Load lightweight built-in manifest once
  React.useEffect(() => {
    const controller = new AbortController();
    fetch(withDataVersion("/courses-data/manifest.json"), {
      signal: controller.signal,
    })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<CoursesManifest>;
      })
      .then((data) => {
        if (!controller.signal.aborted) setBaseManifest(data);
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (!controller.signal.aborted) {
          setManifestError(
            err instanceof Error
              ? err.message
              : "Failed to load courses catalog.",
          );
        }
      });
    return () => {
      controller.abort();
    };
  }, []);

  const manifest = React.useMemo(() => {
    if (!baseManifest) return null;
    return mergeManifestWithCustom(baseManifest, customCourses, deletedIds);
  }, [baseManifest, customCourses, deletedIds]);

  const builtinIds = React.useMemo(
    () => new Set((baseManifest?.courses ?? []).map((c) => c.id)),
    [baseManifest],
  );

  // Sync browser back/forward + Navbar / CommandMenu events
  React.useEffect(() => {
    const onPopState = () => {
      setEditingTarget(null);
      setRoute(parseCoursesLocation(window.location.pathname));
    };
    const onNav = (path: string) => {
      const parsed = parseCoursesLocation(path);
      window.history.pushState({}, "", path);
      setEditingTarget(null);
      setRoute(parsed);
    };
    const onSearch = (q: string) => setSearchQuery(q);

    window.addEventListener("popstate", onPopState);
    menuEventChannel.on("coursesNavigate", onNav);
    menuEventChannel.on("coursesSearchChange", onSearch);
    return () => {
      window.removeEventListener("popstate", onPopState);
      menuEventChannel.off("coursesNavigate", onNav);
      menuEventChannel.off("coursesSearchChange", onSearch);
    };
  }, []);

  const navigateTo = React.useCallback(
    (courseId?: string, lessonId?: string) => {
      const target = buildCoursesPath(courseId, lessonId);
      if (
        typeof window !== "undefined" &&
        window.location.pathname !== target
      ) {
        window.history.pushState({}, "", target);
      }
      setEditingTarget(null);
      setRoute({ courseId, lessonId });
    },
    [],
  );

  const actionFetchAbortRef = React.useRef<AbortController | null>(null);

  React.useEffect(() => {
    return () => {
      actionFetchAbortRef.current?.abort();
    };
  }, []);

  const loadCourseDetailById = React.useCallback(
    async (cid: string, signal?: AbortSignal): Promise<CourseDetail> => {
      if (customCourses[cid]) return customCourses[cid]!;
      if (courseCache[cid]) return courseCache[cid]!;
      const res = await fetch(
        withDataVersion(`/courses-data/${encodeURIComponent(cid)}.json`),
        signal ? { signal } : undefined,
      );
      if (!res.ok) throw new Error(`Course not found (${res.status})`);
      const detail = (await res.json()) as CourseDetail;
      if (!signal?.aborted) {
        setCourseCache((prev) => ({ ...prev, [cid]: detail }));
      }
      return detail;
    },
    [customCourses, courseCache],
  );

  // Fetch selected course JSON on demand if not in customCourses/cache
  React.useEffect(() => {
    const cid = route.courseId;
    if (!cid || customCourses[cid] || courseCache[cid]) {
      setCourseError(null);
      return;
    }

    const controller = new AbortController();
    setLoadingCourseId(cid);
    setCourseError(null);

    fetch(withDataVersion(`/courses-data/${encodeURIComponent(cid)}.json`), {
      signal: controller.signal,
    })
      .then((res) => {
        if (!res.ok) throw new Error(`Course not found (${res.status})`);
        return res.json() as Promise<CourseDetail>;
      })
      .then((detail) => {
        if (controller.signal.aborted) return;
        setCourseCache((prev) => ({ ...prev, [cid]: detail }));
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (controller.signal.aborted) return;
        setCourseError(
          err instanceof Error ? err.message : "Failed to load course data.",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingCourseId(null);
      });

    return () => {
      controller.abort();
    };
  }, [route.courseId, customCourses, courseCache]);

  const activeCourse = route.courseId
    ? customCourses[route.courseId] ?? courseCache[route.courseId]
    : undefined;

  const resolvedLessonId = React.useMemo(() => {
    if (!activeCourse) return undefined;
    const allIds = activeCourse.chapters.flatMap((ch) =>
      ch.lessons.map((l) => l.id),
    );
    if (route.lessonId && allIds.includes(route.lessonId)) {
      return route.lessonId;
    }
    const saved = getCourseProgress(progress, activeCourse.id).lastLessonId;
    if (saved && allIds.includes(saved)) return saved;
    return allIds[0];
  }, [activeCourse, route.lessonId, progress]);

  const syncCourseProgress = React.useCallback(
    (nextStore: CoursesProgressStore, cid: string) => {
      if (status !== "authenticated") return;
      const existingTimer = progressSyncTimersRef.current.get(cid);
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
        progressSyncTimersRef.current.delete(cid);
      }
      const state = getCourseProgress(nextStore, cid);
      saveProgressMutation.mutate({
        courseId: cid,
        state: state as unknown as Record<string, unknown>,
      });
    },
    [status, saveProgressMutation],
  );

  const scheduleCourseProgressSync = React.useCallback(
    (cid: string, delayMs: number) => {
      if (status !== "authenticated") return;
      const existingTimer = progressSyncTimersRef.current.get(cid);
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
      }
      setSyncStatus("saving");
      const timerId = window.setTimeout(() => {
        progressSyncTimersRef.current.delete(cid);
        const state = getCourseProgress(progressRef.current, cid);
        saveProgressMutation.mutate({
          courseId: cid,
          state: state as unknown as Record<string, unknown>,
        });
      }, delayMs);
      progressSyncTimersRef.current.set(cid, timerId);
    },
    [status, saveProgressMutation],
  );

  React.useEffect(() => {
    if (activeCourse && resolvedLessonId) {
      const next = setLastVisitedLesson(
        progressRef.current,
        activeCourse.id,
        resolvedLessonId,
      );
      if (next !== progressRef.current) {
        progressRef.current = next;
        setProgress(next);
        scheduleCourseProgressSync(activeCourse.id, 1000);
      }
    }
  }, [activeCourse, resolvedLessonId, scheduleCourseProgressSync]);

  const handleOpenCourse = (courseId: string, lessonId?: string) => {
    const targetLesson =
      lessonId ?? getCourseProgress(progress, courseId).lastLessonId;
    navigateTo(courseId, targetLesson);
  };

  const handleToggleComplete = (lessonId: string, force?: boolean) => {
    if (!activeCourse) return;
    const next = toggleLessonCompleted(
      progressRef.current,
      activeCourse.id,
      lessonId,
      force,
    );
    progressRef.current = next;
    setProgress(next);
    syncCourseProgress(next, activeCourse.id);
  };

  const handleSaveQuiz = (lessonId: string, state: QuizLessonProgress) => {
    if (!activeCourse) return;
    const next = saveQuizState(
      progressRef.current,
      activeCourse.id,
      lessonId,
      state,
    );
    progressRef.current = next;
    setProgress(next);
    syncCourseProgress(next, activeCourse.id);
  };

  const handleSavePracticeDraft = (lessonId: string, code: string) => {
    if (!activeCourse) return;
    const next = savePracticeDraft(
      progressRef.current,
      activeCourse.id,
      lessonId,
      code,
    );
    progressRef.current = next;
    setProgress(next);
    scheduleCourseProgressSync(activeCourse.id, 800);
  };

  const handleCreateNew = () => {
    const starter: CourseDetail = normalizeCourseDetail({
      id: `course-${Date.now()}`,
      title: "New Custom Course",
      track: "Python",
      level: "Beginner",
      description: "Write or paste Markdown from AI to build this course.",
      estimatedHours: 3,
      chapterCount: 1,
      lessonCount: 1,
      stats: { theory: 1, practice: 0, quiz: 0, quizQuestions: 0 },
      isCustom: true,
      chapters: [
        {
          id: "ch-1",
          number: 1,
          title: "Getting Started",
          lessons: [
            {
              id: `lesson-${Date.now()}`,
              index: 1,
              globalIndex: 1,
              title: "Introduction",
              rawTitle: "Introduction",
              type: "theory",
              theory: {
                markdown:
                  "## Welcome\n\nWrite Markdown or paste text from AI here. Paste any image (`Ctrl+V`) to upload it to CDN automatically.",
                contentHtml:
                  '<h2 id="welcome">Welcome</h2><p>Write Markdown or paste text from AI here. Paste any image (<code>Ctrl+V</code>) to upload it to CDN automatically.</p>',
                headings: [{ id: "welcome", text: "Welcome", level: 2 }],
              },
            },
          ],
        },
      ],
    });
    setEditingTarget({ course: starter, isNew: true });
  };

  const handleEditCourse = async (courseId: string) => {
    actionFetchAbortRef.current?.abort();
    const controller = new AbortController();
    actionFetchAbortRef.current = controller;
    try {
      const detail = await loadCourseDetailById(courseId, controller.signal);
      if (controller.signal.aborted) return;
      setEditingTarget({
        course: structuredClone(detail),
        isNew: false,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      toast({
        title: "Failed to open course editor",
        description: err instanceof Error ? err.message : undefined,
        status: "error",
      });
    }
  };

  const handleSaveEditedCourse = (updated: CourseDetail) => {
    const nextMap = saveCustomCourseLocal(updated);
    setCustomCourses(nextMap);
    setCourseCache((prev) => ({ ...prev, [updated.id]: updated }));
    setDeletedIds((prev) => prev.filter((id) => id !== updated.id));

    upsertCourseMutation.mutate({
      courseId: updated.id,
      title: updated.title,
      track: updated.track,
      level: updated.level,
      data: updated as unknown as Record<string, unknown>,
    });

    toast({
      title: "Course saved",
      description: `${updated.title} saved locally and syncing to cloud.`,
      status: "success",
      duration: 2500,
    });
    setEditingTarget(null);
    if (route.courseId) {
      navigateTo(updated.id, updated.chapters[0]?.lessons[0]?.id);
    }
  };

  const handleImportCourse = (imported: CourseDetail) => {
    const nextMap = saveCustomCourseLocal(imported);
    setCustomCourses(nextMap);
    setCourseCache((prev) => ({ ...prev, [imported.id]: imported }));
    setDeletedIds((prev) => prev.filter((id) => id !== imported.id));

    upsertCourseMutation.mutate({
      courseId: imported.id,
      title: imported.title,
      track: imported.track,
      level: imported.level,
      data: imported as unknown as Record<string, unknown>,
    });

    toast({
      title: "Course imported",
      description: `${imported.title} (${imported.lessonCount} lessons) added.`,
      status: "success",
    });
    navigateTo(imported.id, imported.chapters[0]?.lessons[0]?.id);
  };

  const handleExportCourse = async (courseId: string) => {
    actionFetchAbortRef.current?.abort();
    const controller = new AbortController();
    actionFetchAbortRef.current = controller;
    try {
      const detail = await loadCourseDetailById(courseId, controller.signal);
      if (controller.signal.aborted) return;
      const blob = new Blob([JSON.stringify(detail, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${detail.id}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      toast({
        title: "Export failed",
        description: err instanceof Error ? err.message : undefined,
        status: "error",
      });
    }
  };

  const handleDeleteCourse = (
    courseId: string,
    title: string,
    isBuiltin: boolean,
  ) => {
    const res = deleteCourseLocal(courseId, isBuiltin);
    setCustomCourses(res.custom);
    setDeletedIds(res.deleted);
    deleteCourseMutation.mutate({ courseId });
    toast({
      title: isBuiltin ? `Hidden "${title}"` : `Deleted "${title}"`,
      status: "info",
      duration: 2500,
    });
    if (route.courseId === courseId) {
      navigateTo(undefined);
    }
  };

  const handleRestoreDefaults = () => {
    const nextDeleted = restoreDeletedCoursesLocal();
    setDeletedIds(nextDeleted);
    restoreDefaultsMutation.mutate();
    toast({
      title: "Built-in courses restored",
      status: "success",
      duration: 2500,
    });
  };

  if (manifestError) {
    return (
      <Center py={16} px={4}>
        <Alert status="error" maxW="lg" rounded="2xl">
          <AlertIcon />
          <Text fontSize="sm">{manifestError}</Text>
        </Alert>
      </Center>
    );
  }

  if (!manifest) {
    return (
      <Center py={20}>
        <Stack align="center" spacing={3}>
          <Spinner size="lg" color="blue.500" />
          <Text fontSize="sm" color="gray.500">
            Loading Data Courses...
          </Text>
        </Stack>
      </Center>
    );
  }

  if (editingTarget) {
    return (
      <CourseEditor
        initialCourse={editingTarget.course}
        isNew={editingTarget.isNew}
        onCancel={() => setEditingTarget(null)}
        onSave={handleSaveEditedCourse}
      />
    );
  }

  if (route.courseId) {
    if (courseError) {
      return (
        <Center py={16} px={4}>
          <Stack spacing={4} align="center">
            <Alert status="error" maxW="lg" rounded="2xl">
              <AlertIcon />
              <Text fontSize="sm">{courseError}</Text>
            </Alert>
            <Button onClick={() => navigateTo(undefined)} rounded="xl">
              Back to all courses
            </Button>
          </Stack>
        </Center>
      );
    }

    if (
      !activeCourse ||
      loadingCourseId === route.courseId ||
      !resolvedLessonId
    ) {
      return (
        <Center py={20}>
          <Stack align="center" spacing={3}>
            <Spinner size="lg" color="blue.500" />
            <Text fontSize="sm" color="gray.500">
              Opening course...
            </Text>
          </Stack>
        </Center>
      );
    }

    return (
      <CoursePlayer
        course={activeCourse}
        activeLessonId={resolvedLessonId}
        userProgress={getCourseProgress(progress, activeCourse.id)}
        onBackCatalog={() => navigateTo(undefined)}
        onSelectLesson={(lid) => navigateTo(activeCourse.id, lid)}
        onToggleComplete={handleToggleComplete}
        onSaveQuiz={handleSaveQuiz}
        onSavePracticeDraft={handleSavePracticeDraft}
        onEditCourse={() => void handleEditCourse(activeCourse.id)}
      />
    );
  }

  return (
    <Box>
      <CoursesCatalog
        manifest={manifest}
        progress={progress}
        searchQuery={searchQuery}
        builtinIds={builtinIds}
        hasDeletedBuiltins={deletedIds.length > 0}
        syncStatus={syncStatus}
        onSearchChange={(q) => {
          setSearchQuery(q);
          menuEventChannel.emit("coursesSearchChange", q);
        }}
        onOpenCourse={handleOpenCourse}
        onCreateNew={handleCreateNew}
        onOpenSmartImport={onImportOpen}
        onEditCourse={(cid) => void handleEditCourse(cid)}
        onExportCourse={(cid) => void handleExportCourse(cid)}
        onDeleteCourse={handleDeleteCourse}
        onRestoreDefaults={handleRestoreDefaults}
      />

      <SmartImportModal
        isOpen={isImportOpen}
        onClose={onImportClose}
        onImportCourse={handleImportCourse}
      />
    </Box>
  );
}
