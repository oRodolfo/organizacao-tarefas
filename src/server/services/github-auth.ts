import type { Deps } from '../deps.ts';
import { decryptSecret, encryptSecret } from '../security.ts';
import type { UserTokenResponse } from '../github/client.ts';
import type { Queryable } from '../db/pg.ts';

export async function storeUserToken(deps: Deps, q: Queryable, userId: string, t: UserTokenResponse) {
  const key = deps.config.tokenEncryptionKey;
  if (!key) throw new Error('TOKEN_ENCRYPTION_KEY ausente');
  const now = deps.now().getTime();
  await q.query(
    `insert into planner.github_user_tokens(user_id, access_token_enc, access_token_expires_at, refresh_token_enc, refresh_token_expires_at, updated_at)
     values ($1,$2,$3,$4,$5, now())
     on conflict (user_id) do update set access_token_enc = excluded.access_token_enc,
       access_token_expires_at = excluded.access_token_expires_at, refresh_token_enc = excluded.refresh_token_enc,
       refresh_token_expires_at = excluded.refresh_token_expires_at, updated_at = now()`,
    [
      userId,
      encryptSecret(key, t.access_token),
      t.expires_in ? new Date(now + t.expires_in * 1000) : null,
      t.refresh_token ? encryptSecret(key, t.refresh_token) : null,
      t.refresh_token_expires_in ? new Date(now + t.refresh_token_expires_in * 1000) : null,
    ],
  );
}

/** Token de usuário válido (renovado se necessário) ou null se o usuário precisa entrar de novo. */
export async function getUserToken(deps: Deps, userId: string): Promise<string | null> {
  const key = deps.config.tokenEncryptionKey;
  if (!key || !deps.github) return null;
  const r = await deps.pool.query<{
    access_token_enc: string;
    access_token_expires_at: string | null;
    refresh_token_enc: string | null;
    refresh_token_expires_at: string | null;
  }>('select * from planner.github_user_tokens where user_id = $1', [userId]);
  const row = r.rows[0];
  if (!row) return null;
  const now = deps.now().getTime();
  const decrypt = (v: string) => {
    try {
      return decryptSecret(key, v);
    } catch {
      // Chave trocada ou dado corrompido: exige novo login em vez de quebrar.
      deps.log.warn('token do GitHub ilegível (TOKEN_ENCRYPTION_KEY mudou?); novo login necessário', { userId });
      return null;
    }
  };
  if (!row.access_token_expires_at || Date.parse(row.access_token_expires_at) - 60_000 > now) {
    return decrypt(row.access_token_enc);
  }
  if (!row.refresh_token_enc || (row.refresh_token_expires_at && Date.parse(row.refresh_token_expires_at) < now)) {
    return null;
  }
  try {
    const refresh = decrypt(row.refresh_token_enc);
    if (!refresh) return null;
    const fresh = await deps.github.refreshUserToken(refresh);
    await storeUserToken(deps, deps.pool, userId, fresh);
    return fresh.access_token;
  } catch (e) {
    deps.log.warn('falha ao renovar token de usuário', { userId, error: (e as Error).message });
    return null;
  }
}
