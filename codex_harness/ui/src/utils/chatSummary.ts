import type {
  CommandStep,
  DashboardSnapshot,
  SessionTurn,
  SubAgentStep,
} from '../types/harness.ts';

export interface UserDisplayMessage {
  text: string;
  isStructuredContract: boolean;
  contractTitle: string | null;
  rawPrompt: string;
}

export interface AggregatedFileChange {
  key: string;
  displayPath: string;
  dirPrefix: string;
  fileName: string;
  absolutePath: string;
  changeType: string;
  additions: number;
  deletions: number;
  hasDiffStats: boolean;
  diffPreview: string;
  diffTruncated: boolean;
}

export interface TurnFileChangeSummary {
  files: AggregatedFileChange[];
  totalAdditions: number;
  totalDeletions: number;
  hasAnyDiff: boolean;
  hasAnyStats: boolean;
}

export interface TurnChatActivity {
  narrations: string[];
  commands: CommandStep[];
  failedCommandCount: number;
  reasoningItems: string[];
  subagents: SubAgentStep[];
  inlineErrors: string[];
  finalAnswer: string;
}

export interface WorkspaceChoice {
  workspace: string;
  label: string;
  projectName: string;
  worktreeName: string | null;
}

function normalizeSlashes(raw: string): string {
  return raw.trim().replace(/\\/g, '/');
}

/**
 * 将路径相对目标工作区归一化，避免绝对路径与相对路径在同一轮变更卡中重复出现。
 */
export function normalizeRelativePath(rawPath: string, workspace?: string | null): string {
  const cleaned = normalizeSlashes(rawPath);
  if (!cleaned) return '';
  if (workspace) {
    const wsNorm = normalizeSlashes(workspace).replace(/\/+$/, '');
    if (wsNorm) {
      const prefix = `${wsNorm}/`;
      if (cleaned.toLowerCase().startsWith(prefix.toLowerCase())) {
        return cleaned.slice(prefix.length);
      }
    }
  }
  return cleaned;
}

/**
 * 解析可供 Antigravity 侧边栏打开的绝对文件路径。
 */
export function resolveAbsoluteFilePath(rawPath: string, workspace?: string | null): string {
  const cleaned = rawPath.trim();
  if (!cleaned) return '';
  if (/^[A-Za-z]:[\\/]/.test(cleaned) || cleaned.startsWith('/')) {
    return cleaned;
  }
  if (!workspace || workspace === '未知路径') {
    return cleaned;
  }
  const sep = workspace.includes('\\') ? '\\' : '/';
  const base = workspace.replace(/[\\/]+$/, '');
  const rel = cleaned.replace(/[\\/]+/g, sep).replace(/^[\\/]+/, '');
  return `${base}${sep}${rel}`;
}

function splitPathParts(displayPath: string): { dirPrefix: string; fileName: string } {
  const normalized = normalizeSlashes(displayPath);
  const idx = normalized.lastIndexOf('/');
  if (idx === -1) {
    return { dirPrefix: '', fileName: normalized };
  }
  return {
    dirPrefix: normalized.slice(0, idx + 1),
    fileName: normalized.slice(idx + 1),
  };
}

function countDiffLines(diffText: string): { additions: number; deletions: number } {
  if (!diffText) return { additions: 0, deletions: 0 };
  let additions = 0;
  let deletions = 0;
  for (const line of diffText.split(/\r?\n/)) {
    if (line.startsWith('+') && !line.startsWith('+++')) {
      additions += 1;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      deletions += 1;
    }
  }
  return { additions, deletions };
}

/**
 * 为对话视图提取可读的用户任务说明：对话模式直接展示原话，显式契约派单提取标题与核心目标并保留全文展开。
 */
export function extractUserDisplayMessage(turn: SessionTurn): UserDisplayMessage {
  const explicitUserMsg = turn.user_message?.trim();
  if (explicitUserMsg) {
    return {
      text: explicitUserMsg,
      isStructuredContract: false,
      contractTitle: null,
      rawPrompt: turn.prompt || explicitUserMsg,
    };
  }

  const rawPrompt = (turn.prompt || '').trim();
  if (!rawPrompt) {
    return {
      text: '',
      isStructuredContract: false,
      contractTitle: null,
      rawPrompt: '',
    };
  }

  // 检测显式 Harness 契约模板（包含 Workspace / Harness Role / ## Objective 段）
  const isHarnessTemplate =
    /^#\s+.+/m.test(rawPrompt) &&
    /^##\s+Objective\b/m.test(rawPrompt) &&
    /^Harness Role:/m.test(rawPrompt);

  if (!isHarnessTemplate) {
    // 若对话模式附加了 Execution Constraints 尾注，仅把用户原话作为主展示文本
    const constraintIdx = rawPrompt.indexOf('\n---\nExecution Constraints:');
    if (constraintIdx > 0) {
      return {
        text: rawPrompt.slice(0, constraintIdx).trim(),
        isStructuredContract: false,
        contractTitle: null,
        rawPrompt,
      };
    }
    return {
      text: rawPrompt,
      isStructuredContract: false,
      contractTitle: null,
      rawPrompt,
    };
  }

  const titleMatch = /^#\s+(.+)$/m.exec(rawPrompt);
  const contractTitle = titleMatch ? titleMatch[1].trim() : null;
  const objectiveMatch = /##\s+Objective\s*\r?\n([\s\S]*?)(?=\r?\n##\s+|$)/.exec(rawPrompt);
  const objectiveBody = objectiveMatch ? objectiveMatch[1].trim() : '';

  const text = objectiveBody || contractTitle || rawPrompt;
  return {
    text,
    isStructuredContract: true,
    contractTitle,
    rawPrompt,
  };
}

/**
 * 汇总单轮中所有已编辑文件：合并时间线 file_change 与 changed_files，去重并累加 +新增/-删除 行数。
 */
export function summarizeTurnFileChanges(
  turn: SessionTurn,
  workspace?: string | null,
): TurnFileChangeSummary {
  const byKey = new Map<string, AggregatedFileChange>();

  for (const item of turn.timeline) {
    if (item.kind !== 'file_change' || !item.file_change) continue;
    const fc = item.file_change;
    const displayPath = normalizeRelativePath(fc.path, workspace);
    if (!displayPath) continue;
    const key = displayPath.toLowerCase();

    const fallbackCounts =
      fc.additions === undefined && fc.deletions === undefined && fc.diff_preview
        ? countDiffLines(fc.diff_preview)
        : { additions: fc.additions ?? 0, deletions: fc.deletions ?? 0 };
    const hasStats =
      Boolean(fc.diff_preview) ||
      (fallbackCounts.additions > 0 || fallbackCounts.deletions > 0);

    const existing = byKey.get(key);
    if (existing) {
      existing.additions += fallbackCounts.additions;
      existing.deletions += fallbackCounts.deletions;
      existing.hasDiffStats = existing.hasDiffStats || hasStats;
      if (fc.diff_preview) {
        existing.diffPreview = existing.diffPreview
          ? `${existing.diffPreview}\n\n${fc.diff_preview}`
          : fc.diff_preview;
      }
      existing.diffTruncated = existing.diffTruncated || fc.diff_truncated;
      continue;
    }

    const { dirPrefix, fileName } = splitPathParts(displayPath);
    byKey.set(key, {
      key,
      displayPath,
      dirPrefix,
      fileName,
      absolutePath: resolveAbsoluteFilePath(fc.path, workspace),
      changeType: fc.change_type || 'update',
      additions: fallbackCounts.additions,
      deletions: fallbackCounts.deletions,
      hasDiffStats: hasStats,
      diffPreview: fc.diff_preview || '',
      diffTruncated: fc.diff_truncated,
    });
  }

  for (const rawFile of turn.changed_files) {
    const displayPath = normalizeRelativePath(rawFile, workspace);
    if (!displayPath) continue;
    const key = displayPath.toLowerCase();
    if (byKey.has(key)) continue;
    const { dirPrefix, fileName } = splitPathParts(displayPath);
    byKey.set(key, {
      key,
      displayPath,
      dirPrefix,
      fileName,
      absolutePath: resolveAbsoluteFilePath(rawFile, workspace),
      changeType: 'update',
      additions: 0,
      deletions: 0,
      hasDiffStats: false,
      diffPreview: '',
      diffTruncated: false,
    });
  }

  const files = Array.from(byKey.values());
  let totalAdditions = 0;
  let totalDeletions = 0;
  let hasAnyDiff = false;
  let hasAnyStats = false;

  for (const file of files) {
    totalAdditions += file.additions;
    totalDeletions += file.deletions;
    if (file.diffPreview) hasAnyDiff = true;
    if (file.hasDiffStats) hasAnyStats = true;
  }

  return {
    files,
    totalAdditions,
    totalDeletions,
    hasAnyDiff,
    hasAnyStats,
  };
}

/**
 * 提取单轮对话中面向用户的叙述文本、命令步骤、推理摘要、子代理事件与最终答复。
 */
export function extractTurnActivity(turn: SessionTurn): TurnChatActivity {
  const narrations: string[] = [];
  const commands: CommandStep[] = [];
  const reasoningItems: string[] = [];
  const subagents: SubAgentStep[] = [];
  const inlineErrors: string[] = [];

  for (const item of turn.timeline) {
    if (item.kind === 'narration' && item.text?.trim()) {
      narrations.push(item.text.trim());
    } else if (item.kind === 'command' && item.command) {
      commands.push(item.command);
    } else if (item.kind === 'reasoning' && item.text?.trim()) {
      reasoningItems.push(item.text.trim());
    } else if (item.kind === 'subagent' && item.subagent) {
      if (item.subagent.kind === 'interacted' && item.subagent.agent_path === '/root') {
        continue;
      }
      subagents.push(item.subagent);
    } else if (item.kind === 'error' && item.text?.trim()) {
      const trimmed = item.text.trim();
      if (!turn.error_message || trimmed !== turn.error_message.trim()) {
        inlineErrors.push(trimmed);
      }
    }
  }

  let finalAnswer = turn.final_answer?.trim() || '';
  // 若最终答复与最后一条叙述完全相同则去重，避免对话流中出现重复段落
  if (finalAnswer && narrations.length > 0 && narrations[narrations.length - 1] === finalAnswer) {
    narrations.pop();
  }
  // 非运行态若缺少显式 final_answer，将最后一条叙述提升为主要答复文本
  if (!finalAnswer && turn.status !== 'running' && narrations.length > 0) {
    finalAnswer = narrations.pop()!;
  }

  const failedCommandCount = commands.filter(
    (cmd) => typeof cmd.exit_code === 'number' && cmd.exit_code !== 0,
  ).length;

  return {
    narrations,
    commands,
    failedCommandCount,
    reasoningItems,
    subagents,
    inlineErrors,
    finalAnswer,
  };
}

/**
 * 从快照中提取可供新建对话选择的工作区与 worktree 清单（主仓库置顶并去重）。
 */
export function extractAvailableWorkspaces(snapshot: DashboardSnapshot | null): WorkspaceChoice[] {
  if (!snapshot) return [];
  const choices: WorkspaceChoice[] = [];
  const seen = new Set<string>();

  const pushChoice = (workspace: string, projectName: string, worktreeName: string | null) => {
    const trimmed = workspace.trim();
    if (!trimmed || trimmed === '未知路径') return;
    const key = normalizeSlashes(trimmed).replace(/\/+$/, '').toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    const label = worktreeName ? `${projectName} (${worktreeName})` : projectName;
    choices.push({ workspace: trimmed, label, projectName, worktreeName });
  };

  if (snapshot.workspace) {
    const parts = normalizeSlashes(snapshot.workspace).split('/').filter(Boolean);
    const defaultName = parts[parts.length - 1] || snapshot.workspace;
    pushChoice(snapshot.workspace, defaultName, null);
  }

  for (const group of snapshot.project_groups) {
    pushChoice(group.workspace, group.project_name, null);
    for (const session of group.sessions) {
      pushChoice(session.workspace, session.project_name, session.worktree_name ?? null);
      for (const child of session.child_sessions ?? []) {
        pushChoice(child.workspace, child.project_name, child.worktree_name ?? null);
      }
    }
  }

  return choices;
}
