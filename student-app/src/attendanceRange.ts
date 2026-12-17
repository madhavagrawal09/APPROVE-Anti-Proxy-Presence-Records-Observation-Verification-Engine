export type AttendanceRange = { from: string; to: string };

export function isReportDate(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || text.startsWith('0000-')) return false;
  const instant = new Date(text + 'T00:00:00Z');
  return Number.isFinite(instant.getTime()) && instant.toISOString().slice(0, 10) === text;
}

// Date bounds refer to the session start date in UTC.
export function recentRange(days: 7 | 15 | 30, now = new Date()): AttendanceRange {
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - (days - 1));
  return {from:start.toISOString().slice(0,10), to:end.toISOString().slice(0,10)};
}

export function customRange(from: string, to: string): AttendanceRange | null {
  const start = from.trim(), end = to.trim();
  if (!isReportDate(start) || !isReportDate(end) || start > end) return null;
  return {from:start,to:end};
}
