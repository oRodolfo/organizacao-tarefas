// Recebimento e processamento de webhooks do GitHub.
// 1) valida a assinatura sobre o corpo original;
// 2) persiste a entrega (idempotente pelo X-GitHub-Delivery) ANTES de responder;
// 3) processa de forma assíncrona; falhas ficam como 'failed' e podem ser reprocessadas.
import type { Deps } from '../deps.ts';
import { verifyWebhookSignature } from '../security.ts';
import {
  applyIssue,
  recordPullRequest,
  recordPush,
  upsertInstallation,
  upsertRepository,
  usersTrackingRepo,
  verifyIssues,
  type GhIssue,
  type RepoRow,
} from './github-sync.ts';
import { addEvent } from './tasks.ts';

export type ReceiveResult =
  | { status: 401 | 400 | 503; body: { error: string } }
  | { status: 202 | 200; body: { ok: true; duplicate: boolean; deliveryId: string } };

export async function receiveWebhook(
  deps: Deps,
  headers: Record<string, string | string[] | undefined>,
  raw: Buffer,
): Promise<ReceiveResult> {
  const secret = deps.config.github.webhookSecret;
  if (!secret) return { status: 503, body: { error: 'Webhook não configurado (GITHUB_WEBHOOK_SECRET ausente).' } };
  const sig = headers['x-hub-signature-256'];
  if (!verifyWebhookSignature(secret, raw, Array.isArray(sig) ? sig[0] : sig)) {
    deps.log.warn('webhook com assinatura inválida rejeitado');
    return { status: 401, body: { error: 'Assinatura inválida' } };
  }
  const deliveryId = String(headers['x-github-delivery'] ?? '');
  const event = String(headers['x-github-event'] ?? '');
  if (!deliveryId || !event || deliveryId.length > 100) return { status: 400, body: { error: 'Cabeçalhos do GitHub ausentes' } };
  let payload: any;
  try {
    payload = JSON.parse(raw.toString('utf8'));
  } catch {
    return { status: 400, body: { error: 'JSON inválido' } };
  }
  const r = await deps.pool.query(
    `insert into planner.webhook_deliveries(delivery_id, event, action, installation_id, repository_id, payload)
     values ($1,$2,$3,$4,$5,$6::jsonb) on conflict (delivery_id) do nothing`,
    [deliveryId, event, payload.action ?? null, payload.installation?.id ?? null, payload.repository?.id ?? null, raw.toString('utf8')],
  );
  const duplicate = r.rowCount === 0;
  if (duplicate) deps.log.info('entrega de webhook duplicada ignorada', { deliveryId, event });
  return { status: duplicate ? 200 : 202, body: { ok: true, duplicate, deliveryId } };
}

const MAX_ATTEMPTS = 5;

/** Processa uma entrega. Garante exclusividade marcando 'processing' de forma atômica. */
export async function processDelivery(deps: Deps, deliveryId: string): Promise<'processed' | 'ignored' | 'failed' | 'skipped'> {
  const claim = await deps.pool.query<{ event: string; action: string | null; payload: any }>(
    `update planner.webhook_deliveries set status = 'processing', attempts = attempts + 1
      where delivery_id = $1 and (status in ('pending','failed') or (status = 'processing' and received_at < now() - interval '10 minutes'))
        and attempts < $2
      returning event, action, payload`,
    [deliveryId, MAX_ATTEMPTS],
  );
  const d = claim.rows[0];
  if (!d) return 'skipped';
  try {
    const result = await handleEvent(deps, d.event, d.payload);
    await deps.pool.query(
      `update planner.webhook_deliveries set status = $2, last_error = null, processed_at = now() where delivery_id = $1`,
      [deliveryId, result],
    );
    return result;
  } catch (e) {
    const message = (e as Error).message;
    deps.log.error('falha ao processar webhook', { deliveryId, event: d.event, error: message });
    await deps.pool.query(`update planner.webhook_deliveries set status = 'failed', last_error = $2 where delivery_id = $1`, [
      deliveryId,
      message.slice(0, 1000),
    ]);
    return 'failed';
  }
}

/** Reprocessa entregas pendentes/falhas (na inicialização, periodicamente e sob demanda). */
export async function reprocessPending(deps: Deps, limit = 100): Promise<{ processed: number; failed: number }> {
  const r = await deps.pool.query<{ delivery_id: string }>(
    `select delivery_id from planner.webhook_deliveries
      where (status in ('pending','failed') or (status = 'processing' and received_at < now() - interval '10 minutes'))
        and attempts < $1
      order by received_at asc limit $2`,
    [MAX_ATTEMPTS, limit],
  );
  let processed = 0;
  let failed = 0;
  for (const row of r.rows) {
    const res = await processDelivery(deps, row.delivery_id);
    if (res === 'failed') failed++;
    else if (res !== 'skipped') processed++;
  }
  return { processed, failed };
}

async function repoFromPayload(deps: Deps, payload: any): Promise<RepoRow | null> {
  const id = payload.repository?.id;
  if (!id) return null;
  if (payload.installation?.id && payload.repository?.full_name) {
    // Mantém nome/instalação atualizados (renomeações, transferências).
    const exists = await deps.pool.query('select 1 from planner.installations where id = $1', [payload.installation.id]);
    if (exists.rowCount) await upsertRepository(deps.pool, payload.installation.id, payload.repository);
  }
  const r = await deps.pool.query<RepoRow>(
    'select id, installation_id, owner, name, full_name, html_url from planner.repositories where id = $1 and removed_at is null',
    [id],
  );
  return r.rows[0] ?? null;
}

async function handleEvent(deps: Deps, event: string, payload: any): Promise<'processed' | 'ignored'> {
  switch (event) {
    case 'ping':
      return 'ignored';
    case 'installation': {
      const inst = payload.installation;
      if (payload.action === 'deleted') {
        await deps.pool.query('update planner.installations set deleted_at = now(), updated_at = now() where id = $1', [inst.id]);
        return 'processed';
      }
      if (payload.action === 'suspend' || payload.action === 'unsuspend') {
        await deps.pool.query('update planner.installations set suspended_at = $2, updated_at = now() where id = $1', [
          inst.id,
          payload.action === 'suspend' ? (inst.suspended_at ?? new Date().toISOString()) : null,
        ]);
        return 'processed';
      }
      if (payload.action === 'created' || payload.action === 'new_permissions_accepted') {
        await deps.pool.tx(async (q) => {
          await upsertInstallation(q, inst);
          for (const repo of payload.repositories ?? []) await upsertRepository(q, inst.id, repo);
        });
        return 'processed';
      }
      return 'ignored';
    }
    case 'installation_repositories': {
      const inst = payload.installation;
      await deps.pool.tx(async (q) => {
        await upsertInstallation(q, inst);
        for (const repo of payload.repositories_added ?? []) await upsertRepository(q, inst.id, repo);
        for (const repo of payload.repositories_removed ?? []) {
          await q.query('update planner.repositories set removed_at = now(), updated_at = now() where id = $1', [repo.id]);
          await q.query('update planner.user_repositories set enabled = false where repository_id = $1', [repo.id]);
        }
      });
      return 'processed';
    }
    case 'issues': {
      const repo = await repoFromPayload(deps, payload);
      if (!repo) return 'ignored';
      const issue: GhIssue = payload.issue;
      if (issue.pull_request) return 'ignored';
      const users = await usersTrackingRepo(deps.pool, repo.id);
      if (!users.length) return 'ignored';
      for (const userId of users) {
        await deps.pool.tx(async (q) => {
          if (payload.action === 'deleted' || payload.action === 'transferred') {
            const t = await q.query<{ id: string }>(
              `update planner.tasks set issue_state = 'deleted', updated_at = now()
                where user_id = $1 and repository_id = $2 and issue_number = $3 returning id`,
              [userId, repo.id, issue.number],
            );
            if (t.rows[0]) {
              await addEvent(q, {
                taskId: t.rows[0].id, userId, source: 'github', kind: `issue_${payload.action}`,
                message: payload.action === 'deleted' ? 'A issue foi excluída no GitHub. A tarefa virou uma tarefa local.' : 'A issue foi transferida para outro repositório.',
                dedupeKey: `issue:${repo.id}#${issue.number}:${payload.action}`,
              });
            }
            return;
          }
          await applyIssue(q, deps, { userId, repo, issue, origin: 'webhook', createIfMissing: payload.action === 'opened' || payload.action === 'reopened' });
        });
      }
      return 'processed';
    }
    case 'push': {
      const repo = await repoFromPayload(deps, payload);
      if (!repo) return 'ignored';
      await deps.pool.tx((q) => recordPush(q, repo, payload));
      return 'processed';
    }
    case 'pull_request': {
      const repo = await repoFromPayload(deps, payload);
      if (!repo) return 'ignored';
      const pr = payload.pull_request;
      let apiRefs: { owner: string; repo: string; number: number }[] = [];
      // Vínculos informados pela API (closingIssuesReferences), quando possível.
      if (deps.github && repo.installation_id && (await usersTrackingRepo(deps.pool, repo.id)).length) {
        try {
          const token = await deps.github.installationToken(repo.installation_id);
          apiRefs = await deps.github.closingIssues(token, repo.owner, repo.name, pr.number);
        } catch (e) {
          deps.log.warn('não foi possível consultar closingIssuesReferences', { error: (e as Error).message });
        }
      }
      const res = await deps.pool.tx((q) => recordPullRequest(q, repo, pr, payload.action, apiRefs));
      await verifyIssues(deps, res.verify);
      return 'processed';
    }
    default:
      return 'ignored';
  }
}
