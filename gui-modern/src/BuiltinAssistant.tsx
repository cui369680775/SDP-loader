import { Alert, Button, Divider, Drawer, Dropdown, Form, Input, InputNumber, List, Popconfirm, Select, Space, Spin, Switch, Table, Tag, Tooltip, Typography, Upload, message } from "antd";
import {
  ArrowUpOutlined,
  CheckCircleFilled,
  CloseCircleFilled,
  CopyOutlined,
  DeleteOutlined,
  DownOutlined,
  EditOutlined,
  FileTextOutlined,
  LoadingOutlined,
  MoreOutlined,
  PaperClipOutlined,
  PictureOutlined,
  PlusOutlined,
  RobotOutlined,
  RightOutlined,
  ToolOutlined,
  ThunderboltOutlined,
  UserOutlined
} from "@ant-design/icons";
import { Section, Field, FieldGrid } from "./ui/Layout";
import {
  AUTONOMOUS_STORAGE_KEY,
  MAX_IMAGE_BYTES,
  SIDEBAR_STORAGE_KEY,
  SKILL_STORAGE_KEY,
  canSend,
  formatTime,
  readAttachment,
  splitCodeBlocks,
  toWireAttachments,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "./assistantChat";
import { applyStreamEvent, emptyAccumulator, readAssistantStream, streamCompletionError } from "./assistantStream";
import { AssistantSessionSidebar } from "./AssistantSessionSidebar";
import { sessionHeading } from "./assistantSessionList";
import { REPLY_STYLE_OPTIONS } from "./assistantChat";
import type {
  Attachment,
  AttachmentStats,
  AssistantActivity,
  AssistantSettingLimits,
  AssistantSettings,
  AssistantSettingsHistoryEntry,
  AssistantSettingsPatch,
  ChatMessage,
  FactInfo,
  SessionInfo,
  SkillDraft,
  SkillInfo
} from "./assistantChat";

const { Text, Paragraph } = Typography;

export type ChatAction = {
  tool: string;
  summary: string;
  args?: Record<string, unknown>;
  reason?: string;
  warning?: string;
  write: boolean;
};

/** Fenced code gets its own bounded scroll box; a long JSON dump must not stretch the page. */
function CodeBlock(props: { lang: string; text: string }) {
  const { lang, text } = props;
  return (
    <div className="assistant-code-block">
      <div className="assistant-code-head">
        <span>{lang || "text"}</span>
        <span>{text.split("\n").length} 行</span>
      </div>
      <pre>{text}</pre>
    </div>
  );
}

function inlineMarkdown(text: string, keyPrefix: string) {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, index) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return <strong key={`${keyPrefix}-b-${index}`}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code key={`${keyPrefix}-c-${index}`} className="assistant-inline-code">
          {part.slice(1, -1)}
        </code>
      );
    }
    return <span key={`${keyPrefix}-t-${index}`}>{part}</span>;
  });
}

function AssistantMarkdown(props: { text: string }) {
  const nodes: React.ReactNode[] = [];
  let paragraph: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let blockIndex = 0;

  const flushParagraph = () => {
    if (paragraph.length === 0) return;
    const key = `p-${blockIndex++}`;
    nodes.push(
      <p key={key} className="assistant-markdown-paragraph">
        {inlineMarkdown(paragraph.join("\n"), key)}
      </p>
    );
    paragraph = [];
  };
  const flushList = () => {
    if (!list || list.items.length === 0) return;
    const current = list;
    const key = `list-${blockIndex++}`;
    const items = current.items.map((item, index) => (
      <li key={`${key}-${index}`}>{inlineMarkdown(item, `${key}-${index}`)}</li>
    ));
    nodes.push(current.ordered ? <ol key={key}>{items}</ol> : <ul key={key}>{items}</ul>);
    list = null;
  };

  for (const rawLine of props.text.replace(/\r\n/g, "\n").split("\n")) {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();
    if (!trimmed) {
      flushParagraph();
      flushList();
      continue;
    }
    const heading = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (heading) {
      flushParagraph();
      flushList();
      const level = heading[1].length;
      const key = `h-${blockIndex++}`;
      const content = inlineMarkdown(heading[2], key);
      nodes.push(
        level === 1
          ? <h2 key={key}>{content}</h2>
          : level === 2
            ? <h3 key={key}>{content}</h3>
            : <h4 key={key}>{content}</h4>
      );
      continue;
    }
    if (/^---+$/.test(trimmed)) {
      flushParagraph();
      flushList();
      nodes.push(<hr key={`hr-${blockIndex++}`} />);
      continue;
    }
    const bullet = /^[-*]\s+(.+)$/.exec(trimmed);
    const numbered = /^\d+\.\s+(.+)$/.exec(trimmed);
    if (bullet || numbered) {
      flushParagraph();
      const ordered = Boolean(numbered);
      if (!list || list.ordered !== ordered) {
        flushList();
        list = { ordered, items: [] };
      }
      list.items.push((bullet || numbered)![1]);
      continue;
    }
    flushList();
    paragraph.push(line);
  }
  flushParagraph();
  flushList();

  return <div className="assistant-markdown">{nodes}</div>;
}

function activityIcon(status: AssistantActivity["status"]) {
  if (status === "running") return <LoadingOutlined spin />;
  if (status === "error") return <CloseCircleFilled />;
  return <CheckCircleFilled />;
}

type ActivityGroup = {
  label: string;
  count: number;
  status: AssistantActivity["status"];
  detail?: string;
};

/**
 * Collapse repeated calls into one row.
 *
 * A diagnostic turn probes the same target a dozen times ("http_probe_in" per
 * container) and the old trace printed one row each, which is what buried the
 * answer. Grouping keeps the count visible without the repetition.
 */
function groupActivities(activities: AssistantActivity[]): ActivityGroup[] {
  const groups: ActivityGroup[] = [];
  const seen = new Map<string, number>();
  for (const activity of activities) {
    const at = seen.get(activity.label);
    if (at === undefined) {
      seen.set(activity.label, groups.length);
      groups.push({ label: activity.label, count: 1, status: activity.status, detail: activity.detail });
      continue;
    }
    const group = groups[at];
    group.count += 1;
    if (activity.status === "error") {
      group.status = "error";
      group.detail = activity.detail || group.detail;
    } else if (group.status !== "error" && activity.status === "running") {
      group.status = "running";
    }
  }
  return groups;
}

function AssistantActivityTrace(props: { item: ChatMessage }) {
  const { item } = props;
  // Collapsed by default: the trace is evidence, not the answer.
  const [open, setOpen] = useState(false);
  const activities = useMemo<AssistantActivity[]>(() => {
    if (item.activities && item.activities.length > 0) return item.activities;
    return (item.steps || []).map((label, index) => ({
      id: `${label}-${index}`,
      label,
      summary: "",
      status: "done" as const
    }));
  }, [item.activities, item.steps]);

  if (activities.length === 0) return null;
  const running = activities.some((activity) => activity.status === "running");
  const failed = activities.some((activity) => activity.status === "error");
  const groups = groupActivities(activities);

  return (
    <div className={`assistant-activity ${running ? "is-running" : ""}`}>
      <button
        type="button"
        className="assistant-activity-toggle"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <ToolOutlined />
        <span>{running ? "正在执行工具" : failed ? "工具调用有异常" : "工具调用"}</span>
        <span className="assistant-activity-count">{activities.length}</span>
        {open ? <DownOutlined /> : <RightOutlined />}
      </button>
      {open ? (
        <div className="assistant-activity-list">
          {groups.map((group) => (
            <div key={group.label} className={`assistant-activity-row is-${group.status}`}>
              <span className="assistant-activity-icon">{activityIcon(group.status)}</span>
              <div className="assistant-activity-copy">
                <div className="assistant-activity-label">
                  {group.label}
                  {group.count > 1 ? <span className="assistant-activity-count">×{group.count}</span> : null}
                </div>
                {group.status === "error" && group.detail ? (
                  <div className="assistant-activity-detail">{group.detail}</div>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * The model's reasoning, shown as one collapsed line.
 *
 * Why collapsed: the reasoning is useful when a conclusion looks wrong, and is
 * pure noise the other 95% of the time. Keeping it out of the answer text also
 * stops the model from restating it there.
 */
function AssistantReasoning(props: { text?: string; streaming?: boolean }) {
  const { text, streaming } = props;
  const [open, setOpen] = useState(false);
  const body = (text || "").trim();
  if (!body) return null;
  return (
    <div className="assistant-reasoning">
      <button
        type="button"
        className="assistant-reasoning-toggle"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <ThunderboltOutlined />
        <span>{streaming ? "思考中" : "思考过程"}</span>
        <span className="assistant-reasoning-count">{body.length} 字</span>
        {open ? <DownOutlined /> : <RightOutlined />}
      </button>
      {open ? <pre className="assistant-reasoning-body">{body}</pre> : null}
    </div>
  );
}

export function AssistantBubble(props: { item: ChatMessage; hideThinking?: boolean; hideToolCalls?: boolean }) {
  const { item, hideThinking, hideToolCalls } = props;
  const [copied, setCopied] = useState(false);

  const copyReply = useCallback(async () => {
    if (!item.text.trim()) return;
    try {
      await navigator.clipboard.writeText(item.text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      message.warning("浏览器拒绝写入剪贴板");
    }
  }, [item.text]);

  return (
    <article className="assistant-message assistant-message-bot">
      <div className="assistant-avatar">
        <RobotOutlined />
      </div>
      <div className="assistant-message-body">
        <div className="assistant-message-head">
          <span>助手</span>
          {item.streaming && item.liveStep && !hideThinking ? <span>处理中 · 第 {item.liveStep} 步</span> : null}
        </div>
        {hideThinking ? null : <AssistantReasoning text={item.reasoning} streaming={item.streaming} />}
        {hideToolCalls ? null : <AssistantActivityTrace item={item} />}
        <div className={`assistant-answer ${item.streaming ? "is-streaming" : ""}`}>
          {item.text ? (
            splitCodeBlocks(item.text).map((block, index) =>
              block.kind === "code" ? (
                <CodeBlock key={index} lang={block.lang} text={block.text} />
              ) : (
                <AssistantMarkdown key={index} text={block.text} />
              )
            )
          ) : item.streaming ? (
            <div className="assistant-live-placeholder">
              <LoadingOutlined spin />
              <span>正在整理终端数据和测试上下文</span>
            </div>
          ) : null}
          {item.streaming && item.text ? (
            <span className="assistant-caret" aria-label="正在生成">
              ▌
            </span>
          ) : null}
        </div>
        <div className="assistant-message-actions">
          {item.compacted ? <Tag color="blue">已压缩</Tag> : null}
          {item.text ? (
            <Tooltip title={copied ? "已复制" : "复制回答"}>
              <Button
                type="text"
                size="small"
                aria-label={copied ? "已复制" : "复制回答"}
                icon={copied ? <CheckCircleFilled /> : <CopyOutlined />}
                onClick={() => void copyReply()}
              />
            </Tooltip>
          ) : null}
        </div>
      </div>
    </article>
  );
}

function UserBubble(props: { item: ChatMessage }) {
  const { item } = props;
  return (
    <article className="assistant-message assistant-message-user">
      <div className="assistant-user-content">
        <div className="assistant-user-bubble">{item.text || "（仅附件）"}</div>
        {item.images && item.images.length > 0 ? (
          <div className="assistant-user-images">
            {item.images.map((src, index) => (
              <img key={index} src={src} alt="附件" />
            ))}
          </div>
        ) : null}
        {item.attachments && item.attachments.length > 0 ? (
          <div className="assistant-user-files">
            {item.attachments.map((file, index) => (
              <Tag key={index} icon={<FileTextOutlined />}>
                {file.name}
              </Tag>
            ))}
          </div>
        ) : null}
      </div>
      <div className="assistant-avatar is-user">
        <UserOutlined />
      </div>
    </article>
  );
}

export function BuiltinAssistant(props: { managerBase: string; configured: boolean; onConfigure?: () => void }) {
  const { managerBase, configured, onConfigure } = props;
  const base = managerBase.replace(/\/+$/, "");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [pending, setPending] = useState<ChatAction[]>([]);
  const [sessionId, setSessionId] = useState("");
  // Which thread is being fetched, so a row can show its own spinner instead of
  // blocking the whole list.
  const [restoringId, setRestoringId] = useState("");
  const [draft, setDraft] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [skill, setSkill] = useState(() => window.localStorage.getItem(SKILL_STORAGE_KEY) || "acceptance_probe");
  const [autonomous, setAutonomous] = useState(() => window.localStorage.getItem(AUTONOMOUS_STORAGE_KEY) === "1");
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [facts, setFacts] = useState<FactInfo[]>([]);
  // Sidebar collapse is a view preference, not conversation state, so it
  // survives restarts like the skill selection does.
  const [sidebarOpen, setSidebarOpen] = useState(() => window.localStorage.getItem(SIDEBAR_STORAGE_KEY) !== "0");
  const [factsOpen, setFactsOpen] = useState(false);
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const [attachStats, setAttachStats] = useState<AttachmentStats | null>(null);
  const [attachBusy, setAttachBusy] = useState(false);
  const [attachNote, setAttachNote] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settings, setSettings] = useState<AssistantSettings | null>(null);
  const [settingLimits, setSettingLimits] = useState<AssistantSettingLimits | null>(null);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [settingsNote, setSettingsNote] = useState("");
  // history drives the "上一个版本" button: an empty stack must disable it
  // rather than fire a request that answers 409.
  const [settingsHistory, setSettingsHistory] = useState<AssistantSettingsHistoryEntry[]>([]);
  const [rollbackBusy, setRollbackBusy] = useState(false);
  const [renaming, setRenaming] = useState<SessionInfo | null>(null);
  const [renameText, setRenameText] = useState("");
  const [compactNote, setCompactNote] = useState("");
  // stepLimit records that the last turn consumed the whole tool budget, so the
  // composer can offer "continue" instead of making the operator retype intent.
  const [stepLimit, setStepLimit] = useState(0);
  const [draftRequest, setDraftRequest] = useState("");
  const [skillDraft, setSkillDraft] = useState<SkillDraft | null>(null);
  const [skillWarnings, setSkillWarnings] = useState<string[]>([]);
  const [generating, setGenerating] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  const pinned = useRef(true);

  useEffect(() => {
    const node = listRef.current;
    if (!node) return;
    const onScroll = () => {
      pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
    };
    node.addEventListener("scroll", onScroll);
    return () => node.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    const node = listRef.current;
    if (node && pinned.current) node.scrollTop = node.scrollHeight;
  }, [messages, busy]);

  useEffect(() => {
    window.localStorage.setItem(SKILL_STORAGE_KEY, skill);
  }, [skill]);

  useEffect(() => {
    window.localStorage.setItem(AUTONOMOUS_STORAGE_KEY, autonomous ? "1" : "0");
  }, [autonomous]);

  useEffect(() => {
    window.localStorage.setItem(SIDEBAR_STORAGE_KEY, sidebarOpen ? "1" : "0");
  }, [sidebarOpen]);

  useEffect(() => {
    const raw = window.sessionStorage.getItem("sdp-assistant-handoff");
    if (!raw) return;
    window.sessionStorage.removeItem("sdp-assistant-handoff");
    try {
      const handoff = JSON.parse(raw) as { prompt?: unknown; skill?: unknown };
      if (typeof handoff.prompt === "string" && handoff.prompt.trim()) setDraft(handoff.prompt);
      if (typeof handoff.skill === "string" && handoff.skill) setSkill(handoff.skill);
    } catch {
      // Ignore a stale or malformed one-time handoff.
    }
  }, []);

  const loadSkills = useCallback(async () => {
    try {
      const resp = await fetch(`${base}/api/analysis/agent/skills`);
      if (!resp.ok) return;
      const data = await resp.json();
      if (Array.isArray(data?.skills)) setSkills(data.skills as SkillInfo[]);
    } catch {
      // A missing endpoint must not disable the chat.
    }
  }, [base]);

  const loadSessions = useCallback(async () => {
    try {
      const resp = await fetch(`${base}/api/analysis/agent/sessions?limit=30`);
      if (!resp.ok) return;
      const data = await resp.json();
      if (Array.isArray(data?.sessions)) setSessions(data.sessions as SessionInfo[]);
    } catch {
      // listing is a convenience, never a blocker
    }
  }, [base]);

  const loadFacts = useCallback(async () => {
    try {
      const resp = await fetch(`${base}/api/analysis/agent/facts?limit=80`);
      if (!resp.ok) return;
      const data = await resp.json();
      if (Array.isArray(data?.facts)) setFacts(data.facts as FactInfo[]);
    } catch {
      // same
    }
  }, [base]);

  const loadSettingsHistory = useCallback(async () => {
    try {
      const resp = await fetch(`${base}/api/analysis/agent/settings/history`);
      if (!resp.ok) return;
      const data = await resp.json();
      if (Array.isArray(data?.entries)) setSettingsHistory(data.entries as AssistantSettingsHistoryEntry[]);
    } catch {
      // an unavailable history only disables rollback; it must not break the drawer
    }
  }, [base]);

  const loadAssistantSettings = useCallback(async () => {
    try {
      const resp = await fetch(`${base}/api/analysis/agent/settings`);
      if (!resp.ok) return;
      const data = await resp.json();
      if (data?.settings) setSettings(data.settings as AssistantSettings);
      if (data?.limits) setSettingLimits(data.limits as AssistantSettingLimits);
      void loadSettingsHistory();
    } catch {
      // settings visibility is a convenience, never a blocker
    }
  }, [base, loadSettingsHistory]);

  // rollbackAssistantSettings restores the newest superseded version. The
  // response carries the values actually in force (the server clamps), so the
  // form shows the truth rather than what we hoped for.
  const rollbackAssistantSettings = useCallback(async () => {
    setRollbackBusy(true);
    setSettingsNote("");
    try {
      const resp = await fetch(`${base}/api/analysis/agent/settings/rollback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({})
      });
      const data = await resp.json();
      if (!resp.ok || data?.error) throw new Error(data?.error || `HTTP ${resp.status}`);
      if (data?.settings) setSettings(data.settings as AssistantSettings);
      await loadSettingsHistory();
      setSettingsNote("已回滚到上一个版本，下一轮对话生效");
    } catch (failure) {
      setSettingsNote(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setRollbackBusy(false);
    }
  }, [base, loadSettingsHistory]);

  const saveAssistantSettings = useCallback(async () => {
    if (!settings) return;
    setSettingsBusy(true);
    setSettingsNote("");
    try {
      // Send every editable field explicitly: the server treats a missing
      // string as "unchanged", so clearing a custom instruction has to be an
      // explicit empty string rather than an omitted field.
      const patch: AssistantSettingsPatch = {
        step_budget_confirm: settings.step_budget_confirm,
        step_budget_autonomous: settings.step_budget_autonomous,
        attachment_max_age_days: settings.attachment_max_age_days,
        attachment_max_megabytes: settings.attachment_max_megabytes,
        hide_thinking: Boolean(settings.hide_thinking),
        hide_tool_calls: Boolean(settings.hide_tool_calls),
        reply_style: settings.reply_style || "concise",
        reply_instruction: settings.reply_instruction || ""
      };
      const resp = await fetch(`${base}/api/analysis/agent/settings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch)
      });
      const data = await resp.json();
      if (!resp.ok || data?.error) throw new Error(data?.error || `HTTP ${resp.status}`);
      // The server clamps, so show what is actually in force, not what we sent.
      if (data?.settings) setSettings(data.settings as AssistantSettings);
      await loadSettingsHistory();
      setSettingsNote("已保存，下一轮对话生效");
    } catch (failure) {
      setSettingsNote(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSettingsBusy(false);
    }
  }, [base, settings, loadSettingsHistory]);

  const loadAttachmentStats = useCallback(async () => {
    try {
      const resp = await fetch(`${base}/api/analysis/agent/attachments/stats`);
      if (!resp.ok) return;
      setAttachStats((await resp.json()) as AttachmentStats);
    } catch {
      // housekeeping visibility is a convenience, never a blocker
    }
  }, [base]);

  const sweepAttachments = useCallback(
    async (dryRun: boolean) => {
      setAttachBusy(true);
      setAttachNote("");
      try {
        const resp = await fetch(`${base}/api/analysis/agent/attachments/sweep`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ dry_run: dryRun })
        });
        const data = await resp.json();
        if (!resp.ok || data?.error) throw new Error(data?.error || `HTTP ${resp.status}`);
        const result = data?.result || {};
        const mb = ((Number(result.freed_bytes) || 0) / 1024 / 1024).toFixed(2);
        setAttachNote(
          dryRun
            ? `可清理 ${Number(result.deleted) || 0} 个文件，约 ${mb} MB（未删除，仅预览）`
            : `已清理 ${Number(result.deleted) || 0} 个文件，释放 ${mb} MB`
        );
        await loadAttachmentStats();
      } catch (failure) {
        setAttachNote(failure instanceof Error ? failure.message : String(failure));
      } finally {
        setAttachBusy(false);
      }
    },
    [base, loadAttachmentStats]
  );

  useEffect(() => {
    void loadSkills();
    void loadSessions();
  }, [loadSkills, loadSessions]);

  useEffect(() => {
    if (factsOpen) void loadFacts();
  }, [factsOpen, loadFacts]);

  useEffect(() => {
    if (attachOpen) void loadAttachmentStats();
  }, [attachOpen, loadAttachmentStats]);

  useEffect(() => {
    if (settingsOpen) void loadAssistantSettings();
  }, [settingsOpen, loadAssistantSettings]);

  // applyResult folds a non-streaming response into the transcript. Shared by
  // the JSON path and by the compact call so both keep identical behaviour.
  const applyResult = useCallback((data: any) => {
    if (data?.session_id) setSessionId(String(data.session_id));
    const reply = String(data?.reply || "").trim();
    const steps = Array.isArray(data?.trace) ? data.trace.map(String) : [];
    if (reply) {
      setMessages((prev) => [
        ...prev,
        { role: "assistant", text: reply, steps, compacted: data?.status === "compacted" }
      ]);
    }
    if (data?.status === "compacted") setCompactNote(reply);
    setStepLimit(data?.status === "step_limit" ? Number(data?.limit) || 0 : 0);
    setPending(Array.isArray(data?.actions) ? (data.actions as ChatAction[]) : []);
  }, []);

  // post sends one turn.
  //
  // Streaming mode keeps a placeholder assistant message in the list and
  // rewrites it as events arrive, so the operator sees the first sentence while
  // the model is still working. The JSON mode stays as the fallback for
  // non-streaming endpoints (and for the compact call, which has no tokens to
  // stream).
  const post = useCallback(
    async (payload: Record<string, unknown>, options?: { stream?: boolean }) => {
      setBusy(true);
      setError("");
      const streaming = options?.stream !== false;
      // Index of the placeholder we own; null means "not streaming yet".
      let placeholderIndex: number | null = null;

      const patchPlaceholder = (patch: Partial<ChatMessage>) => {
        if (placeholderIndex === null) return;
        const index = placeholderIndex;
        setMessages((prev) => {
          const next = prev.slice();
          if (!next[index]) return prev;
          next[index] = { ...next[index], ...patch };
          return next;
        });
      };

      const openPlaceholder = () => {
        setMessages((prev) => {
          placeholderIndex = prev.length;
          return [...prev, { role: "assistant", text: "", streaming: true, liveTools: [] }];
        });
      };

      try {
        if (streaming) openPlaceholder();
        const resp = await fetch(`${base}/api/analysis/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(streaming ? { ...payload, stream: true } : payload)
        });
        const contentType = String(resp.headers.get("Content-Type") || "");
        if (!streaming || !resp.ok || !contentType.includes("event-stream") || !resp.body) {
          if (placeholderIndex !== null) {
            const index = placeholderIndex;
            setMessages((prev) => prev.filter((_, i) => i !== index));
            placeholderIndex = null;
          }
          // Plain JSON path: either the caller opted out, the request was
          // rejected before streaming started (400/403), or the server cannot
          // stream. All three end with one response body.
          const data = await resp.json();
          if (!resp.ok || data?.error) throw new Error(data?.error || `HTTP ${resp.status}`);
          applyResult(data);
          return;
        }

        let state = emptyAccumulator();
        await readAssistantStream(resp.body, (event) => {
          state = applyStreamEvent(state, event);
          if (event.event === "delta") {
            patchPlaceholder({
              text: state.text,
              streaming: true,
              liveStep: state.step,
              activities: state.activities
            });
          } else if (event.event === "step") {
            patchPlaceholder({ liveStep: state.step });
          } else if (event.event === "reasoning") {
            patchPlaceholder({ reasoning: state.reasoning });
          } else if (event.event === "tool_start") {
            patchPlaceholder({ activities: state.activities, liveTools: state.tools });
          } else if (event.event === "tool") {
            patchPlaceholder({ activities: state.activities, liveTools: state.tools });
          } else if (event.event === "session") {
            const id = String(event.data?.session_id || "");
            if (id) setSessionId(id);
          }
        });

        const streamError = streamCompletionError(state);
        if (streamError) throw new Error(streamError);
        // The final event carries the authoritative reply, status and trace;
        // fall back to what was streamed when the server sent none.
        const finalReply = state.text.trim();
        setStepLimit(state.status === "step_limit" ? state.limit : 0);
        setPending(state.actions as ChatAction[]);
        if (state.status === "compacted") setCompactNote(finalReply);
        if (finalReply) {
          patchPlaceholder({
            text: finalReply,
            reasoning: state.reasoning,
            steps: state.tools,
            activities: state.activities,
            streaming: false,
            liveStep: undefined,
            liveTools: undefined
          });
        } else {
          // Nothing to show: drop the empty placeholder rather than leaving a
          // blank bubble behind.
          const index = placeholderIndex;
          setMessages((prev) => prev.filter((_, i) => i !== index));
        }
      } catch (failure) {
        // A failure mid-stream leaves a partial answer on screen; mark it
        // finished so the caret stops blinking, then report the reason.
        if (placeholderIndex !== null) {
          patchPlaceholder({ streaming: false, liveStep: undefined });
        }
        setError(failure instanceof Error ? failure.message : String(failure));
      } finally {
        setBusy(false);
      }
    },
    [base, applyResult]
  );

  const send = useCallback(async () => {
    const text = draft.trim();
    if (!canSend(draft, attachments, busy)) return;
    setDraft("");
    const current = attachments;
    setAttachments([]);
    setPending([]);
    const visible: ChatMessage = {
      role: "user",
      text,
      images: current.filter((item) => item.kind === "image").map((item) => item.dataUrl),
      attachments: current.map((item) => ({ name: item.name, kind: item.kind }))
    };
    const next = [...messages, visible];
    setMessages(next);
    await post({
      session_id: sessionId,
      skill,
      autonomous,
      messages: next.map((item) => ({
        role: item.role,
        content: item.text,
        attachments: item === visible ? toWireAttachments(current) : undefined
      }))
    });
    void loadSessions();
  }, [draft, attachments, busy, messages, post, sessionId, skill, autonomous, loadSessions]);

  // continueRun resumes an autonomous turn that stopped at the step ceiling.
  // It appends an explicit instruction rather than replaying the transcript, so
  // the model knows to pick up the unfinished plan instead of starting over.
  const continueRun = useCallback(async () => {
    if (busy || !sessionId) return;
    const instruction = "继续执行上一步列出的待办，从上次停下的地方接着做，不要重复已经取到的数据。";
    const visible: ChatMessage = { role: "user", text: instruction };
    const next = [...messages, visible];
    setMessages(next);
    setStepLimit(0);
    await post({
      session_id: sessionId,
      skill,
      autonomous,
      messages: next.map((item) => ({ role: item.role, content: item.text }))
    });
    void loadSessions();
  }, [busy, sessionId, messages, post, skill, autonomous, loadSessions]);

  const decide = useCallback(
    async (approve: boolean) => {
      if (busy || pending.length === 0) return;
      setPending([]);
      setMessages((prev) => [...prev, { role: "user", text: approve ? "已批准该操作" : "已拒绝该操作" }]);
      await post({ session_id: sessionId, skill, autonomous, approve, reject: !approve });
    },
    [busy, pending.length, post, sessionId, skill, autonomous]
  );

  const startNew = useCallback(() => {
    setMessages([]);
    setSessionId("");
    setPending([]);
    setError("");
    setCompactNote("");
    setStepLimit(0);
    setAttachments([]);
  }, []);

  const compact = useCallback(async () => {
    if (busy) return;
    if (!sessionId) {
      message.info("先进行一轮对话再压缩");
      return;
    }
    // Compaction produces no tokens, so it takes the plain JSON path instead
    // of opening an event stream that would carry exactly one event.
    await post({ session_id: sessionId, skill, compact: true }, { stream: false });
  }, [busy, sessionId, skill, post]);

  // restoreSession switches to a persisted thread.
  //
  // Two details used to make this feel broken:
  //   - the transcript kept its previous scroll position, so a restored thread
  //     opened in the middle (or at the very bottom) of an unrelated answer;
  //   - the panel closed itself, so a failure left the operator with no list to
  //     retry from.
  // The sidebar stays open now, and `pinned` is reset so the next render lands
  // at the end of the restored thread.
  const restoreSession = useCallback(
    async (id: string) => {
      setBusy(true);
      setRestoringId(id);
      setError("");
      try {
        const resp = await fetch(`${base}/api/analysis/agent/sessions?session_id=${encodeURIComponent(id)}`);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = await resp.json();
        const history: ChatMessage[] = Array.isArray(data?.messages)
          ? (data.messages as { role: string; content: string; images?: string[] }[])
              .filter((item) => item.role === "user" || item.role === "assistant")
              .map((item) => ({ role: item.role as "user" | "assistant", text: item.content, images: item.images }))
              .filter((item) => item.text.trim() !== "")
          : [];
        setMessages(history);
        setSessionId(id);
        if (typeof data?.skill === "string" && data.skill) setSkill(data.skill);
        setCompactNote(typeof data?.summary === "string" ? data.summary : "");
        setPending([]);
        setStepLimit(0);
        // A restored thread is a fresh view: follow the newest message.
        pinned.current = true;
        const node = listRef.current;
        if (node) node.scrollTop = node.scrollHeight;
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : String(failure));
      } finally {
        setBusy(false);
        setRestoringId("");
      }
    },
    [base]
  );

  const renameSession = useCallback(async () => {
    if (!renaming) return;
    const title = renameText.trim();
    if (!title) {
      message.warning("标题不能为空");
      return;
    }
    try {
      const resp = await fetch(`${base}/api/analysis/agent/sessions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: renaming.id, title })
      });
      const data = await resp.json();
      if (!resp.ok || data?.error) throw new Error(data?.error || `HTTP ${resp.status}`);
      message.success("已重命名");
      setRenaming(null);
      setRenameText("");
      void loadSessions();
    } catch (failure) {
      message.error(failure instanceof Error ? failure.message : String(failure));
    }
  }, [renaming, renameText, base, loadSessions]);

  const deleteSession = useCallback(
    async (id: string) => {
      try {
        const resp = await fetch(`${base}/api/analysis/agent/sessions?session_id=${encodeURIComponent(id)}`, {
          method: "DELETE"
        });
        const data = await resp.json();
        if (!resp.ok || data?.error) throw new Error(data?.error || `HTTP ${resp.status}`);
        if (id === sessionId) {
          setMessages([]);
          setSessionId("");
          setCompactNote("");
        }
        void loadSessions();
      } catch (failure) {
        message.error(failure instanceof Error ? failure.message : String(failure));
      }
    },
    [base, sessionId, loadSessions]
  );

  const generateSkill = useCallback(async () => {
    if (!draftRequest.trim()) {
      message.warning("先描述你想要的技能");
      return;
    }
    setGenerating(true);
    setSkillWarnings([]);
    setSkillDraft(null);
    try {
      const resp = await fetch(`${base}/api/analysis/agent/skills/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ request: draftRequest, save: false })
      });
      const data = await resp.json();
      if (!resp.ok || data?.error) throw new Error(data?.error || `HTTP ${resp.status}`);
      setSkillDraft(data.draft as SkillDraft);
      setSkillWarnings(Array.isArray(data?.warnings) ? data.warnings.map(String) : []);
    } catch (failure) {
      message.error(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setGenerating(false);
    }
  }, [draftRequest, base]);

  const saveSkill = useCallback(async () => {
    if (!skillDraft) return;
    try {
      const resp = await fetch(`${base}/api/analysis/agent/skills/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ save: true, draft: skillDraft })
      });
      const data = await resp.json();
      if (!resp.ok || data?.error) throw new Error(data?.error || `HTTP ${resp.status}`);
      message.success("技能已保存，可在下拉框选择");
      setSkillDraft(null);
      setDraftRequest("");
      await loadSkills();
    } catch (failure) {
      message.error(failure instanceof Error ? failure.message : String(failure));
    }
  }, [skillDraft, base, loadSkills]);

  const deleteSkill = useCallback(
    async (name: string) => {
      try {
        const resp = await fetch(`${base}/api/analysis/agent/skills/delete?name=${encodeURIComponent(name)}`, {
          method: "DELETE"
        });
        const data = await resp.json();
        if (!resp.ok || data?.error) throw new Error(data?.error || `HTTP ${resp.status}`);
        message.success("已删除");
        if (skill === name) setSkill("acceptance_probe");
        await loadSkills();
      } catch (failure) {
        message.error(failure instanceof Error ? failure.message : String(failure));
      }
    },
    [base, loadSkills, skill]
  );

  const onPickFiles = useCallback(async (files: File[]) => {
    const accepted: Attachment[] = [];
    for (const file of files) {
      const result = await readAttachment(file);
      if ("error" in result) {
        message.error(result.error);
        continue;
      }
      accepted.push(result);
    }
    if (accepted.length > 0) {
      setAttachments((prev) => [...prev, ...accepted].slice(0, 6));
    }
  }, []);

  const currentSkill = skills.find((item) => item.name === skill);

  return (
    <Section
      title="内置助手"
      collapsible
      storageKey="ai-diagnostics-assistant"
      extra={
        <Space wrap>
          <Tag color={configured ? "green" : "red"}>{configured ? "模型已连接" : "未配置模型"}</Tag>
          {!configured && onConfigure ? (
            <Button size="small" onClick={onConfigure}>
              去配置
            </Button>
          ) : null}
        </Space>
      }
    >
      <div className="assistant-shell">
        <AssistantSessionSidebar
          sessions={sessions}
          activeId={sessionId}
          busy={busy}
          loadingId={restoringId}
          collapsed={!sidebarOpen}
          onToggleCollapse={() => setSidebarOpen((prev) => !prev)}
          onNew={startNew}
          onOpen={(id) => void restoreSession(id)}
          onRename={(item) => {
            setRenaming(item);
            setRenameText(item.title);
          }}
          onDelete={(id) => void deleteSession(id)}
          onRefresh={() => void loadSessions()}
        />
        <div className="assistant-main">
          <header className="assistant-toolbar">
            <div className="assistant-toolbar-title">
              <div>{sessionId ? sessionHeading(sessions, sessionId) : "新对话"}</div>
              <span>{currentSkill?.title || "验收摸底"} · {autonomous ? "自主执行" : "逐步确认"}</span>
            </div>
            <Space size={6} wrap>
              <Tooltip title={currentSkill?.description || "当前工作方式"}>
                <Select
                  size="small"
                  className="assistant-skill-select"
                  value={skill}
                  onChange={setSkill}
                  options={(skills.length > 0
                    ? skills
                    : [{ name: "acceptance_probe", title: "验收摸底", description: "" }]
                  ).map((item) => ({
                    value: item.name,
                    label: `${item.title || item.name}${item.source !== "builtin" ? " · 自定义" : ""}`
                  }))}
                />
              </Tooltip>
              <Tooltip title="自主模式会连续调用只读工具，写操作仍需批准">
                <Button
                  size="small"
                  type={autonomous ? "primary" : "default"}
                  icon={<ThunderboltOutlined />}
                  onClick={() => setAutonomous(!autonomous)}
                >
                  {autonomous ? "自主" : "逐步"}
                </Button>
              </Tooltip>
              <Dropdown
                trigger={["click"]}
                menu={{
                  items: [
                    { key: "compact", label: "压缩上下文", disabled: !sessionId || busy, onClick: () => void compact() },
                    { key: "skills", label: "技能管理", onClick: () => setSkillsOpen(true) },
                    { key: "facts", label: "实测结论", onClick: () => setFactsOpen(true) },
                    { key: "attach", label: "附件存储", onClick: () => setAttachOpen(true) },
                    { key: "settings", label: "执行设置", onClick: () => setSettingsOpen(true) }
                  ]
                }}
              >
                <Tooltip title="更多">
                  <Button size="small" aria-label="更多" icon={<MoreOutlined />} />
                </Tooltip>
              </Dropdown>
            </Space>
          </header>

          {compactNote ? (
            <Alert
              className="assistant-inline-alert"
              type="success"
              showIcon
              closable
              onClose={() => setCompactNote("")}
              message="上下文已压缩"
              description={<Text style={{ whiteSpace: "pre-wrap", fontSize: 12 }}>{compactNote}</Text>}
            />
          ) : null}

          <div ref={listRef} className="assistant-thread">
            {messages.length === 0 && !busy ? (
              <div className="assistant-empty">
                <div className="assistant-empty-mark">
                  <RobotOutlined />
                </div>
                <h3>今天想排查什么？</h3>
                <p>从终端管理读取实时状态，也可以结合压测证据给出判断。</p>
                <div className="assistant-suggestions">
                  {["检查 201 的容器状态", "当前有哪些 Agent 在线", "最近一次压测说明了什么"].map((prompt) => (
                    <button key={prompt} type="button" onClick={() => setDraft(prompt)}>
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((item, index) =>
                item.role === "user" ? (
                  <UserBubble key={index} item={item} />
                ) : (
                  <AssistantBubble
                    key={index}
                    item={item}
                    hideThinking={Boolean(settings?.hide_thinking)}
                    hideToolCalls={Boolean(settings?.hide_tool_calls)}
                  />
                )
              )
            )}
            {busy && !(messages[messages.length - 1]?.role === "assistant" && messages[messages.length - 1]?.streaming) ? (
              <div className="assistant-waiting">
                <LoadingOutlined spin />
                <span>{autonomous ? "正在连续读取数据" : "正在连接模型"}</span>
              </div>
            ) : null}
          </div>

          <div className="assistant-notices">
            {autonomous ? (
              <Alert
                type="info"
                showIcon
                message="自主执行已开启"
                description="只读步骤会自动连续执行；重启服务、发起压测等写操作仍会停下等待批准。"
              />
            ) : null}

            {stepLimit > 0 ? (
              <Alert
                type="warning"
                showIcon
                message={`本轮已用满 ${stepLimit} 步工具调用上限`}
                description={
                  <Space direction="vertical" size={6}>
                    <Text style={{ fontSize: 12 }}>
                      上面的回复是已取到的数据和待办，不是最终结论。
                    </Text>
                    <Space wrap>
                      <Button size="small" type="primary" loading={busy} onClick={() => void continueRun()}>
                        继续执行
                      </Button>
                      <Button size="small" disabled={busy || !sessionId} onClick={() => void compact()}>
                        压缩后继续
                      </Button>
                      <Button size="small" onClick={() => setStepLimit(0)}>
                        忽略
                      </Button>
                    </Space>
                  </Space>
                }
              />
            ) : null}

            {pending.length > 0 && (
              <Alert
                type="warning"
                showIcon
                message="以下操作会改变环境状态"
                description={
                  <div>
                    {pending.map((item, index) => (
                      <div key={index} className="assistant-approval">
                        <Text strong>{item.tool}</Text>
                        <div>{item.summary}</div>
                        {item.reason && <Text type="secondary">原因：{item.reason}</Text>}
                        {item.warning ? <Alert type="warning" showIcon message={item.warning} /> : null}
                        <pre>{JSON.stringify(item.args || {}, null, 2)}</pre>
                      </div>
                    ))}
                    <Space>
                      <Button type="primary" danger loading={busy} onClick={() => void decide(true)}>
                        批准并执行
                      </Button>
                      <Button disabled={busy} onClick={() => void decide(false)}>
                        拒绝
                      </Button>
                    </Space>
                  </div>
                }
              />
            )}

            {error ? <Alert type="error" showIcon message={error} /> : null}
          </div>

          <div className="assistant-composer-wrap">
            {attachments.length > 0 ? (
              <Space size={6} wrap className="assistant-attachments">
                {attachments.map((item) => (
                  <Tag
                    key={item.id}
                    icon={item.kind === "image" ? <PictureOutlined /> : <FileTextOutlined />}
                    closable
                    onClose={() => setAttachments((prev) => prev.filter((entry) => entry.id !== item.id))}
                  >
                    {item.name}
                  </Tag>
                ))}
              </Space>
            ) : null}
            <div className={`assistant-composer ${busy ? "is-busy" : ""}`}>
              <Upload
                multiple
                showUploadList={false}
                beforeUpload={(file) => {
                  void onPickFiles([file as File]);
                  return false;
                }}
                accept="image/*,.txt,.log,.csv,.json,.md,.yaml,.yml,.xml,.html"
              >
                <Tooltip title={`图片（≤${MAX_IMAGE_BYTES / 1024 / 1024}MB）或文本文件`}>
                  <Button type="text" aria-label="添加附件" icon={<PaperClipOutlined />} disabled={!configured || busy} />
                </Tooltip>
              </Upload>
              <Input.TextArea
                className="assistant-input"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                placeholder={configured ? "问终端状态、压测结论或诊断下一步" : "请先在「AI智能评估」里配置模型"}
                autoSize={{ minRows: 1, maxRows: 6 }}
                disabled={!configured || busy}
                onPressEnter={(event) => {
                  if (!event.shiftKey) {
                    event.preventDefault();
                    void send();
                  }
                }}
              />
              <Tooltip title="发送">
                <Button
                  className="assistant-send"
                  type="primary"
                  shape="circle"
                  aria-label="发送"
                  icon={busy ? <LoadingOutlined spin /> : <ArrowUpOutlined />}
                  disabled={!configured || !canSend(draft, attachments, busy)}
                  onClick={() => void send()}
                />
              </Tooltip>
            </div>
          </div>
        </div>
      </div>

<Drawer title="重命名会话" width={420} open={Boolean(renaming)} onClose={() => setRenaming(null)}>
        <Input
          value={renameText}
          onChange={(event) => setRenameText(event.target.value)}
          onPressEnter={() => void renameSession()}
          maxLength={80}
          showCount
          placeholder="例如：控制层登录并发复测"
        />
        <Space style={{ marginTop: 12 }}>
          <Button type="primary" onClick={() => void renameSession()}>
            保存
          </Button>
          <Button onClick={() => setRenaming(null)}>取消</Button>
        </Space>
      </Drawer>

      <Drawer title="技能管理" width={720} open={skillsOpen} onClose={() => setSkillsOpen(false)}>
        <Paragraph type="secondary" style={{ fontSize: 12 }}>
          技能 = 方法提示词 + 工具子集 + 输出契约。内置技能不能删除；自定义技能保存在 Manager 工作目录的
          <Text code> skills/&lt;name&gt;.md</Text>，可直接编辑，改阈值不用重启。
        </Paragraph>
        <List
          size="small"
          dataSource={skills}
          renderItem={(item) => (
            <List.Item
              actions={
                item.source !== "builtin"
                  ? [
                      <Popconfirm
                        key="d"
                        title="删除该技能？"
                        okText="删除"
                        cancelText="取消"
                        onConfirm={() => void deleteSkill(item.name)}
                      >
                        <Button type="link" size="small" danger>
                          删除
                        </Button>
                      </Popconfirm>
                    ]
                  : [<Tag key="b" style={{ fontSize: 11 }}>内置</Tag>]
              }
            >
              <List.Item.Meta
                title={
                  <Space size={6}>
                    <span>{item.title}</span>
                    <Text type="secondary" style={{ fontSize: 12 }}>{item.name}</Text>
                    {item.source !== "builtin" ? <Tag color="blue" style={{ fontSize: 11 }}>自定义</Tag> : null}
                  </Space>
                }
                description={
                  <div>
                    <Text type="secondary" style={{ fontSize: 12 }}>{item.description || "—"}</Text>
                    {item.tools && item.tools.length > 0 ? (
                      <div style={{ marginTop: 2 }}>
                        <Text type="secondary" style={{ fontSize: 11 }}>
                          工具：{item.tools.join("、")}
                        </Text>
                      </div>
                    ) : null}
                  </div>
                }
              />
            </List.Item>
          )}
        />

        <div style={{ marginTop: 16, paddingTop: 12, borderTop: "1px solid rgba(0,0,0,0.06)" }}>
          <Text strong>用 AI 生成技能</Text>
          <Paragraph type="secondary" style={{ fontSize: 12, marginTop: 4 }}>
            描述你想要的排查方法，模型给出方法提示词、工具子集和输出契约。生成后先预览，确认再保存。
          </Paragraph>
          <div style={{ display: "flex", gap: 8, alignItems: "flex-end" }}>
            <Input.TextArea
              style={{ flex: 1 }}
              value={draftRequest}
              onChange={(event) => setDraftRequest(event.target.value)}
              placeholder="例如：做一个「WireGuard 建链失败」排查技能，先看 wg 能力，再看命名空间和 fd"
              autoSize={{ minRows: 2, maxRows: 4 }}
            />
            <Button type="primary" loading={generating} onClick={() => void generateSkill()} icon={<PlusOutlined />}>
              生成
            </Button>
          </div>

          {skillWarnings.length > 0 ? (
            <Alert
              style={{ marginTop: 10 }}
              type="warning"
              showIcon
              message="草稿有问题"
              description={skillWarnings.map((item, index) => (
                <div key={index}>{item}</div>
              ))}
            />
          ) : null}

          {skillDraft ? (
            <div style={{ marginTop: 12 }}>
              <Form layout="vertical" size="small">
                <FieldGrid columns={2}>
                  <Field label="名称（英文）">
                    <Input
                      value={skillDraft.name}
                      onChange={(event) => setSkillDraft({ ...skillDraft, name: event.target.value })}
                    />
                  </Field>
                  <Field label="标题">
                    <Input
                      value={skillDraft.title}
                      onChange={(event) => setSkillDraft({ ...skillDraft, title: event.target.value })}
                    />
                  </Field>
                </FieldGrid>
                <Form.Item label="适用场景">
                  <Input
                    value={skillDraft.description}
                    onChange={(event) => setSkillDraft({ ...skillDraft, description: event.target.value })}
                  />
                </Form.Item>
                <Form.Item label="工具集">
                  <Select
                    mode="tags"
                    value={skillDraft.tools}
                    onChange={(value) => setSkillDraft({ ...skillDraft, tools: value })}
                    options={(currentSkill?.tools || []).map((name) => ({ value: name, label: name }))}
                    placeholder="输入工具名后回车"
                  />
                </Form.Item>
                <Form.Item label="方法提示词">
                  <Input.TextArea
                    value={skillDraft.system_hint}
                    autoSize={{ minRows: 4, maxRows: 10 }}
                    onChange={(event) => setSkillDraft({ ...skillDraft, system_hint: event.target.value })}
                  />
                </Form.Item>
                <Form.Item label="输出契约">
                  <Input.TextArea
                    value={skillDraft.output_contract}
                    autoSize={{ minRows: 2, maxRows: 6 }}
                    onChange={(event) => setSkillDraft({ ...skillDraft, output_contract: event.target.value })}
                  />
                </Form.Item>
              </Form>
              <Space>
                <Button type="primary" onClick={() => void saveSkill()}>
                  保存技能
                </Button>
                <Button onClick={() => setSkillDraft(null)}>放弃</Button>
              </Space>
            </div>
          ) : null}
        </div>
      </Drawer>

      <Drawer title="执行设置" width={560} open={settingsOpen} onClose={() => setSettingsOpen(false)}>
        <Paragraph type="secondary" style={{ fontSize: 12 }}>
          这里控制回答风格与自定义要求、单轮最多调用多少次工具，以及没有会话引用的截图保留多久。
          保存后下一轮对话生效，不用重启 Manager。留空或填 0 表示沿用默认值。
        </Paragraph>
        {settings ? (
          <Form layout="vertical" size="small">
            <Field label="回复风格">
              <Select
                value={settings.reply_style || "concise"}
                options={REPLY_STYLE_OPTIONS}
                onChange={(value) => setSettings({ ...settings, reply_style: String(value) })}
              />
            </Field>
            <Alert
              style={{ marginTop: 8, marginBottom: 12 }}
              type="info"
              showIcon
              message="默认风格要求先给结论、最多 5 条依据，不写铺垫"
              description="如果回复仍然啰嗦，在下面的「自定义要求」里直接约束它，例如「每条结论不超过一行」「不要复述执行步骤」。"
            />
            <Field
              label={`自定义要求（${(settings.reply_instruction || "").length}/2000）`}
              help="追加到系统提示词末尾，优先级高于上面的风格说明。留空则不加任何额外要求。"
            >
              <Input.TextArea
                rows={5}
                maxLength={2000}
                showCount
                placeholder="例如：所有数值必须带单位；对比三套环境时用表格；不确定就说不确定。"
                value={settings.reply_instruction || ""}
                onChange={(event) => setSettings({ ...settings, reply_instruction: event.target.value })}
              />
            </Field>
            <Divider style={{ margin: "12px 0" }}>执行与保留</Divider>
            <FieldGrid columns={2}>
              <Field label={`逐步确认步数上限（${settingLimits?.step_budget_min ?? 1}-${settingLimits?.step_budget_max ?? 60}）`}>
                <InputNumber
                  style={{ width: "100%" }}
                  min={settingLimits?.step_budget_min ?? 1}
                  max={settingLimits?.step_budget_max ?? 60}
                  value={settings.step_budget_confirm}
                  onChange={(value) =>
                    setSettings({ ...settings, step_budget_confirm: Number(value) || 0 })
                  }
                />
              </Field>
              <Field label="自主执行步数上限">
                <InputNumber
                  style={{ width: "100%" }}
                  min={settingLimits?.step_budget_min ?? 1}
                  max={settingLimits?.step_budget_max ?? 60}
                  value={settings.step_budget_autonomous}
                  onChange={(value) =>
                    setSettings({ ...settings, step_budget_autonomous: Number(value) || 0 })
                  }
                />
              </Field>
              <Field label="隐藏思考过程">
                <Switch
                  checked={Boolean(settings.hide_thinking)}
                  onChange={(checked) => setSettings({ ...settings, hide_thinking: checked })}
                />
              </Field>
              <Field label="隐藏工具调用展示">
                <Switch
                  checked={Boolean(settings.hide_tool_calls)}
                  onChange={(checked) => setSettings({ ...settings, hide_tool_calls: checked })}
                />
              </Field>
              <Field label={`附件保留天数（${settingLimits?.retain_days_min ?? 1}-${settingLimits?.retain_days_max ?? 365}）`}>
                <InputNumber
                  style={{ width: "100%" }}
                  min={settingLimits?.retain_days_min ?? 1}
                  max={settingLimits?.retain_days_max ?? 365}
                  value={settings.attachment_max_age_days}
                  onChange={(value) =>
                    setSettings({ ...settings, attachment_max_age_days: Number(value) || 0 })
                  }
                />
              </Field>
              <Field label={`附件容量上限 MB（${settingLimits?.retain_megabytes_min ?? 32}-${settingLimits?.retain_megabytes_max ?? 4096}）`}>
                <InputNumber
                  style={{ width: "100%" }}
                  min={settingLimits?.retain_megabytes_min ?? 32}
                  max={settingLimits?.retain_megabytes_max ?? 4096}
                  value={settings.attachment_max_megabytes}
                  onChange={(value) =>
                    setSettings({ ...settings, attachment_max_megabytes: Number(value) || 0 })
                  }
                />
              </Field>
            </FieldGrid>
            <Alert
              style={{ marginTop: 12 }}
              type="info"
              showIcon
              message="超出上限不会丢数据"
              description="步数用尽时会先做一次收尾（已确认结论 + 未取到的数据 + 下一步待办），
              再让你决定是否继续。附件只清理没有任何会话引用的文件。"
            />
            {settingsNote ? (
              <Alert style={{ marginTop: 10 }} type="success" showIcon message={settingsNote} />
            ) : null}
            <Space style={{ marginTop: 12 }} wrap>
              <Button type="primary" loading={settingsBusy} onClick={() => void saveAssistantSettings()}>
                保存
              </Button>
              <Button disabled={settingsBusy} onClick={() => void loadAssistantSettings()}>
                重置为已保存值
              </Button>
              <Tooltip
                title={
                  settingsHistory.length > 0
                    ? `恢复 ${formatTime(settingsHistory[0].replaced_at)} 的版本`
                    : "还没有历史版本：改过并保存一次之后就能回滚"
                }
              >
                <Button
                  loading={rollbackBusy}
                  disabled={settingsBusy || settingsHistory.length === 0}
                  onClick={() => void rollbackAssistantSettings()}
                >
                  上一个版本
                </Button>
              </Tooltip>
            </Space>
            {settingsHistory.length > 0 ? (
              <div style={{ marginTop: 12 }}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  可回滚的版本（最新在前，最多 10 个）
                </Text>
                <List
                  size="small"
                  style={{ marginTop: 6 }}
                  dataSource={settingsHistory.slice(0, 5)}
                  renderItem={(item) => (
                    <List.Item style={{ padding: "6px 0" }}>
                      <Space size={8} wrap>
                        <Text style={{ fontSize: 12 }}>{formatTime(item.replaced_at)}</Text>
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          步数 {item.settings.step_budget_confirm}/{item.settings.step_budget_autonomous}
                          ，附件 {item.settings.attachment_max_age_days} 天 /
                          {item.settings.attachment_max_megabytes} MB
                        </Text>
                      </Space>
                    </List.Item>
                  )}
                />
              </div>
            ) : null}
          </Form>
        ) : (
          <Spin />
        )}
      </Drawer>

      <Drawer title="附件存储" width={720} open={attachOpen} onClose={() => setAttachOpen(false)}>
        <Paragraph type="secondary" style={{ fontSize: 12 }}>
          内置助手收到的截图按内容寻址存放在
          <Text code> agent-memory/attachments/</Text>。清理只删除没有任何会话引用的文件，
          并留出上传宽限期；仍被历史会话引用的截图不会被删除。Manager 每小时自动清理一次，
          超过 {Math.round(attachStats?.max_age_hours ? attachStats.max_age_hours / 24 : 30)} 天且无人引用即回收。
        </Paragraph>
        <Space wrap style={{ marginBottom: 12 }}>
          <Button size="small" onClick={() => void loadAttachmentStats()} loading={attachBusy}>
            刷新
          </Button>
          <Button size="small" onClick={() => void sweepAttachments(true)} loading={attachBusy}>
            预览可清理
          </Button>
          <Popconfirm
            title="立即清理未被引用的附件？"
            description="只会删除没有任何会话引用的截图，正在使用的会话不受影响。"
            okText="清理"
            cancelText="取消"
            onConfirm={() => void sweepAttachments(false)}
          >
            <Button size="small" danger loading={attachBusy}>
              立即清理
            </Button>
          </Popconfirm>
        </Space>
        {attachNote ? (
          <Alert style={{ marginBottom: 12 }} type="info" showIcon message={attachNote} />
        ) : null}
        <Table
          size="small"
          pagination={false}
          rowKey="key"
          dataSource={[
            { key: "files", label: "文件数", value: attachStats ? String(attachStats.files) : "—" },
            {
              key: "bytes",
              label: "占用空间",
              value: attachStats ? `${(attachStats.bytes / 1024 / 1024).toFixed(2)} MB` : "—"
            },
            { key: "referenced", label: "被会话引用", value: attachStats ? String(attachStats.referenced) : "—" },
            {
              key: "orphan",
              label: "无引用",
              value: attachStats
                ? `${attachStats.orphan_files} 个 / ${(attachStats.orphan_bytes / 1024 / 1024).toFixed(2)} MB`
                : "—"
            },
            {
              key: "cap",
              label: "容量上限",
              value: attachStats ? `${(attachStats.max_bytes / 1024 / 1024).toFixed(0)} MB` : "—"
            },
            {
              key: "last",
              label: "上次清理",
              value: attachStats?.last_sweep_at
                ? `${formatTime(attachStats.last_sweep_at)} · 删除 ${attachStats.last_sweep_deleted || 0} 个 / ${(
                    (attachStats.last_sweep_bytes || 0) / 1024 / 1024
                  ).toFixed(2)} MB`
                : "尚未执行"
            },
            { key: "dir", label: "目录", value: attachStats?.dir || "—" }
          ]}
          columns={[
            { title: "项", dataIndex: "label", width: 130 },
            { title: "值", dataIndex: "value" }
          ]}
        />
      </Drawer>

      <Drawer
        title="实测结论（记忆）"
        width={880}
        open={factsOpen}
        onClose={() => setFactsOpen(false)}
        extra={
          <Button size="small" onClick={() => void loadFacts()}>
            刷新
          </Button>
        }
      >
        <Paragraph type="secondary" style={{ fontSize: 12 }}>
          由 Manager 在 run finalize 时自动写入，只记录数据可信（data_quality.valid）的 run。
          文件位置：Manager 工作目录下的 agent-memory/facts.md，可直接编辑修正。
        </Paragraph>
        <Table
          size="small"
          rowKey={(row, index) => `${row.env}-${row.metric}-${row.run_id || index}`}
          dataSource={facts}
          pagination={{ pageSize: 12, size: "small" }}
          scroll={{ x: 820 }}
          locale={{ emptyText: "还没有实测结论，跑完一个 run 并 finalize 后会自动出现" }}
          columns={[
            { title: "日期", dataIndex: "date", width: 110 },
            { title: "环境", dataIndex: "env", width: 90 },
            { title: "指标", dataIndex: "metric", width: 200 },
            {
              title: "值",
              dataIndex: "value",
              width: 130,
              render: (value: number, row: FactInfo) => `${value}${row.unit ? " " + row.unit : ""}`
            },
            { title: "run", dataIndex: "run_id", width: 190, render: (value?: string) => value || "—" },
            { title: "备注", dataIndex: "note", width: 180, render: (value?: string) => value || "—" }
          ]}
        />
      </Drawer>
    </Section>
  );
}
