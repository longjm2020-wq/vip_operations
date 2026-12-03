ALTER TABLE public.assistant_voice_settings
  DROP CONSTRAINT IF EXISTS assistant_voice_settings_provider_check,
  ADD CONSTRAINT assistant_voice_settings_provider_check
    CHECK (provider IN ('openrouter', 'qwen', 'bailian'));
