-- 用户账号 AI 调用归属记录与算力使用上限配置
ALTER TABLE public.ai_model_usage
  ADD COLUMN IF NOT EXISTS user_id bigint REFERENCES public.users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS ai_model_usage_user_started_idx
  ON public.ai_model_usage (user_id, started_at DESC)
  WHERE user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.user_ai_quotas (
  user_id bigint PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  daily_request_limit integer CHECK (daily_request_limit IS NULL OR daily_request_limit >= 0),
  monthly_request_limit integer CHECK (monthly_request_limit IS NULL OR monthly_request_limit >= 0),
  daily_token_limit bigint CHECK (daily_token_limit IS NULL OR daily_token_limit >= 0),
  monthly_token_limit bigint CHECK (monthly_token_limit IS NULL OR monthly_token_limit >= 0),
  daily_cost_cny_limit numeric(14, 4) CHECK (daily_cost_cny_limit IS NULL OR daily_cost_cny_limit >= 0),
  monthly_cost_cny_limit numeric(14, 4) CHECK (monthly_cost_cny_limit IS NULL OR monthly_cost_cny_limit >= 0),
  note text NOT NULL DEFAULT '',
  updated_by bigint REFERENCES public.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
