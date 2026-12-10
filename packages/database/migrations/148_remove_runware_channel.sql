-- 彻底移除 Runware 渠道所有模型：
-- 1. 停用 runware_settings 并清空目录与验证缓存（保留表结构以兼容历史账单审计）；
-- 2. 将 ai_feature_models 中仍绑定到 runware/% 或 runware|% 的功能重置为默认（自动使用已接通算力中转站）；
-- 3. 从工作台超管自定义模型列表 assistant_chat_model_picker 中剔除所有 runware/% 条目。
DO $$
BEGIN
  IF to_regclass('public.runware_settings') IS NOT NULL THEN
    UPDATE public.runware_settings
    SET enabled = false,
        model_catalog = '[]'::jsonb,
        verified_models = '{}'::jsonb,
        verified_at = NULL,
        updated_at = now()
    WHERE id = 1;
  END IF;

  IF to_regclass('public.ai_feature_models') IS NOT NULL THEN
    UPDATE public.ai_feature_models
    SET model_ref = '',
        revision = revision + 1,
        updated_at = now()
    WHERE model_ref LIKE 'runware/%' OR model_ref LIKE 'runware|%';
  END IF;

  IF to_regclass('public.assistant_chat_model_picker') IS NOT NULL THEN
    UPDATE public.assistant_chat_model_picker
    SET allowed_models = COALESCE(
          (
            SELECT jsonb_agg(elem)
            FROM jsonb_array_elements_text(allowed_models) AS elem
            WHERE elem NOT LIKE 'runware/%' AND elem NOT LIKE 'runware|%'
          ),
          '[]'::jsonb
        ),
        configured = CASE
          WHEN configured AND COALESCE(
            (
              SELECT count(*)
              FROM jsonb_array_elements_text(allowed_models) AS elem
              WHERE elem NOT LIKE 'runware/%' AND elem NOT LIKE 'runware|%'
            ),
            0
          ) > 0 THEN true
          ELSE false
        END,
        revision = revision + 1,
        updated_at = now()
    WHERE id = 1;
  END IF;
END $$;
