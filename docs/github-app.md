# Guia: criar e configurar a GitHub App

> Vai publicar na Vercel? Os valores de produção estão em [deploy-vercel.md](deploy-vercel.md#passo-5--github-app-de-produção).

A plataforma usa **uma GitHub App** para duas coisas diferentes:

| Etapa | O que faz | Onde acontece |
|---|---|---|
| **Autenticação** | Identifica quem é você (login). Gera um *user access token*. | `/auth/github/login` → GitHub → `/auth/github/callback` |
| **Autorização de repositórios** | Você instala a App e escolhe quais repositórios ela pode ler. | `/auth/github/install` → página de instalação da App |

Fazer login **não** dá acesso a repositórios. A plataforma só mostra os repositórios que aparecem para o seu token em `GET /user/installations/{id}/repositories`, isto é, repositórios em que a App está instalada **e** que você pode acessar.

## 1. Criar a App

GitHub → **Settings → Developer settings → GitHub Apps → New GitHub App**.

| Campo | Valor |
|---|---|
| GitHub App name | ex.: `organizacao-tarefas-rodolfo` (vira o *slug*) |
| Homepage URL | o seu `APP_URL` (ex.: `http://localhost:3000`) |
| **Callback URL** | `APP_URL/auth/github/callback` |
| Expire user authorization tokens | ✅ marcado (recomendado: tokens de 8 h com renovação) |
| Request user authorization (OAuth) during installation | opcional. Se marcar, o login acontece junto com a instalação |
| **Setup URL** (opcional) | `APP_URL/auth/github/callback` e marque **Redirect on update** |
| Webhook → Active | ✅ |
| **Webhook URL** | `URL_PUBLICA/api/github/webhook` (veja a seção 4 para desenvolvimento local) |
| **Webhook secret** | uma string aleatória longa. Use a mesma em `GITHUB_WEBHOOK_SECRET` |
| Where can this GitHub App be installed? | **Only on this account** (uso pessoal) |

### Permissões (mínimas)

**Repository permissions**

| Permissão | Nível | Por quê |
|---|---|---|
| Issues | **Read and write** | importar issues; encerrar/reabrir a issue quando você conclui/reabre a tarefa |
| Pull requests | **Read-only** | vincular PRs e aplicar a regra "Em revisão" |
| Contents | **Read-only** | necessário para receber eventos `push` (commits) |
| Metadata | Read-only | obrigatória (o GitHub marca automaticamente) |

**Organization / Account permissions:** nenhuma.

### Eventos (Subscribe to events)

- ✅ **Issues**
- ✅ **Pull request**
- ✅ **Push**

Os eventos `installation` e `installation_repositories` chegam automaticamente para toda App e também são tratados (instalação removida/suspensa, repositórios adicionados/removidos).

## 2. Credenciais

Na página da App:

1. **App ID** → `GITHUB_APP_ID`
2. **Client ID** → `GITHUB_CLIENT_ID`
3. **Generate a new client secret** → `GITHUB_CLIENT_SECRET`
4. **Generate a private key** → baixe o `.pem`, salve fora do repositório e aponte `GITHUB_PRIVATE_KEY_PATH` para ele
5. O *slug* (parte final da URL pública da App, `github.com/apps/<slug>`) → `GITHUB_APP_SLUG`
6. Gere `TOKEN_ENCRYPTION_KEY`:
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
   ```

Reinicie o servidor. Em **Configurações**, o aviso "Configuração pendente" desaparece e os botões passam a funcionar.

> Segurança: chave privada, client secret, webhook secret e tokens ficam **somente no servidor**. Os tokens de usuário são gravados no banco criptografados com AES‑256‑GCM. Nenhum deles vai para o navegador nem para os logs.

## 3. Fluxo de uso

1. **Configurações → Entrar com GitHub** (autenticação).
2. **Instalar ou ajustar a App** → escolha os repositórios → volte para a plataforma.
3. **Atualizar acesso** (feito automaticamente após login/instalação).
4. Ative os repositórios que quer acompanhar e clique em **Sincronizar**.
5. Daqui em diante, os webhooks mantêm as tarefas atualizadas. A sincronização manual recupera eventos perdidos.

## 4. Webhooks durante o desenvolvimento local

O GitHub não alcança `localhost`. Use um túnel que **repasse o corpo da requisição sem alterá-lo**, porque a assinatura é validada sobre os bytes originais:

- **cloudflared** (sem conta):
  ```bash
  cloudflared tunnel --url http://localhost:3000
  ```
  Use a URL `https://….trycloudflare.com/api/github/webhook` como Webhook URL da App.
- **ngrok**:
  ```bash
  ngrok http 3000
  ```

Evite proxies que re-serializam o JSON (por exemplo, o `smee-client` reenvia o corpo com `JSON.stringify`). Isso pode quebrar a validação da assinatura e fazer o servidor responder **401**.

Para testar sem túnel: na página da App → **Advanced → Recent Deliveries**, você pode ver e **reenviar** entregas. Uma entrega reenviada com o mesmo `X-GitHub-Delivery` é ignorada como duplicata (resposta 200, `duplicate: true`).

Se o servidor ficou fora do ar, use **Configurações → Sincronizar**. Ela reprocessa entregas pendentes/falhas e consulta a API para recuperar o que mudou.
