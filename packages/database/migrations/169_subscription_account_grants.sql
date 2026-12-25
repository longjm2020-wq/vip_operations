-- 超级管理员授权个人订阅账号给指定用户使用（仅存授权关系与展示标签，绝不持久化任何 CLI 凭据、Token 或明文）。

ALTER TABLE public.subscription_inference
  ADD COLUMN IF NOT EXISTS ready_profiles uuid[] NOT NULL DEFAULT '{}'::uuid[],
  ADD COLUMN IF NOT EXISTS capabilities jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.subscription_agent_jobs
  ADD COLUMN IF NOT EXISTS caller_user_id bigint;

CREATE TABLE IF NOT EXISTS public.subscription_account_grants (
  id uuid PRIMARY KEY,
  granter_user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  profile_id uuid NOT NULL,
  engine text NOT NULL CHECK (engine IN ('codex', 'antigravity')),
  account_label text NOT NULL DEFAULT '',
  grantee_user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  note text NOT NULL DEFAULT '',
  created_by bigint REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  CONSTRAINT subscription_account_grants_no_self CHECK (granter_user_id <> grantee_user_id),
  CONSTRAINT subscription_account_grants_unique UNIQUE (granter_user_id, profile_id, grantee_user_id)
);

CREATE INDEX IF NOT EXISTS subscription_account_grants_grantee_active_idx
  ON public.subscription_account_grants (grantee_user_id)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS subscription_account_grants_granter_active_idx
  ON public.subscription_account_grants (granter_user_id, profile_id)
  WHERE revoked_at IS NULL;
