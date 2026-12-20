-- CLI 命令库二期 P0 底座：持久化工作区目录授权、统一执行审计日志与本机脚本服务端授权根路径列

ALTER TABLE public.assistant_desktop_script_jobs
  ADD COLUMN IF NOT EXISTS workspace_grant_root text NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS public.assistant_desktop_workspace_grants (
  id uuid PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  device_id uuid NOT NULL REFERENCES public.assistant_desktop_devices(id) ON DELETE CASCADE,
  root_path text NOT NULL,
  normalized_root text NOT NULL,
  label text NOT NULL DEFAULT '',
  access_mode text NOT NULL CHECK (access_mode IN ('read_only', 'copy_to_subdir', 'read_write')),
  allowed_employee_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  allowed_commands text[] NOT NULL DEFAULT '{}'::text[],
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS assistant_desktop_workspace_grants_user_dev_idx
  ON public.assistant_desktop_workspace_grants (user_id, device_id)
  WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS public.assistant_cli_executions (
  id uuid PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  caller_type text NOT NULL CHECK (caller_type IN ('web_cli', 'ai_employee', 'external_cli')),
  employee_id uuid,
  team_run_id uuid,
  step_id text NOT NULL DEFAULT '',
  command_id text NOT NULL,
  raw_command text NOT NULL DEFAULT '',
  sanitized_params jsonb NOT NULL DEFAULT '{}'::jsonb,
  device_id uuid,
  workspace_grant_id uuid REFERENCES public.assistant_desktop_workspace_grants(id) ON DELETE SET NULL,
  local_script_job_id uuid REFERENCES public.assistant_desktop_script_jobs(id) ON DELETE SET NULL,
  status text NOT NULL CHECK (
    status IN ('QUEUED', 'RUNNING', 'DONE', 'FAILED', 'DENIED', 'APPROVAL_REQUIRED', 'CANCELED')
  ),
  duration_ms int CHECK (duration_ms IS NULL OR duration_ms >= 0),
  result_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  artifact_file_id uuid,
  error_code text NOT NULL DEFAULT '',
  error_note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

CREATE INDEX IF NOT EXISTS assistant_cli_executions_user_time_idx
  ON public.assistant_cli_executions (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS assistant_cli_executions_run_idx
  ON public.assistant_cli_executions (team_run_id)
  WHERE team_run_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS assistant_cli_executions_script_job_idx
  ON public.assistant_cli_executions (local_script_job_id)
  WHERE local_script_job_id IS NOT NULL;
