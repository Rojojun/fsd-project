import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { agyAgent } from '../src/agents/agy.ts';
import { claudeAgent } from '../src/agents/claude.ts';
import { codexAgent } from '../src/agents/codex.ts';
import type { AgentTask, Exec, ExecResult } from '../src/agents/types.ts';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const task: AgentTask = {
  prompt: '스펙을 써라',
  schema: { type: 'object' },
  cwd: '/work',
  access: 'read-only',
  timeoutMs: 1000,
  maxTurns: 7,
};
const done = (stdout: string, extra: Partial<ExecResult> = {}): ExecResult => ({
  code: 0, stdout, stderr: '', timedOut: false, ...extra,
});
/** 실제 프로세스 대신 정해진 결과를 돌려주고 호출 내용을 기록한다 */
const fakeExec = (result: ExecResult) => {
  const calls: { command: string; args: readonly string[]; cwd: string; timeoutMs: number }[] = [];
  const exec: Exec = async (command, args, options) => {
    calls.push({ command, args, ...options });
    return result;
  };
  return { exec, calls };
};

test('claude: 구조화 출력을 결과로 돌려주고 비용·턴·모델을 정규화한다', async () => {
  const { exec } = fakeExec(done(fixture('claude-question.json')));
  const r = await claudeAgent(exec)(task);
  assert.ok(r.ok);
  assert.equal((r.output as { status: string }).status, 'question');
  assert.equal(r.agent, 'claude');
  assert.equal(r.model, 'claude-opus-5-5');
  assert.equal(r.usage.costUsd, 0.3410736);
  assert.equal(r.usage.cachedInputTokens, 40288);
  assert.equal(r.usage.turns, 3);
  assert.equal(r.usage.outputTokens, 450);
});

test('claude: 턴 한도 초과는 turn-limit 실패다', async () => {
  const { exec } = fakeExec(done(fixture('claude-max-turns.json'), { code: 1 }));
  const r = await claudeAgent(exec)(task);
  assert.ok(!r.ok);
  assert.equal(r.reason, 'turn-limit');
  assert.equal(r.usage.costUsd, 0.010578);
});

test('claude: 읽기 전용 과제는 읽기 도구만 허용하고 과제의 한도와 작업 폴더를 넘긴다', async () => {
  const { exec, calls } = fakeExec(done(fixture('claude-question.json')));
  await claudeAgent(exec)(task);
  const [{ command, args, cwd, timeoutMs }] = calls;
  const valueOf = (flag: string) => args[args.indexOf(flag) + 1];
  assert.equal(command, 'claude');
  assert.equal(cwd, '/work');
  assert.equal(timeoutMs, 1000);
  assert.equal(valueOf('-p'), '스펙을 써라');
  assert.equal(valueOf('--max-turns'), '7');
  assert.equal(valueOf('--json-schema'), '{"type":"object"}');
  assert.equal(valueOf('--allowedTools'), 'Read,Glob,Grep');
  assert.ok(args.includes('--no-session-persistence'));
});

test('claude: 쓰기 과제는 편집 도구를 허용하고 모델 지정을 넘긴다', async () => {
  const { exec, calls } = fakeExec(done(fixture('claude-question.json')));
  await claudeAgent(exec)({ ...task, access: 'workspace-write', model: 'claude-sonnet-5-5' });
  const { args } = calls[0];
  assert.match(args[args.indexOf('--allowedTools') + 1], /Edit/);
  assert.equal(args[args.indexOf('--model') + 1], 'claude-sonnet-5-5');
});

test('claude: 파일 쓰기 과제는 편집 도구만 허용하고 셸은 허용하지 않는다', async () => {
  const { exec, calls } = fakeExec(done(fixture('claude-question.json')));
  await claudeAgent(exec)({ ...task, access: 'write-files' });
  assert.equal(calls[0].args[calls[0].args.indexOf('--allowedTools') + 1], 'Read,Glob,Grep,Edit,Write');
});

test('claude: MCP 서버가 필요한 과제는 그 서버의 도구를 허용하고 개인 설정 격리를 푼다', async () => {
  const { exec, calls } = fakeExec(done(fixture('claude-question.json')));
  await claudeAgent(exec)({ ...task, mcp: ['penpot'] });
  const { args } = calls[0];
  assert.equal(args[args.indexOf('--allowedTools') + 1], 'Read,Glob,Grep,mcp__penpot');
  assert.ok(!args.includes('--strict-mcp-config'));
  assert.ok(!args.includes('--setting-sources'));
});

test('claude: MCP가 필요 없는 과제는 개인 설정과 MCP를 격리한다', async () => {
  const { exec, calls } = fakeExec(done(fixture('claude-question.json')));
  await claudeAgent(exec)(task);
  assert.ok(calls[0].args.includes('--strict-mcp-config'));
  assert.equal(calls[0].args[calls[0].args.indexOf('--setting-sources') + 1], 'project');
});

test('codex: 파일 쓰기 과제는 작업 폴더 쓰기 샌드박스로 건다', async () => {
  const { exec, calls } = fakeExec(done(fixture('codex-question.jsonl')));
  await codexAgent(exec)({ ...task, access: 'write-files' });
  assert.equal(calls[0].args[calls[0].args.indexOf('-s') + 1], 'workspace-write');
});

test('codex: 마지막 메시지를 결과로 돌려주고 토큰 사용량을 정규화한다', async () => {
  const { exec } = fakeExec(done(fixture('codex-question.jsonl')));
  const r = await codexAgent(exec)(task);
  assert.ok(r.ok);
  assert.equal((r.output as { status: string }).status, 'question');
  assert.equal(r.agent, 'codex');
  assert.equal(r.usage.costUsd, null);
  assert.equal(r.usage.inputTokens, 57840);
  assert.equal(r.usage.cachedInputTokens, 28672);
  assert.equal(r.usage.outputTokens, 96);
  assert.equal(r.usage.toolCalls, 1);
  assert.equal(r.usage.turns, 1);
});

test('codex: 스키마를 파일로 넘기고 세션을 남기지 않으며 접근 범위를 샌드박스로 건다', async () => {
  const { exec, calls } = fakeExec(done(fixture('codex-question.jsonl')));
  await codexAgent(exec)(task);
  const [{ command, args, cwd }] = calls;
  assert.equal(command, 'codex');
  assert.equal(cwd, '/work');
  assert.equal(args[0], 'exec');
  assert.equal(args[args.indexOf('-s') + 1], 'read-only');
  assert.ok(args.includes('--ephemeral'));
  assert.ok(args.includes('--json'));
  assert.match(args[args.indexOf('--output-schema') + 1], /\.json$/);
  assert.equal(args.at(-1), '스펙을 써라');
});

test('codex: 마지막 메시지가 JSON이 아니면 invalid-output', async () => {
  const lines = '{"type":"item.completed","item":{"type":"agent_message","text":"죄송합니다"}}\n{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":2}}';
  const r = await codexAgent(fakeExec(done(lines)).exec)(task);
  assert.ok(!r.ok);
  assert.equal(r.reason, 'invalid-output');
});

for (const [name, make] of [['claude', claudeAgent], ['codex', codexAgent], ['agy', agyAgent]] as const) {
  test(`${name}: 시간 한도를 넘기면 timeout 실패다`, async () => {
    const r = await make(fakeExec(done('', { code: null, timedOut: true })).exec)(task);
    assert.ok(!r.ok);
    assert.equal(r.reason, 'timeout');
  });

  test(`${name}: 알 수 없는 출력으로 끝나면 failed이고 오류 내용을 남긴다`, async () => {
    const r = await make(fakeExec(done('', { code: 2, stderr: 'not logged in' })).exec)(task);
    assert.ok(!r.ok);
    assert.equal(r.reason, 'failed');
    assert.match(r.detail, /not logged in/);
  });
}

const agyOk = JSON.stringify({
  conversation_id: 'c-1',
  status: 'SUCCESS',
  response: '{"status":"question"}',
  num_turns: 2,
  structured_output: { status: 'question', questions: ['무엇?'] },
  usage: { input_tokens: 14117, output_tokens: 377, cache_read_tokens: 15278, total_tokens: 14494 },
});

test('agy: 구조화 출력을 결과로 돌려주고 토큰·턴·모델을 정규화한다', async () => {
  const { exec } = fakeExec(done(agyOk));
  const r = await agyAgent(exec)({ ...task, model: 'gemini-4-neon-high' });
  assert.ok(r.ok);
  assert.equal((r.output as { status: string }).status, 'question');
  assert.equal(r.agent, 'agy');
  assert.equal(r.model, 'gemini-4-neon-high');
  assert.equal(r.usage.costUsd, null);
  assert.equal(r.usage.inputTokens, 14117);
  assert.equal(r.usage.cachedInputTokens, 15278);
  assert.equal(r.usage.outputTokens, 377);
  assert.equal(r.usage.turns, 2);
});

test('agy: 읽기 전용은 plan 모드를 켜고 쓰기 과제는 끄며 모델 지정을 넘긴다', async () => {
  const ro = fakeExec(done(agyOk));
  await agyAgent(ro.exec)(task);
  assert.equal(ro.calls[0].command, 'agy');
  assert.equal(ro.calls[0].cwd, '/work');
  assert.equal(ro.calls[0].timeoutMs, 1000);
  assert.ok(ro.calls[0].args.includes('--dangerously-skip-permissions'));
  assert.equal(ro.calls[0].args[ro.calls[0].args.indexOf('--mode') + 1], 'plan');
  assert.equal(ro.calls[0].args[ro.calls[0].args.indexOf('--json-schema') + 1], '{"type":"object"}');

  const rw = fakeExec(done(agyOk));
  await agyAgent(rw.exec)({ ...task, access: 'workspace-write', model: 'gemini-4-neon-high' });
  assert.ok(!rw.calls[0].args.includes('--mode'));
  assert.equal(rw.calls[0].args[rw.calls[0].args.indexOf('--model') + 1], 'gemini-4-neon-high');
});

test('agy: stdout 앞줄에 경고 문구가 섞여도 마지막 JSON 줄을 파싱한다', async () => {
  const { exec } = fakeExec(done(`warning: something\n${agyOk}`));
  const r = await agyAgent(exec)(task);
  assert.ok(r.ok);
  assert.equal((r.output as { status: string }).status, 'question');
});

test('agy: structured_output이 없으면 invalid-output 실패다', async () => {
  const noStruct = JSON.stringify({ status: 'SUCCESS', response: 'ok', num_turns: 1 });
  const r = await agyAgent(fakeExec(done(noStruct)).exec)(task);
  assert.ok(!r.ok);
  assert.equal(r.reason, 'invalid-output');
});
