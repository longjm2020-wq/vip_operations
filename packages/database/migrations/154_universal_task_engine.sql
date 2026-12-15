-- 小序通用任务执行引擎：任务执行记录表与可复用技能沉淀表
CREATE TABLE IF NOT EXISTS public.personal_assistant_task_runs (
  id uuid PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  request_hash text NOT NULL,
  goal text NOT NULL,
  title text NOT NULL,
  status text NOT NULL DEFAULT 'WAITING_CONFIRM'
    CHECK (status IN ('PLANNED','RUNNING','WAITING_CONFIRM','VERIFYING','COMPLETED','PARTIAL','FAILED','CANCELED')),
  source text NOT NULL DEFAULT 'local_rule'
    CHECK (source IN ('local_rule','skill_reuse','ai_planner')),
  skill_id uuid,
  confirmed boolean NOT NULL DEFAULT false,
  plan jsonb NOT NULL,
  context_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  delivery_report jsonb,
  error_note text NOT NULL DEFAULT '',
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS personal_task_runs_owner_idx
  ON public.personal_assistant_task_runs(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS personal_task_runs_status_idx
  ON public.personal_assistant_task_runs(user_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS public.personal_assistant_task_skills (
  id uuid PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  signature text NOT NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  keywords text[] NOT NULL DEFAULT '{}',
  tool_chain text[] NOT NULL DEFAULT '{}',
  template_steps jsonb NOT NULL,
  success_count integer NOT NULL DEFAULT 1 CHECK (success_count >= 1),
  last_used_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, signature)
);

CREATE INDEX IF NOT EXISTS personal_task_skills_owner_idx
  ON public.personal_assistant_task_skills(user_id, success_count DESC, last_used_at DESC);
