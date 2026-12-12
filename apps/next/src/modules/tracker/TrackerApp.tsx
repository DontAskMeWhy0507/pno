import { useSession } from "next-auth/react";
import React from "react";

import { outfit } from "@pno/lib/chakra-theme";
import { api } from "@pno/trpc";

import {
  Badge,
  Box,
  Button,
  Checkbox,
  Container,
  Divider,
  Flex,
  FormControl,
  FormLabel,
  Grid,
  HStack,
  Heading,
  IconButton,
  Input,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  Progress,
  SimpleGrid,
  Stack,
  Text,
  useColorModeValue,
  useToast,
} from "@chakra-ui/react";

import {
  IconArrowDown,
  IconArrowRight,
  IconCalendar,
  IconChartBar,
  IconChecklist,
  IconChevronLeft,
  IconChevronRight,
  IconDownload,
  IconFlame,
  IconMinus,
  IconPlus,
  IconTrash,
  IconUpload,
  IconX,
} from "@tabler/icons-react";

import type { DailyTask, DayRecord, TrackerData } from "./types";
import { broadcastSync } from "../../lib/sync-bus";
import {
  addDays,
  formatDDMM,
  formatDDMMYYYY,
  formatFullViDate,
  formatRestTime,
  getTodayISO,
  getWeekInfo,
  parseISO,
} from "./utils/date";
import {
  createEmptyData,
  getActiveTasks,
  getTotalSets,
  hasTrackerContent,
  isValidTrackerData,
  loadTrackerData,
  normalizeDayRecord,
  saveTrackerData,
} from "./utils/storage";

interface ConfirmState {
  title: string;
  description: string;
  confirmLabel?: string;
  confirmColorScheme?: string;
  onConfirm: () => void;
}

const greenCheckboxSx = {
  ".chakra-checkbox__control[data-checked]": {
    bg: "green.500",
    borderColor: "green.500",
    _hover: { bg: "green.600", borderColor: "green.600" },
  },
};

export default function TrackerApp() {
  const toast = useToast();
  const { data: session, status } = useSession();
  const userId = session?.user?.id ?? null;

  const todayIso = React.useMemo(() => getTodayISO(), []);
  const initialDate = React.useMemo(() => parseISO(todayIso), [todayIso]);

  const [data, setData] = React.useState<TrackerData>(() => loadTrackerData());
  const dataRef = React.useRef<TrackerData>(data);
  dataRef.current = data;

  const [syncStatus, setSyncStatus] = React.useState<
    "synced" | "saving" | "offline"
  >("synced");

  const [selectedDate, setSelectedDate] = React.useState<string>(todayIso);
  const [viewYear, setViewYear] = React.useState<number>(
    initialDate.getFullYear(),
  );
  const [viewMonth, setViewMonth] = React.useState<number>(
    initialDate.getMonth(),
  );

  const [activeExerciseId, setActiveExerciseId] = React.useState<string | null>(
    null,
  );
  const [restSeconds, setRestSeconds] = React.useState<number | null>(null);

  const [newTaskTitle, setNewTaskTitle] = React.useState("");
  const [newExerciseName, setNewExerciseName] = React.useState("");
  const [newWeeklyTitle, setNewWeeklyTitle] = React.useState("");
  const [confirmState, setConfirmState] = React.useState<ConfirmState | null>(
    null,
  );
  const [isMonthSummaryOpen, setIsMonthSummaryOpen] = React.useState(false);

  const importInputRef = React.useRef<HTMLInputElement | null>(null);
  const syncDebounceRef = React.useRef<number | null>(null);
  const lastHydratedAtRef = React.useRef<number>(0);
  const hasHydratedOnceRef = React.useRef<boolean>(false);

  const trackerQuery = api.tracker.get.useQuery(undefined, {
    enabled: status === "authenticated",
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    staleTime: 5_000,
  });

  const saveMutation = api.tracker.save.useMutation({
    onMutate: () => setSyncStatus("saving"),
    onSuccess: (res) => {
      const resData: unknown = res.data;
      if (res.skipped && isValidTrackerData(resData)) {
        const cloudTs = Math.max(res.updatedAt, resData.updatedAt ?? 0);
        const next: TrackerData = { ...resData, updatedAt: cloudTs };
        dataRef.current = next;
        setData(next);
        saveTrackerData(next);
      }
      setSyncStatus("synced");
      broadcastSync("tracker");
    },
    onError: () => setSyncStatus("offline"),
  });
  const saveMutateRef = React.useRef(saveMutation.mutate);
  saveMutateRef.current = saveMutation.mutate;

  React.useEffect(() => {
    lastHydratedAtRef.current = 0;
    hasHydratedOnceRef.current = false;
  }, [userId]);

  React.useEffect(() => {
    return () => {
      if (syncDebounceRef.current !== null) {
        window.clearTimeout(syncDebounceRef.current);
      }
    };
  }, []);

  const scheduleCloudSave = React.useCallback(
    (
      nextData: TrackerData,
      options?: { immediate?: boolean; forceOverwrite?: boolean },
    ) => {
      if (status !== "authenticated") return;
      if (syncDebounceRef.current !== null) {
        window.clearTimeout(syncDebounceRef.current);
        syncDebounceRef.current = null;
      }
      if (options?.immediate) {
        saveMutateRef.current({
          data: nextData,
          forceOverwrite: options.forceOverwrite,
        });
        return;
      }
      setSyncStatus("saving");
      syncDebounceRef.current = window.setTimeout(() => {
        syncDebounceRef.current = null;
        saveMutateRef.current({
          data: dataRef.current,
          forceOverwrite: options?.forceOverwrite,
        });
      }, 400);
    },
    [status],
  );

  const updateUserData = React.useCallback(
    (
      updater: TrackerData | ((prev: TrackerData) => TrackerData),
      options?: { immediate?: boolean; forceOverwrite?: boolean },
    ) => {
      const prev = dataRef.current;
      const rawNext = typeof updater === "function" ? updater(prev) : updater;
      if (rawNext === prev) return;
      const stamped: TrackerData = {
        ...rawNext,
        updatedAt: Date.now(),
      };
      dataRef.current = stamped;
      setData(stamped);
      saveTrackerData(stamped);
      scheduleCloudSave(stamped, options);
    },
    [scheduleCloudSave],
  );

  // Hydrate from cloud & auto-migrate existing local data on first sign-in
  React.useEffect(() => {
    if (status !== "authenticated" || !trackerQuery.isFetched) return;
    if (trackerQuery.dataUpdatedAt === lastHydratedAtRef.current) return;
    lastHydratedAtRef.current = trackerQuery.dataUpdatedAt;

    const cloudRow = trackerQuery.data;
    if (!cloudRow) {
      if (!hasHydratedOnceRef.current) {
        hasHydratedOnceRef.current = true;
        if (hasTrackerContent(dataRef.current)) {
          const stamped: TrackerData = {
            ...dataRef.current,
            updatedAt: dataRef.current.updatedAt || Date.now(),
          };
          dataRef.current = stamped;
          setData(stamped);
          saveTrackerData(stamped);
          saveMutateRef.current({ data: stamped });
        }
      }
      return;
    }

    const cloudData: unknown = cloudRow.data;
    if (!isValidTrackerData(cloudData)) return;

    const cloudTs = Math.max(cloudRow.updatedAt, cloudData.updatedAt ?? 0);
    const localTs = dataRef.current.updatedAt ?? 0;

    if (
      !hasHydratedOnceRef.current &&
      hasTrackerContent(dataRef.current) &&
      localTs > cloudTs
    ) {
      hasHydratedOnceRef.current = true;
      saveMutateRef.current({ data: dataRef.current });
      return;
    }

    hasHydratedOnceRef.current = true;
    if (syncDebounceRef.current !== null || saveMutation.isLoading) {
      return;
    }

    const next: TrackerData = {
      ...cloudData,
      updatedAt: cloudTs,
    };
    dataRef.current = next;
    setData(next);
    saveTrackerData(next);
    setSyncStatus("synced");
  }, [
    status,
    trackerQuery.isFetched,
    trackerQuery.data,
    trackerQuery.dataUpdatedAt,
    saveMutation.isLoading,
  ]);

  // Live rest timer interval when active
  const restRunning = restSeconds !== null;
  React.useEffect(() => {
    if (!restRunning) return;
    const id = window.setInterval(() => {
      setRestSeconds((prev) => (prev === null ? null : prev + 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [restRunning]);

  // Theme tokens matching PNO's Chakra design system
  const cardBg = useColorModeValue("white", "gray.800");
  const cardBorder = useColorModeValue("gray.200", "gray.700");
  const headerGlassBg = useColorModeValue(
    "rgba(255, 255, 255, 0.86)",
    "rgba(26, 32, 44, 0.82)",
  );
  const subtleBg = useColorModeValue("gray.50", "gray.850");
  const delayedRowBg = useColorModeValue("gray.50", "whiteAlpha.50");
  const subTextColor = useColorModeValue("gray.600", "gray.300");
  const mutedTextColor = useColorModeValue("gray.600", "gray.400");
  const dividerColor = useColorModeValue("gray.100", "gray.700");
  const tealAccentText = useColorModeValue("teal.600", "teal.300");

  const activeExRowBg = useColorModeValue("teal.50", "rgba(45, 212, 191, 0.12)");
  const activeExRowBorder = useColorModeValue("teal.500", "teal.300");
  const hasSetsExBg = useColorModeValue("rgba(240, 253, 250, 0.6)", "rgba(45, 212, 191, 0.06)");
  const hasSetsExBorder = useColorModeValue("teal.200", "teal.700");

  const calSelectedBg = useColorModeValue("green.50", "rgba(72, 187, 120, 0.16)");
  const calSelectedBorder = useColorModeValue("green.500", "green.400");
  const calTodayBg = useColorModeValue("gray.50", "rgba(72, 187, 120, 0.08)");
  const calTodayBorder = useColorModeValue("green.400", "green.600");
  const calEmptyCellBg = useColorModeValue("gray.50", "whiteAlpha.50");
  const calHoverBorder = useColorModeValue("gray.400", "gray.500");

  const weekDoneBg = useColorModeValue("green.50", "rgba(72, 187, 120, 0.16)");
  const weekDoneBorder = useColorModeValue("green.300", "green.700");
  const weekDoneText = useColorModeValue("green.700", "green.300");

  const weekDoingBg = useColorModeValue("orange.50", "rgba(237, 137, 54, 0.16)");
  const weekDoingBorder = useColorModeValue("orange.300", "orange.700");
  const weekDoingText = useColorModeValue("orange.700", "orange.300");

  const weekZeroBg = useColorModeValue("gray.100", "whiteAlpha.100");
  const weekZeroBorder = useColorModeValue("gray.200", "gray.700");
  const weekZeroText = useColorModeValue("gray.600", "gray.400");
  const greenAccentText = useColorModeValue("green.600", "green.300");

  // Current day record
  const currentRecord: DayRecord = React.useMemo(
    () => normalizeDayRecord(data.days[selectedDate]),
    [data.days, selectedDate],
  );

  const activeTasks = React.useMemo(
    () => getActiveTasks(currentRecord),
    [currentRecord],
  );
  const isTasksFull = activeTasks.length >= 3;
  const totalSets = React.useMemo(
    () => getTotalSets(currentRecord),
    [currentRecord],
  );

  const activeExercise = React.useMemo(() => {
    if (currentRecord.exercises.length === 0) return null;
    return (
      currentRecord.exercises.find((x) => x.id === activeExerciseId) ??
      currentRecord.exercises[0] ??
      null
    );
  }, [currentRecord.exercises, activeExerciseId]);

  const currentWeekInfo = React.useMemo(
    () => getWeekInfo(selectedDate),
    [selectedDate],
  );
  const currentWeekProgress =
    data.weeklyProgress[currentWeekInfo.weekKey] || {};
  const weeklyDoneCount = React.useMemo(
    () =>
      data.weeklyTemplates.filter((tpl) => Boolean(currentWeekProgress[tpl.id]))
        .length,
    [data.weeklyTemplates, currentWeekProgress],
  );

  // Immutable update helper for selected/target day
  const updateDay = React.useCallback(
    (iso: string, updater: (prev: DayRecord) => DayRecord) => {
      updateUserData((prev) => {
        const current = normalizeDayRecord(prev.days[iso]);
        return {
          ...prev,
          days: {
            ...prev.days,
            [iso]: updater(current),
          },
        };
      });
    },
    [updateUserData],
  );

  const selectDate = React.useCallback(
    (iso: string, options?: { scrollToTop?: boolean; announce?: boolean }) => {
      setSelectedDate(iso);
      const dt = parseISO(iso);
      setViewYear(dt.getFullYear());
      setViewMonth(dt.getMonth());
      if (options?.scrollToTop && typeof window !== "undefined") {
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
      if (options?.announce) {
        toast({
          title: `Viewing ${formatDDMMYYYY(iso)}`,
          status: "info",
          duration: 1800,
          isClosable: true,
          position: "bottom-right",
        });
      }
    },
    [toast],
  );

  // ==================== TASK HANDLERS ====================
  const handleAddTask = (e: React.FormEvent) => {
    e.preventDefault();
    if (isTasksFull) return;
    const title = newTaskTitle.trim();
    if (!title) return;

    updateDay(selectedDate, (rec) => ({
      ...rec,
      tasks: [
        ...rec.tasks,
        {
          id: "t_" + Date.now() + Math.random().toString(36).slice(2, 6),
          title,
          done: false,
          delayedTo: null,
          fromDate: null,
          delayCount: 0,
        },
      ],
    }));
    setNewTaskTitle("");
  };

  const handleToggleTask = (taskId: string) => {
    updateDay(selectedDate, (rec) => ({
      ...rec,
      tasks: rec.tasks.map((t) =>
        t.id === taskId && !t.delayedTo ? { ...t, done: !t.done } : t,
      ),
    }));
  };

  const handleDeleteTask = (taskId: string) => {
    updateDay(selectedDate, (rec) => ({
      ...rec,
      tasks: rec.tasks.filter((t) => t.id !== taskId),
    }));
  };

  const handleDelayTask = (taskId: string) => {
    const task = currentRecord.tasks.find((t) => t.id === taskId);
    if (!task || task.delayedTo || task.done) return;

    const tomorrowIso = addDays(selectedDate, 1);
    const tomorrowRec = normalizeDayRecord(data.days[tomorrowIso]);
    const tomorrowActiveCount = getActiveTasks(tomorrowRec).length;

    const performDelay = () => {
      updateUserData((prev) => {
        const curRec = normalizeDayRecord(prev.days[selectedDate]);
        const nextRec = normalizeDayRecord(prev.days[tomorrowIso]);
        const sourceTask = curRec.tasks.find((t) => t.id === taskId);
        if (!sourceTask || sourceTask.delayedTo || sourceTask.done) return prev;

        return {
          ...prev,
          days: {
            ...prev.days,
            [selectedDate]: {
              ...curRec,
              tasks: curRec.tasks.map((t) =>
                t.id === taskId ? { ...t, delayedTo: tomorrowIso } : t,
              ),
            },
            [tomorrowIso]: {
              ...nextRec,
              tasks: [
                ...nextRec.tasks,
                {
                  id:
                    "t_" + Date.now() + Math.random().toString(36).slice(2, 6),
                  title: sourceTask.title,
                  done: false,
                  delayedTo: null,
                  fromDate: sourceTask.fromDate || selectedDate,
                  delayCount: (sourceTask.delayCount || 0) + 1,
                },
              ],
            },
          },
        };
      });

      toast({
        title: `Moved task to ${formatDDMM(tomorrowIso)}`,
        status: "warning",
        duration: 2000,
        isClosable: true,
        position: "bottom-right",
      });
    };

    if (tomorrowActiveCount >= 3) {
      setConfirmState({
        title: `${formatDDMM(tomorrowIso)} already has 3/3 tasks`,
        description: `Move "${task.title}" to ${formatDDMM(tomorrowIso)} anyway?`,
        confirmLabel: "Move anyway",
        confirmColorScheme: "orange",
        onConfirm: performDelay,
      });
    } else {
      performDelay();
    }
  };

  // ==================== TRAINING HANDLERS ====================
  const triggerSetCompleted = (exId: string) => {
    const target = currentRecord.exercises.find((x) => x.id === exId);
    if (!target) return;
    const nextSets = (Number(target.sets) || 0) + 1;

    setActiveExerciseId(exId);
    updateDay(selectedDate, (rec) => ({
      ...rec,
      exercises: rec.exercises.map((ex) =>
        ex.id === exId ? { ...ex, sets: nextSets } : ex,
      ),
    }));
    setRestSeconds(0);

    toast({
      title: `Completed Set #${nextSets} — ${target.name}`,
      status: "success",
      duration: 1600,
      isClosable: true,
      position: "bottom-right",
    });
  };

  const handleDecrementSet = (exId: string) => {
    setActiveExerciseId(exId);
    updateDay(selectedDate, (rec) => ({
      ...rec,
      exercises: rec.exercises.map((ex) =>
        ex.id === exId && ex.sets > 0 ? { ...ex, sets: ex.sets - 1 } : ex,
      ),
    }));
  };

  const handleDeleteExercise = (exId: string) => {
    if (activeExerciseId === exId) setActiveExerciseId(null);
    updateDay(selectedDate, (rec) => ({
      ...rec,
      exercises: rec.exercises.filter((ex) => ex.id !== exId),
    }));
  };

  const handleUpdateExerciseDetail = (exId: string, detail: string) => {
    updateDay(selectedDate, (rec) => ({
      ...rec,
      exercises: rec.exercises.map((ex) =>
        ex.id === exId ? { ...ex, detail } : ex,
      ),
    }));
  };

  const handleAddExercise = (e: React.FormEvent) => {
    e.preventDefault();
    const name = newExerciseName.trim();
    if (!name) return;
    const newId = "ex_" + Date.now() + Math.random().toString(36).slice(2, 5);
    updateDay(selectedDate, (rec) => ({
      ...rec,
      exercises: [...rec.exercises, { id: newId, name, sets: 0, detail: "" }],
    }));
    setActiveExerciseId(newId);
    setNewExerciseName("");
  };

  // ==================== WEEKLY HANDLERS ====================
  const handleToggleWeekly = (tplId: string) => {
    const weekKey = currentWeekInfo.weekKey;
    updateUserData((prev) => {
      const prevMap = prev.weeklyProgress[weekKey] || {};
      return {
        ...prev,
        weeklyProgress: {
          ...prev.weeklyProgress,
          [weekKey]: {
            ...prevMap,
            [tplId]: !prevMap[tplId],
          },
        },
      };
    });
  };

  const handleAddWeekly = (e: React.FormEvent) => {
    e.preventDefault();
    const title = newWeeklyTitle.trim();
    if (!title) return;
    updateUserData((prev) => ({
      ...prev,
      weeklyTemplates: [
        ...prev.weeklyTemplates,
        { id: "w_" + Date.now(), title },
      ],
    }));
    setNewWeeklyTitle("");
  };

  const handleDeleteWeekly = (tplId: string) => {
    updateUserData((prev) => ({
      ...prev,
      weeklyTemplates: prev.weeklyTemplates.filter((w) => w.id !== tplId),
    }));
  };

  // ==================== BACKUP & RESET HANDLERS ====================
  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify(data, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `pno-personal-tracker-${todayIso}.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast({
      title: "JSON backup exported",
      status: "success",
      duration: 2000,
      position: "bottom-right",
    });
  };

  const handleImportJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed: unknown = JSON.parse(String(reader.result));
        if (!isValidTrackerData(parsed)) {
          toast({
            title: "Invalid Personal Tracker JSON format",
            status: "error",
            duration: 3000,
            position: "bottom-right",
          });
          return;
        }
        updateUserData(parsed, { immediate: true, forceOverwrite: true });
        toast({
          title: "Data imported successfully",
          status: "success",
          duration: 2200,
          position: "bottom-right",
        });
      } catch {
        toast({
          title: "Unable to read JSON file",
          status: "error",
          duration: 3000,
          position: "bottom-right",
        });
      }
    };
    reader.readAsText(file);
  };

  const handleRequestClearAll = () => {
    setConfirmState({
      title: "Clear all tracker data?",
      description:
        "All daily tasks, workout logs, and weekly checklists stored in your account and this browser will be permanently cleared.",
      confirmLabel: "Clear all",
      confirmColorScheme: "red",
      onConfirm: () => {
        updateUserData(createEmptyData(), {
          immediate: true,
          forceOverwrite: true,
        });
        setRestSeconds(null);
        selectDate(todayIso, { scrollToTop: true });
        toast({
          title: "All tracker data cleared",
          status: "info",
          duration: 2000,
          position: "bottom-right",
        });
      },
    });
  };

  // ==================== MONTHLY SUMMARY AGGREGATION ====================
  const monthSummary = React.useMemo(() => {
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const monthStr = String(viewMonth + 1).padStart(2, "0");

    let tasksDone = 0;
    let tasksTotal = 0;
    let tasksDelayed = 0;
    let trainingDays = 0;
    let totalSetsCount = 0;
    let totalCardio = 0;
    let totalSteps = 0;

    const exerciseMap = new Map<
      string,
      { name: string; totalSets: number; sessions: number }
    >();
    const weekKeysInMonth = new Set<string>();

    const activeDays: {
      iso: string;
      dayNum: number;
      tasks: DailyTask[];
      doneCount: number;
      activeCount: number;
      setsCount: number;
      cardioMinutes: number;
      steps: string;
      trainingNotes: string;
      exercisesSummary: { name: string; sets: number; detail: string }[];
    }[] = [];

    for (let d = 1; d <= daysInMonth; d++) {
      const iso = `${viewYear}-${monthStr}-${String(d).padStart(2, "0")}`;
      weekKeysInMonth.add(getWeekInfo(iso).weekKey);

      const rawRec = data.days[iso];
      if (!rawRec) continue;
      const rec = normalizeDayRecord(rawRec);

      const active = getActiveTasks(rec);
      const doneCount = active.filter((t) => t.done).length;
      const delayedCount = rec.tasks.filter((t) => Boolean(t.delayedTo)).length;

      tasksTotal += active.length;
      tasksDone += doneCount;
      tasksDelayed += delayedCount;

      const daySets = getTotalSets(rec);
      const dayCardio = Number(rec.cardioMinutes) || 0;
      const dayStepsNum = parseInt(rec.steps, 10);

      if (daySets > 0 || dayCardio > 0) {
        trainingDays += 1;
      }
      totalSetsCount += daySets;
      totalCardio += dayCardio;
      if (!isNaN(dayStepsNum) && dayStepsNum > 0) {
        totalSteps += dayStepsNum;
      }

      const exercisesSummary: { name: string; sets: number; detail: string }[] =
        [];
      for (const ex of rec.exercises) {
        const s = Number(ex.sets) || 0;
        if (s > 0) {
          exercisesSummary.push({
            name: ex.name,
            sets: s,
            detail: ex.detail,
          });
          const key = ex.name.trim().toLowerCase();
          const prevEx = exerciseMap.get(key);
          if (prevEx) {
            prevEx.totalSets += s;
            prevEx.sessions += 1;
          } else {
            exerciseMap.set(key, {
              name: ex.name.trim(),
              totalSets: s,
              sessions: 1,
            });
          }
        }
      }

      const hasActivity =
        rec.tasks.length > 0 ||
        daySets > 0 ||
        dayCardio > 0 ||
        Boolean(rec.steps.trim()) ||
        Boolean(rec.trainingNotes.trim());

      if (hasActivity) {
        activeDays.push({
          iso,
          dayNum: d,
          tasks: rec.tasks,
          doneCount,
          activeCount: active.length,
          setsCount: daySets,
          cardioMinutes: dayCardio,
          steps: rec.steps,
          trainingNotes: rec.trainingNotes,
          exercisesSummary,
        });
      }
    }

    let weeklyDone = 0;
    const totalTemplates = data.weeklyTemplates.length;
    const weeklyTotal = weekKeysInMonth.size * totalTemplates;
    if (totalTemplates > 0) {
      weekKeysInMonth.forEach((wk) => {
        const progressMap = data.weeklyProgress[wk] || {};
        weeklyDone += data.weeklyTemplates.filter((tpl) =>
          Boolean(progressMap[tpl.id]),
        ).length;
      });
    }

    const exerciseBreakdown = Array.from(exerciseMap.values()).sort(
      (a, b) => b.totalSets - a.totalSets,
    );

    activeDays.reverse();

    return {
      tasksDone,
      tasksTotal,
      tasksDelayed,
      trainingDays,
      totalSets: totalSetsCount,
      totalCardio,
      totalSteps,
      weeklyDone,
      weeklyTotal,
      exerciseBreakdown,
      activeDays,
    };
  }, [data, viewYear, viewMonth]);

  // ==================== CALENDAR WEEKS COMPUTATION ====================
  const calendarWeeks = React.useMemo(() => {
    const firstOfMonth = new Date(viewYear, viewMonth, 1);
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const startOffset = (firstOfMonth.getDay() + 6) % 7;
    const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7;
    const numWeeks = totalCells / 7;

    const weeks: {
      days: ({ iso: string; dayNum: number } | null)[];
      weekInfo: ReturnType<typeof getWeekInfo>;
    }[] = [];

    for (let w = 0; w < numWeeks; w++) {
      const rowDays: ({ iso: string; dayNum: number } | null)[] = [];
      let sampleDateInRow: string | null = null;

      for (let d = 0; d < 7; d++) {
        const cellIdx = w * 7 + d;
        const dayNum = cellIdx - startOffset + 1;
        if (dayNum < 1 || dayNum > daysInMonth) {
          rowDays.push(null);
        } else {
          const iso = `${viewYear}-${String(viewMonth + 1).padStart(2, "0")}-${String(dayNum).padStart(2, "0")}`;
          if (!sampleDateInRow) sampleDateInRow = iso;
          rowDays.push({ iso, dayNum });
        }
      }

      weeks.push({
        days: rowDays,
        weekInfo: getWeekInfo(sampleDateInRow || todayIso),
      });
    }

    return weeks;
  }, [viewYear, viewMonth, todayIso]);

  const scrollToSection = (id: string) => {
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: "smooth" });
  };

  return (
    <Container
      maxW="full"
      pt={0}
      pb={{ base: 4, md: 6 }}
      px={{ base: 4, md: 8 }}
    >
      <Stack spacing={5}>
        {/* ==================== 0. STICKY COMPACT HEADER BAR ==================== */}
        <Box
          position="sticky"
          top={2}
          zIndex={20}
          bg={headerGlassBg}
          backdropFilter="blur(14px)"
          borderWidth="2px"
          borderColor={cardBorder}
          rounded="2xl"
          px={{ base: 3.5, sm: 4 }}
          py={{ base: 2.5, md: 3 }}
          shadow="sm"
        >
          <Flex
            direction={{ base: "column", md: "row" }}
            align={{ base: "stretch", md: "center" }}
            justify="space-between"
            gap={{ base: 2.5, md: 3 }}
          >
            <Flex align="center" justify="space-between" gap={2}>
              <HStack spacing={2} minW={0}>
                <Box
                  w={2.5}
                  h={2.5}
                  rounded="sm"
                  bg="green.500"
                  flexShrink={0}
                />
                <Heading
                  as="h1"
                  fontFamily={outfit.style.fontFamily}
                  fontSize={{ base: "md", sm: "lg" }}
                  fontWeight={800}
                  whiteSpace="nowrap"
                >
                  Personal Tracker
                </Heading>
                <Text color={mutedTextColor}>·</Text>
                <Text
                  fontSize={{ base: "xs", sm: "sm" }}
                  fontWeight={700}
                  color={greenAccentText}
                  sx={{ fontVariantNumeric: "tabular-nums" }}
                  noOfLines={1}
                >
                  {formatFullViDate(selectedDate)}
                </Text>
                {selectedDate === todayIso && (
                  <Badge
                    colorScheme="green"
                    rounded="full"
                    px={2}
                    fontSize="2xs"
                    display={{ base: "none", sm: "inline-flex" }}
                  >
                    Today
                  </Badge>
                )}
                {status === "authenticated" && (
                  <Badge
                    colorScheme={
                      syncStatus === "saving"
                        ? "blue"
                        : syncStatus === "offline"
                          ? "orange"
                          : "green"
                    }
                    variant="subtle"
                    rounded="full"
                    px={2}
                    fontSize="2xs"
                    display={{ base: "none", sm: "inline-flex" }}
                  >
                    {syncStatus === "saving"
                      ? "Saving..."
                      : syncStatus === "offline"
                        ? "Offline"
                        : "Synced"}
                  </Badge>
                )}
              </HStack>

              <Button
                display={{ base: "inline-flex", lg: "none" }}
                size="sm"
                h="32px"
                variant="outline"
                colorScheme="gray"
                rounded="lg"
                flexShrink={0}
                leftIcon={<IconArrowDown size={14} aria-hidden="true" />}
                onClick={() => scrollToSection("monthly-section")}
              >
                Calendar
              </Button>
            </Flex>

            <SimpleGrid
              columns={3}
              spacing={1.5}
              w={{ base: "full", md: "auto" }}
              flexShrink={0}
            >
              <Button
                size="sm"
                h={{ base: "40px", md: "34px" }}
                px={{ base: 2, md: 3 }}
                variant="outline"
                colorScheme="gray"
                rounded="xl"
                leftIcon={<IconChevronLeft size={14} aria-hidden="true" />}
                onClick={() => selectDate(addDays(selectedDate, -1))}
              >
                Prev Day
              </Button>
              <Button
                size="sm"
                h={{ base: "40px", md: "34px" }}
                px={{ base: 2, md: 3.5 }}
                variant={selectedDate === todayIso ? "solid" : "outline"}
                colorScheme={selectedDate === todayIso ? "green" : "gray"}
                rounded="xl"
                onClick={() => selectDate(todayIso)}
              >
                <HStack spacing={1.5}>
                  <span>Today</span>
                  {selectedDate === todayIso && (
                    <Box w={1.5} h={1.5} rounded="full" bg="white" />
                  )}
                </HStack>
              </Button>
              <Button
                size="sm"
                h={{ base: "40px", md: "34px" }}
                px={{ base: 2, md: 3 }}
                variant="outline"
                colorScheme="gray"
                rounded="xl"
                rightIcon={<IconChevronRight size={14} aria-hidden="true" />}
                onClick={() => selectDate(addDays(selectedDate, 1))}
              >
                Next Day
              </Button>
            </SimpleGrid>
          </Flex>
        </Box>

        {/* ==================== MAIN 2-COL (PC) / 1-COL (MOBILE) GRID ==================== */}
        <Grid
          templateColumns={{
            base: "1fr",
            lg: "minmax(0, 1.12fr) minmax(0, 0.88fr)",
          }}
          gap={{ base: 5, lg: 6 }}
          alignItems="start"
        >
          <Stack spacing={5} minW={0}>

        {/* ==================== SECTION 1: 1–3 DAILY PRIORITIES ==================== */}
        <Box
          bg={cardBg}
          borderWidth="2px"
          borderColor={cardBorder}
          rounded="2xl"
          p={{ base: 4, sm: 5 }}
          shadow="sm"
        >
          <Flex
            align="flex-start"
            justify="space-between"
            gap={3}
            pb={3}
            borderBottomWidth="1px"
            borderColor={dividerColor}
          >
            <Box>
              <HStack spacing={2}>
                <IconChecklist
                  size={18}
                  color="var(--chakra-colors-green-500)"
                  aria-hidden="true"
                />
                <Heading
                  as="h2"
                  fontFamily={outfit.style.fontFamily}
                  fontSize="md"
                  fontWeight={700}
                >
                  1–3 Daily Priorities
                </Heading>
              </HStack>
              <Text fontSize="xs" color={subTextColor} mt={0.5}>
                Pick your 1–3 top tasks for the day. Keep the list focused, not
                crowded.
              </Text>
            </Box>
            <Badge
              colorScheme="green"
              px={2.5}
              py={1}
              rounded="lg"
              fontSize="xs"
              fontWeight={700}
              sx={{ fontVariantNumeric: "tabular-nums" }}
              flexShrink={0}
            >
              {activeTasks.length}/3 tasks
            </Badge>
          </Flex>

          <Stack spacing={2} mt={3.5}>
            {currentRecord.tasks.length === 0 ? (
              <Box
                py={5}
                px={3}
                textAlign="center"
                borderWidth="1px"
                borderStyle="dashed"
                borderColor={cardBorder}
                rounded="xl"
              >
                <Text fontSize="xs" color={mutedTextColor}>
                  No tasks added for this day yet.
                </Text>
              </Box>
            ) : (
              currentRecord.tasks.map((t) => {
                const isDelayed = Boolean(t.delayedTo);
                return (
                  <Flex
                    key={t.id}
                    align="flex-start"
                    gap={2.5}
                    p={2.5}
                    rounded="xl"
                    borderWidth="1.5px"
                    borderColor={cardBorder}
                    bg={isDelayed ? delayedRowBg : subtleBg}
                    opacity={isDelayed ? 0.65 : 1}
                  >
                    <Box flex="1" minW={0}>
                      <Checkbox
                        colorScheme="green"
                        sx={greenCheckboxSx}
                        isChecked={t.done}
                        isDisabled={isDelayed}
                        onChange={() => handleToggleTask(t.id)}
                        alignItems="flex-start"
                        size="md"
                        w="full"
                      >
                        <Text
                          as="span"
                          display="block"
                          fontSize="sm"
                          lineHeight="snug"
                          textDecoration={t.done ? "line-through" : "none"}
                          color={t.done ? mutedTextColor : undefined}
                        >
                          {t.title}
                        </Text>
                      </Checkbox>
                      {(t.fromDate || isDelayed) && (
                        <HStack spacing={1.5} mt={1} pl={6} flexWrap="wrap">
                          {t.fromDate && (
                            <Badge
                              colorScheme="orange"
                              fontSize="2xs"
                              rounded="md"
                              px={1.5}
                              sx={{ fontVariantNumeric: "tabular-nums" }}
                            >
                              From {formatDDMM(t.fromDate)}
                            </Badge>
                          )}
                          {t.delayedTo && (
                            <Badge
                              colorScheme="orange"
                              fontSize="2xs"
                              rounded="md"
                              px={1.5}
                              sx={{ fontVariantNumeric: "tabular-nums" }}
                            >
                              Moved → {formatDDMM(t.delayedTo)}
                            </Badge>
                          )}
                        </HStack>
                      )}
                    </Box>

                    <HStack spacing={1} flexShrink={0}>
                      {!isDelayed && !t.done && (
                        <Button
                          size="xs"
                          h="32px"
                          variant="outline"
                          colorScheme="orange"
                          rounded="lg"
                          rightIcon={<IconArrowRight size={12} aria-hidden="true" />}
                          onClick={() => handleDelayTask(t.id)}
                        >
                          Delay
                        </Button>
                      )}
                      <IconButton
                        aria-label="Delete task"
                        icon={<IconX size={14} />}
                        size="xs"
                        minW="32px"
                        h="32px"
                        variant="ghost"
                        colorScheme="gray"
                        onClick={() => handleDeleteTask(t.id)}
                      />
                    </HStack>
                  </Flex>
                );
              })
            )}
          </Stack>

          {isTasksFull && (
            <Box
              mt={3}
              px={3}
              py={2}
              rounded="xl"
              bg={subtleBg}
              borderWidth="1px"
              borderColor={cardBorder}
            >
              <Text fontSize="xs" color={subTextColor}>
                Reached 3/3 priority tasks for this day — keep your list short
                to stay focused.
              </Text>
            </Box>
          )}

          <Box as="form" onSubmit={handleAddTask} mt={3.5}>
            <HStack spacing={2}>
              <Input
                size="sm"
                h={{ base: "38px", sm: "34px" }}
                fontSize={{ base: "16px", sm: "sm" }}
                rounded="xl"
                bg={subtleBg}
                value={newTaskTitle}
                onChange={(e) => setNewTaskTitle(e.target.value)}
                placeholder="Add a priority task..."
                isDisabled={isTasksFull}
              />
              <Button
                type="submit"
                size="sm"
                h={{ base: "38px", sm: "34px" }}
                colorScheme="green"
                rounded="xl"
                px={4}
                isDisabled={isTasksFull || !newTaskTitle.trim()}
              >
                Add
              </Button>
            </HStack>
          </Box>
        </Box>

        {/* ==================== SECTION 2: TRAINING ==================== */}
        <Box
          bg={cardBg}
          borderWidth="2px"
          borderColor={cardBorder}
          rounded="2xl"
          p={{ base: 4, sm: 5 }}
          shadow="sm"
        >
          <Flex
            align="center"
            justify="space-between"
            gap={2}
            pb={3}
            borderBottomWidth="1px"
            borderColor={dividerColor}
          >
            <Box>
              <HStack spacing={2}>
                <IconFlame
                  size={18}
                  color="var(--chakra-colors-teal-500)"
                  aria-hidden="true"
                />
                <Heading
                  as="h2"
                  fontFamily={outfit.style.fontFamily}
                  fontSize="md"
                  fontWeight={700}
                >
                  Training
                </Heading>
              </HStack>
              <Text fontSize="xs" color={subTextColor} mt={0.5}>
                Pick an exercise below and tap the big button after each set
              </Text>
            </Box>
            <HStack spacing={1.5} flexShrink={0}>
              {restSeconds !== null && (
                <Button
                  size="xs"
                  h="28px"
                  variant="ghost"
                  colorScheme="teal"
                  rounded="lg"
                  onClick={() => setRestSeconds(null)}
                >
                  Stop rest
                </Button>
              )}
              <Badge
                colorScheme="teal"
                px={2.5}
                py={1}
                rounded="lg"
                fontSize="xs"
                fontWeight={700}
                sx={{ fontVariantNumeric: "tabular-nums" }}
              >
                Total: {totalSets} {totalSets === 1 ? "set" : "sets"}
              </Badge>
            </HStack>
          </Flex>

          {/* Big Tactile "+1 SET XONG" Action Button */}
          <Box mt={3.5}>
            <Box
              as="button"
              type="button"
              disabled={!activeExercise}
              onClick={() =>
                activeExercise && triggerSetCompleted(activeExercise.id)
              }
              w="full"
              py={{ base: 4, sm: 5 }}
              px={5}
              rounded="2xl"
              bgGradient="linear(to-r, teal.500, teal.600)"
              _hover={
                activeExercise
                  ? { bgGradient: "linear(to-r, teal.600, teal.700)" }
                  : undefined
              }
              _active={
                activeExercise ? { transform: "scale(0.985)" } : undefined
              }
              _disabled={{ opacity: 0.5, cursor: "not-allowed" }}
              color="white"
              shadow="md"
              transition="all 0.15s ease"
              textAlign="left"
            >
              <Flex align="center" justify="space-between" gap={3}>
                <Box minW={0} flex="1">
                  <HStack spacing={2}>
                    <Text
                      fontSize="xs"
                      textTransform="uppercase"
                      letterSpacing="wider"
                      fontWeight={700}
                      opacity={0.9}
                    >
                      Active Exercise
                    </Text>
                    {restSeconds !== null && (
                      <Badge
                        bg="blackAlpha.300"
                        color="white"
                        rounded="full"
                        px={2}
                        py={0.5}
                        fontSize="2xs"
                        sx={{ fontVariantNumeric: "tabular-nums" }}
                      >
                        {formatRestTime(restSeconds)}
                      </Badge>
                    )}
                  </HStack>
                  <Text
                    fontFamily={outfit.style.fontFamily}
                    fontSize={{ base: "md", sm: "lg" }}
                    fontWeight={800}
                    noOfLines={1}
                    mt={0.5}
                  >
                    {activeExercise ? activeExercise.name : "No exercise selected"}
                  </Text>
                  <Text
                    fontSize="xs"
                    opacity={0.9}
                    mt={0.5}
                    sx={{ fontVariantNumeric: "tabular-nums" }}
                  >
                    {activeExercise
                      ? `Completed: ${activeExercise.sets} ${activeExercise.sets === 1 ? "set" : "sets"}${activeExercise.detail ? ` · ${activeExercise.detail}` : ""} (tap for set #${activeExercise.sets + 1})`
                      : "Add at least 1 exercise below to begin"}
                  </Text>
                </Box>

                <Flex
                  flexShrink={0}
                  direction="column"
                  align="center"
                  justify="center"
                  px={4}
                  py={2.5}
                  rounded="xl"
                  bg="whiteAlpha.200"
                  borderWidth="1px"
                  borderColor="whiteAlpha.300"
                >
                  <Text
                    fontFamily={outfit.style.fontFamily}
                    fontSize={{ base: "lg", sm: "xl" }}
                    fontWeight={800}
                    lineHeight="none"
                    sx={{ fontVariantNumeric: "tabular-nums" }}
                  >
                    +1 SET
                  </Text>
                  <Text fontSize="2xs" fontWeight={600} opacity={0.95} mt={1}>
                    Done set
                  </Text>
                </Flex>
              </Flex>
            </Box>
          </Box>

          {/* Exercise List */}
          <Stack spacing={2} mt={3.5}>
            {currentRecord.exercises.length === 0 ? (
              <Box
                py={4}
                textAlign="center"
                borderWidth="1px"
                borderStyle="dashed"
                borderColor={cardBorder}
                rounded="xl"
              >
                <Text fontSize="xs" color={mutedTextColor}>
                  No exercises yet. Add an exercise below.
                </Text>
              </Box>
            ) : (
              currentRecord.exercises.map((ex) => {
                const isActive = activeExercise?.id === ex.id;
                const hasSets = ex.sets > 0;
                return (
                  <Flex
                    key={ex.id}
                    direction={{ base: "column", sm: "row" }}
                    align={{ base: "stretch", sm: "center" }}
                    justify="space-between"
                    gap={2.5}
                    p={2.5}
                    rounded="xl"
                    borderWidth={isActive ? "2px" : "1.5px"}
                    borderColor={
                      isActive
                        ? activeExRowBorder
                        : hasSets
                          ? hasSetsExBorder
                          : cardBorder
                    }
                    bg={
                      isActive
                        ? activeExRowBg
                        : hasSets
                          ? hasSetsExBg
                          : subtleBg
                    }
                    transition="all 0.15s ease"
                  >
                    <Flex align="center" justify="space-between" gap={2} flex="1" minW={0}>
                      <Button
                        variant="unstyled"
                        type="button"
                        aria-pressed={isActive}
                        onClick={() => setActiveExerciseId(ex.id)}
                        display="flex"
                        alignItems="center"
                        gap={2}
                        flex="1"
                        minW={0}
                        h="auto"
                        py={1}
                        px={1}
                        rounded="md"
                        textAlign="left"
                        fontWeight={600}
                        _focusVisible={{ boxShadow: "outline" }}
                      >
                        <Box
                          w={2}
                          h={2}
                          rounded="full"
                          flexShrink={0}
                          bg={isActive ? "teal.500" : "gray.400"}
                        />
                        <Text fontSize="sm" fontWeight={600} noOfLines={1}>
                          {ex.name}
                        </Text>
                      </Button>

                      <IconButton
                        display={{ base: "inline-flex", sm: "none" }}
                        aria-label={`Delete exercise ${ex.name}`}
                        icon={<IconX size={14} />}
                        size="xs"
                        minW="32px"
                        h="32px"
                        variant="ghost"
                        colorScheme="gray"
                        onClick={() => handleDeleteExercise(ex.id)}
                      />
                    </Flex>

                    <Flex align="center" gap={1.5} flexShrink={0}>
                      <Input
                        size="xs"
                        h={{ base: "36px", sm: "32px" }}
                        fontSize={{ base: "16px", sm: "xs" }}
                        w={{ base: "full", sm: "88px" }}
                        flex={{ base: "1", sm: "0 0 auto" }}
                        rounded="lg"
                        bg={cardBg}
                        value={ex.detail}
                        placeholder="reps/weight"
                        aria-label={`Details for ${ex.name}`}
                        sx={{ fontVariantNumeric: "tabular-nums" }}
                        onChange={(e) =>
                          handleUpdateExerciseDetail(ex.id, e.target.value)
                        }
                      />
                      <IconButton
                        aria-label={`Decrease 1 set for ${ex.name}`}
                        icon={<IconMinus size={14} />}
                        size="xs"
                        minW={{ base: "36px", sm: "32px" }}
                        h={{ base: "36px", sm: "32px" }}
                        variant="outline"
                        colorScheme="gray"
                        rounded="lg"
                        isDisabled={ex.sets <= 0}
                        onClick={() => handleDecrementSet(ex.id)}
                      />
                      <Text
                        fontSize="xs"
                        fontWeight={700}
                        w="46px"
                        textAlign="center"
                        sx={{ fontVariantNumeric: "tabular-nums" }}
                        color={hasSets ? tealAccentText : mutedTextColor}
                        flexShrink={0}
                      >
                        {ex.sets} set
                      </Text>
                      <Button
                        size="xs"
                        h={{ base: "36px", sm: "32px" }}
                        px={3}
                        colorScheme="teal"
                        rounded="lg"
                        sx={{ fontVariantNumeric: "tabular-nums" }}
                        flexShrink={0}
                        onClick={() => triggerSetCompleted(ex.id)}
                      >
                        + Set
                      </Button>
                      <IconButton
                        display={{ base: "none", sm: "inline-flex" }}
                        aria-label={`Delete exercise ${ex.name}`}
                        icon={<IconX size={14} />}
                        size="xs"
                        minW="32px"
                        h="32px"
                        variant="ghost"
                        colorScheme="gray"
                        onClick={() => handleDeleteExercise(ex.id)}
                      />
                    </Flex>
                  </Flex>
                );
              })
            )}
          </Stack>

          {/* Add Custom Exercise */}
          <Box as="form" onSubmit={handleAddExercise} mt={3}>
            <HStack spacing={2}>
              <Input
                size="sm"
                h={{ base: "38px", sm: "34px" }}
                fontSize={{ base: "16px", sm: "sm" }}
                rounded="xl"
                bg={subtleBg}
                value={newExerciseName}
                onChange={(e) => setNewExerciseName(e.target.value)}
                placeholder="Add another exercise (e.g., Shoulder press, Running...)"
              />
              <Button
                type="submit"
                size="sm"
                h={{ base: "38px", sm: "34px" }}
                variant="outline"
                colorScheme="teal"
                rounded="xl"
                leftIcon={<IconPlus size={14} aria-hidden="true" />}
                isDisabled={!newExerciseName.trim()}
              >
                Add
              </Button>
            </HStack>
          </Box>

          <Divider my={4} borderColor={dividerColor} />

          {/* Supplementary Cardio / Steps / Notes */}
          <Stack spacing={3}>
            <SimpleGrid columns={{ base: 1, sm: 2 }} spacing={3}>
              <FormControl>
                <FormLabel fontSize="xs" mb={1}>
                  Cardio / Zone 2 (min)
                </FormLabel>
                <HStack spacing={1.5}>
                  <Input
                    size="sm"
                    h={{ base: "38px", sm: "34px" }}
                    fontSize={{ base: "16px", sm: "sm" }}
                    type="number"
                    min={0}
                    max={600}
                    rounded="xl"
                    bg={subtleBg}
                    sx={{ fontVariantNumeric: "tabular-nums" }}
                    placeholder="0"
                    value={
                      currentRecord.cardioMinutes
                        ? currentRecord.cardioMinutes
                        : ""
                    }
                    onChange={(e) => {
                      const val = parseInt(e.target.value, 10);
                      updateDay(selectedDate, (rec) => ({
                        ...rec,
                        cardioMinutes: isNaN(val) || val < 0 ? 0 : val,
                      }));
                    }}
                  />
                  <Button
                    size="sm"
                    h={{ base: "38px", sm: "34px" }}
                    colorScheme="teal"
                    variant="outline"
                    rounded="xl"
                    flexShrink={0}
                    sx={{ fontVariantNumeric: "tabular-nums" }}
                    onClick={() =>
                      updateDay(selectedDate, (rec) => ({
                        ...rec,
                        cardioMinutes: (Number(rec.cardioMinutes) || 0) + 10,
                      }))
                    }
                  >
                    +10m
                  </Button>
                </HStack>
              </FormControl>

              <FormControl>
                <FormLabel fontSize="xs" mb={1}>
                  Steps (optional)
                </FormLabel>
                <Input
                  size="sm"
                  h={{ base: "38px", sm: "34px" }}
                  fontSize={{ base: "16px", sm: "sm" }}
                  type="number"
                  min={0}
                  max={100000}
                  step={100}
                  rounded="xl"
                  bg={subtleBg}
                  sx={{ fontVariantNumeric: "tabular-nums" }}
                  placeholder="e.g. 8500"
                  value={currentRecord.steps}
                  onChange={(e) => {
                    const val = e.target.value;
                    updateDay(selectedDate, (rec) => ({ ...rec, steps: val }));
                  }}
                />
              </FormControl>
            </SimpleGrid>

            <FormControl>
              <FormLabel fontSize="xs" mb={1}>
                Quick notes (auto-saved)
              </FormLabel>
              <Input
                size="sm"
                h={{ base: "38px", sm: "34px" }}
                fontSize={{ base: "16px", sm: "sm" }}
                rounded="xl"
                bg={subtleBg}
                placeholder="e.g. Felt energized, increased weight slightly..."
                value={currentRecord.trainingNotes}
                onChange={(e) => {
                  const val = e.target.value;
                  updateDay(selectedDate, (rec) => ({
                    ...rec,
                    trainingNotes: val,
                  }));
                }}
              />
            </FormControl>
          </Stack>
        </Box>
          </Stack>

          {/* ==================== RIGHT COLUMN (STICKY ON PC): WEEKLY & MONTHLY ==================== */}
          <Stack
            spacing={5}
            minW={0}
            position={{ lg: "sticky" }}
            top={{ lg: "84px" }}
          >
        {/* ==================== SECTION 3: WEEKLY CHECKLIST ==================== */}
        <Box
          id="weekly-section"
          scrollMarginTop="140px"
          bg={cardBg}
          borderWidth="2px"
          borderColor={cardBorder}
          rounded="2xl"
          p={{ base: 4, sm: 5 }}
          shadow="sm"
        >
          <Flex
            align="center"
            justify="space-between"
            flexWrap="wrap"
            gap={2}
            pb={3}
            borderBottomWidth="1px"
            borderColor={dividerColor}
          >
            <Heading
              as="h2"
              fontFamily={outfit.style.fontFamily}
              fontSize="md"
              fontWeight={700}
            >
              Weekly Checklist
            </Heading>
            <HStack spacing={2}>
              <Text
                fontSize="xs"
                color={subTextColor}
                sx={{ fontVariantNumeric: "tabular-nums" }}
              >
                {currentWeekInfo.label}
              </Text>
              <Badge
                colorScheme={
                  data.weeklyTemplates.length > 0 &&
                  weeklyDoneCount === data.weeklyTemplates.length
                    ? "green"
                    : weeklyDoneCount > 0
                      ? "orange"
                      : "gray"
                }
                rounded="lg"
                px={2}
                py={0.5}
                fontSize="xs"
                sx={{ fontVariantNumeric: "tabular-nums" }}
              >
                {weeklyDoneCount}/{data.weeklyTemplates.length}
              </Badge>
            </HStack>
          </Flex>

          <Stack spacing={1.5} mt={3}>
            {data.weeklyTemplates.length === 0 ? (
              <Text fontSize="xs" color={mutedTextColor} py={2}>
                No weekly habits added yet.
              </Text>
            ) : (
              data.weeklyTemplates.map((item) => {
                const checked = Boolean(currentWeekProgress[item.id]);
                return (
                  <Flex
                    key={item.id}
                    role="group"
                    align="center"
                    gap={2.5}
                    py={1.5}
                    px={2.5}
                    rounded="xl"
                    _hover={{ bg: subtleBg }}
                    transition="background 0.15s ease"
                  >
                    <Checkbox
                      colorScheme="green"
                      sx={greenCheckboxSx}
                      isChecked={checked}
                      onChange={() => handleToggleWeekly(item.id)}
                      flex="1"
                      minW={0}
                      size="md"
                    >
                      <Text
                        as="span"
                        fontSize="sm"
                        textDecoration={checked ? "line-through" : "none"}
                        color={checked ? mutedTextColor : undefined}
                      >
                        {item.title}
                      </Text>
                    </Checkbox>
                    <IconButton
                      aria-label={`Delete habit ${item.title}`}
                      icon={<IconX size={14} />}
                      size="xs"
                      minW="32px"
                      h="32px"
                      variant="ghost"
                      colorScheme="gray"
                      opacity={{ base: 0.75, sm: 0 }}
                      _groupHover={{ opacity: 1 }}
                      _focusVisible={{ opacity: 1, boxShadow: "outline" }}
                      onClick={() => handleDeleteWeekly(item.id)}
                    />
                  </Flex>
                );
              })
            )}
          </Stack>

          <Divider my={3.5} borderColor={dividerColor} />

          <Box as="form" onSubmit={handleAddWeekly}>
            <HStack spacing={2}>
              <Input
                size="sm"
                h={{ base: "38px", sm: "34px" }}
                fontSize={{ base: "16px", sm: "sm" }}
                rounded="xl"
                bg={subtleBg}
                value={newWeeklyTitle}
                onChange={(e) => setNewWeeklyTitle(e.target.value)}
                placeholder="Add a weekly maintenance habit..."
              />
              <Button
                type="submit"
                size="sm"
                h={{ base: "38px", sm: "34px" }}
                variant="outline"
                colorScheme="green"
                rounded="xl"
                isDisabled={!newWeeklyTitle.trim()}
              >
                Add
              </Button>
            </HStack>
          </Box>
        </Box>

        {/* ==================== SECTION 4: MONTHLY CALENDAR ==================== */}
        <Box
          id="monthly-section"
          scrollMarginTop="140px"
          bg={cardBg}
          borderWidth="2px"
          borderColor={cardBorder}
          rounded="2xl"
          p={{ base: 4, sm: 5 }}
          shadow="sm"
        >
          <Flex
            align="center"
            justify="space-between"
            gap={2}
            pb={3}
            borderBottomWidth="1px"
            borderColor={dividerColor}
          >
            <HStack spacing={2}>
              <IconCalendar
                size={18}
                color="var(--chakra-colors-green-500)"
                aria-hidden="true"
              />
              <Heading
                as="h2"
                fontFamily={outfit.style.fontFamily}
                fontSize="md"
                fontWeight={700}
              >
                Monthly Calendar
              </Heading>
            </HStack>
            <HStack spacing={1.5}>
              <Button
                size="xs"
                h="32px"
                variant="outline"
                colorScheme="green"
                rounded="lg"
                leftIcon={<IconChartBar size={14} aria-hidden="true" />}
                onClick={() => setIsMonthSummaryOpen(true)}
              >
                Month stats
              </Button>
              <Button
                size="xs"
                h="32px"
                variant="outline"
                colorScheme="gray"
                rounded="lg"
                onClick={() =>
                  selectDate(todayIso, {
                    scrollToTop:
                      typeof window !== "undefined" && window.innerWidth < 1024,
                    announce: true,
                  })
                }
              >
                Jump to today
              </Button>
            </HStack>
          </Flex>

          {/* Month Navigation */}
          <Flex align="center" justify="space-between" gap={2} mt={3.5} mb={2.5}>
            <Button
              size="xs"
              h="32px"
              variant="outline"
              colorScheme="gray"
              rounded="lg"
              leftIcon={<IconChevronLeft size={14} aria-hidden="true" />}
              onClick={() => {
                if (viewMonth === 0) {
                  setViewMonth(11);
                  setViewYear((y) => y - 1);
                } else {
                  setViewMonth((m) => m - 1);
                }
              }}
            >
              Prev Month
            </Button>
            <Button
              size="xs"
              h="32px"
              px={2.5}
              variant="ghost"
              colorScheme="green"
              rounded="lg"
              fontFamily={outfit.style.fontFamily}
              fontSize="sm"
              fontWeight={700}
              sx={{ fontVariantNumeric: "tabular-nums" }}
              onClick={() => setIsMonthSummaryOpen(true)}
              title="Click to view detailed summary for this month"
            >
              Month {viewMonth + 1} / {viewYear}
            </Button>
            <Button
              size="xs"
              h="32px"
              variant="outline"
              colorScheme="gray"
              rounded="lg"
              rightIcon={<IconChevronRight size={14} aria-hidden="true" />}
              onClick={() => {
                if (viewMonth === 11) {
                  setViewMonth(0);
                  setViewYear((y) => y + 1);
                } else {
                  setViewMonth((m) => m + 1);
                }
              }}
            >
              Next Month
            </Button>
          </Flex>

          {/* Monthly Quick Stats Strip */}
          <SimpleGrid
            columns={3}
            spacing={1.5}
            mb={3}
            as="button"
            type="button"
            w="full"
            textAlign="left"
            onClick={() => setIsMonthSummaryOpen(true)}
            aria-label={`View detailed summary for month ${viewMonth + 1} year ${viewYear}`}
            rounded="xl"
            _hover={{ opacity: 0.9 }}
            _focusVisible={{ boxShadow: "outline" }}
          >
            <Box
              p={2}
              rounded="xl"
              bg={subtleBg}
              borderWidth="1px"
              borderColor={cardBorder}
            >
              <Text fontSize="10px" fontWeight={700} color={mutedTextColor}>
                Tasks Done
              </Text>
              <Text
                fontSize="xs"
                fontWeight={800}
                color={greenAccentText}
                sx={{ fontVariantNumeric: "tabular-nums" }}
              >
                {monthSummary.tasksDone}/{monthSummary.tasksTotal}
              </Text>
            </Box>
            <Box
              p={2}
              rounded="xl"
              bg={subtleBg}
              borderWidth="1px"
              borderColor={cardBorder}
            >
              <Text fontSize="10px" fontWeight={700} color={mutedTextColor}>
                Training
              </Text>
              <Text
                fontSize="xs"
                fontWeight={800}
                color={tealAccentText}
                sx={{ fontVariantNumeric: "tabular-nums" }}
                noOfLines={1}
              >
                {monthSummary.trainingDays}d · {monthSummary.totalSets}s
                {monthSummary.totalCardio > 0
                  ? ` · ${monthSummary.totalCardio}m`
                  : ""}
              </Text>
            </Box>
            <Box
              p={2}
              rounded="xl"
              bg={subtleBg}
              borderWidth="1px"
              borderColor={cardBorder}
            >
              <Text fontSize="10px" fontWeight={700} color={mutedTextColor}>
                Weekly Habits
              </Text>
              <Text
                fontSize="xs"
                fontWeight={800}
                sx={{ fontVariantNumeric: "tabular-nums" }}
              >
                {monthSummary.weeklyDone}/{monthSummary.weeklyTotal}
              </Text>
            </Box>
          </SimpleGrid>

          {/* 8-Column Headers */}
          <Grid
            templateColumns="repeat(8, 1fr)"
            gap={{ base: 1, sm: 1.5 }}
            textAlign="center"
            mb={1.5}
          >
            {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
              <Text
                key={d}
                fontSize="2xs"
                fontWeight={700}
                color={mutedTextColor}
                py={1}
              >
                {d}
              </Text>
            ))}
            <Text
              fontSize="2xs"
              fontWeight={800}
              color={greenAccentText}
              py={1}
            >
              Week
            </Text>
          </Grid>

          {/* 8-Column Grid */}
          <Grid templateColumns="repeat(8, 1fr)" gap={{ base: 1, sm: 1.5 }}>
            {calendarWeeks.map((week) => {
              const totalTemplates = data.weeklyTemplates.length;
              const progressMap = data.weeklyProgress[week.weekInfo.weekKey] || {};
              const doneCount = data.weeklyTemplates.filter((tpl) =>
                Boolean(progressMap[tpl.id]),
              ).length;
              const pct =
                totalTemplates > 0
                  ? Math.round((doneCount / totalTemplates) * 100)
                  : 0;
              const isAllDone =
                totalTemplates > 0 && doneCount === totalTemplates;
              const isPartial = doneCount > 0 && !isAllDone;
              const isSelectedWeek =
                currentWeekInfo.weekKey === week.weekInfo.weekKey;

              return (
                <React.Fragment key={week.weekInfo.weekKey}>
                  {week.days.map((cell, idx) => {
                    if (!cell) {
                      return (
                        <Box
                          key={`empty_${week.weekInfo.weekKey}_${idx}`}
                          h={{ base: "56px", sm: "64px" }}
                          rounded="xl"
                          bg={calEmptyCellBg}
                          opacity={0.5}
                        />
                      );
                    }

                    const rec = data.days[cell.iso];
                    const isSelected = cell.iso === selectedDate;
                    const isToday = cell.iso === todayIso;
                    const cellSets = getTotalSets(rec);
                    const cellCardio = rec ? Number(rec.cardioMinutes) || 0 : 0;
                    const cellDoneTasks = (rec?.tasks || []).filter(
                      (t) => t.done,
                    ).length;
                    const cellActiveTasks = rec ? getActiveTasks(rec).length : 0;

                    return (
                      <Flex
                        key={cell.iso}
                        as="button"
                        type="button"
                        aria-label={`Date ${formatDDMMYYYY(cell.iso)}${isToday ? " (Today)" : ""}, ${cellDoneTasks}/${cellActiveTasks} tasks done${cellSets > 0 ? `, ${cellSets} training sets` : cellCardio > 0 ? `, ${cellCardio} min cardio` : ""}`}
                        aria-current={isToday ? "date" : undefined}
                        aria-pressed={isSelected}
                        onClick={() =>
                          selectDate(cell.iso, {
                            scrollToTop:
                              typeof window !== "undefined" &&
                              window.innerWidth < 1024,
                            announce: true,
                          })
                        }
                        h={{ base: "54px", sm: "60px" }}
                        p={{ base: 1, sm: 1.5 }}
                        rounded="xl"
                        direction="column"
                        justify="space-between"
                        textAlign="left"
                        borderWidth={isSelected ? "2px" : "1.5px"}
                        borderColor={
                          isSelected
                            ? calSelectedBorder
                            : isToday
                              ? calTodayBorder
                              : cardBorder
                        }
                        bg={
                          isSelected
                            ? calSelectedBg
                            : isToday
                              ? calTodayBg
                              : subtleBg
                        }
                        _hover={{
                          borderColor: isSelected
                            ? calSelectedBorder
                            : calHoverBorder,
                        }}
                        _focusVisible={{ boxShadow: "outline" }}
                        transition="all 0.15s ease"
                      >
                        <Flex
                          w="full"
                          align="center"
                          justify="space-between"
                          gap={0.5}
                        >
                          <Text
                            fontSize={{ base: "xs", sm: "sm" }}
                            fontWeight={isToday || isSelected ? 800 : 600}
                            sx={{ fontVariantNumeric: "tabular-nums" }}
                            color={isToday ? greenAccentText : undefined}
                          >
                            {cell.dayNum}
                          </Text>
                          {cellSets > 0 || cellCardio > 0 ? (
                            <>
                              <Box
                                display={{ base: "block", sm: "none" }}
                                w="6px"
                                h="6px"
                                rounded="full"
                                bg={tealAccentText}
                                flexShrink={0}
                              />
                              <Text
                                display={{ base: "none", sm: "block" }}
                                fontSize="9px"
                                fontWeight={700}
                                color={tealAccentText}
                                lineHeight="none"
                                sx={{ fontVariantNumeric: "tabular-nums" }}
                              >
                                {cellSets > 0
                                  ? `•${cellSets}s`
                                  : `•${cellCardio}m`}
                              </Text>
                            </>
                          ) : null}
                        </Flex>

                        <HStack w="full" spacing={0.5} mt="auto">
                          {(rec?.tasks || []).slice(0, 3).map((t) => (
                            <Box
                              key={t.id}
                              h="5px"
                              flex="1"
                              maxW="14px"
                              rounded="full"
                              bg={
                                t.delayedTo
                                  ? "orange.400"
                                  : t.done
                                    ? "green.500"
                                    : "gray.400"
                              }
                            />
                          ))}
                        </HStack>
                      </Flex>
                    );
                  })}

                  {/* 8th Column: Week Summary Cell */}
                  <Flex
                    as="button"
                    type="button"
                    aria-label={`View habits for ${week.weekInfo.label}, ${doneCount}/${totalTemplates} done`}
                    title={`View habits for ${week.weekInfo.label}`}
                    onClick={() => {
                      if (currentWeekInfo.weekKey !== week.weekInfo.weekKey) {
                        setSelectedDate(week.weekInfo.mondayIso);
                      }
                      scrollToSection("weekly-section");
                    }}
                    h={{ base: "54px", sm: "60px" }}
                    p={{ base: 1, sm: 1.5 }}
                    rounded="xl"
                    direction="column"
                    align="center"
                    justify="center"
                    gap={1}
                    borderWidth={isSelectedWeek ? "2px" : "1.5px"}
                    borderColor={
                      isAllDone
                        ? weekDoneBorder
                        : isPartial
                          ? weekDoingBorder
                          : weekZeroBorder
                    }
                    bg={
                      isAllDone
                        ? weekDoneBg
                        : isPartial
                          ? weekDoingBg
                          : weekZeroBg
                    }
                    color={
                      isAllDone
                        ? weekDoneText
                        : isPartial
                          ? weekDoingText
                          : weekZeroText
                    }
                    _hover={{ opacity: 0.9 }}
                    transition="all 0.15s ease"
                  >
                    <Text
                      fontSize={{ base: "xs", sm: "sm" }}
                      fontWeight={700}
                      sx={{ fontVariantNumeric: "tabular-nums" }}
                    >
                      {doneCount}/{totalTemplates}
                    </Text>
                    <Progress
                      w="full"
                      size="xs"
                      value={pct}
                      rounded="full"
                      colorScheme={
                        isAllDone ? "green" : isPartial ? "orange" : "gray"
                      }
                    />
                  </Flex>
                </React.Fragment>
              );
            })}
          </Grid>

          <Divider my={4} borderColor={dividerColor} />

          {/* Legend */}
          <Stack spacing={2} fontSize="xs" color={subTextColor}>
            <HStack spacing={4} flexWrap="wrap">
              <Text fontWeight={700}>Daily tasks:</Text>
              <HStack spacing={1.5}>
                <Box w={3} h={1.5} rounded="full" bg="green.500" />
                <span>Done</span>
              </HStack>
              <HStack spacing={1.5}>
                <Box w={3} h={1.5} rounded="full" bg="orange.400" />
                <span>Moved</span>
              </HStack>
              <HStack spacing={1.5}>
                <Box w={3} h={1.5} rounded="full" bg="gray.400" />
                <span>Pending</span>
              </HStack>
              <HStack spacing={1.5}>
                <Box w={2} h={2} rounded="full" bg="teal.500" />
                <span>Training (sets/cardio)</span>
              </HStack>
            </HStack>
            <HStack spacing={4} flexWrap="wrap">
              <Text fontWeight={700}>Weekly status:</Text>
              <HStack spacing={1.5}>
                <Box
                  w={3}
                  h={3}
                  rounded="sm"
                  borderWidth="1px"
                  borderColor={weekDoneBorder}
                  bg={weekDoneBg}
                />
                <span>Completed (100%)</span>
              </HStack>
              <HStack spacing={1.5}>
                <Box
                  w={3}
                  h={3}
                  rounded="sm"
                  borderWidth="1px"
                  borderColor={weekDoingBorder}
                  bg={weekDoingBg}
                />
                <span>In progress</span>
              </HStack>
              <HStack spacing={1.5}>
                <Box
                  w={3}
                  h={3}
                  rounded="sm"
                  borderWidth="1px"
                  borderColor={weekZeroBorder}
                  bg={weekZeroBg}
                />
                <span>Not started (0%)</span>
              </HStack>
            </HStack>
          </Stack>
        </Box>
          </Stack>
        </Grid>

        {/* ==================== FOOTER ACTIONS BAR ==================== */}
        <Flex
          align="center"
          justify="space-between"
          flexWrap="wrap"
          gap={2}
          pb={4}
          fontSize="xs"
          color={mutedTextColor}
        >
          <Text>Data is automatically saved locally in your browser.</Text>
          <HStack spacing={2} flexWrap="wrap">
            <Button
              size="xs"
              h="32px"
              variant="ghost"
              colorScheme="gray"
              leftIcon={<IconDownload size={13} aria-hidden="true" />}
              onClick={handleExportJson}
            >
              Export JSON
            </Button>
            <Button
              size="xs"
              h="32px"
              variant="ghost"
              colorScheme="gray"
              leftIcon={<IconUpload size={13} aria-hidden="true" />}
              onClick={() => importInputRef.current?.click()}
            >
              Import JSON
            </Button>
            <input
              ref={importInputRef}
              type="file"
              accept="application/json,.json"
              hidden
              onChange={handleImportJson}
            />
            <Button
              size="xs"
              h="32px"
              variant="ghost"
              colorScheme="red"
              leftIcon={<IconTrash size={13} aria-hidden="true" />}
              onClick={handleRequestClearAll}
            >
              Clear all data
            </Button>
          </HStack>
        </Flex>
      </Stack>

      {/* ==================== MONTHLY DETAIL MODAL ==================== */}
      <Modal
        isOpen={isMonthSummaryOpen}
        onClose={() => setIsMonthSummaryOpen(false)}
        size="xl"
        scrollBehavior="inside"
        isCentered
      >
        <ModalOverlay />
        <ModalContent mx={{ base: 3, sm: 4 }}>
          <ModalHeader pb={2}>
            <Flex align="center" justify="space-between" pr={7} gap={2}>
              <HStack spacing={2}>
                <IconChartBar
                  size={18}
                  color="var(--chakra-colors-green-500)"
                  aria-hidden="true"
                />
                <Heading
                  as="h3"
                  fontFamily={outfit.style.fontFamily}
                  fontSize="md"
                  fontWeight={800}
                >
                  Month Summary {viewMonth + 1} / {viewYear}
                </Heading>
              </HStack>

              <HStack spacing={1}>
                <IconButton
                  aria-label="Previous month"
                  icon={<IconChevronLeft size={14} />}
                  size="xs"
                  minW="28px"
                  h="28px"
                  variant="outline"
                  colorScheme="gray"
                  rounded="lg"
                  onClick={() => {
                    if (viewMonth === 0) {
                      setViewMonth(11);
                      setViewYear((y) => y - 1);
                    } else {
                      setViewMonth((m) => m - 1);
                    }
                  }}
                />
                <IconButton
                  aria-label="Next month"
                  icon={<IconChevronRight size={14} />}
                  size="xs"
                  minW="28px"
                  h="28px"
                  variant="outline"
                  colorScheme="gray"
                  rounded="lg"
                  onClick={() => {
                    if (viewMonth === 11) {
                      setViewMonth(0);
                      setViewYear((y) => y + 1);
                    } else {
                      setViewMonth((m) => m + 1);
                    }
                  }}
                />
              </HStack>
            </Flex>
          </ModalHeader>
          <ModalCloseButton />
          <ModalBody pb={6}>
            <Stack spacing={5}>
              {/* 4 KPI Summary Cards */}
              <SimpleGrid columns={{ base: 2, sm: 4 }} spacing={2.5}>
                <Box
                  p={3}
                  rounded="xl"
                  bg={subtleBg}
                  borderWidth="1.5px"
                  borderColor={cardBorder}
                >
                  <Text fontSize="xs" color={mutedTextColor} fontWeight={600}>
                    Priority Tasks
                  </Text>
                  <Text
                    fontFamily={outfit.style.fontFamily}
                    fontSize="xl"
                    fontWeight={800}
                    color={greenAccentText}
                    sx={{ fontVariantNumeric: "tabular-nums" }}
                  >
                    {monthSummary.tasksDone}/{monthSummary.tasksTotal}
                  </Text>
                  {monthSummary.tasksDelayed > 0 && (
                    <Text fontSize="11px" color="orange.400">
                      Moved {monthSummary.tasksDelayed} {monthSummary.tasksDelayed === 1 ? "task" : "tasks"}
                    </Text>
                  )}
                </Box>

                <Box
                  p={3}
                  rounded="xl"
                  bg={subtleBg}
                  borderWidth="1.5px"
                  borderColor={cardBorder}
                >
                  <Text fontSize="xs" color={mutedTextColor} fontWeight={600}>
                    Workouts
                  </Text>
                  <Text
                    fontFamily={outfit.style.fontFamily}
                    fontSize="xl"
                    fontWeight={800}
                    color={tealAccentText}
                    sx={{ fontVariantNumeric: "tabular-nums" }}
                  >
                    {monthSummary.trainingDays} {monthSummary.trainingDays === 1 ? "day" : "days"}
                  </Text>
                  {monthSummary.totalSteps > 0 && (
                    <Text
                      fontSize="11px"
                      color={subTextColor}
                      sx={{ fontVariantNumeric: "tabular-nums" }}
                    >
                      {monthSummary.totalSteps.toLocaleString("en-US")} steps
                    </Text>
                  )}
                </Box>

                <Box
                  p={3}
                  rounded="xl"
                  bg={subtleBg}
                  borderWidth="1.5px"
                  borderColor={cardBorder}
                >
                  <Text fontSize="xs" color={mutedTextColor} fontWeight={600}>
                    Total Volume
                  </Text>
                  <Text
                    fontFamily={outfit.style.fontFamily}
                    fontSize="xl"
                    fontWeight={800}
                    color={tealAccentText}
                    sx={{ fontVariantNumeric: "tabular-nums" }}
                  >
                    {monthSummary.totalSets} sets
                  </Text>
                  <Text
                    fontSize="11px"
                    color={subTextColor}
                    sx={{ fontVariantNumeric: "tabular-nums" }}
                  >
                    {monthSummary.totalCardio} min cardio
                  </Text>
                </Box>

                <Box
                  p={3}
                  rounded="xl"
                  bg={subtleBg}
                  borderWidth="1.5px"
                  borderColor={cardBorder}
                >
                  <Text fontSize="xs" color={mutedTextColor} fontWeight={600}>
                    Weekly Habits
                  </Text>
                  <Text
                    fontFamily={outfit.style.fontFamily}
                    fontSize="xl"
                    fontWeight={800}
                    sx={{ fontVariantNumeric: "tabular-nums" }}
                  >
                    {monthSummary.weeklyDone}/{monthSummary.weeklyTotal}
                  </Text>
                  <Text fontSize="11px" color={subTextColor}>
                    Across weeks of month {viewMonth + 1}
                  </Text>
                </Box>
              </SimpleGrid>

              {/* Per-Exercise Breakdown */}
              {monthSummary.exerciseBreakdown.length > 0 && (
                <Box>
                  <Text
                    fontSize="xs"
                    fontWeight={800}
                    textTransform="uppercase"
                    letterSpacing="wider"
                    color={mutedTextColor}
                    mb={2}
                  >
                    By Exercise
                  </Text>
                  <SimpleGrid columns={{ base: 1, sm: 2 }} spacing={2}>
                    {monthSummary.exerciseBreakdown.map((ex) => (
                      <Flex
                        key={ex.name}
                        align="center"
                        justify="space-between"
                        px={3}
                        py={2}
                        rounded="xl"
                        bg={subtleBg}
                        borderWidth="1px"
                        borderColor={cardBorder}
                      >
                        <Text fontSize="sm" fontWeight={600} noOfLines={1}>
                          {ex.name}
                        </Text>
                        <Badge
                          colorScheme="teal"
                          rounded="md"
                          px={2}
                          py={0.5}
                          fontSize="xs"
                          sx={{ fontVariantNumeric: "tabular-nums" }}
                          flexShrink={0}
                        >
                          {ex.totalSets} sets · {ex.sessions} sessions
                        </Badge>
                      </Flex>
                    ))}
                  </SimpleGrid>
                </Box>
              )}

              {/* Day-by-Day Activity Log */}
              <Box>
                <Text
                  fontSize="xs"
                  fontWeight={800}
                  textTransform="uppercase"
                  letterSpacing="wider"
                  color={mutedTextColor}
                  mb={2}
                >
                  Activity Log ({monthSummary.activeDays.length} active days)
                </Text>

                {monthSummary.activeDays.length === 0 ? (
                  <Box
                    py={8}
                    px={4}
                    textAlign="center"
                    borderWidth="1px"
                    borderStyle="dashed"
                    borderColor={cardBorder}
                    rounded="xl"
                  >
                    <Text fontSize="sm" color={mutedTextColor}>
                      No activity logged for Month {viewMonth + 1}/{viewYear}.
                    </Text>
                  </Box>
                ) : (
                  <Stack spacing={2.5}>
                    {monthSummary.activeDays.map((day) => (
                      <Box
                        key={day.iso}
                        p={3}
                        rounded="xl"
                        bg={subtleBg}
                        borderWidth="1.5px"
                        borderColor={
                          day.iso === selectedDate ? calSelectedBorder : cardBorder
                        }
                      >
                        <Flex
                          align="center"
                          justify="space-between"
                          gap={2}
                          mb={1.5}
                          flexWrap="wrap"
                        >
                          <Button
                            size="xs"
                            variant="link"
                            colorScheme="green"
                            fontWeight={800}
                            sx={{ fontVariantNumeric: "tabular-nums" }}
                            onClick={() => {
                              setIsMonthSummaryOpen(false);
                              selectDate(day.iso, {
                                scrollToTop:
                                  typeof window !== "undefined" &&
                                  window.innerWidth < 1024,
                              });
                            }}
                          >
                            {formatFullViDate(day.iso)} →
                          </Button>

                          <HStack spacing={1.5} flexWrap="wrap">
                            {day.activeCount > 0 && (
                              <Badge
                                colorScheme="green"
                                fontSize="2xs"
                                rounded="md"
                                sx={{ fontVariantNumeric: "tabular-nums" }}
                              >
                                {day.doneCount}/{day.activeCount} tasks
                              </Badge>
                            )}
                            {day.setsCount > 0 && (
                              <Badge
                                colorScheme="teal"
                                fontSize="2xs"
                                rounded="md"
                                sx={{ fontVariantNumeric: "tabular-nums" }}
                              >
                                {day.setsCount} sets
                              </Badge>
                            )}
                            {day.cardioMinutes > 0 && (
                              <Badge
                                colorScheme="teal"
                                variant="outline"
                                fontSize="2xs"
                                rounded="md"
                                sx={{ fontVariantNumeric: "tabular-nums" }}
                              >
                                {day.cardioMinutes}m cardio
                              </Badge>
                            )}
                          </HStack>
                        </Flex>

                        {day.tasks.length > 0 && (
                          <Stack spacing={1} mt={1.5}>
                            {day.tasks.map((t) => (
                              <HStack key={t.id} spacing={2} align="flex-start">
                                <Box
                                  w={2}
                                  h={2}
                                  mt={1.5}
                                  rounded="full"
                                  flexShrink={0}
                                  bg={
                                    t.delayedTo
                                      ? "orange.400"
                                      : t.done
                                        ? "green.500"
                                        : "gray.400"
                                  }
                                />
                                <Text
                                  fontSize="xs"
                                  textDecoration={
                                    t.done ? "line-through" : "none"
                                  }
                                  color={
                                    t.done || t.delayedTo
                                      ? mutedTextColor
                                      : undefined
                                  }
                                >
                                  {t.title}
                                  {t.delayedTo
                                    ? ` (Moved → ${formatDDMM(t.delayedTo)})`
                                    : ""}
                                </Text>
                              </HStack>
                            ))}
                          </Stack>
                        )}

                        {day.exercisesSummary.length > 0 && (
                          <Text
                            fontSize="xs"
                            color={tealAccentText}
                            mt={1.5}
                            sx={{ fontVariantNumeric: "tabular-nums" }}
                          >
                            Exercises:{" "}
                            {day.exercisesSummary
                              .map(
                                (ex) =>
                                  `${ex.name} (${ex.sets}s${ex.detail ? ` · ${ex.detail}` : ""})`,
                              )
                              .join(", ")}
                          </Text>
                        )}

                        {day.trainingNotes.trim() && (
                          <Text fontSize="xs" color={subTextColor} mt={1}>
                            Notes: {day.trainingNotes}
                          </Text>
                        )}
                      </Box>
                    ))}
                  </Stack>
                )}
              </Box>
            </Stack>
          </ModalBody>
        </ModalContent>
      </Modal>

      {/* ==================== CONFIRMATION MODAL ==================== */}
      <Modal
        isOpen={Boolean(confirmState)}
        onClose={() => setConfirmState(null)}
        isCentered
        size="sm"
      >
        <ModalOverlay />
        <ModalContent>
          <ModalHeader fontFamily={outfit.style.fontFamily} fontSize="md">
            {confirmState?.title}
          </ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            <Text fontSize="sm" color={subTextColor}>
              {confirmState?.description}
            </Text>
          </ModalBody>
          <ModalFooter gap={2}>
            <Button
              size="sm"
              variant="outline"
              colorScheme="gray"
              onClick={() => setConfirmState(null)}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              colorScheme={confirmState?.confirmColorScheme || "green"}
              onClick={() => {
                const fn = confirmState?.onConfirm;
                setConfirmState(null);
                fn?.();
              }}
            >
              {confirmState?.confirmLabel || "Confirm"}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </Container>
  );
}
