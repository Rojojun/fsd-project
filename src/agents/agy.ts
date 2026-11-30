import { execProcess } from './exec.ts';
import type { Agent, AgentResult, AgentTask, Exec, ExecResult, Usage } from './types.ts';

const args = (task: AgentTask): string[] => [
  '-p', task.prompt,
  '--output-format', 'json',
  '--json-schema', JSON.stringify(task.schema),
  '--dangerously-skip-permissions',
  ...(task.access === 'read-only' ? ['--mode', 'plan'] : []),
  ...(task.model ? ['--model', task.model] : []),
];

type Output = {
  conversation_id?: string;
  status?: string;
  response?: string;
  duration_seconds?: number;
  num_turns?: number;
  structured_output?: unknown;
  error?: string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    thinking_tokens?: number;
    cache_read_tokens?: number;
    total_tokens?: number;
  };
};

const parseJson = (text: string): Output | null => {
  try {
    return JSON.parse(text) as Output;
  } catch {
    // stdout 앞줄에 warning: ... 같은 안내 문구가 붙을 수 있어 마지막 JSON 줄을 찾는다.
    const line = text.split('\n').map(l => l.trim()).findLast(l => l.startsWith('{'));
    if (!line) return null;
    try {
      return JSON.parse(line) as Output;
    } catch {
      return null;
    }
  }
};

const parse = (run: ExecResult, task: AgentTask, durationMs: number): AgentResult => {
  const data = parseJson(run.stdout);
  const u = data?.usage;
  // agy는 비용을 알려 주지 않는다. input_tokens에는 cache_read_tokens가 이미 합산되어 있다.
  const usage: Usage = {
    costUsd: null,
    inputTokens: u?.input_tokens ?? null,
    cachedInputTokens: u?.cache_read_tokens ?? null,
    outputTokens: u?.output_tokens ?? null,
    reasoningTokens: u?.thinking_tokens ?? null,
    turns: data?.num_turns ?? null,
    durationMs,
  };
  const base = { agent: 'agy', model: task.model ?? null, usage };
  const fail = (reason: 'timeout' | 'invalid-output' | 'failed', detail: string): AgentResult =>
    ({ ...base, ok: false, reason, detail });

  if (run.timedOut) return fail('timeout', `${task.timeoutMs}ms 안에 끝나지 않았습니다.`);
  if (!data) return fail('failed', (run.stderr || run.stdout).trim().slice(-2000) || `종료 코드 ${run.code}`);
  if (run.code !== 0 || (data.status && data.status !== 'SUCCESS')) {
    return fail('failed', data.error || data.response || data.status || `종료 코드 ${run.code}`);
  }
  if (data.structured_output === undefined || data.structured_output === null) {
    return fail('invalid-output', '구조화 출력이 없습니다.');
  }
  return { ...base, ok: true, output: data.structured_output };
};

export const agyAgent = (exec: Exec = execProcess): Agent => async task => {
  const started = Date.now();
  const run = await exec('agy', args(task), { cwd: task.cwd, timeoutMs: task.timeoutMs });
  return parse(run, task, Date.now() - started);
};
