-- 桌面副驾（Freefall / Skydive / UFO2 / OmniParser 融合）执行模式与设备能力扩展
ALTER TABLE public.assistant_desktop_tasks
  ADD COLUMN IF NOT EXISTS execution_mode text NOT NULL DEFAULT 'drive';

ALTER TABLE public.assistant_desktop_tasks
  ADD COLUMN IF NOT EXISTS copilot_summary jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.assistant_desktop_devices
  ADD COLUMN IF NOT EXISTS copilot_capable boolean NOT NULL DEFAULT false;

ALTER TABLE public.assistant_desktop_devices
  ADD COLUMN IF NOT EXISTS som_capable boolean NOT NULL DEFAULT false;

ALTER TABLE public.assistant_desktop_devices
  ADD COLUMN IF NOT EXISTS guide_overlay_capable boolean NOT NULL DEFAULT false;
