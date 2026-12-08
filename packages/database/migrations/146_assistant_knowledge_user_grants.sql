-- 超级管理员跨账号保密授权知识库笔记表：
-- 被授权账号仅在知识库列表中可见标题/分类/标签，详情与版本内容严格保密，但该账号下的在职 AI 员工可内部检索引用。
CREATE TABLE IF NOT EXISTS public.assistant_knowledge_user_grants (
  owner_user_id bigint NOT NULL,
  note_id uuid NOT NULL,
  grantee_user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  granted_by bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_user_id, note_id, grantee_user_id),
  FOREIGN KEY (owner_user_id, note_id) REFERENCES public.assistant_knowledge_notes(user_id, id) ON DELETE CASCADE,
  CHECK (owner_user_id <> grantee_user_id)
);

CREATE INDEX IF NOT EXISTS assistant_knowledge_user_grants_grantee_idx
  ON public.assistant_knowledge_user_grants (grantee_user_id, note_id);
