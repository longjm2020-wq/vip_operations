-- Phase 2-C：为服装口播视频表增加商业混剪模板字段（向后兼容默认值）
ALTER TABLE public.commerce_videos
  ADD COLUMN IF NOT EXISTS render_template text NOT NULL DEFAULT 'dynamic_broll';
