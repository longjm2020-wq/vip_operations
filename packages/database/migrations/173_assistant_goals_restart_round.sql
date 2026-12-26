DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.personal_assistant_goal_rounds'::regclass
      AND conname = 'personal_assistant_goal_rounds_pkey'
      AND array_length(conkey, 1) > 1
  ) THEN
    ALTER TABLE public.personal_assistant_goal_rounds
      DROP CONSTRAINT personal_assistant_goal_rounds_pkey;
    ALTER TABLE public.personal_assistant_goal_rounds
      ADD CONSTRAINT personal_assistant_goal_rounds_pkey PRIMARY KEY (run_id);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS personal_goal_rounds_goal_round_idx
  ON public.personal_assistant_goal_rounds (goal_id, round_no DESC, created_at DESC);
