-- Sessões activas do Jarvis
create table if not exists jarvis_sessions (
  id           uuid        primary key,
  started_at   timestamptz not null default now(),
  last_active  timestamptz not null default now(),
  context      text,
  summary      text
);

-- Memória persistente (partilhada com Claude Desktop)
create table if not exists jarvis_memory (
  id          uuid        primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  category    text        not null,
  key         text        not null,
  value       text        not null,
  source      text        not null default 'jarvis',
  unique (category, key)
);

-- Registo de uso e custo por chamada
create table if not exists jarvis_usage (
  id            uuid          primary key default gen_random_uuid(),
  session_id    uuid          references jarvis_sessions(id),
  timestamp     timestamptz   not null default now(),
  model         text          not null,
  task_type     text          not null,
  input_tokens  integer       not null default 0,
  output_tokens integer       not null default 0,
  duration_ms   integer       not null default 0,
  cost_usd      numeric(10,8) not null default 0,
  error_type    text,
  error_message text
);

create index if not exists idx_usage_session   on jarvis_usage(session_id);
create index if not exists idx_usage_timestamp on jarvis_usage(timestamp desc);

-- Auto-update updated_at on jarvis_memory
create or replace function set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger jarvis_memory_updated_at
  before update on jarvis_memory
  for each row execute procedure set_updated_at();
