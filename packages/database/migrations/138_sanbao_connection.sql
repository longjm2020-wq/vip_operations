CREATE TABLE IF NOT EXISTS public.sanbao_settings (
  id int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled boolean NOT NULL DEFAULT false,
  api_key_encrypted text,
  verified_at timestamptz,
  catalog_at timestamptz,
  model_catalog jsonb NOT NULL DEFAULT '[]'::jsonb,
  account_info jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_note text NOT NULL DEFAULT '',
  version int NOT NULL DEFAULT 0,
  updated_by bigint,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.sanbao_settings (id) VALUES (1) ON CONFLICT DO NOTHING;
