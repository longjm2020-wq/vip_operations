-- 记录每次 AI 模型调用实际命中的 Prompt Cache 令牌数，用于统计缓存命中率与降费监控
ALTER TABLE public.ai_model_usage
  ADD COLUMN IF NOT EXISTS cached_tokens numeric
  CHECK (cached_tokens IS NULL OR cached_tokens >= 0);
