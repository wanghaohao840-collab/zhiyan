import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Cpu,
  FileDiff,
  Folder,
  GitBranch,
  MessageSquarePlus,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  Terminal,
} from 'lucide-react';
import type {
  ChatComposerOptions,
  ChatModelPreset,
  ChatSandboxOption,
  DashboardSnapshot,
  SessionDetail as SessionDetailType,
  SessionSummary,
  SessionTurn,
} from '../types/harness';
import type { BackgroundRunningInfo } from '../utils/sessionFollow';
import {
  extractAvailableWorkspaces,
  extractTurnActivity,
  extractUserDisplayMessage,
  summarizeTurnFileChanges,
  type AggregatedFileChange,
} from '../utils/chatSummary';
import {
  formatCommandSeconds,
  formatDurationZh,
  formatShortTimestamp,
} from '../utils/format';
import { SafeMarkdown } from './SafeMarkdown';

interface ChatWorkspaceViewProps {
  snapshot: DashboardSnapshot | null;
  detail: SessionDetailType | null;
  selectedSummary?: SessionSummary | null;
  isNewChat: boolean;
  backgroundRunning?: BackgroundRunningInfo | null;
  onReturnToRunning?: (sessionId: string) => void;
  loading: boolean;
  liveSync: boolean;
  onToggleLiveSync: () => void;
  autoFollow: boolean;
  onToggleAutoFollow: () => void;
  onManualRefresh: () => void;
  onOpenFile: (absPath: string) => void;
  onSelectSession: (sessionId: string) => void;
  onNewChat: () => void;
  onSwitchToDispatchForm: () => void;
  onSwitchToMonitor: () => void;
  onCancelRun: (runId: string) => void;
  cancelPhase?: 'sending' | 'pending';
  chatDraftText: string;
  onChangeChatDraft: (value: string) => void;
  chatOptions: ChatComposerOptions;
  onChangeChatOptions: (next: ChatComposerOptions) => void;
  submittingChat: boolean;
  pendingChatMessage: string | null;
  onSubmitChat: (overrideText?: string) => void;
  codexAvailable: boolean;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
}

const STARTER_PROMPTS: ReadonlyArray<{ label: string; prompt: string }> = [
  {
    label: '排查并修复当前测试失败',
    prompt: '请先运行当前分支的核心测试，定位失败原因并在最小改动范围内修复后重新验证。',
  },
  {
    label: '只读审查并发与一致性边界',
    prompt: '只读审查当前工作区改动涉及的事务、并发竞争与边界条件，按代码位置、触发顺序和验证方法汇报。',
  },
  {
    label: '核对未提交改动与验收建议',
    prompt: '检查当前工作区全部未提交改动，总结核心变更点、潜在风险与推荐执行的回归验收命令。',
  },
];

const SANDBOX_LABELS: Record<ChatSandboxOption, string> = {
  'workspace-write': '工作区写入',
  'read-only': '只读模式',
  'danger-full-access': '完全访问',
};

const MODEL_PRESET_LABELS: Record<ChatModelPreset, string> = {
  auto: 'AGENTS.md 自动路由',
  'sol-medium': 'Sol Medium',
  'sol-high': 'Sol High',
  'astra-high': 'Astra High (只读)',
};

function changeTypeLabel(changeType: string): string {
  const lower = changeType.toLowerCase();
  if (lower === 'add' || lower === 'create' || lower === 'created') return '新增';
  if (lower === 'delete' || lower === 'remove' || lower === 'deleted') return '删除';
  return '修改';
}

/**
 * 安全渲染 Unified Diff（纯 React 节点，禁止 dangerouslySetInnerHTML）
 */
function SafeDiffBlock({ diff }: { diff: string }) {
  const lines = diff.split(/\r?\n/);
  return (
    <pre className="ch-cmd-output ch-cchat-diff-pre">
      {lines.map((line, index) => {
        let cls = '';
        if (line.startsWith('+') && !line.startsWith('+++')) cls = 'ch-diff-line-add';
        else if (line.startsWith('-') && !line.startsWith('---')) cls = 'ch-diff-line-del';
        else if (line.startsWith('@@')) cls = 'ch-diff-line-hunk';
        return (
          <span key={index} className={cls}>
            {line}
            {'\n'}
          </span>
        );
      })}
    </pre>
  );
}

/**
 * 对话流内嵌的“已编辑 N 个文件”执行结果反馈卡片（匹配参考图二布局）
 */
function EditedFilesCard({
  files,
  totalAdditions,
  totalDeletions,
  hasAnyDiff,
  hasAnyStats,
  scopeStatus,
  onOpenFile,
}: {
  files: AggregatedFileChange[];
  totalAdditions: number;
  totalDeletions: number;
  hasAnyDiff: boolean;
  hasAnyStats: boolean;
  scopeStatus?: string | null;
  onOpenFile: (absPath: string) => void;
}) {
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const allDiffFiles = useMemo(() => files.filter((f) => Boolean(f.diffPreview)), [files]);
  const allExpanded =
    allDiffFiles.length > 0 && allDiffFiles.every((f) => Boolean(expandedKeys[f.key]));

  const toggleAllDiffs = () => {
    if (allExpanded) {
      setExpandedKeys({});
      return;
    }
    const next: Record<string, boolean> = {};
    for (const file of allDiffFiles) {
      next[file.key] = true;
    }
    setExpandedKeys(next);
  };

  const toggleFile = (key: string) => {
    setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <div className="ch-cchat-files-card">
      <div className="ch-cchat-files-head">
        <div className="ch-cchat-files-head-left">
          <span className="ch-cchat-files-icon" aria-hidden="true">
            <FileDiff size={14} />
          </span>
          <div className="ch-cchat-files-summary">
            <div className="ch-cchat-files-title">已编辑 {files.length} 个文件</div>
            {hasAnyStats && (
              <div className="ch-cchat-diff-stats">
                <span className="ch-diff-stat-add">+{totalAdditions}</span>
                <span className="ch-diff-stat-del">-{totalDeletions}</span>
              </div>
            )}
          </div>
        </div>

        <div className="ch-cchat-files-head-right">
          {scopeStatus && scopeStatus !== 'unchecked' && (
            <span
              className={`ch-pill ${
                scopeStatus === 'violation'
                  ? 'ch-pill-red'
                  : scopeStatus === 'warning'
                    ? 'ch-pill-amber'
                    : 'ch-pill-green'
              }`}
            >
              {scopeStatus === 'violation' ? <ShieldAlert size={11} /> : <ShieldCheck size={11} />}
              <span>
                {scopeStatus === 'violation'
                  ? '范围越界'
                  : scopeStatus === 'warning'
                    ? '未设白名单'
                    : '门禁通过'}
              </span>
            </span>
          )}
          {hasAnyDiff && (
            <button
              type="button"
              className="ch-btn ch-btn-xs ch-cchat-view-diff-btn"
              onClick={toggleAllDiffs}
            >
              {allExpanded ? '收起变更' : '查看变更'}
            </button>
          )}
        </div>
      </div>

      <div className="ch-cchat-files-list">
        {files.map((file) => {
          const isOpen = Boolean(expandedKeys[file.key]);
          const hasDiff = Boolean(file.diffPreview);
          return (
            <div key={file.key} className="ch-cchat-file-row-wrap">
              <div
                className={`ch-cchat-file-row ${hasDiff ? 'is-clickable' : ''}`}
                onClick={hasDiff ? () => toggleFile(file.key) : undefined}
                role={hasDiff ? 'button' : undefined}
                tabIndex={hasDiff ? 0 : undefined}
                onKeyDown={
                  hasDiff
                    ? (e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          toggleFile(file.key);
                        }
                      }
                    : undefined
                }
              >
                <span className="ch-cchat-file-path" title={file.displayPath}>
                  {hasDiff && (
                    <span className="ch-cchat-file-caret" aria-hidden="true">
                      {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    </span>
                  )}
                  {file.dirPrefix && (
                    <span className="ch-cchat-file-dir">{file.dirPrefix}</span>
                  )}
                  <strong className="ch-cchat-file-name">{file.fileName}</strong>
                </span>

                <span className="ch-cchat-file-right">
                  {file.hasDiffStats ? (
                    <span className="ch-cchat-diff-stats">
                      <span className="ch-diff-stat-add">+{file.additions}</span>
                      <span className="ch-diff-stat-del">-{file.deletions}</span>
                    </span>
                  ) : (
                    <span className="ch-cchat-change-tag">{changeTypeLabel(file.changeType)}</span>
                  )}
                  <button
                    type="button"
                    className="ch-cchat-open-link"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenFile(file.absolutePath);
                    }}
                    title={`在侧边栏打开 ${file.displayPath}`}
                  >
                    打开
                  </button>
                </span>
              </div>

              {isOpen && hasDiff && <SafeDiffBlock diff={file.diffPreview} />}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * 单轮对话与执行结果反馈渲染单元（包含历史用户指令、进展说明、命令轨迹、错误/额度提醒、文件变更卡与最终回复）
 */
function ChatTurnSection({
  turn,
  workspace,
  isLatestTurn,
  onOpenFile,
  onSelectSession,
}: {
  turn: SessionTurn;
  workspace?: string | null;
  isLatestTurn: boolean;
  onOpenFile: (absPath: string) => void;
  onSelectSession: (sessionId: string) => void;
}) {
  const isRunning = turn.status === 'running';
  const [showRawContract, setShowRawContract] = useState(false);
  const [commandsOpen, setCommandsOpen] = useState(false);
  const [expandedCmdIds, setExpandedCmdIds] = useState<Record<string, boolean>>({});
  const [reasoningOpen, setReasoningOpen] = useState(false);
  const [subagentsOpen, setSubagentsOpen] = useState(false);

  const userMsg = useMemo(() => extractUserDisplayMessage(turn), [turn]);
  const activity = useMemo(() => extractTurnActivity(turn), [turn]);
  const fileSummary = useMemo(
    () => summarizeTurnFileChanges(turn, workspace),
    [turn, workspace],
  );

  const durationText = formatDurationZh(turn.duration_ms);
  const effectiveCmdCount = Math.max(turn.command_count, activity.commands.length);
  const latestCommand = activity.commands[activity.commands.length - 1] ?? null;

  const toggleCommandOutput = (id: string) => {
    setExpandedCmdIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <article className="ch-cchat-turn" aria-label={`第 ${turn.turn_index} 轮对话`}>
      {/* 1. 用户发出的任务说明 */}
      {(userMsg.text || userMsg.rawPrompt) && (
        <div className="ch-cchat-user-row">
          <div className="ch-cchat-user-meta">
            <span className="ch-cchat-turn-badge">第 {turn.turn_index} 轮</span>
            {userMsg.isStructuredContract && (
              <span className="ch-tag-tiny ch-tag-harness">表单派单</span>
            )}
            {turn.packet_id && <span className="ch-pill ch-pill-amber">包 {turn.packet_id}</span>}
            {turn.sandbox && <span className="ch-cchat-meta-muted">{turn.sandbox}</span>}
            {turn.started_at && (
              <span className="ch-cchat-meta-muted">{formatShortTimestamp(turn.started_at)}</span>
            )}
          </div>

          <div className="ch-cchat-user-card">
            {userMsg.contractTitle && (
              <div className="ch-cchat-contract-title">{userMsg.contractTitle}</div>
            )}
            <SafeMarkdown
              text={showRawContract ? userMsg.rawPrompt : userMsg.text}
              className="ch-cchat-user-md"
            />
            {userMsg.isStructuredContract && (
              <button
                type="button"
                className="ch-expand-link"
                onClick={() => setShowRawContract((v) => !v)}
              >
                {showRawContract ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                <span>{showRawContract ? '收起完整派单契约' : '查看完整显式派单契约'}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* 2. Codex 执行反馈与对话答复（对齐参考图二视觉层次） */}
      <div className="ch-cchat-assistant-col">
        {/* 2a. 过程说明段落 */}
        {activity.narrations.map((text, idx) => (
          <div key={`narr-${idx}`} className="ch-cchat-prose">
            <SafeMarkdown text={text} />
          </div>
        ))}

        {/* 2b. 精简活动行：运行了命令 / 思考 / 子代理 */}
        {(effectiveCmdCount > 0 ||
          activity.reasoningItems.length > 0 ||
          activity.subagents.length > 0 ||
          isRunning) && (
          <div className="ch-cchat-activity-bar">
            {(effectiveCmdCount > 0 || isRunning) && (
              <button
                type="button"
                className={`ch-cchat-activity-trigger ${commandsOpen ? 'is-open' : ''}`}
                onClick={() => setCommandsOpen((v) => !v)}
              >
                {isRunning ? (
                  <span className="ch-dot ch-dot-blue" />
                ) : (
                  <Terminal size={13} className="ch-cchat-activity-icon" />
                )}
                <span>
                  {isRunning
                    ? effectiveCmdCount > 0
                      ? `已运行 ${effectiveCmdCount} 条命令，继续执行中...`
                      : '正在分析并执行任务...'
                    : `运行了 ${effectiveCmdCount} 条命令`}
                </span>
                {activity.failedCommandCount > 0 && (
                  <span className="ch-cchat-cmd-err-count">
                    {activity.failedCommandCount} 条非零退出
                  </span>
                )}
                {durationText && !isRunning && (
                  <span className="ch-cchat-activity-dur">· {durationText}</span>
                )}
                {activity.commands.length > 0 &&
                  (commandsOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />)}
              </button>
            )}

            {activity.reasoningItems.length > 0 && (
              <button
                type="button"
                className={`ch-cchat-subtrigger ${reasoningOpen ? 'is-open' : ''}`}
                onClick={() => setReasoningOpen((v) => !v)}
              >
                <Sparkles size={11} />
                <span>思考 ({activity.reasoningItems.length})</span>
              </button>
            )}

            {activity.subagents.length > 0 && (
              <button
                type="button"
                className={`ch-cchat-subtrigger ${subagentsOpen ? 'is-open' : ''}`}
                onClick={() => setSubagentsOpen((v) => !v)}
              >
                <GitBranch size={11} />
                <span>子代理 ({activity.subagents.length})</span>
              </button>
            )}
          </div>
        )}

        {/* 运行中展示最近一条命令预览，实时可见进展 */}
        {isRunning && isLatestTurn && latestCommand && !commandsOpen && (
          <div className="ch-cchat-live-cmd" title={latestCommand.command}>
            <span className="ch-cmd-dollar">$</span> {latestCommand.command}
          </div>
        )}

        {/* 展开后的命令列表抽屉 */}
        {commandsOpen && activity.commands.length > 0 && (
          <div className="ch-cchat-cmd-drawer">
            {activity.commands.map((cmd, idx) => {
              const key = cmd.id || `cmd-${idx}`;
              const isOpen = Boolean(expandedCmdIds[key]);
              const isErr = typeof cmd.exit_code === 'number' && cmd.exit_code !== 0;
              const durLabel = formatCommandSeconds(cmd.duration_ms);
              return (
                <div key={key} className="ch-cmd-card">
                  <button
                    type="button"
                    className="ch-cmd-row"
                    onClick={() => toggleCommandOutput(key)}
                  >
                    <span className="ch-cmd-text" title={cmd.command}>
                      <span className="ch-cmd-dollar">$</span> {cmd.command || '(command)'}
                    </span>
                    <span className={`ch-exit-pill ${isErr ? 'is-err' : 'is-ok'}`}>
                      {typeof cmd.exit_code === 'number' ? `退出 ${cmd.exit_code}` : cmd.status}
                      {durLabel ? ` · ${durLabel}` : ''}
                    </span>
                  </button>
                  {isOpen && (
                    <pre className="ch-cmd-output">{cmd.output_preview || '(无标准输出)'}</pre>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* 展开后的推理摘要 */}
        {reasoningOpen && activity.reasoningItems.length > 0 && (
          <div className="ch-cchat-reasoning-box">
            {activity.reasoningItems.map((note, idx) => (
              <div key={`rs-${idx}`} className="ch-reasoning-row">
                <Sparkles size={11} />
                <span>{note}</span>
              </div>
            ))}
          </div>
        )}

        {/* 展开后的子代理活动 */}
        {subagentsOpen && activity.subagents.length > 0 && (
          <div className="ch-cchat-cmd-drawer">
            {activity.subagents.map((sub, idx) => (
              <div key={sub.id || `sub-${idx}`} className="ch-cmd-card">
                <div className="ch-cmd-row" style={{ cursor: 'default' }}>
                  <span className="ch-cmd-text">
                    <GitBranch size={12} style={{ verticalAlign: '-2px', marginRight: 5 }} />
                    子代理 ({sub.kind}): {sub.agent_path || sub.agent_thread_id || 'subagent'}
                    {sub.model ? ` · ${sub.model}` : ''}
                  </span>
                  {sub.agent_thread_id && (
                    <button
                      type="button"
                      className="ch-btn ch-btn-xs"
                      onClick={() => onSelectSession(sub.agent_thread_id!)}
                    >
                      查看对话
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* 2c. 居中状态/错误/额度分隔提醒（对齐参考图二中间提示条） */}
        {turn.error_message && (
          <div className="ch-cchat-notice-divider" role="status">
            <span className="ch-cchat-notice-line" aria-hidden="true" />
            <span className="ch-cchat-notice-text">
              <AlertCircle size={13} style={{ flexShrink: 0 }} />
              <span>{turn.error_message}</span>
            </span>
            <span className="ch-cchat-notice-line" aria-hidden="true" />
          </div>
        )}

        {activity.inlineErrors.map((errText, idx) => (
          <div key={`ierr-${idx}`} className="ch-cchat-notice-divider" role="status">
            <span className="ch-cchat-notice-line" aria-hidden="true" />
            <span className="ch-cchat-notice-text">
              <AlertCircle size={13} style={{ flexShrink: 0 }} />
              <span>{errText}</span>
            </span>
            <span className="ch-cchat-notice-line" aria-hidden="true" />
          </div>
        ))}

        {/* 2d. 已编辑文件执行结果反馈卡（对齐参考图二主体卡片） */}
        {fileSummary.files.length > 0 && (
          <EditedFilesCard
            files={fileSummary.files}
            totalAdditions={fileSummary.totalAdditions}
            totalDeletions={fileSummary.totalDeletions}
            hasAnyDiff={fileSummary.hasAnyDiff}
            hasAnyStats={fileSummary.hasAnyStats}
            scopeStatus={turn.scope_audit?.status}
            onOpenFile={onOpenFile}
          />
        )}

        {/* 2e. 范围门禁越界警示 */}
        {turn.scope_audit && turn.scope_audit.status === 'violation' && (
          <div className="ch-bubble-alert" style={{ width: '100%' }}>
            <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <strong>{turn.scope_audit.summary}</strong>
              {turn.scope_audit.out_of_scope_files.length > 0 && (
                <div style={{ marginTop: 3 }}>
                  白名单外文件：{turn.scope_audit.out_of_scope_files.join(', ')}
                </div>
              )}
              {turn.scope_audit.forbidden_hits.length > 0 && (
                <div style={{ marginTop: 3 }}>
                  命中禁止/敏感路径：{turn.scope_audit.forbidden_hits.join(', ')}
                </div>
              )}
            </div>
          </div>
        )}

        {/* 2f. 最终执行结论 / 回答 */}
        {activity.finalAnswer && (
          <div className="ch-cchat-prose ch-cchat-final-reply">
            <SafeMarkdown text={activity.finalAnswer} />
          </div>
        )}

        {/* 若本轮已完成且无文字答复也无文件改动，给出清晰完成回执 */}
        {!isRunning &&
          !activity.finalAnswer &&
          activity.narrations.length === 0 &&
          fileSummary.files.length === 0 &&
          !turn.error_message && (
            <div className="ch-muted-note">
              本轮执行已结束（状态：{turn.status}，运行 {effectiveCmdCount} 条命令）。
            </div>
          )}
      </div>
    </article>
  );
}

/**
 * 图二风格：通过自然语言对话说明并执行 Codex 任务的主工作台（内嵌完整历史对话、实时执行结果反馈与底部对话输入框）
 */
export function ChatWorkspaceView({
  snapshot,
  detail,
  selectedSummary = null,
  isNewChat,
  backgroundRunning = null,
  onReturnToRunning,
  loading,
  liveSync,
  onToggleLiveSync,
  autoFollow,
  onToggleAutoFollow,
  onManualRefresh,
  onOpenFile,
  onSelectSession,
  onNewChat,
  onSwitchToDispatchForm,
  onSwitchToMonitor,
  onCancelRun,
  cancelPhase,
  chatDraftText,
  onChangeChatDraft,
  chatOptions,
  onChangeChatOptions,
  submittingChat,
  pendingChatMessage,
  onSubmitChat,
  codexAvailable,
  sidebarCollapsed,
  onToggleSidebar,
}: ChatWorkspaceViewProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const prevSessionKeyRef = useRef<string | null>(null);

  const activeDetail = isNewChat ? null : detail;
  const activeSummary = isNewChat ? null : (detail?.summary ?? selectedSummary);
  const turns = activeDetail?.turns ?? [];
  const lastTurn = turns.length > 0 ? turns[turns.length - 1] : null;
  const isRunning = activeSummary?.status === 'running' || lastTurn?.status === 'running';
  const runId = activeDetail?.summary.run_id ?? activeSummary?.run_id ?? null;
  const canCancel =
    activeSummary?.source_kind === 'harness' &&
    Boolean(runId) &&
    ['queued', 'running'].includes(activeSummary.status);
  const cancelPending = activeSummary?.cancel_requested || cancelPhase === 'pending';

  const workspaces = useMemo(() => extractAvailableWorkspaces(snapshot), [snapshot]);
  const recentSessions = useMemo(() => {
    const all = (snapshot?.project_groups ?? []).flatMap((g) => g.sessions);
    all.sort((a, b) => (b.latest_activity_ts || b.updated_ts) - (a.latest_activity_ts || a.updated_ts));
    return all.slice(0, 4);
  }, [snapshot]);

  const sessionKey = isNewChat ? '__new__' : activeDetail?.summary.session_id ?? null;
  const liveEventKey = `${sessionKey}-${turns.length}-${lastTurn?.timeline.length ?? 0}-${lastTurn?.status ?? ''}-${pendingChatMessage ? '1' : '0'}`;

  // 切换对话或收到实时执行反馈时平滑滚动到底部最新对话
  useEffect(() => {
    if (!scrollRef.current || !sessionKey) return;
    const switched = prevSessionKeyRef.current !== sessionKey;
    prevSessionKeyRef.current = sessionKey;
    if (switched || (autoFollow && isRunning) || pendingChatMessage) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [sessionKey, autoFollow, isRunning, pendingChatMessage, liveEventKey]);

  // 自动调整底部输入框高度（平滑增高，上限 160px）
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [chatDraftText]);

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // 严格保护中文输入法选词回车不误触发发送
    if (e.nativeEvent.isComposing || e.keyCode === 229) {
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (chatDraftText.trim() && codexAvailable && !submittingChat) {
        onSubmitChat();
      }
    }
  };

  const handleModelPresetChange = (preset: ChatModelPreset) => {
    onChangeChatOptions({
      ...chatOptions,
      modelPreset: preset,
      sandbox: preset === 'astra-high' ? 'read-only' : chatOptions.sandbox,
    });
  };

  const handleSandboxChange = (sandbox: ChatSandboxOption) => {
    onChangeChatOptions({
      ...chatOptions,
      sandbox,
      modelPreset:
        sandbox !== 'read-only' && chatOptions.modelPreset === 'astra-high'
          ? 'auto'
          : chatOptions.modelPreset,
    });
  };

  const effectiveWorkspaceLabel = useMemo(() => {
    if (activeSummary?.workspace && activeSummary.workspace !== '未知路径') {
      return activeSummary.worktree_name
        ? `${activeSummary.project_name} (${activeSummary.worktree_name})`
        : activeSummary.project_name;
    }
    const chosen = workspaces.find((w) => w.workspace === chatOptions.workspace) ?? workspaces[0];
    return chosen?.label ?? '默认工作区';
  }, [activeSummary, workspaces, chatOptions.workspace]);

  const canSend = Boolean(chatDraftText.trim()) && codexAvailable && !submittingChat;

  return (
    <div className="ch-main ch-cchat-root">
      {/* 顶部简洁标题与视图切换栏 */}
      <header className="ch-topbar ch-cchat-topbar">
        <div className="ch-cchat-topbar-left">
          <button
            type="button"
            className="ch-btn ch-btn-xs ch-cchat-icon-btn"
            onClick={onToggleSidebar}
            title={sidebarCollapsed ? '展开历史对话侧边栏' : '收起历史对话侧边栏'}
            aria-label={sidebarCollapsed ? '展开历史对话侧边栏' : '收起历史对话侧边栏'}
          >
            {sidebarCollapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
          </button>

          <span className="ch-cchat-header-folder" aria-hidden="true">
            <Folder size={14} />
          </span>

          <div className="ch-topbar-left">
            <div className="ch-topbar-title" title={activeSummary?.title || '新任务对话'}>
              {activeSummary ? activeSummary.title : '新任务对话'}
            </div>
            <div className="ch-topbar-sub">
              {activeSummary
                ? `${effectiveWorkspaceLabel} · ${activeSummary.model || 'codex'}${
                    activeSummary.effort ? ` (${activeSummary.effort})` : ''
                  } · ${turns.length || activeSummary.turn_count || 1} 轮对话`
                : `${effectiveWorkspaceLabel} · 自然语言对话下达任务并实时接收执行反馈`}
            </div>
          </div>
        </div>

        <div className="ch-topbar-controls">
          <button
            type="button"
            className="ch-sync-pill"
            onClick={onToggleLiveSync}
            title="点击切换实时轮询"
          >
            <span className={`ch-dot ${liveSync ? 'ch-dot-green' : 'ch-dot-muted'}`} />
            <span>{liveSync ? '实时同步' : '已暂停'}</span>
          </button>

          <label
            className="ch-toggle-label"
            title="开启时自动跟随当前运行任务的最新输出"
          >
            <button
              type="button"
              role="switch"
              aria-checked={autoFollow}
              className={`ch-switch ${autoFollow ? 'is-on' : ''}`}
              onClick={onToggleAutoFollow}
            >
              <span className="ch-switch-thumb" />
            </button>
            <span>跟随</span>
          </label>

          <button
            type="button"
            className="ch-btn ch-btn-xs"
            onClick={onManualRefresh}
            title="立即刷新对话与执行反馈"
          >
            <RefreshCw size={12} />
          </button>

          {!isNewChat && activeSummary && (
            <button
              type="button"
              className="ch-btn ch-btn-xs"
              onClick={onSwitchToMonitor}
              title="在双边监控视角查看本会话原始轨迹"
            >
              <Activity size={11} />
              <span>监控</span>
            </button>
          )}

          <button
            type="button"
            className="ch-btn ch-btn-xs"
            onClick={onSwitchToDispatchForm}
            title="切换到显式派单表单（保留当前上下文与输入草稿）"
          >
            <SlidersHorizontal size={11} />
            <span>表单派单</span>
          </button>

          {canCancel && runId && (
            <button
              type="button"
              className="ch-btn ch-btn-xs ch-btn-danger"
              disabled={cancelPending || cancelPhase === 'sending'}
              onClick={() => onCancelRun(runId)}
            >
              <Square size={10} />
              <span>{cancelPending ? '等待退出' : '中止'}</span>
            </button>
          )}

          <button
            type="button"
            className="ch-btn ch-btn-xs ch-btn-primary"
            onClick={onNewChat}
            title="新建独立对话窗口"
          >
            <MessageSquarePlus size={12} />
            <span>新对话</span>
          </button>
        </div>
      </header>

      {backgroundRunning && onReturnToRunning && (
        <div className="ch-running-bar" role="status" aria-live="polite">
          <span className="ch-running-bar-info">
            <span className="ch-dot ch-dot-blue" />
            <span className="ch-running-bar-label">
              后台执行中：
              <strong title={backgroundRunning.primarySession.title}>
                {backgroundRunning.primarySession.title}
              </strong>
              {backgroundRunning.runningCount > 1
                ? ` 等 ${backgroundRunning.runningCount} 个任务`
                : ''}
            </span>
          </span>
          <button
            type="button"
            className="ch-btn ch-btn-xs"
            onClick={() => onReturnToRunning(backgroundRunning.primarySession.session_id)}
          >
            回到运行中
          </button>
        </div>
      )}

      {/* 主对话历史与执行反馈滚动区 */}
      <div ref={scrollRef} className="ch-cchat-scroll">
        {isNewChat || (!activeDetail && !activeSummary && !loading) ? (
          <div className="ch-cchat-welcome">
            <div className="ch-cchat-welcome-badge" aria-hidden="true">
              <Sparkles size={18} />
            </div>
            <h2 className="ch-cchat-welcome-title">和 Codex 通过对话一起工作</h2>
            <p className="ch-cchat-welcome-desc">
              直接用自然语言描述目标、排障线索或审查需求；系统自动结合 AGENTS.md 路由模型并在本对话中实时呈现命令、改动文件与执行结果。也可随时切至「表单派单」使用显式契约白名单。
            </p>

            <div className="ch-cchat-starters">
              {STARTER_PROMPTS.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  className="ch-cchat-starter-chip"
                  onClick={() => {
                    onChangeChatDraft(item.prompt);
                    textareaRef.current?.focus();
                  }}
                >
                  <span className="ch-cchat-starter-title">{item.label}</span>
                  <span className="ch-cchat-starter-sub">{item.prompt}</span>
                </button>
              ))}
            </div>

            {recentSessions.length > 0 && (
              <div className="ch-cchat-recent-box">
                <div className="ch-cchat-recent-label">或继续历史对话</div>
                <div className="ch-cchat-recent-list">
                  {recentSessions.map((sess) => (
                    <button
                      key={sess.session_id}
                      type="button"
                      className="ch-cchat-recent-item"
                      onClick={() => onSelectSession(sess.session_id)}
                    >
                      <span
                        className={`ch-dot ${
                          sess.status === 'running'
                            ? 'ch-dot-blue'
                            : sess.status === 'failed'
                              ? 'ch-dot-red'
                              : 'ch-dot-green'
                        }`}
                      />
                      <span className="ch-cchat-recent-title">{sess.title}</span>
                      <span className="ch-cchat-recent-meta">
                        {sess.turn_count || 1}轮 · {formatShortTimestamp(sess.updated_at)}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : loading && !activeDetail ? (
          <div className="ch-empty">
            {activeSummary
              ? `正在加载历史对话「${activeSummary.title}」与执行反馈...`
              : '正在同步 Codex 历史对话...'}
          </div>
        ) : (
          <div className="ch-cchat-thread">
            {turns.map((turn, idx) => (
              <ChatTurnSection
                key={`${activeDetail?.summary.session_id ?? 'chat'}-turn-${turn.turn_index}`}
                turn={turn}
                workspace={activeDetail?.summary.workspace ?? activeSummary?.workspace}
                isLatestTurn={idx === turns.length - 1}
                onOpenFile={onOpenFile}
                onSelectSession={onSelectSession}
              />
            ))}

            {pendingChatMessage && (
              <article className="ch-cchat-turn ch-cchat-turn-pending">
                <div className="ch-cchat-user-row">
                  <div className="ch-cchat-user-meta">
                    <span className="ch-cchat-turn-badge">第 {turns.length + 1} 轮</span>
                    <span className="ch-cchat-meta-muted">正在发送...</span>
                  </div>
                  <div className="ch-cchat-user-card">
                    <SafeMarkdown text={pendingChatMessage} className="ch-cchat-user-md" />
                  </div>
                </div>
                <div className="ch-cchat-assistant-col">
                  <div className="ch-cchat-activity-trigger">
                    <span className="ch-dot ch-dot-blue" />
                    <span>正在启动 Codex 执行本轮任务...</span>
                  </div>
                </div>
              </article>
            )}
          </div>
        )}
      </div>

      {/* 底部对话式任务输入框（对齐参考图二“和 Codex 一起工作”底部输入区） */}
      <div className="ch-cchat-composer-dock">
        <div className="ch-cchat-composer">
          {/* 上下文与工作区提示条 */}
          <div className="ch-cchat-composer-context">
            {!isNewChat && activeSummary ? (
              <>
                <span className="ch-cchat-ctx-pill">
                  <span className={`ch-dot ${isRunning ? 'ch-dot-blue' : 'ch-dot-green'}`} />
                  <span>
                    继续当前对话（已有 {turns.length || activeSummary.turn_count || 1} 轮 · 自动继承上下文）
                  </span>
                </span>
                {activeSummary.packet_id && (
                  <span className="ch-pill ch-pill-amber">任务包 {activeSummary.packet_id}</span>
                )}
              </>
            ) : (
              <label className="ch-cchat-ws-picker">
                <Folder size={12} />
                <span>目标工作区：</span>
                <select
                  className="ch-cchat-inline-select"
                  value={chatOptions.workspace || workspaces[0]?.workspace || ''}
                  onChange={(e) =>
                    onChangeChatOptions({ ...chatOptions, workspace: e.target.value })
                  }
                >
                  {workspaces.length === 0 ? (
                    <option value="">默认工作区</option>
                  ) : (
                    workspaces.map((ws) => (
                      <option key={ws.workspace} value={ws.workspace}>
                        {ws.label}
                      </option>
                    ))
                  )}
                </select>
              </label>
            )}

            {!codexAvailable && (
              <span className="ch-cchat-cli-warn">未检测到本机 Codex CLI</span>
            )}
          </div>

          <textarea
            ref={textareaRef}
            rows={2}
            className="ch-cchat-textarea"
            placeholder={
              !isNewChat && activeSummary
                ? '和 Codex 一起工作 — 继续输入下一步任务、补充说明或验收要求...'
                : '和 Codex 一起工作 — 直接用自然语言说明要执行的任务...'
            }
            value={chatDraftText}
            onChange={(e) => onChangeChatDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={submittingChat}
          />

          <div className="ch-cchat-composer-bar">
            <div className="ch-cchat-composer-tools">
              {/* 权限 / 沙箱切换（对应参考图二左下角 + 完全访问） */}
              <label
                className={`ch-cchat-pill-select ${
                  chatOptions.sandbox === 'danger-full-access' ? 'is-caution' : ''
                }`}
                title="选择本轮 Codex 执行权限边界"
              >
                <Plus size={13} />
                <select
                  aria-label="执行权限模式"
                  value={chatOptions.sandbox}
                  onChange={(e) => handleSandboxChange(e.target.value as ChatSandboxOption)}
                >
                  {(Object.keys(SANDBOX_LABELS) as ChatSandboxOption[]).map((key) => (
                    <option key={key} value={key}>
                      {SANDBOX_LABELS[key]}
                    </option>
                  ))}
                </select>
              </label>

              {/* 模型 / 路由策略切换 */}
              <label className="ch-cchat-pill-select" title="选择模型或按 AGENTS.md 自动路由">
                <Cpu size={12} />
                <select
                  aria-label="模型路由策略"
                  value={chatOptions.modelPreset}
                  onChange={(e) => handleModelPresetChange(e.target.value as ChatModelPreset)}
                >
                  {(Object.keys(MODEL_PRESET_LABELS) as ChatModelPreset[]).map((key) => (
                    <option key={key} value={key}>
                      {MODEL_PRESET_LABELS[key]}
                    </option>
                  ))}
                </select>
              </label>

              <button
                type="button"
                className="ch-cchat-ghost-btn"
                onClick={onSwitchToDispatchForm}
                title="携带当前对话内容切换到图一显式派单表单"
              >
                <Send size={11} />
                <span>转为表单派单</span>
              </button>
            </div>

            <div className="ch-cchat-composer-actions">
              <span className="ch-cchat-kbd-hint">Enter 发送 · Shift+Enter 换行</span>

              {canCancel && runId && !chatDraftText.trim() ? (
                <button
                  type="button"
                  className="ch-cchat-send-btn is-stop"
                  disabled={cancelPending || cancelPhase === 'sending'}
                  onClick={() => onCancelRun(runId)}
                  title="中止当前运行中的 Codex 任务"
                  aria-label="中止任务"
                >
                  <Square size={13} />
                </button>
              ) : (
                <button
                  type="button"
                  className="ch-cchat-send-btn"
                  disabled={!canSend}
                  onClick={() => onSubmitChat()}
                  title="发送任务给 Codex 执行"
                  aria-label="发送任务"
                >
                  <ArrowUp size={16} />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
