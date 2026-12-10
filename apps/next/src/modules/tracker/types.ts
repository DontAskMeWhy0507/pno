export interface DailyTask {
  id: string;
  title: string;
  done: boolean;
  delayedTo: string | null;
  fromDate: string | null;
  delayCount: number;
}

export interface ExerciseItem {
  id: string;
  name: string;
  sets: number;
  detail: string;
}

export interface DayRecord {
  tasks: DailyTask[];
  exercises: ExerciseItem[];
  cardioMinutes: number;
  steps: string;
  trainingNotes: string;
}

export interface WeeklyTemplate {
  id: string;
  title: string;
}

export interface TrackerData {
  days: Record<string, DayRecord>;
  weeklyTemplates: WeeklyTemplate[];
  weeklyProgress: Record<string, Record<string, boolean>>;
  updatedAt?: number;
}
