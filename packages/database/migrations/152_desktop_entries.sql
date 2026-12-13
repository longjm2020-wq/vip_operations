-- Only clients that advertise the restricted file-plan runner may receive these tasks.
ALTER TABLE assistant_desktop_devices
  ADD COLUMN desktop_entries boolean NOT NULL DEFAULT false;

ALTER TABLE assistant_desktop_tasks
  DROP CONSTRAINT assistant_desktop_tasks_native_action_check,
  DROP CONSTRAINT assistant_desktop_tasks_folder_plan_check,
  DROP CONSTRAINT assistant_desktop_tasks_folder_steps_check,
  ADD CONSTRAINT assistant_desktop_tasks_native_action_check CHECK (native_action IN (
    'open_notepad', 'focus_notepad', 'type_notepad', 'copy_finder_files', 'create_desktop_entries',
    'create_desktop_folders', 'create_folder_notes', 'create_folders_with_notes', 'copy_folder_attachment', 'copy_folder_attachments', 'create_folders_with_attachments'
  )),
  ADD CONSTRAINT assistant_desktop_tasks_folder_plan_check CHECK (
    (folder_creation IS NOT NULL) = coalesce(
      native_action IN ('create_desktop_entries', 'create_desktop_folders', 'create_folder_notes', 'create_folders_with_notes', 'copy_folder_attachment', 'copy_folder_attachments', 'create_folders_with_attachments'), false
    )
    AND (folder_creation IS NULL OR (
      NOT file_copy_flow AND NOT browser_only AND previous_task_id IS NULL
      AND jsonb_typeof(folder_creation) = 'object'
      AND coalesce(jsonb_typeof(folder_creation->'parentName') = 'string', false)
      AND CASE WHEN native_action='create_desktop_entries' THEN
        model_ref IS NULL AND NOT (folder_creation ? 'folderNames')
        AND coalesce(jsonb_typeof(folder_creation->'createParent')='boolean',false)
        AND (folder_creation->>'createParent'<>'true' OR length(folder_creation->>'parentName')>0)
        AND CASE WHEN jsonb_typeof(folder_creation->'textFileNames')='array'
          THEN jsonb_array_length(folder_creation->'textFileNames') BETWEEN
            (CASE WHEN folder_creation->>'createParent'='true' THEN 0 ELSE 1 END) AND 100
          ELSE false END
      WHEN jsonb_typeof(folder_creation->'folderNames') = 'array'
        THEN jsonb_array_length(folder_creation->'folderNames') BETWEEN 1 AND 100
      ELSE false END
    ))
  ),
  ADD CONSTRAINT assistant_desktop_tasks_folder_steps_check CHECK (
    CASE native_action
      WHEN 'create_desktop_entries' THEN folder_steps IS NOT NULL AND folder_steps = '["ensure_desktop_entries","verify"]'::jsonb
      WHEN 'create_desktop_folders' THEN folder_steps IS NULL OR folder_steps = '["ensure_directories","verify"]'::jsonb
      WHEN 'create_folder_notes' THEN folder_steps IS NULL OR folder_steps = '["ensure_same_name_text","verify"]'::jsonb
      WHEN 'create_folders_with_notes' THEN folder_steps IS NOT NULL AND folder_steps = '["ensure_directories","ensure_same_name_text","verify"]'::jsonb
      WHEN 'copy_folder_attachment' THEN folder_steps IS NOT NULL AND folder_steps = '["copy_attachment","verify"]'::jsonb
      WHEN 'copy_folder_attachments' THEN folder_steps IS NOT NULL AND folder_steps = '["copy_attachments","verify"]'::jsonb
      WHEN 'create_folders_with_attachments' THEN folder_steps IS NOT NULL AND folder_steps = '["ensure_directories","copy_attachments","verify"]'::jsonb
      ELSE folder_steps IS NULL
    END
  );
