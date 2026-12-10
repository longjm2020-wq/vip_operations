-- 工作台对话模型下拉列表配置表（仅超级管理员可修改）
-- configured = false 时沿用默认展示规则（展示已接通的非 Runware 多模态模型）；
-- configured = true 时严格按 allowed_models 数组中的模型 ID 及顺序展示（仅展示当前已接通模型）。
CREATE TABLE IF NOT EXISTS public.assistant_chat_model_picker (
  id integer PRIMARY KEY CHECK (id = 1),
  configured boolean NOT NULL DEFAULT false,
  allowed_models jsonb NOT NULL DEFAULT '[]'::jsonb,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_by bigint REFERENCES public.users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.assistant_chat_model_picker(id, configured, allowed_models)
VALUES (1, false, '[]'::jsonb)
ON CONFLICT (id) DO NOTHING;
