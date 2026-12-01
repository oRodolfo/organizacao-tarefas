# Publicar na Vercel com Supabase

A aplicação vira **uma Vercel Function** (API, OAuth e webhooks) mais os **arquivos estáticos** do front-end. O banco fica no **Supabase**. O comando `npm run build:vercel` gera tudo em `.vercel/output` (Build Output API v3).

Nunca cole senhas, chaves ou tokens em chats, issues ou commits. Eles vão só nas variáveis de ambiente da Vercel.

## Passo 1 — Supabase (banco)

1. Em supabase.com, crie um **New project** na região **South America (São Paulo)**. Guarde a senha do banco num gerenciador de senhas.
2. No projeto, clique em **Connect** e copie duas strings:
   - **Transaction pooler** (porta **6543**): usada pela aplicação na Vercel.
   - **Session pooler** (porta **5432**): usada só para rodar a migração.
3. Acrescente `?sslmode=require` ao final das duas.

## Passo 2 — Criar as tabelas (uma vez só)

No seu PC, dentro da pasta do projeto (PowerShell):

```powershell
npm install
$env:DATABASE_URL="postgresql://postgres.SEU_REF:SUA_SENHA@aws-0-sa-east-1.pooler.supabase.com:5432/postgres?sslmode=require"
npm run db:migrate
```

O esperado é `migração aplicada: 20261201000000_init.sql`. As tabelas ficam no schema `planner`, que **não** é exposto pela API pública do Supabase. Só o servidor da aplicação acessa o banco.

Sempre que surgir uma migração nova em `supabase/migrations/`, rode o mesmo comando antes do deploy.

## Passo 3 — Código no GitHub

Suba o projeto para um repositório **privado** (por exemplo, `oRodolfo/organizacao-tarefas`) com o `package-lock.json` gerado pelo `npm install`. O `.gitignore` já impede o envio de `.env`, `*.pem`, `public/` e `.vercel/`.

## Passo 4 — Projeto na Vercel

1. Em vercel.com, use **Add New → Project** e importe o repositório.
2. Em **Configure Project**:
   - **Framework Preset:** `Other`
   - **Build Command:** `npm run build:vercel`
   - **Output Directory:** deixe em branco. A Vercel detecta o `.vercel/output`.
   - **Install Command:** padrão (`npm install`)
3. Em **Settings → General → Node.js Version**, escolha **22.x**.
4. Em **Environment Variables** (Production), comece com:

| Variável | Valor |
|---|---|
| `DATABASE_URL` | string do **Transaction pooler** (6543) com `?sslmode=require` |
| `DEMO_MODE_ENABLED` | `false` |
| `DB_POOL_MAX` | `2` |
| `CRON_SECRET` | uma string aleatória longa (a Vercel envia esse valor ao chamar o Cron diário) |

5. Faça o **Deploy** e anote o **domínio de produção** (ex.: `organizacao-tarefas.vercel.app`).
6. Confira:
   - `https://SEU-DOMINIO/healthz` deve responder `{"ok":true}`.
   - A página inicial deve mostrar "Login com GitHub indisponível: configuração pendente".

> O `APP_URL` é opcional na Vercel: sem ele, o servidor usa o domínio de produção do projeto. Se você usar domínio próprio, defina `APP_URL=https://seu-dominio.com`.

## Passo 5 — GitHub App de produção

Crie a App como em [github-app.md](github-app.md), usando o domínio da Vercel:

| Campo | Valor |
|---|---|
| Homepage URL | `https://SEU-DOMINIO` |
| Callback URL | `https://SEU-DOMINIO/auth/github/callback` |
| Expire user authorization tokens | ✅ |
| Request user authorization (OAuth) during installation | ☐ |
| Setup URL | `https://SEU-DOMINIO/auth/github/callback` e ✅ Redirect on update |
| Webhook URL | `https://SEU-DOMINIO/api/github/webhook` |
| Webhook secret | string aleatória longa |
| Onde pode ser instalada | Only on this account |

As permissões (Issues: read & write; Pull requests, Contents e Metadata: read) e os eventos (Issues, Pull request, Push) são os mesmos de [github-app.md](github-app.md).

Use sempre o **domínio de produção**. URLs de *preview* da Vercel ficam protegidas por login e bloqueiam os webhooks do GitHub.

Recomendação: mantenha uma **segunda App** (`…-dev`) para testar no PC com túnel. Cada App tem uma única Webhook URL.

## Passo 6 — Variáveis do GitHub na Vercel

| Variável | Valor |
|---|---|
| `GITHUB_APP_ID` | App ID |
| `GITHUB_APP_SLUG` | slug da App (`github.com/apps/<slug>`) |
| `GITHUB_CLIENT_ID` | Client ID |
| `GITHUB_CLIENT_SECRET` | client secret gerado |
| `GITHUB_PRIVATE_KEY` | conteúdo completo do `.pem`, de `-----BEGIN` até `END…-----`. Pode colar com as quebras de linha |
| `GITHUB_WEBHOOK_SECRET` | o mesmo cadastrado na App |
| `TOKEN_ENCRYPTION_KEY` | `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. **Não troque depois** |
| `ALLOWED_GITHUB_LOGINS` | `oRodolfo` (só essas contas conseguem entrar; separe várias por vírgula) |

Depois de salvar as variáveis, vá em **Deployments → … → Redeploy**. Elas só valem para novos deploys.

## Passo 7 — Primeiro uso

1. Abra `https://SEU-DOMINIO` e clique em **Entrar com GitHub**.
2. Em Configurações, use **Instalar ou ajustar a App** e escolha os repositórios.
3. Ative os repositórios e clique em **Sincronizar**.
4. Faça um commit com `#N` num repositório ativo. Na página da App, em **Advanced → Recent Deliveries**, a entrega deve aparecer com **202**. Em Configurações → Entregas de webhook, ela aparece como `processed`.

## Como funciona na Vercel (diferenças do modo local)

- **Webhooks** são gravados e **processados antes da resposta**, porque a função pode ser congelada logo depois de responder. Se o processamento falhar, a entrega fica `failed` e é reprocessada:
  - no próximo webhook;
  - pelo botão "Sincronizar" ou "Reprocessar pendentes";
  - pelo **Cron diário** (`/api/cron/reprocess`). No plano Hobby, o Cron roda no máximo uma vez por dia.
- **Migrações** não rodam no deploy. Rode `npm run db:migrate` (passo 2).
- **Conexões:** a aplicação usa o Transaction pooler (6543) com um pool de até `DB_POOL_MAX` conexões por instância. O cliente usa apenas consultas sem *prepared statements* nomeados, que é o que esse modo exige. Se aparecer algum erro de conexão relacionado a isso, troque para o Session pooler (5432) e reporte.

## Testar o pacote da Vercel localmente

```powershell
npm run build:vercel
$env:VERCEL="1"; $env:DATABASE_URL="postgres://..."; node tests/helpers/vercel-emulator.ts 3200
# ou os testes de navegador contra o pacote:
$env:E2E_TARGET="vercel"; npm run test:e2e
```
