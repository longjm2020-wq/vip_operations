-- 扩展个人助理后台任务类型，支持音频输出（generate_audio）任务入队与并发执行
ALTER TABLE public.personal_assistant_jobs
  DROP CONSTRAINT IF EXISTS personal_assistant_jobs_kind_check;

ALTER TABLE public.personal_assistant_jobs
  ADD CONSTRAINT personal_assistant_jobs_kind_check
  CHECK (kind IN ('document', 'image', 'video', 'audio'));
