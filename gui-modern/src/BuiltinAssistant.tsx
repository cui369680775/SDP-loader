import { Alert, Button, Divider, Drawer, Dropdown, Empty, Form, Input, InputNumber, List, Popconfirm, Select, Space, Spin, Table, Tag, Tooltip, Typography, Upload, message } from "antd";
import {
  DeleteOutlined,
  EditOutlined,
  FileTextOutlined,
  MoreOutlined,
  PaperClipOutlined,
  PictureOutlined,
  PlusOutlined,
  RobotOutlined,
  SendOutlined,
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
  clipReply,
  formatTime,
  readAttachment,
  splitCodeBlocks,
  toWireAttachments,
  transcriptStats,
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
  write: boolean;
};

/** Fenced code gets its own bounded scroll box; a long JSON dump must not stretch the bubble. */
function CodeBlock(props: { lang: string; text: string }) {
  const { lang, text } = props;
  return (
    <div style={{ margin: "8px 0" }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          fontSize: 11,
          color: "#8c8c8c",
          padding: "2px 8px",
          background: "#f0f0f0",
          borderRadius: "6px 6px 0 0"
        }}
      >
        <span>{lang || "text"}</span>
        <span>{text.split("\n").length} 行</span>
      </div>
      <pre
        style={{
          margin: 0,
          padding: "8px 10px",
          background: "#fafafa",
          border: "1px solid #f0f0f0",
          borderTop: "none",
          borderRadius: "0 0 6px 6px",
          fontSize: 12,
          lineHeight: 1.55,
          maxHeight: 320,
          overflow: "auto",
          whiteSpace: "pre"
        }}
      >
        {text}
      </pre>
    </div>
  );
}

/**
 * One assistant reply.
 *
 * The old version rendered the raw string in one bubble with pre-wrap, so a
 * 200-line tool dump pushed every later message off screen. Long replies now
 * collapse at a paragraph boundary, code blocks scroll inside themselves, and
 * the bubble itself is bounded.
 */
export function AssistantBubble(props: { item: ChatMessage }) {
  const { item } = props;
  const [expanded, setExpanded] = useState(false);
  const { head, tail, clipped } = useMemo(() => clipReply(item.text, 700), [item.text]);
  // A streaming reply is always shown in full: clipping it mid-answer makes the
  // text jump as the threshold is crossed, and there is nothing to scroll back
  // to yet.
  const shown = expanded || item.streaming ? item.text : head;

  return (
    <div style={{ display: "flex", gap: 8, marginBottom: 12, alignItems: "flex-start" }}>
      <div
        style={{
          width: 26,
          height: 26,
          borderRadius: 13,
          background: "#f0f5ff",
          color: "#1677ff",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          flex: "0 0 auto",
          marginTop: 2
        }}
      >
        <RobotOutlined />
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div
          style={{
            background: "#fff",
            border: "1px solid rgba(0,0,0,0.08)",
            borderRadius: 8,
            padding: "8px 12px",
            maxHeight: expanded ? "none" : 420,
            overflow: expanded ? "visible" : "auto"
          }}
        >
          {splitCodeBlocks(shown).map((block, index) =>
            block.kind === "code" ? (
              <CodeBlock key={index} lang={block.lang} text={block.text} />
            ) : (
              <div key={index} style={{ whiteSpace: "pre-wrap", wordBreak: "break-word", lineHeight: 1.62 }}>
                {block.text}
              </div>
            )
          )}
          {item.streaming ? (
            <span className="assistant-caret" aria-label="正在生成">
              ▌
            </span>
          ) : null}
          {clipped && !expanded && !item.streaming ? (
            <div style={{ color: "#bfbfbf", fontSize: 12, marginTop: 4 }}>…还有 {tail.length} 字</div>
          ) : null}
        </div>
        <Space size={12} style={{ marginTop: 4 }} wrap>
          {item.streaming && item.liveStep ? (
            <Text type="secondary" style={{ fontSize: 12 }}>
              第 {item.liveStep} 步
            </Text>
          ) : null}
          {item.streaming && item.liveTools && item.liveTools.length > 0 ? (
            <Tooltip title={item.liveTools.join(" → ")}>
              <Text type="secondary" style={{ fontSize: 12 }}>
                <ThunderboltOutlined /> 正在调用 {item.liveTools.length} 个工具
              </Text>
            </Tooltip>
          ) : null}
          {clipped && !item.streaming ? (
            <Button type="link" size="small" style={{ padding: 0 }} onClick={() => setExpanded(!expanded)}>
              {expanded ? "收起" : "展开全文"}
            </Button>
          ) : null}
          {item.steps && item.steps.length > 0 ? (
            <Tooltip title={item.steps.join(" → ")}>
              <Text type="secondary" style={{ fontSize: 12 }}>
                <ThunderboltOutlined /> 调用 {item.steps.length} 次工具
              </Text>
            </Tooltip>
          ) : null}
          {item.compacted ? (
            <Tag color="blue" style={{ fontSize: 11 }}>
              已压缩
            </Tag>
          ) : null}
        </Space>
      </div>
    </div>
  );
}

function UserBubble(props: { item: ChatMessage }) {
  const { item } = props;
  return (
    <div style={{ display: "flex", gap: 8, marginBottom: 12, justifyContent: "flex-end", alignItems: "flex-start" }}>
      <div style={{ maxWidth: "78%", minWidth: 0 }}>
        <div
          style={{
            background: "#1677ff",
            color: "#fff",
            borderRadius: 8,
            padding: "8px 12px",
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
            lineHeight: 1.6
          }}
        >
          {item.text || "（仅附件）"}
        </div>
        {item.images && item.images.length > 0 ? (
          <div style={{ marginTop: 6, display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
            {item.images.map((src, index) => (
              <img
                key={index}
                src={src}
                alt="附件"
                style={{ width: 96, height: 96, objectFit: "cover", borderRadius: 6, border: "1px solid rgba(0,0,0,0.1)" }}
              />
            ))}
          </div>
        ) : null}
        {item.attachments && item.attachments.length > 0 ? (
          <div style={{ marginTop: 4, textAlign: "right" }}>
            {item.attachments.map((file, index) => (
              <Tag key={index} icon={<FileTextOutlined />} style={{ marginTop: 4 }}>
                {file.name}
              </Tag>
            ))}
          </div>
        ) : null}
      </div>
      <div
        style={{
          width: 26,
          height: 26,
          borderRadius: 13,
          background: "#f5f5f5",
          color: "#595959",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          flex: "0 0 auto",
          marginTop: 2
        }}
      >
        <UserOutlined />
      </div>
    </div>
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
        const resp = await fetch(`${base}/api/analysis/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(streaming ? { ...payload, stream: true } : payload)
        });
        const contentType = String(resp.headers.get("Content-Type") || "");
        if (!streaming || !resp.ok || !contentType.includes("event-stream") || !resp.body) {
          // Plain JSON path: either the caller opted out, the request was
          // rejected before streaming started (400/403), or the server cannot
          // stream. All three end with one response body.
          const data = await resp.json();
          if (!resp.ok || data?.error) throw new Error(data?.error || `HTTP ${resp.status}`);
          applyResult(data);
          return;
        }

        openPlaceholder();
        let state = emptyAccumulator();
        await readAssistantStream(resp.body, (event) => {
          state = applyStreamEvent(state, event);
          if (event.event === "delta") {
            patchPlaceholder({ text: state.text, streaming: true, liveStep: state.step });
          } else if (event.event === "step") {
            patchPlaceholder({ liveStep: state.step });
          } else if (event.event === "tool") {
            patchPlaceholder({ liveTools: state.tools });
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
            steps: state.tools,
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
  const stats = transcriptStats(messages);

  return (
    <Section
      title="内置助手（内置 AI Agent）"
      collapsible
      storageKey="ai-diagnostics-assistant"
      extra={
        <Space wrap>
          <Tag color={configured ? "green" : "red"}>{configured ? "使用评估页配置" : "未配置"}</Tag>
          {!configured && onConfigure ? (
            <Button size="small" onClick={onConfigure}>
              去配置
            </Button>
          ) : null}
        </Space>
      }
    >
      <Paragraph type="secondary" style={{ marginBottom: 12 }}>
        复用「AI智能评估 › LLM 接入配置」，API Key 不会离开 Manager。只读工具自动执行，会改变环境的操作需要你批准；会话落盘，重启后可恢复。
      </Paragraph>

      <Space wrap style={{ marginBottom: 10 }}>
        <Tooltip title={currentSkill?.description}>
          <Select
            size="small"
            style={{ minWidth: 200 }}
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
        <Tooltip title="自主模式：模型可连续调用只读工具完成多步排查，写操作仍需批准">
          <Button
            size="small"
            type={autonomous ? "primary" : "default"}
            icon={<ThunderboltOutlined />}
            onClick={() => setAutonomous(!autonomous)}
          >
            {autonomous ? "自主执行" : "逐步确认"}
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
          <Button size="small" icon={<MoreOutlined />}>
            更多
          </Button>
        </Dropdown>
      </Space>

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

      {autonomous ? (
        <Alert
          style={{ marginBottom: 10 }}
          type="info"
          showIcon
          message="自主执行已开启"
          description="模型会连续取数、比对、得出结论，最多 18 步。重启服务、发起压测这类写操作仍会停下来等你批准。"
        />
      ) : null}

      {compactNote ? (
        <Alert
          style={{ marginBottom: 10 }}
          type="success"
          showIcon
          closable
          onClose={() => setCompactNote("")}
          message="上下文已压缩"
          description={<Text style={{ whiteSpace: "pre-wrap", fontSize: 12 }}>{compactNote}</Text>}
        />
      ) : null}

      <div
        style={{
          border: "1px solid rgba(0,0,0,0.06)",
          borderRadius: 10,
          background: "rgba(0,0,0,0.015)",
          marginBottom: 10
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            padding: "6px 12px",
            borderBottom: "1px solid rgba(0,0,0,0.06)",
            fontSize: 12,
            color: "#8c8c8c"
          }}
        >
          <span>
            {messages.length === 0
              ? sessionHeading(sessions, sessionId)
              : `${stats.users} 轮 · ${messages.length} 条消息`}
            {currentSkill ? ` · ${currentSkill.title}` : ""}
          </span>
          <span>{autonomous ? "自主执行" : "逐步确认"}</span>
        </div>
        <div
          ref={listRef}
          style={{
            // Fixed 460px forced a scroll for the composer on a 768px-tall
            // window, which is the common laptop viewport. Sizing against the
            // viewport keeps input and transcript visible together, with a
            // floor so the transcript never collapses to a sliver.
            height: "clamp(300px, calc(100vh - 400px), 640px)",
            overflowY: "auto",
            padding: 12
          }}
        >
          {messages.length === 0 && !busy ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={<Text type="secondary">问点什么，比如「当前环境现在能承载多少在线用户」</Text>}
            />
          ) : (
            messages.map((item, index) =>
              item.role === "user" ? (
                <UserBubble key={index} item={item} />
              ) : (
                <AssistantBubble key={index} item={item} />
              )
            )
          )}
          {busy ? (
            <div style={{ display: "flex", alignItems: "center", gap: 8, paddingLeft: 34 }}>
              <Spin size="small" />
              <Text type="secondary">
                {/* Once the stream has opened, the placeholder bubble carries
                    the live text, so this row only explains what is happening. */}
                {(() => {
                  const live = messages[messages.length - 1];
                  if (live?.role === "assistant" && live.streaming) {
                    if (live.liveStep) return `正在生成（第 ${live.liveStep} 步）…`;
                    return "正在生成…";
                  }
                  return autonomous ? "自主执行中，正在连续取数…" : "正在等待模型响应…";
                })()}
              </Text>
            </div>
          ) : null}
        </div>
      </div>

      {stepLimit > 0 ? (
        <Alert
          style={{ marginBottom: 10 }}
          type="warning"
          showIcon
          message={`本轮已用满 ${stepLimit} 步工具调用上限`}
          description={
            <Space direction="vertical" size={6}>
              <Text style={{ fontSize: 12 }}>
                上面的回复是「已取到的数据 + 待办」，不是最终结论。点「继续执行」从待办接着做；
                剩余数据较多时，也可以先「压缩上下文」再继续，避免上下文过长。
              </Text>
              <Space wrap>
                <Button size="small" type="primary" loading={busy} onClick={() => void continueRun()}>
                  继续执行
                </Button>
                <Button size="small" disabled={busy || !sessionId} onClick={() => void compact()}>
                  压缩上下文后再继续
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
          style={{ marginBottom: 10 }}
          type="warning"
          showIcon
          message="以下操作会改变环境状态，需要你确认"
          description={
            <div>
              {pending.map((item, index) => (
                <div key={index} style={{ marginBottom: 8 }}>
                  <Text strong>{item.tool}</Text>
                  <div>{item.summary}</div>
                  {item.reason && <Text type="secondary">原因：{item.reason}</Text>}
                  <pre
                    style={{
                      margin: "4px 0 0",
                      fontSize: 12,
                      whiteSpace: "pre-wrap",
                      maxHeight: 160,
                      overflow: "auto"
                    }}
                  >
                    {JSON.stringify(item.args || {}, null, 2)}
                  </pre>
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

      {error && <Alert style={{ marginBottom: 8 }} type="error" showIcon message={error} />}

      {attachments.length > 0 ? (
        <Space size={6} wrap style={{ marginBottom: 8 }}>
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

      <div
        style={{
          // Sticky composer: on a 768px-tall laptop the section starts below
          // the fold, and a composer at the end of a long transcript is the
          // difference between "usable" and "scroll hunting".
          position: "sticky",
          bottom: 0,
          zIndex: 2,
          display: "flex",
          gap: 8,
          alignItems: "flex-end",
          background: "#fff",
          paddingTop: 8,
          paddingBottom: 8,
          borderTop: "1px solid rgba(0,0,0,0.06)"
        }}
      >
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
            <Button icon={<PaperClipOutlined />} disabled={!configured || busy} />
          </Tooltip>
        </Upload>
        <Input.TextArea
          style={{ flex: 1 }}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={configured ? "输入问题，Enter 发送，Shift+Enter 换行" : "请先在「AI智能评估 › LLM 接入配置」里配置模型"}
          autoSize={{ minRows: 1, maxRows: 6 }}
          disabled={!configured || busy}
          onPressEnter={(event) => {
            if (!event.shiftKey) {
              event.preventDefault();
              void send();
            }
          }}
        />
        <Button
          type="primary"
          icon={<SendOutlined />}
          loading={busy}
          disabled={!configured || !canSend(draft, attachments, busy)}
          onClick={() => void send()}
        >
          发送
        </Button>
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
