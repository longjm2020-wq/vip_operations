-- 为公司知识库笔记增加自动分类与标签持久化字段（历史笔记将在读取时自动回填，后续新增/编辑自动打标）
ALTER TABLE public.assistant_knowledge_notes
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS tags_locked boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS assistant_knowledge_notes_category_idx
  ON public.assistant_knowledge_notes (user_id, category);
