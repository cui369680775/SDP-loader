import { useMemo, useState } from "react";
import { Button, Empty, Input, Popconfirm, Spin, Tooltip, Typography } from "antd";
import { DeleteOutlined, EditOutlined, MessageOutlined, PlusOutlined, SearchOutlined } from "@ant-design/icons";
import { formatTime } from "./assistantChat";
import type { SessionInfo } from "./assistantChat";
import { filterSessions, groupSessionsByDay } from "./assistantSessionList";

const { Text } = Typography;

/**
 * Conversation sidebar, in the shape people know from chat apps: threads stay
 * visible next to the transcript instead of hiding behind a "历史的会话" drawer.
 *
 * Why this replaced the drawer: opening an old thread was a three-step
 * detour (更多 → 历史会话 → 打开), and once loaded the panel closed itself, so
 * comparing two threads meant repeating the whole path. A persistent list makes
 * switching a single click and keeps the active thread highlighted.
 *
 * Rows are rendered as plain divs rather than a List: each row is fully
 * clickable, which antd's List.Item actions layout does not give us without
 * nesting buttons (and a nested button inside a button is invalid HTML).
 */
export function AssistantSessionSidebar(props: {
  sessions: SessionInfo[];
  activeId: string;
  busy: boolean;
  /** Thread currently being fetched; that row shows its own spinner. */
  loadingId?: string;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onNew: () => void;
  onOpen: (id: string) => void;
  onRename: (session: SessionInfo) => void;
  onDelete: (id: string) => void;
  onRefresh: () => void;
}) {
  const { sessions, activeId, busy, collapsed, loadingId, onToggleCollapse, onNew, onOpen, onRename, onDelete, onRefresh } = props;
  const [query, setQuery] = useState("");

  const groups = useMemo(() => groupSessionsByDay(filterSessions(sessions, query)), [sessions, query]);

  if (collapsed) {
    return (
      <div className="assistant-sidebar assistant-sidebar-rail">
        <Tooltip title="展开会话列表" placement="right">
          <Button
            type="text"
            size="small"
            aria-label="展开会话列表"
            icon={<MessageOutlined />}
            onClick={onToggleCollapse}
          />
        </Tooltip>
        <Tooltip title="新会话" placement="right">
          <Button
            type="text"
            size="small"
            aria-label="新会话"
            icon={<PlusOutlined />}
            onClick={onNew}
            disabled={busy}
          />
        </Tooltip>
      </div>
    );
  }

  return (
    <aside className="assistant-sidebar" aria-label="会话列表">
      <div className="assistant-sidebar-head">
        <Text strong style={{ fontSize: 13 }}>会话</Text>
        <span style={{ flex: 1 }} />
        <Tooltip title="收起侧栏">
          <Button type="text" size="small" aria-label="收起侧栏" icon={<MessageOutlined />} onClick={onToggleCollapse} />
        </Tooltip>
      </div>

      <Button
        size="small"
        type="primary"
        ghost
        block
        icon={<PlusOutlined />}
        onClick={onNew}
        disabled={busy}
        style={{ marginBottom: 8 }}
      >
        新会话
      </Button>

      <Input
        size="small"
        allowClear
        prefix={<SearchOutlined style={{ color: "#bfbfbf" }} />}
        placeholder="搜索会话"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        style={{ marginBottom: 8 }}
      />

      <div className="assistant-sidebar-list">
        {groups.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={<Text type="secondary" style={{ fontSize: 12 }}>{query ? "没有匹配的会话" : "还没有历史会话"}</Text>}
          />
        ) : (
          groups.map((group) => (
            <div key={group.key} style={{ marginBottom: 6 }}>
              <div className="assistant-sidebar-group">{group.label}</div>
              {group.sessions.map((session) => {
                const active = session.id === activeId;
                const loading = Boolean(loadingId) && session.id === loadingId;
                return (
                  <div
                    key={session.id}
                    role="button"
                    tabIndex={0}
                    title={session.title}
                    aria-current={active ? "true" : undefined}
                    aria-busy={loading ? "true" : undefined}
                    className={`assistant-session-row${active ? " is-active" : ""}`}
                    onClick={() => {
                      if (!busy && !active) onOpen(session.id);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !busy && !active) onOpen(session.id);
                    }}
                  >
                    <div className="assistant-session-text">
                      <div className="assistant-session-title">{session.title || "未命名会话"}</div>
                      <div className="assistant-session-meta">
                        {formatTime(session.updated)} · {session.messages} 条
                        {session.skill ? ` · ${session.skill}` : ""}
                      </div>
                    </div>
                    {loading ? <Spin size="small" style={{ marginTop: 4 }} /> : null}
                    <div className="assistant-session-actions">
                      <Tooltip title="重命名">
                        <button
                          type="button"
                          className="assistant-session-action"
                          aria-label="重命名"
                          onClick={(event) => {
                            event.stopPropagation();
                            onRename(session);
                          }}
                        >
                          <EditOutlined />
                        </button>
                      </Tooltip>
                      <Popconfirm
                        title="删除该会话？"
                        okText="删除"
                        cancelText="取消"
                        onConfirm={() => onDelete(session.id)}
                      >
                        <button
                          type="button"
                          className="assistant-session-action"
                          aria-label="删除"
                          onClick={(event) => event.stopPropagation()}
                        >
                          <DeleteOutlined />
                        </button>
                      </Popconfirm>
                    </div>
                  </div>
                );
              })}
            </div>
          ))
        )}
      </div>

      <div className="assistant-sidebar-foot">
        <Button type="text" size="small" onClick={onRefresh}>
          刷新
        </Button>
      </div>
    </aside>
  );
}
