import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tickSpec } from '../src/nodes/spec.ts';
import { readSpec, specHash, SPEC_OUTPUT_SCHEMA, writeSpec } from '../src/spec.ts';
import { apply, register } from '../src/transitions.ts';
import type { Agent, AgentResult, AgentTask } from '../src/agents/types.ts';
import type { RequirementDoc, RequirementState } from '../src/model.ts';

const at = '2026-11-17T00:00:00Z';
const usage = { costUsd: 0.1, inputTokens: 10, outputTokens: 5, turns: 2, durationMs: 100 };
const doc = (id: string, extra: Partial<RequirementDoc> = {}): RequirementDoc => ({
  id, title: `${id} 제목`, priority: 'P1', depends: [], policies: [], design: null, deprecated: false,
  body: `${id} 본문`, hash: 'req-h', ...extra,
});
const spec = (policies: { id: string; applied: string }[] = []) => ({
  summary: '요약', contract: '계약',
  acceptance: [{ id: 'AC-1', given: 'g', when: 'w', then: 't' }],
  policies,
  design: { needed: false, reason: '화면 없음' },
});
/** 정해진 출력을 돌려주고 받은 과제를 기록하는 에이전트 */
const fakeAgent = (result: { output: unknown } | { reason: 'timeout'; detail: string }) => {
  const tasks: AgentTask[] = [];
  const agent: Agent = async task => {
    tasks.push(task);
    const base = { agent: 'fake', model: 'm', usage };
    return ('output' in result ? { ...base, ok: true, ...result } : { ...base, ok: false, ...result }) as AgentResult;
  };
  return { agent, tasks };
};
const setup = (docs: RequirementDoc[], states: RequirementState[], policies: Record<string, string> = {}) => ({
  root: mkdtempSync(join(tmpdir(), 'fsd-node-')),
  docs, states, policies, at,
  skill: 'SKILL-RULES',
  designLanguageReady: true,
  config: { wip: { spec: 3, design: 3 } },
  settings: { timeoutMs: 5000, maxTurns: 9 },
});

test('후보가 없으면 에이전트를 부르지 않는다', async () => {
  const { agent, tasks } = fakeAgent({ output: {} });
  const r = await tickSpec({ ...setup([], []), agent });
  assert.equal(r.outcome, 'idle');
  assert.equal(tasks.length, 0);
});

test('에이전트가 질문하면 질문 대기를 붙이고 스펙 파일은 만들지 않는다', async () => {
  const { agent } = fakeAgent({ output: { status: 'question', questions: ['정렬 방향은?', '최대 개수는?'], spec: null } });
  const input = setup([doc('A')], [register('A', 'req-h', at)]);
  const r = await tickSpec({ ...input, agent });
  assert.equal(r.outcome, 'question');
  assert.equal(r.id, 'A');
  const [hold] = r.state!.holds;
  assert.equal(hold.kind, 'question');
  assert.equal(hold.raisedBy, 'spec');
  assert.match(hold.message, /정렬 방향은\?[\s\S]*최대 개수는\?/);
  assert.equal(readSpec(input.root, 'A'), null);
});

test('에이전트가 스펙을 내면 파일로 저장하고 그 해시에 묶인 승인 대기를 붙인다', async () => {
  const { agent } = fakeAgent({ output: { status: 'done', questions: [], spec: spec() } });
  const input = setup([doc('A')], [register('A', 'req-h', at)]);
  const r = await tickSpec({ ...input, agent });
  assert.equal(r.outcome, 'drafted');
  assert.equal(readSpec(input.root, 'A')?.summary, '요약');
  assert.equal(r.state!.status, 'cataloged');
  assert.equal(r.state!.holds[0].kind, 'approval');
  assert.equal(r.state!.holds[0].artifactHash, specHash(input.root, 'A'));
});

test('검사를 통과하지 못한 출력은 상태도 파일도 바꾸지 않는다', async () => {
  const { agent } = fakeAgent({ output: { status: 'done', questions: [], spec: spec() } });
  const input = setup([doc('A', { policies: ['newest-first'] })], [register('A', 'req-h', at)], { 'newest-first': '최신순' });
  const r = await tickSpec({ ...input, agent });
  assert.equal(r.outcome, 'invalid-output');
  assert.match(r.message, /newest-first/);
  assert.equal(r.state, undefined);
  assert.equal(readSpec(input.root, 'A'), null);
});

test('에이전트가 실패하면 상태를 바꾸지 않고 이유를 알린다', async () => {
  const { agent } = fakeAgent({ reason: 'timeout', detail: '5000ms 초과' });
  const r = await tickSpec({ ...setup([doc('A')], [register('A', 'req-h', at)]), agent });
  assert.equal(r.outcome, 'agent-failed');
  assert.match(r.message, /timeout/);
  assert.equal(r.state, undefined);
});

test('과제는 읽기 전용이고 스펙 형식과 설정의 한도를 담는다', async () => {
  const { agent, tasks } = fakeAgent({ output: { status: 'question', questions: ['Q'], spec: null } });
  const input = setup([doc('A')], [register('A', 'req-h', at)]);
  await tickSpec({ ...input, agent, settings: { timeoutMs: 5000, maxTurns: 9, model: 'some-model' } });
  const [task] = tasks;
  assert.equal(task.access, 'read-only');
  assert.equal(task.cwd, input.root);
  assert.equal(task.schema, SPEC_OUTPUT_SCHEMA);
  assert.deepEqual([task.timeoutMs, task.maxTurns, task.model], [5000, 9, 'some-model']);
});

test('프롬프트는 규칙, 요구사항, 정책 원문, 지난 결정과 반려 사유를 담는다', async () => {
  const { agent, tasks } = fakeAgent({ output: { status: 'question', questions: ['Q'], spec: null } });
  const asked = apply(register('A', 'req-h', at), 'ask', 'spec', { question: '정렬 방향은?' }, at);
  const answered = apply(asked, 'answer', 'human', { answer: '내림차순' }, at);
  const drafted = apply(answered, 'draftSpec', 'spec', { specHash: 'x' }, at);
  const rejected = apply(drafted, 'reject', 'human', { reason: '빈 목록 조건이 없음' }, at);
  const input = setup([doc('A', { policies: ['newest-first'] })], [rejected], { 'newest-first': '최신 항목이 먼저 나온다' });
  await tickSpec({ ...input, agent });
  const { prompt } = tasks[0];
  for (const piece of ['SKILL-RULES', 'A 제목', 'A 본문', '최신 항목이 먼저 나온다', '정렬 방향은?', '내림차순', '빈 목록 조건이 없음']) {
    assert.ok(prompt.includes(piece), `프롬프트에 "${piece}"이(가) 없습니다`);
  }
});

test('재확정(stale)이면 이전 스펙을, 선행 요구사항이 있으면 그 확정 스펙을 프롬프트에 담는다', async () => {
  const { agent, tasks } = fakeAgent({ output: { status: 'question', questions: ['Q'], spec: null } });
  const specified = (id: string) =>
    apply(apply(register(id, 'req-h', at), 'draftSpec', 'spec', { specHash: 's' }, at), 'approveSpec', 'human', { specHash: 's' }, at);
  const input = setup(
    [doc('A'), doc('B', { depends: ['A'] })],
    [specified('A'), apply(specified('B'), 'respec', 'human', { reason: '모순' }, at)],
  );
  writeSpec(input.root, doc('A'), { ...spec(), summary: 'A의 확정 스펙' });
  writeSpec(input.root, doc('B'), { ...spec(), summary: 'B의 이전 스펙' });
  await tickSpec({ ...input, agent });
  assert.ok(tasks[0].prompt.includes('A의 확정 스펙'));
  assert.ok(tasks[0].prompt.includes('B의 이전 스펙'));
});

test('에이전트가 질문에 직접 번호를 붙여도 번호가 두 번 붙지 않는다', async () => {
  const { agent } = fakeAgent({ output: { status: 'question', questions: ['1) 첫째?', '2. 둘째?', '(3) 셋째?'], spec: null } });
  const r = await tickSpec({ ...setup([doc('A')], [register('A', 'req-h', at)]), agent });
  assert.equal(r.state!.holds[0].message, '1) 첫째?\n2) 둘째?\n3) 셋째?');
});

test('디자인이 필요한데 디자인 언어가 정해져 있지 않으면 승인 대기는 붙이지 않고 묻되, 작성한 초안 파일은 보존해 다음 사이클에 넘긴다', async () => {
  const needsDesign = { ...spec(), summary: '작성해 둔 초안', design: { needed: true, reason: '화면이 생긴다' } };
  const first = fakeAgent({ output: { status: 'done', questions: [], spec: needsDesign } });
  const input = setup([doc('A')], [register('A', 'req-h', at)]);
  const r = await tickSpec({ ...input, agent: first.agent, designLanguageReady: false });
  assert.equal(r.outcome, 'question');
  assert.match(r.state!.holds[0].message, /design\/ui\.md.*design\/ux\.md/s);
  assert.equal(readSpec(input.root, 'A')?.summary, '작성해 둔 초안');

  const answered = apply(r.state!, 'answer', 'human', { answer: '작성했다' }, at);
  const second = fakeAgent({ output: { status: 'done', questions: [], spec: needsDesign } });
  const ready = await tickSpec({ ...input, states: [answered], agent: second.agent, designLanguageReady: true });
  assert.equal(ready.outcome, 'drafted');
  assert.match(second.tasks[0].prompt, /이전 초안[\s\S]*작성해 둔 초안/);
});

test('요구사항 머리말이 design: false면 디자인 언어가 없어도 초안을 낸다', async () => {
  const needsDesign = { ...spec(), design: { needed: true, reason: '화면이 생긴다' } };
  const { agent } = fakeAgent({ output: { status: 'done', questions: [], spec: needsDesign } });
  const r = await tickSpec({ ...setup([doc('A', { design: false })], [register('A', 'req-h', at)]), agent, designLanguageReady: false });
  assert.equal(r.outcome, 'drafted');
});

test('디자인에 대한 지적은 스펙 작성자에게 넘기지 않는다', async () => {
  const { agent, tasks } = fakeAgent({ output: { status: 'question', questions: ['Q'], spec: null } });
  const state = { ...register('A', 'req-h', at), feedback: [
    { message: '여백이 좁다', specHash: 'd', at, about: 'design' as const },
    { message: '빈 목록 조건이 없음', specHash: 's', at, about: 'spec' as const },
  ] };
  await tickSpec({ ...setup([doc('A')], [state]), agent });
  assert.ok(!tasks[0].prompt.includes('여백이 좁다'));
  assert.ok(tasks[0].prompt.includes('빈 목록 조건이 없음'));
});

test('근거 정책이 없으면 그렇다고 프롬프트에 밝혀, 본문에 나온 정책 번호를 policies에 넣지 않게 한다', async () => {
  const { agent, tasks } = fakeAgent({ output: { status: 'question', questions: ['Q'], spec: null } });
  await tickSpec({ ...setup([doc('A', { body: '고지(POL-014)를 붙인다' })], [register('A', 'req-h', at)]), agent });
  assert.match(tasks[0].prompt, /근거 정책[\s\S]*없다[\s\S]*policies[\s\S]*빈 배열/);
});

test('근거 정책이 있으면 그 ID 목록만 policies에 쓰라고 밝힌다', async () => {
  const { agent, tasks } = fakeAgent({ output: { status: 'question', questions: ['Q'], spec: null } });
  await tickSpec({ ...setup([doc('A', { policies: ['newest-first'] })], [register('A', 'req-h', at)], { 'newest-first': '최신순' }), agent });
  assert.match(tasks[0].prompt, /policies.*newest-first/);
});
