CREATE TABLE public.personal_assistant_goals (
  id uuid PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  request_hash text NOT NULL,
  config jsonb NOT NULL,
  status text NOT NULL DEFAULT 'ACTIVE'
    CHECK(status IN ('ACTIVE','PAUSED','BLOCKED','REVIEW','DONE','STOPPED')),
  next_due_at timestamptz NOT NULL DEFAULT now(),
  deadline_at timestamptz,
  completed integer NOT NULL DEFAULT 0,
  active_run_id uuid,
  note text NOT NULL DEFAULT '',
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(id,user_id),
  FOREIGN KEY(active_run_id,user_id) REFERENCES public.personal_assistant_team_runs(id,user_id) ON DELETE CASCADE
);
CREATE INDEX personal_goals_owner ON public.personal_assistant_goals(user_id,created_at DESC);
CREATE INDEX personal_goals_due ON public.personal_assistant_goals(next_due_at) WHERE status='ACTIVE' AND active_run_id IS NULL;
CREATE TABLE public.personal_assistant_goal_rounds (
  goal_id uuid NOT NULL,
  user_id bigint NOT NULL,
  round_no integer NOT NULL CHECK(round_no BETWEEN 1 AND 365),
  run_id uuid NOT NULL UNIQUE,
  allowance numeric(12,4) NOT NULL CHECK(allowance>0),
  used numeric(14,4) NOT NULL DEFAULT 0 CHECK(used>=0),
  held numeric(14,4) NOT NULL DEFAULT 0 CHECK(held>=0),
  pending integer NOT NULL DEFAULT 0 CHECK(pending>=0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(goal_id,round_no),
  FOREIGN KEY(goal_id,user_id) REFERENCES public.personal_assistant_goals(id,user_id) ON DELETE CASCADE,
  FOREIGN KEY(run_id,user_id) REFERENCES public.personal_assistant_team_runs(id,user_id) ON DELETE CASCADE
);
