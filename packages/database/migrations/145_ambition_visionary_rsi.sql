-- AI 野心幻想家（达尔文-哥德尔受控自我递归进化母巢）状态持久化表
CREATE TABLE IF NOT EXISTS public.personal_assistant_evolution_state (
  user_id bigint PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  autonomy_mode text NOT NULL DEFAULT 'hybrid'
    CHECK (autonomy_mode IN ('advisor', 'hybrid', 'autonomous')),
  state jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(state) = 'object'),
  last_cycle_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS personal_assistant_evolution_autonomy_idx
  ON public.personal_assistant_evolution_state (autonomy_mode, last_cycle_at);
