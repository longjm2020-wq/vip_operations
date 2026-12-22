CREATE TABLE IF NOT EXISTS public.assistant_learning_settings (
  user_id BIGINT PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT false,
  interval_hours INTEGER NOT NULL DEFAULT 24 CHECK (interval_hours IN (6, 12, 24)),
  cursor INTEGER NOT NULL DEFAULT 0 CHECK (cursor >= 0),
  pending BOOLEAN NOT NULL DEFAULT false,
  next_run_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.assistant_learning_runs (
  id UUID PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  domain TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('RUNNING', 'LEARNED', 'FAILED')),
  active BOOLEAN NOT NULL DEFAULT false,
  card JSONB,
  model TEXT,
  error TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS assistant_learning_runs_owner_time
  ON public.assistant_learning_runs (user_id, started_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS assistant_learning_single_run
  ON public.assistant_learning_runs (user_id) WHERE status = 'RUNNING';
CREATE INDEX IF NOT EXISTS assistant_learning_due
  ON public.assistant_learning_settings (next_run_at) WHERE enabled OR pending;
