ALTER TABLE public.assistant_desktop_devices
  ADD COLUMN IF NOT EXISTS local_python_worker boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS local_python_env jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS setup_python_requested_at timestamptz;

CREATE TABLE IF NOT EXISTS public.assistant_desktop_script_jobs (
  id uuid PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  device_id uuid NOT NULL REFERENCES public.assistant_desktop_devices(id) ON DELETE CASCADE,
  team_run_id uuid,
  step_id text NOT NULL DEFAULT '',
  employee_kind text NOT NULL CHECK (employee_kind IN ('image', 'video', 'custom')),
  script_kind text NOT NULL CHECK (script_kind IN ('retouch_batch', 'video_edit_batch')),
  title text NOT NULL,
  params jsonb NOT NULL,
  status text NOT NULL CHECK (
    status IN (
      'QUEUED',
      'PREPARING_ENV',
      'RUNNING',
      'UPLOADING_PREVIEWS',
      'DONE',
      'FAILED',
      'CANCELED'
    )
  ),
  stage text NOT NULL DEFAULT '等待本机桌面助手领取',
  progress int NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  local_output_dir text NOT NULL DEFAULT '',
  result_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  preview_file_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  error_note text NOT NULL DEFAULT '',
  attempt_id uuid NOT NULL DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz
);

CREATE INDEX IF NOT EXISTS assistant_desktop_script_jobs_device_status_idx
  ON public.assistant_desktop_script_jobs (device_id, status, created_at);

CREATE INDEX IF NOT EXISTS assistant_desktop_script_jobs_run_idx
  ON public.assistant_desktop_script_jobs (team_run_id)
  WHERE team_run_id IS NOT NULL;
