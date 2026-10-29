import { describe, expect, it } from "vitest";
import { filterSessions, groupSessionsByDay, sessionHeading } from "./assistantSessionList";
import type { SessionInfo } from "./assistantChat";

function session(id: string, updated: string, title = id, skill = ""): SessionInfo {
  return { id, title, updated, skill, messages: 2 };
}

// A fixed "now" keeps the day boundaries from drifting with the wall clock.
const NOW = new Date("2026-10-26T15:00:00+08:00").getTime();

describe("groupSessionsByDay", () => {
  it("puts each thread in the bucket its timestamp belongs to", () => {
    const groups = groupSessionsByDay(
      [
        session("a", "2026-10-26T09:00:00+08:00"),
        session("b", "2026-10-25T22:00:00+08:00"),
        session("c", "2026-10-22T10:00:00+08:00"),
        session("d", "2026-10-01T10:00:00+08:00")
      ],
      NOW
    );
    expect(groups.map((g) => g.key)).toEqual(["today", "yesterday", "week", "older"]);
    expect(groups[0].sessions.map((s) => s.id)).toEqual(["a"]);
    expect(groups[1].sessions.map((s) => s.id)).toEqual(["b"]);
  });

  it("does not stretch \"yesterday\" past one day", () => {
    // A thread from two calendar days ago belongs to 近 7 天. Widening the
    // yesterday window silently buried it in the wrong bucket.
    const groups = groupSessionsByDay(
      [session("two-days", "2026-10-24T10:00:00+08:00"), session("yday", "2026-10-25T10:00:00+08:00")],
      NOW
    );
    const byKey = Object.fromEntries(groups.map((g) => [g.key, g.sessions.map((s) => s.id)]));
    expect(byKey.yesterday).toEqual(["yday"]);
    expect(byKey.week).toEqual(["two-days"]);
  });

  it("keeps newest first inside a bucket", () => {
    const groups = groupSessionsByDay(
      [session("old", "2026-10-26T08:00:00+08:00"), session("new", "2026-10-26T14:00:00+08:00")],
      NOW
    );
    expect(groups[0].sessions.map((s) => s.id)).toEqual(["new", "old"]);
  });

  it("drops empty buckets instead of rendering bare headings", () => {
    const groups = groupSessionsByDay([session("a", "2026-10-26T09:00:00+08:00")], NOW);
    expect(groups).toHaveLength(1);
    expect(groups[0].key).toBe("today");
  });

  it("keeps a thread with an unparsable timestamp visible", () => {
    // Losing the entry would hide the only route back into that conversation.
    const groups = groupSessionsByDay([session("broken", "not-a-date")], NOW);
    expect(groups.flatMap((g) => g.sessions.map((s) => s.id))).toContain("broken");
  });

  it("returns nothing for an empty list", () => {
    expect(groupSessionsByDay([], NOW)).toEqual([]);
  });
});

describe("filterSessions", () => {
  const list = [session("a", "2026-10-26T09:00:00+08:00", "103 在线用户", "acceptance_probe"), session("b", "2026-10-26T08:00:00+08:00", "104 并发连接", "env_probe")];

  it("matches the title case-insensitively", () => {
    expect(filterSessions(list, "104").map((s) => s.id)).toEqual(["b"]);
  });

  it("matches the skill name too", () => {
    expect(filterSessions(list, "env_probe").map((s) => s.id)).toEqual(["b"]);
  });

  it("keeps everything for a blank query", () => {
    expect(filterSessions(list, "   ")).toHaveLength(2);
  });

  it("returns nothing when nothing matches", () => {
    expect(filterSessions(list, "27")).toEqual([]);
  });
});

describe("sessionHeading", () => {
  const list = [session("chat-1", "2026-10-26T09:00:00+08:00", "103 在线用户")];

  it("shows the open thread's title", () => {
    expect(sessionHeading(list, "chat-1")).toBe("103 在线用户");
  });

  it("falls back to a new-session label when nothing is open", () => {
    expect(sessionHeading(list, "")).toBe("新会话");
  });

  it("still shows something when the list has not loaded yet", () => {
    expect(sessionHeading([], "chat-9")).toBe("已恢复的会话");
  });
});
