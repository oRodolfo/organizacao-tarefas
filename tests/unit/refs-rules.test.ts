import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBranchRef, parseTextRefs, refKey } from '../../src/shared/refs.ts';
import { decideIssueState, decidePullRequest, isStale } from '../../src/shared/rules.ts';

const ctx = { owner: 'acme', repo: 'api' };

test('#N é sempre do repositório do evento; dono/repo#N e URLs apontam para outro repositório', () => {
  const refs = parseTextRefs('Corrige #42, ver acme/web#7 e https://github.com/outro/lib/issues/9. GH-3', ctx);
  assert.deepEqual(refs.map(refKey).sort(), ['acme/api#3', 'acme/api#42', 'acme/web#7', 'outro/lib#9'].sort());
});

test('palavras de fechamento marcam closing, mas não há conclusão automática', () => {
  const refs = parseTextRefs('Fixes #1\nresolves: acme/web#2\nrelated #3', ctx);
  const byKey = Object.fromEntries(refs.map((r) => [refKey(r), r.closing]));
  assert.deepEqual(byKey, { 'acme/api#1': true, 'acme/web#2': true, 'acme/api#3': false });
});

test('não captura falsos positivos', () => {
  assert.deepEqual(parseTextRefs('cor #fff, item#2, `#5 em código`, ```\n#6\n```, email a#7', ctx), []);
  assert.deepEqual(parseTextRefs(null, ctx), []);
});

test('convenção de branch', () => {
  const n = (b: string) => parseBranchRef(b, ctx)?.number ?? null;
  assert.equal(n('feat/42-login'), 42);
  assert.equal(n('42-login'), 42);
  assert.equal(n('refs/heads/fix/issue-7'), 7);
  assert.equal(n('gh-15-cache'), 15);
  assert.equal(n('main'), null);
  assert.equal(n('release/2026'), null);
  assert.equal(n('v1.2'), null);
  assert.equal(n('release/2026-12'), null);
});

const now = '2026-12-01T12:00:00Z';

test('issue encerrada conclui; reaberta volta para A fazer', () => {
  const open = { status: 'in_review' as const, issueState: 'open' as const, githubUpdatedAt: '2026-12-01T10:00:00Z' };
  const d1 = decideIssueState(open, { state: 'closed', updatedAt: '2026-12-01T11:00:00Z', title: 't', body: null }, now);
  assert.equal(d1.patch.status, 'done');
  const closed = { status: 'done' as const, issueState: 'closed' as const, githubUpdatedAt: '2026-12-01T11:00:00Z' };
  const d2 = decideIssueState(closed, { state: 'open', updatedAt: '2026-12-01T11:30:00Z', title: 't', body: null }, now);
  assert.equal(d2.patch.status, 'todo');
  assert.equal(d2.patch.completedAt, null);
});

test('evento antigo não sobrescreve informação mais recente', () => {
  assert.equal(isStale('2026-12-01T10:00:00Z', '2026-12-01T11:00:00Z'), true);
  assert.equal(isStale('2026-12-01T11:00:00Z', '2026-12-01T11:00:00Z'), false);
  const closed = { status: 'done' as const, issueState: 'closed' as const, githubUpdatedAt: '2026-12-01T11:00:00Z' };
  const d = decideIssueState(closed, { state: 'open', updatedAt: '2026-12-01T10:00:00Z', title: 't', body: null }, now);
  assert.equal(d.apply, false);
});

test('regras de PR: nenhum PR conclui tarefa', () => {
  const pr = { draft: false, merged: false, state: 'open' as const, number: 3, title: 'x' };
  assert.equal(decidePullRequest({ status: 'todo' }, { ...pr, action: 'opened' }).moveTo, 'in_review');
  assert.equal(decidePullRequest({ status: 'in_progress' }, { ...pr, action: 'ready_for_review' }).moveTo, 'in_review');
  assert.equal(decidePullRequest({ status: 'todo' }, { ...pr, draft: true, action: 'opened' }).moveTo, null);
  assert.equal(decidePullRequest({ status: 'todo' }, { ...pr, action: 'synchronize' }).moveTo, null, 'novos commits não forçam coluna');
  assert.equal(decidePullRequest({ status: 'done' }, { ...pr, action: 'opened' }).moveTo, null);
  const closed = decidePullRequest({ status: 'in_review' }, { ...pr, state: 'closed', action: 'closed' });
  assert.equal(closed.kind, 'pr_closed');
  assert.equal(closed.moveTo, null);
  const merged = decidePullRequest({ status: 'in_review' }, { ...pr, state: 'closed', merged: true, action: 'closed' });
  assert.equal(merged.kind, 'pr_merged');
  assert.equal(merged.moveTo, null);
  assert.equal(merged.verifyIssueClosed, true);
});
