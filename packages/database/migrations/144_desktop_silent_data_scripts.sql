-- 允许全员调用本机静默通用数据/文件脚本（silent_data_batch），彻底实现 0 Token 本地静默处理与三通道并发
DO $$
DECLARE
  rec record;
BEGIN
  FOR rec IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.assistant_desktop_script_jobs'::regclass
      AND contype = 'c'
      AND (
        pg_get_constraintdef(oid) LIKE '%script_kind%'
        OR pg_get_constraintdef(oid) LIKE '%employee_kind%'
      )
  LOOP
    EXECUTE format('ALTER TABLE public.assistant_desktop_script_jobs DROP CONSTRAINT %I', rec.conname);
  END LOOP;
END $$;

ALTER TABLE public.assistant_desktop_script_jobs
  ADD CONSTRAINT assistant_desktop_script_jobs_employee_kind_check
  CHECK (employee_kind IN ('image', 'video', 'writing', 'research', 'review', 'custom'));

ALTER TABLE public.assistant_desktop_script_jobs
  ADD CONSTRAINT assistant_desktop_script_jobs_script_kind_check
  CHECK (script_kind IN ('retouch_batch', 'video_edit_batch', 'silent_data_batch'));
