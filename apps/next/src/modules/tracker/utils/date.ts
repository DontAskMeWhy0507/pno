export function toISO(dateObj: Date): string {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, "0");
  const d = String(dateObj.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function getTodayISO(): string {
  return toISO(new Date());
}

export function parseISO(iso: string): Date {
  const parts = iso.split("-").map(Number);
  const y = parts[0] || 2026;
  const m = parts[1] || 1;
  const d = parts[2] || 1;
  return new Date(y, m - 1, d);
}

export function addDays(iso: string, delta: number): string {
  const dt = parseISO(iso);
  dt.setDate(dt.getDate() + delta);
  return toISO(dt);
}

export function formatDDMM(iso: string): string {
  const parts = iso.split("-");
  return `${parts[2] ?? "01"}/${parts[1] ?? "01"}`;
}

export function formatDDMMYYYY(iso: string): string {
  const parts = iso.split("-");
  return `${parts[2] ?? "01"}/${parts[1] ?? "01"}/${parts[0] ?? "2026"}`;
}

const EN_DAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

export function formatFullViDate(iso: string): string {
  const dt = parseISO(iso);
  return `${EN_DAYS[dt.getDay()]}, ${formatDDMMYYYY(iso)}`;
}

export interface WeekInfo {
  weekKey: string;
  mondayIso: string;
  sundayIso: string;
  label: string;
}

// ISO Week Info (Mon - Sun)
export function getWeekInfo(iso: string): WeekInfo {
  const dt = parseISO(iso);
  const dayIdx = (dt.getDay() + 6) % 7;
  const monday = new Date(dt);
  monday.setDate(dt.getDate() - dayIdx);
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);

  const thursday = new Date(monday);
  thursday.setDate(monday.getDate() + 3);
  const yearStart = new Date(thursday.getFullYear(), 0, 1);
  const weekNo = Math.ceil(((thursday.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  const weekKey = `${thursday.getFullYear()}-W${String(weekNo).padStart(2, "0")}`;

  const mondayIso = toISO(monday);
  const sundayIso = toISO(sunday);

  return {
    weekKey,
    mondayIso,
    sundayIso,
    label: `Week ${formatDDMM(mondayIso)} – ${formatDDMM(sundayIso)}`,
  };
}

export function formatRestTime(sec: number): string {
  const m = String(Math.floor(sec / 60)).padStart(2, "0");
  const s = String(sec % 60).padStart(2, "0");
  return `Rest ${m}:${s}`;
}
