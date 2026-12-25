-- v1.23.0 L0 系统级零识屏媒体控制能力标记与 native_action CHECK 约束扩展
ALTER TABLE public.assistant_desktop_devices
  ADD COLUMN IF NOT EXISTS media_controls boolean NOT NULL DEFAULT false;

ALTER TABLE public.assistant_desktop_tasks
  DROP CONSTRAINT IF EXISTS assistant_desktop_tasks_native_action_check;

ALTER TABLE public.assistant_desktop_tasks
  ADD CONSTRAINT assistant_desktop_tasks_native_action_check CHECK (native_action IN (
    'open_notepad', 'focus_notepad', 'type_notepad', 'copy_finder_files', 'create_desktop_entries',
    'create_desktop_folders', 'create_folder_notes', 'create_folders_with_notes', 'copy_folder_attachment',
    'copy_folder_attachments', 'create_folders_with_attachments',
    'media_play_pause', 'media_next', 'media_prev', 'volume_mute', 'volume_up', 'volume_down'
  ));
