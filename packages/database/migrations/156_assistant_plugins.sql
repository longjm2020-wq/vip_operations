-- 个人助理插件配置（Computer Use 应用白名单、Browser 多浏览器表面策略与生命周期确定性钩子）
CREATE TABLE IF NOT EXISTS public.personal_assistant_plugin_settings (
  user_id bigint PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  computer_use_enabled boolean NOT NULL DEFAULT true,
  allowed_apps jsonb NOT NULL DEFAULT '[]'::jsonb,
  confirm_sensitive_actions boolean NOT NULL DEFAULT true,
  allow_occluded_capture boolean NOT NULL DEFAULT true,
  browser_enabled boolean NOT NULL DEFAULT true,
  preferred_browser_surface text NOT NULL DEFAULT 'auto'
    CHECK (preferred_browser_surface IN ('auto', 'in_app', 'chrome', 'edge', 'brave', 'opera', 'vivaldi')),
  prefer_api_over_browser boolean NOT NULL DEFAULT true,
  strict_explicit_browser boolean NOT NULL DEFAULT true,
  hooks jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
