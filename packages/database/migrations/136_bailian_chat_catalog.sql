ALTER TABLE public.bailian_chat_settings
  ADD COLUMN IF NOT EXISTS model_catalog jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS catalog_at timestamptz,
  ADD COLUMN IF NOT EXISTS verified_models jsonb NOT NULL DEFAULT '{}'::jsonb;
