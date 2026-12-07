ALTER TABLE public.assistant_desktop_devices
  ADD COLUMN IF NOT EXISTS local_folder_picker boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS folder_pick_state jsonb NOT NULL DEFAULT '{}'::jsonb;
