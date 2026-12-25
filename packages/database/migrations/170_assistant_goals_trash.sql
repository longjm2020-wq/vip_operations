ALTER TABLE public.personal_assistant_goals
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

CREATE INDEX IF NOT EXISTS personal_goals_owner_active
  ON public.personal_assistant_goals(user_id, created_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS personal_goals_owner_trash
  ON public.personal_assistant_goals(user_id, deleted_at DESC)
  WHERE deleted_at IS NOT NULL;
