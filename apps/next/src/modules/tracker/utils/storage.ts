import type {
  DailyTask,
  DayRecord,
  ExerciseItem,
  TrackerData,
} from "../types";

export const TRACKER_STORAGE_KEY = "pno_personal_tracker_v2";

export function defaultExercises(): ExerciseItem[] {
  return [
    { id: "ex_pullup", name: "Pull-ups", sets: 0, detail: "" },
    { id: "ex_pushup", name: "Push-ups", sets: 0, detail: "" },
    { id: "ex_squat", name: "Squat", sets: 0, detail: "" },
    { id: "ex_plank", name: "Plank / Core", sets: 0, detail: "" },
  ];
}

export function normalizeDayRecord(rec?: Partial<DayRecord>): DayRecord {
  return {
    tasks: Array.isArray(rec?.tasks) ? rec.tasks : [],
    exercises: Array.isArray(rec?.exercises)
      ? rec.exercises.map((ex) => ({
          id: String(ex.id),
          name: String(ex.name),
          sets: Number(ex.sets) || 0,
          detail: typeof ex.detail === "string" ? ex.detail : "",
        }))
      : defaultExercises(),
    cardioMinutes: Number(rec?.cardioMinutes) || 0,
    steps: typeof rec?.steps === "string" ? rec.steps : "",
    trainingNotes:
      typeof rec?.trainingNotes === "string" ? rec.trainingNotes : "",
  };
}

export function getActiveTasks(rec: DayRecord): DailyTask[] {
  return rec.tasks.filter((t) => !t.delayedTo);
}

export function getTotalSets(rec?: DayRecord): number {
  if (!rec || !Array.isArray(rec.exercises)) return 0;
  return rec.exercises.reduce((sum, ex) => sum + (Number(ex.sets) || 0), 0);
}

export function createEmptyData(): TrackerData {
  return {
    days: {},
    weeklyTemplates: [],
    weeklyProgress: {},
  };
}

export function hasTrackerContent(data: TrackerData): boolean {
  return (
    Object.keys(data.days).length > 0 ||
    data.weeklyTemplates.length > 0 ||
    Object.keys(data.weeklyProgress).length > 0
  );
}

export function isValidTrackerData(raw: unknown): raw is TrackerData {
  if (!raw || typeof raw !== "object") return false;
  const obj = raw as Record<string, unknown>;
  if (!obj.days || typeof obj.days !== "object" || Array.isArray(obj.days)) {
    return false;
  }
  if (!Array.isArray(obj.weeklyTemplates)) return false;
  if (
    !obj.weeklyProgress ||
    typeof obj.weeklyProgress !== "object" ||
    Array.isArray(obj.weeklyProgress)
  ) {
    return false;
  }
  return true;
}

export function loadTrackerData(): TrackerData {
  if (typeof window === "undefined") return createEmptyData();
  try {
    const raw = window.localStorage.getItem(TRACKER_STORAGE_KEY);
    if (!raw) return createEmptyData();
    const parsed: unknown = JSON.parse(raw);
    if (!isValidTrackerData(parsed)) return createEmptyData();
    return parsed;
  } catch {
    return createEmptyData();
  }
}

export function saveTrackerData(data: TrackerData): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(TRACKER_STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Ignore storage quota errors
  }
}
