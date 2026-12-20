-- Phase 3：短剧工业化生产中台（剧集圣经 + 分集管理 + 审片看板 + 尾帧接力）
CREATE TABLE IF NOT EXISTS public.drama_series (
  id uuid PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  title text NOT NULL,
  genre text NOT NULL DEFAULT '都市情感',
  aspect_ratio text NOT NULL DEFAULT '9:16',
  visual_style text NOT NULL DEFAULT '电影写实',
  logline text NOT NULL DEFAULT '',
  bible jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'draft',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_drama_series_user_updated
  ON public.drama_series (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS public.drama_episodes (
  id uuid PRIMARY KEY,
  series_id uuid NOT NULL REFERENCES public.drama_series(id) ON DELETE CASCADE,
  user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  episode_no int NOT NULL CHECK (episode_no >= 1),
  title text NOT NULL,
  synopsis text NOT NULL DEFAULT '',
  script_text text NOT NULL DEFAULT '',
  continuity_notes text NOT NULL DEFAULT '',
  workflow_id uuid,
  shots jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'draft',
  output_asset_id uuid,
  estimated_cost_cny numeric(10, 2) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (series_id, episode_no)
);

CREATE INDEX IF NOT EXISTS idx_drama_episodes_series_no
  ON public.drama_episodes (series_id, episode_no ASC);
