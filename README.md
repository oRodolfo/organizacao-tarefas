# Organização de Tarefas

Planejamento pessoal para desenvolvedores, inspirado no GitHub Projects e no Trello e integrado ao GitHub. Ao abrir a plataforma você vê **o que fazer hoje**, organiza tarefas por dia e acompanha automaticamente a atividade de desenvolvimento de cada tarefa (commits, branches, PRs, issues).

Primeira versão: **uso pessoal**. Não inclui colaboração em equipe, cobrança nem recursos empresariais. Os dados já são separados por usuário e repositório.

## Telas

- **Hoje** (página inicial): tarefas planejadas para hoje, pendências de dias anteriores, prioridade, estimativa, repositório, status, atividade recente, contagem de concluídas e tempo estimado restante. Ações para começar, concluir e reagendar. **Nada é reagendado sozinho.**
- **Quadro**: colunas A fazer / Em andamento / Em revisão / Concluído, com arrastar e soltar (e botão "Mover para", que funciona por teclado e no celular). Filtros por repositório, prioridade e data planejada.
- **Planejamento**: semana (seg–dom) para distribuir e reagendar tarefas por dia, mais a coluna "Sem data".
- **Detalhes da tarefa**: título, descrição, status, prioridade, **data planejada (quando fazer)** separada do **prazo final**, estimativa, repositório/issue, branches, commits, PRs e o histórico de alterações manuais e automáticas.
- **Configurações**: fuso horário, login com GitHub, instalação da App, repositórios autorizados, estado da sincronização, sincronização manual, entregas de webhook, reprocessamento e desconexão.

"Hoje" é calculado no **fuso do usuário** (padrão `America/Sao_Paulo`), nunca no fuso do servidor.

## Arquitetura

Uma única aplicação Node (sem microsserviços):

```
src/server   servidor HTTP (API, OAuth, webhooks, arquivos estáticos)
  db/pg.ts   cliente PostgreSQL (TLS, SCRAM, consultas parametrizadas, pool)
  github/    cliente REST/GraphQL do GitHub (JWT da App, paginação, rate limit, retries)
  services/  tarefas, sessão, demonstração, sincronização, webhooks
src/shared   datas/fuso, regras de automação, parsing de referências, tipos
src/client   React 19 + Tailwind v4 (componentes no padrão shadcn/ui)
supabase/migrations   SQL (schema "planner")
tests/       unit, integration (Postgres + GitHub falso), e2e (Playwright)
```

### Desvios da stack pedida (e por quê)

O ambiente em que este projeto foi construído **não tinha acesso ao registro do npm**, então só foram usados pacotes que já estavam disponíveis:

| Pedido | Usado | Observação |
|---|---|---|
| React + TS | React 19 + TypeScript 6 (bundle com esbuild) | — |
| Tailwind + shadcn/ui | Tailwind v4 + componentes no padrão shadcn (`cva`, `tailwind-merge`) | sem Radix: diálogo com `<dialog>` nativo, menus próprios acessíveis |
| Supabase | Postgres do Supabase via `DATABASE_URL`, acessado **só pelo servidor** | sem `supabase-js`. Tabelas no schema `planner`, que não é exposto pela Data API |
| Biblioteca de drag-and-drop | Drag-and-drop nativo do HTML5 + menu "Mover para" | sem dnd-kit. O arrastar não funciona por toque no celular; lá o menu cumpre o papel |
| Octokit | Cliente próprio mínimo (`src/server/github/client.ts`) | JWT RS256, tokens de instalação com cache, paginação por `Link`, limite de taxa, retries |

Com rede liberada, trocar o cliente próprio pelo Octokit ou adicionar dnd-kit/Radix fica localizado nesses arquivos.

## Campos: GitHub × plataforma

| Pertence ao **GitHub** (fonte da verdade) | Pertence à **plataforma** |
|---|---|
| título, descrição, estado aberta/fechada, número e URL da issue | prioridade, estimativa, data planejada, prazo, posição no quadro, coluna entre estados abertos |

- Movimentos entre **A fazer / Em andamento / Em revisão** são organização local.
- **Concluir** uma tarefa vinculada encerra a issue no GitHub (com o token do usuário). A tarefa só fica "Concluído" **depois** da confirmação. Se a chamada falhar, nada muda e o erro aparece na tela e no histórico.
- **Reabrir** (tirar de Concluído) reabre a issue antes.
- Título e descrição de tarefas vinculadas ficam somente leitura (edite na issue).
- Tarefas pessoais (sem GitHub) são totalmente editáveis.

## Regras de automação

| Evento | Efeito |
|---|---|
| Commit relacionado (`push`) | registra atividade e vincula commit/branch. **Não conclui** |
| PR aberto/reaberto/pronto para revisão (não rascunho) | move para **Em revisão** (se a tarefa estava A fazer/Em andamento) |
| PR em rascunho, novos commits, edição | só atualiza o vínculo |
| PR fechado sem merge | registra. **Não conclui** |
| PR com merge | registra e consulta a issue no GitHub. Conclui **somente se a issue estiver fechada** |
| Issue encerrada | move para **Concluído** |
| Issue reaberta | volta para **A fazer**, preservando o histórico |
| Issue editada | atualiza título/descrição |
| Issue aberta em repositório acompanhado | cria a tarefa |

Nenhum commit ou merge, por si só, é considerado prova de que a tarefa terminou.

### Referências reconhecidas (regras da aplicação)

- `#42` ou `GH-42` → issue 42 **do mesmo repositório do evento**.
- `dono/repo#42` ou `https://github.com/dono/repo/issues/42` → issue de outro repositório, associada **só se esse repositório estiver acompanhado por você**.
- Palavras de fechamento do GitHub (`closes/fixes/resolves #42`) são reconhecidas, mas a conclusão continua dependendo do encerramento real da issue.
- Vínculos informados pela API: `closingIssuesReferences` do PR (GraphQL).
- **Convenção de branch:** `42-login`, `feat/42-login`, `fix/issue-42`, `gh-42-x` → issue 42 do repositório da branch. Números sem prefixo nem sufixo com palavra (`release/2026`, `v1.2`) são ignorados.
- Referências dentro de blocos de código são ignoradas.
- Issues são identificadas por **repositório + número**, então `#42` de um repositório nunca é associado a outro.

## Confiabilidade e segurança

- Assinatura `X-Hub-Signature-256` validada sobre o **corpo bruto**, com comparação em tempo constante.
- Cada entrega é **gravada antes** da resposta (202) e deduplicada pelo `X-GitHub-Delivery`. Duplicatas recebem 200 `duplicate: true`.
- O processamento é assíncrono. Falhas ficam como `failed` e são reprocessadas na inicialização, a cada minuto (até 5 tentativas) ou pelo botão "Reprocessar pendentes".
- Eventos antigos não sobrescrevem dados novos (`updated_at` da issue/PR é comparado).
- Eventos de atividade são deduplicados por chave (ex.: `commit:<sha>`).
- Sincronização manual: issues com paginação (cursor incremental `since`) e PRs recentes, além de reprocessar entregas pendentes.
- Limite de taxa: espera curta (até 60 s) é feita automaticamente. Acima disso, o erro informa quando tentar de novo. Erros 5xx e de rede são repetidos com backoff.
- Acesso: toda consulta filtra por usuário. Repositórios só são liberados após confirmação com o token do próprio usuário (`/user/installations`), e o acesso é revalidado antes de alterar issues.
- OAuth com `state` e PKCE (S256). Sessão em cookie `HttpOnly; SameSite=Lax` (e `Secure` em https), com o token guardado como hash no banco.
- Mutações exigem o cabeçalho `X-Requested-With: planner` (CSRF). Há CSP restritiva e `X-Frame-Options: DENY`.
- Segredos só no servidor. Tokens criptografados (AES‑256‑GCM). Logs não incluem tokens nem corpos.
- Permissões mínimas da App: veja [docs/github-app.md](docs/github-app.md).

## Executar localmente

Pré-requisitos: **Node.js ≥ 22.18** (roda TypeScript nativamente) e um Postgres (Supabase ou local).

```bash
npm install
cp .env.example .env        # preencha DATABASE_URL (o resto é opcional para o modo demo)
npm run db:migrate          # também roda automaticamente ao iniciar
npm run build               # gera public/ (front-end)
npm start                   # http://localhost:3000
```

Desenvolvimento: `npm run dev` (rebuild do front a cada alteração) e, em outro terminal, `npm run dev:server`.

### Banco

- **Supabase:** Project Settings → Database → Connection string → **Session pooler** (porta 5432, funciona em IPv4) e acrescente `?sslmode=require`. Para validar o certificado, use `sslmode=verify-full&sslrootcert=caminho/prod-ca-2021.crt`, baixando o certificado no painel do Supabase. Não use o *transaction pooler* (6543) junto com `db:migrate`.
- **Local:** `postgres://postgres:senha@localhost:5432/planner?sslmode=disable` (crie o banco `planner` antes).

### Modo de demonstração

Na tela de entrada, clique em **Explorar o modo demonstração**. Ele cria um usuário com dados de exemplo (repositórios fictícios `exemplo/loja-api` e `exemplo/painel-web`), identificado por uma faixa amarela no topo. Ele **não** se conecta ao GitHub e não simula conexão: concluir uma tarefa de exemplo avisa que nenhuma issue real foi alterada. Para restaurar os dados, use Configurações → Restaurar dados de exemplo.

### Publicar na Vercel (com Supabase)

Siga [docs/deploy-vercel.md](docs/deploy-vercel.md). Resumo: `npm run db:migrate` apontando para o Supabase, Build Command `npm run build:vercel` e variáveis de ambiente na Vercel. Em produção, use `DEMO_MODE_ENABLED=false` e `ALLOWED_GITHUB_LOGINS`.

### GitHub App

Siga [docs/github-app.md](docs/github-app.md) (permissões, eventos, callback, setup URL, webhook e túnel para desenvolvimento local).

## Testes

```bash
npm run test:unit           # regras, datas/fuso, referências, assinatura, cliente GitHub, Postgres
npm run test:integration    # servidor + Postgres real + GitHub FALSO local
npm run test:e2e            # Playwright: fluxos no navegador (desktop e celular), modo demo
# contra o pacote da Vercel (.vercel/output) num emulador local:
#   PowerShell: $env:E2E_TARGET="vercel"; npm run test:e2e
```

Os testes de integração e e2e precisam de um Postgres:

- `TEST_ADMIN_DATABASE_URL`: conexão com permissão para criar bancos (padrão `postgres://postgres:devpass@127.0.0.1:54329/postgres`)
- `E2E_DATABASE_URL`: banco do e2e. Crie-o vazio antes
- `CHROME_PATH` (opcional): Chrome/Chromium já instalado. Sem ele, rode `npx playwright install chromium`

> Os testes de integração usam um **GitHub falso** (`tests/helpers/fake-github.ts`). Eles validam a lógica da plataforma, **não** o comportamento do GitHub real. A integração com uma App real ainda precisa ser validada com credenciais.

## Limitações conhecidas

- Drag-and-drop por toque não é suportado. No celular, use os botões de mover e reagendar.
- A sincronização manual traz até 20 páginas de issues (2.000) e a primeira página de PRs (50 mais recentes) por repositório.
- Commits só são registrados via webhook `push`. A sincronização manual não reconstrói commits antigos.
- A reordenação dentro de uma coluna usa posições fracionárias. Após muitas reordenações extremas, a precisão pode exigir renumeração (não implementada).
- O tema escolhido fica salvo no navegador (localStorage), não no perfil.
- O typecheck do front (`tsconfig.client.json`) precisa de `@types/react`, instalados pelo `npm install`.
