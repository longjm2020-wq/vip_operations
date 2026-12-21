-- 为「输入框麦克风听写」(browser_dictation) 自动绑定可用的算力中转站视觉/音频模型。
-- 仅在未绑定 browser_dictation 且未配置阿里云百炼北京语音凭据时生效，绝不覆盖管理员已有配置。
-- 不改变任何默认自动路由池（AiHubMix 仍仅通过 ai_feature_models 显式单模型绑定生效）。
DO $$
DECLARE
  v_existing_ref TEXT;
  v_has_bailian BOOLEAN := false;
  v_target_ref TEXT;
BEGIN
  IF to_regclass('public.ai_feature_models') IS NULL
     OR to_regclass('public.ai_relay_stations') IS NULL THEN
    RETURN;
  END IF;

  SELECT model_ref
    INTO v_existing_ref
    FROM public.ai_feature_models
   WHERE feature_id = 'browser_dictation';

  IF NULLIF(btrim(COALESCE(v_existing_ref, '')), '') IS NOT NULL THEN
    RETURN;
  END IF;

  -- 若已配置阿里云百炼北京语音凭据，则优先走 qwen3-asr-flash，不写入额外绑定
  IF to_regclass('public.aigc_settings') IS NOT NULL THEN
    EXECUTE $q$
      SELECT EXISTS (
        SELECT 1
          FROM public.aigc_settings
         WHERE id = 1
           AND secrets_encrypted IS NOT NULL
           AND btrim(secrets_encrypted) <> ''
           AND (
             COALESCE(config->>'bailianVoiceWorkspaceId', '') ~ '^(ws|llm)-[a-z0-9]{8,60}$'
             OR COALESCE(config->>'bailianWorkspaceId', '') ~ '^(ws|llm)-[a-z0-9]{8,60}$'
           )
      )
    $q$ INTO v_has_bailian;
  END IF;

  IF NOT v_has_bailian AND to_regclass('public.assistant_realtime_settings') IS NOT NULL THEN
    EXECUTE $q$
      SELECT EXISTS (
        SELECT 1
          FROM public.assistant_realtime_settings
         WHERE id = 1
           AND qwen_api_key_encrypted IS NOT NULL
           AND btrim(qwen_api_key_encrypted) <> ''
           AND COALESCE(qwen_workspace_id, '') ~ '^(ws|llm)-[a-z0-9]{8,60}$'
      )
    $q$ INTO v_has_bailian;
  END IF;

  IF v_has_bailian THEN
    RETURN;
  END IF;

  SELECT 'relay/' || s.id::text || '/' || btrim(m->>'model')
    INTO v_target_ref
    FROM public.ai_relay_stations s
    CROSS JOIN LATERAL jsonb_array_elements(s.models_snapshot) AS m
   WHERE s.enabled = true
     AND s.api_key_encrypted IS NOT NULL
     AND btrim(s.api_key_encrypted) <> ''
     AND jsonb_typeof(s.models_snapshot) = 'array'
     AND m->>'category' = 'chat'
     AND COALESCE(NULLIF(m->>'available', '')::boolean, true) = true
     AND COALESCE(NULLIF(m->>'vision', '')::boolean, false) = true
     AND NULLIF(btrim(m->>'model'), '') IS NOT NULL
     AND (
       lower(s.base_url) !~ '^https?://(www\.|console\.)?aihubmix\.com(/|$|:)'
       OR lower(btrim(m->>'model')) IN (
         'gemini-4-neon',
         'gemini-helium',
         'gpt-6.2-sol',
         'gpt-6.3-astra'
       )
     )
   ORDER BY
     CASE
       WHEN lower(btrim(m->>'model')) LIKE '%gemini-4-argon%' THEN 1
       WHEN lower(btrim(m->>'model')) LIKE '%gemini-4-helium%' THEN 2
       WHEN lower(btrim(m->>'model')) ~ 'gemini-3.*flash' THEN 3
       WHEN lower(btrim(m->>'model')) LIKE '%gemini-2.5-flash%' THEN 4
       WHEN lower(btrim(m->>'model')) LIKE '%gemini%' THEN 5
       WHEN lower(btrim(m->>'model')) ~ '(gpt-4o-audio|gpt)' THEN 6
       ELSE 7
     END ASC,
     CASE
       WHEN COALESCE(s.probe_stats->(btrim(m->>'model'))->>'verifiedAt', '') <> '' THEN 0
       ELSE 1
     END ASC,
     s.updated_at DESC,
     s.id ASC,
     btrim(m->>'model') ASC
   LIMIT 1;

  IF v_target_ref IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO public.ai_feature_models (feature_id, model_ref, revision, updated_at)
  VALUES ('browser_dictation', v_target_ref, 1, now())
  ON CONFLICT (feature_id) DO UPDATE
    SET model_ref = EXCLUDED.model_ref,
        revision = public.ai_feature_models.revision + 1,
        updated_at = now()
    WHERE btrim(COALESCE(public.ai_feature_models.model_ref, '')) = '';
END
$$;
