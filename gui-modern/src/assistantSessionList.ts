import type { SessionInfo } from "./assistantChat";

/**
 * Conversation list grouping.
 *
 * The old UI was a drawer sorted only by "newest first": after a week of
 * testing, twenty threads with similar titles ("103 环境…") became impossible
 * to scan. Grouping by day is what makes a long list readable at a glance, and
 * it matches how people actually remember a session ("that was yesterday").
 */
export type SessionGroup = { key: string; label: string; sessions: SessionInfo[] };

const DAY_MS = 86_400_000;

/** Local midnight for the day `time` falls in. */
function startOfDay(time: number): number {
  const date = new Date(time);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** Groups newest-first sessions into today / yesterday / last 7 days / older. */
export function groupSessionsByDay(sessions: SessionInfo[], now: number = Date.now()): SessionGroup[] {
  const today = startOfDay(now);
  const buckets: SessionGroup[] = [
    { key: "today", label: "今天", sessions: [] },
    { key: "yesterday", label: "昨天", sessions: [] },
    { key: "week", label: "近 7 天", sessions: [] },
    { key: "older", label: "更早", sessions: [] }
  ];
  const sorted = [...sessions].sort((a, b) => timestamp(b.updated) - timestamp(a.updated));
  for (const session of sorted) {
    const at = timestamp(session.updated);
    // An unparsable timestamp must not disappear from the list: file-backed
    // sessions are the operator's only way back into an old thread.
    if (!Number.isFinite(at)) {
      buckets[3].sessions.push(session);
      continue;
    }
    const day = startOfDay(at);
    if (day >= today) buckets[0].sessions.push(session);
    else if (day >= today - DAY_MS) buckets[1].sessions.push(session);
    else if (day >= today - 6 * DAY_MS) buckets[2].sessions.push(session);
    else buckets[3].sessions.push(session);
  }
  return buckets.filter((bucket) => bucket.sessions.length > 0);
}

function timestamp(value: string): number {
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

/** Case-insensitive match on title and skill; a blank query keeps everything. */
export function filterSessions(sessions: SessionInfo[], query: string): SessionInfo[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return sessions;
  return sessions.filter((session) => {
    const haystack = `${session.title || ""} ${session.skill || ""}`.toLowerCase();
    return haystack.includes(needle);
  });
}

/** Short label for the transcript header: the open thread's title, if any. */
export function sessionHeading(sessions: SessionInfo[], activeId: string): string {
  if (!activeId) return "新会话";
  const found = sessions.find((session) => session.id === activeId);
  return found?.title || "已恢复的会话";
}
