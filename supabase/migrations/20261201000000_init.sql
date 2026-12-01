-- Esquema inicial da plataforma de planejamento pessoal.
-- Compatível com Postgres 15+ (Supabase) e Postgres local.
-- As tabelas ficam no schema "planner", que NÃO é exposto pela Data API do
-- Supabase (que expõe apenas "public" por padrão). Somente o servidor da
-- aplicação acessa o banco, usando a connection string em DATABASE_URL.

create schema if not exists planner;
revoke all on schema planner from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on schema planner from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on schema planner from authenticated';
  end if;
end $$;

-- Usuários ---------------------------------------------------------------
create table planner.users (
  id uuid primary key default gen_random_uuid(),
  github_user_id bigint unique,
  login text not null,
  name text,
  avatar_url text,
  timezone text not null default 'America/Sao_Paulo',
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table planner.sessions (
  id_hash text primary key,              -- sha256 do token do cookie
  user_id uuid not null references planner.users(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index sessions_user_idx on planner.sessions(user_id);

-- Token de usuário da GitHub App (autenticação), criptografado com AES-256-GCM.
create table planner.github_user_tokens (
  user_id uuid primary key references planner.users(id) on delete cascade,
  access_token_enc text not null,
  access_token_expires_at timestamptz,
  refresh_token_enc text,
  refresh_token_expires_at timestamptz,
  updated_at timestamptz not null default now()
);

-- Instalações da GitHub App (autorização de acesso a repositórios) -------
create table planner.installations (
  id bigint primary key,                 -- id da instalação no GitHub
  account_login text not null,
  account_type text not null,
  repository_selection text,
  suspended_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Quais usuários têm acesso a quais instalações (confirmado via GET /user/installations).
create table planner.user_installations (
  user_id uuid not null references planner.users(id) on delete cascade,
  installation_id bigint not null references planner.installations(id) on delete cascade,
  verified_at timestamptz not null default now(),
  primary key (user_id, installation_id)
);

create table planner.repositories (
  id bigint primary key,                 -- id do repositório no GitHub (negativo = dados de demonstração)
  installation_id bigint references planner.installations(id) on delete set null,
  owner text not null,
  name text not null,
  full_name text not null,
  private boolean not null default false,
  html_url text,
  is_demo boolean not null default false,
  removed_at timestamptz,
  updated_at timestamptz not null default now()
);
create index repositories_full_name_idx on planner.repositories(lower(full_name));

-- Repositórios que o usuário pode acessar e quais ele escolheu acompanhar.
create table planner.user_repositories (
  user_id uuid not null references planner.users(id) on delete cascade,
  repository_id bigint not null references planner.repositories(id) on delete cascade,
  enabled boolean not null default false,
  sync_status text not null default 'never' check (sync_status in ('never','running','ok','error')),
  sync_error text,
  last_synced_at timestamptz,
  last_issues_cursor timestamptz,        -- maior updated_at de issue já importado
  primary key (user_id, repository_id)
);

-- Tarefas ------------------------------------------------------------------
create table planner.tasks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references planner.users(id) on delete cascade,
  -- Campos da plataforma (planejamento pessoal)
  title text not null check (length(title) between 1 and 300),
  description text not null default '',
  status text not null default 'todo' check (status in ('todo','in_progress','in_review','done')),
  priority text not null default 'medium' check (priority in ('low','medium','high','urgent')),
  planned_date date,
  due_date date,
  estimate_minutes integer check (estimate_minutes is null or estimate_minutes between 0 and 10080),
  position double precision not null default 0,
  completed_at timestamptz,
  -- Vínculo com GitHub (campos pertencentes ao GitHub)
  repository_id bigint references planner.repositories(id) on delete set null,
  issue_number integer,
  issue_node_id text,
  issue_state text check (issue_state in ('open','closed','deleted')),
  issue_url text,
  github_updated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((issue_number is null) or (repository_id is not null))
);
create unique index tasks_issue_unique on planner.tasks(user_id, repository_id, issue_number) where issue_number is not null;
create index tasks_user_planned_idx on planner.tasks(user_id, planned_date);
create index tasks_user_status_idx on planner.tasks(user_id, status, position);
create index tasks_repo_issue_idx on planner.tasks(repository_id, issue_number);

-- Branches, commits e pull requests relacionados a uma tarefa.
create table planner.task_refs (
  id bigserial primary key,
  task_id uuid not null references planner.tasks(id) on delete cascade,
  kind text not null check (kind in ('branch','commit','pull_request')),
  ref_key text not null,                 -- nome da branch, sha do commit ou "owner/repo#123"
  title text,
  url text,
  state text,                            -- open/closed/merged/draft (PR)
  external_updated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (task_id, kind, ref_key)
);

-- Histórico de alterações manuais e automáticas.
create table planner.task_events (
  id bigserial primary key,
  task_id uuid not null references planner.tasks(id) on delete cascade,
  user_id uuid not null references planner.users(id) on delete cascade,
  source text not null check (source in ('manual','github','system','demo')),
  kind text not null,
  message text not null,
  data jsonb not null default '{}'::jsonb,
  dedupe_key text,
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create unique index task_events_dedupe on planner.task_events(task_id, dedupe_key) where dedupe_key is not null;
create index task_events_task_idx on planner.task_events(task_id, occurred_at desc);

-- Webhooks ----------------------------------------------------------------
create table planner.webhook_deliveries (
  delivery_id text primary key,          -- X-GitHub-Delivery
  event text not null,
  action text,
  installation_id bigint,
  repository_id bigint,
  payload jsonb not null,
  status text not null default 'pending' check (status in ('pending','processing','processed','failed','ignored')),
  attempts integer not null default 0,
  last_error text,
  received_at timestamptz not null default now(),
  processed_at timestamptz
);
create index webhook_deliveries_status_idx on planner.webhook_deliveries(status, received_at);
