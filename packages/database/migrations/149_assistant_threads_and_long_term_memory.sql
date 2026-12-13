-- 持久化小序多会话档案及滚动会话摘要，使任意历史对话切换后都能完整延续上下文并跨设备同步。
CREATE TABLE IF NOT EXISTS public.personal_assistant_threads (
  id UUID NOT NULL,
  user_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT '新对话',
  summary TEXT NOT NULL DEFAULT '',
  summarized_count INTEGER NOT NULL DEFAULT 0 CHECK (summarized_count >= 0),
  messages JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, id)
);

CREATE INDEX IF NOT EXISTS personal_assistant_threads_user_updated
  ON public.personal_assistant_threads (user_id, updated_at DESC);

ALTER TABLE public.personal_assistant_conversations
  ADD COLUMN IF NOT EXISTS active_thread_id UUID,
  ADD COLUMN IF NOT EXISTS summary TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS summarized_count INTEGER NOT NULL DEFAULT 0;
