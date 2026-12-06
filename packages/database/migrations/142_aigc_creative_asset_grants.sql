-- 为 AIGC 数字人角色库增加 AI 员工授权表，并新增账号级可复用服饰/道具/场景素材库及其 AI 员工授权表，
-- 让 AI 员工在生图、生视频、脚本分镜等任务中可像公司知识库一样按授权安全引用。

CREATE TABLE IF NOT EXISTS public.digital_human_character_grants (
  user_id bigint NOT NULL,
  character_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  PRIMARY KEY (user_id, character_id, employee_id),
  FOREIGN KEY (character_id)
    REFERENCES public.digital_human_characters(id) ON DELETE CASCADE,
  FOREIGN KEY (employee_id, user_id)
    REFERENCES public.personal_assistant_employees(id, user_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_digital_human_character_grants_employee
  ON public.digital_human_character_grants (user_id, employee_id, character_id);

CREATE TABLE IF NOT EXISTS public.aigc_creative_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('garment', 'prop', 'scene')),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description text NOT NULL DEFAULT '',
  tags text[] NOT NULL DEFAULT '{}',
  image_asset_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_aigc_creative_assets_user_kind_updated
  ON public.aigc_creative_assets (user_id, kind, updated_at DESC);

CREATE TABLE IF NOT EXISTS public.aigc_creative_asset_grants (
  user_id bigint NOT NULL,
  asset_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  PRIMARY KEY (user_id, asset_id, employee_id),
  FOREIGN KEY (asset_id)
    REFERENCES public.aigc_creative_assets(id) ON DELETE CASCADE,
  FOREIGN KEY (employee_id, user_id)
    REFERENCES public.personal_assistant_employees(id, user_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_aigc_creative_asset_grants_employee
  ON public.aigc_creative_asset_grants (user_id, employee_id, asset_id);

CREATE TABLE IF NOT EXISTS public.commerce_bailian_voice_grants (
  user_id bigint NOT NULL,
  voice_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  PRIMARY KEY (user_id, voice_id, employee_id),
  FOREIGN KEY (voice_id)
    REFERENCES public.commerce_bailian_voices(id) ON DELETE CASCADE,
  FOREIGN KEY (employee_id, user_id)
    REFERENCES public.personal_assistant_employees(id, user_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_commerce_bailian_voice_grants_employee
  ON public.commerce_bailian_voice_grants (user_id, employee_id, voice_id);
