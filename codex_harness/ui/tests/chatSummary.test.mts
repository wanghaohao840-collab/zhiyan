import assert from 'node:assert/strict';
import test from 'node:test';
import type { DashboardSnapshot, SessionTurn } from '../src/types/harness.ts';
import {
  extractAvailableWorkspaces,
  extractTurnActivity,
  extractUserDisplayMessage,
  summarizeTurnFileChanges,
} from '../src/utils/chatSummary.ts';

function makeTurn(overrides: Partial<SessionTurn> = {}): SessionTurn {
  return {
    turn_index: 1,
    source_label: 'User',
    allowed_files: [],
    prompt: '默认任务说明',
    prompt_line_count: 1,
    status: 'completed',
    command_count: 0,
    file_count: 0,
    changed_files: [],
    timeline: [],
    ...overrides,
  };
}

test('extractUserDisplayMessage 区分对话原话与显式表单契约并剥离约束尾注', () => {
  const direct = extractUserDisplayMessage(
    makeTurn({
      user_message: '帮我验证 SQLite 写锁回退逻辑',
      prompt: '帮我验证 SQLite 写锁回退逻辑\n\n---\nExecution Constraints:\n- Read-only',
    }),
  );
  assert.equal(direct.text, '帮我验证 SQLite 写锁回退逻辑');
  assert.equal(direct.isStructuredContract, false);

  const contract = extractUserDisplayMessage(
    makeTurn({
      prompt: [
        '# 修复摘要重试边界',
        '',
        'Workspace: `D:\\python_self_agent`',
        'Harness Role: `sol` | Model: `gpt-6.2-sol` | Effort: `high` | Sandbox: `workspace-write`',
        '',
        '## Objective',
        '对齐前后端可重试错误码清单并拒绝复用请求编号。',
        '',
        '## Verification Commands',
        '- `pytest -q`',
      ].join('\n'),
    }),
  );
  assert.equal(contract.isStructuredContract, true);
  assert.equal(contract.contractTitle, '修复摘要重试边界');
  assert.equal(contract.text, '对齐前后端可重试错误码清单并拒绝复用请求编号。');
  assert.ok(contract.rawPrompt.includes('## Verification Commands'));
});

test('summarizeTurnFileChanges 合并绝对/相对路径、去重并汇总新增与删除行数', () => {
  const ws = 'C:\\Users\\demo\\.codex\\worktrees\\release13\\python_self_agent';
  const turn = makeTurn({
    changed_files: [
      `${ws}\\pilot\\celery_import\\scenarios.py`,
      'pilot/celery_import/scenarios.py',
      'pilot/celery_import/verify-recovery.ps1',
    ],
    timeline: [
      {
        id: 'fc-1',
        kind: 'file_change',
        file_change: {
          path: `${ws}\\pilot\\celery_import\\finalize_busy_probe.py`,
          change_type: 'add',
          diff_preview: '@@ -0,0 +1,2 @@\n+line1\n+line2\n',
          diff_truncated: false,
          additions: 64,
          deletions: 0,
        },
      },
      {
        id: 'fc-2',
        kind: 'file_change',
        file_change: {
          path: `${ws}\\pilot\\celery_import\\scenarios.py`,
          change_type: 'update',
          diff_preview: '@@ -1 +1 @@\n-a\n+b\n',
          diff_truncated: false,
          additions: 4,
          deletions: 1,
        },
      },
      {
        id: 'fc-3',
        kind: 'file_change',
        file_change: {
          path: 'pilot/celery_import/scenarios.py',
          change_type: 'update',
          diff_preview: '@@ -10 +10 @@\n-c\n+d\n',
          diff_truncated: false,
          additions: 3,
          deletions: 2,
        },
      },
    ],
  });

  const summary = summarizeTurnFileChanges(turn, ws);
  assert.equal(summary.files.length, 3);
  assert.equal(summary.totalAdditions, 71);
  assert.equal(summary.totalDeletions, 3);
  assert.equal(summary.hasAnyDiff, true);
  assert.equal(summary.hasAnyStats, true);

  const probe = summary.files.find((f) => f.fileName === 'finalize_busy_probe.py');
  assert.ok(probe);
  assert.equal(probe.dirPrefix, 'pilot/celery_import/');
  assert.equal(probe.additions, 64);
  assert.equal(probe.deletions, 0);

  const scenarios = summary.files.find((f) => f.fileName === 'scenarios.py');
  assert.ok(scenarios);
  assert.equal(scenarios.additions, 7);
  assert.equal(scenarios.deletions, 3);

  const ps1 = summary.files.find((f) => f.fileName === 'verify-recovery.ps1');
  assert.ok(ps1);
  assert.equal(ps1.hasDiffStats, false);
  assert.equal(ps1.absolutePath, `${ws}\\pilot\\celery_import\\verify-recovery.ps1`);
});

test('extractTurnActivity 去重重复最终答复并过滤根心跳子代理与重复报错', () => {
  const turn = makeTurn({
    error_message: '你已达到使用上限',
    final_answer: '最终验证结论',
    timeline: [
      { id: 'n1', kind: 'narration', text: '正在核对故障记录。' },
      { id: 'n2', kind: 'narration', text: '最终验证结论' },
      {
        id: 'c1',
        kind: 'command',
        command: {
          id: 'cmd-1',
          command: 'pytest -q',
          exit_code: 1,
          status: 'failed',
          output_preview: '1 failed',
          output_truncated: false,
        },
      },
      {
        id: 's1',
        kind: 'subagent',
        subagent: { id: 'sub-root', kind: 'interacted', agent_path: '/root' },
      },
      {
        id: 's2',
        kind: 'subagent',
        subagent: { id: 'sub-ops', kind: 'started', agent_path: '/root/ops', agent_thread_id: 't-sub' },
      },
      { id: 'e1', kind: 'error', text: '你已达到使用上限' },
      { id: 'e2', kind: 'error', text: '次要网络重试提醒' },
    ],
  });

  const act = extractTurnActivity(turn);
  assert.deepEqual(act.narrations, ['正在核对故障记录。']);
  assert.equal(act.finalAnswer, '最终验证结论');
  assert.equal(act.commands.length, 1);
  assert.equal(act.failedCommandCount, 1);
  assert.equal(act.subagents.length, 1);
  assert.equal(act.subagents[0].agent_thread_id, 't-sub');
  assert.deepEqual(act.inlineErrors, ['次要网络重试提醒']);
});

test('extractAvailableWorkspaces 去重并保留主仓库与 worktree 选项', () => {
  const snap: DashboardSnapshot = {
    workspace: 'D:\\python_self_agent',
    codex_cli_available: true,
    total_sessions: 2,
    running_dispatches: 0,
    harness_runs: 1,
    project_groups: [
      {
        project_name: 'python_self_agent',
        workspace: 'D:\\python_self_agent',
        session_count: 2,
        running_count: 0,
        latest_updated_ts: 1000,
        sessions: [
          {
            session_id: 's1',
            source_kind: 'harness',
            project_name: 'python_self_agent',
            workspace: 'C:\\Users\\demo\\.codex\\worktrees\\release13\\python_self_agent',
            worktree_name: 'release13',
            title: 'release13',
            turn_count: 1,
            status: 'completed',
            updated_ts: 1000,
            is_subagent: false,
            command_count: 0,
            file_count: 0,
            scope_status: 'clean',
          },
        ],
      },
    ],
    packet_plans_summary: [],
    server_time: '2026-11-30T07:00:00Z',
  };

  const choices = extractAvailableWorkspaces(snap);
  assert.equal(choices.length, 2);
  assert.equal(choices[0].label, 'python_self_agent');
  assert.equal(choices[1].label, 'python_self_agent (release13)');
});
