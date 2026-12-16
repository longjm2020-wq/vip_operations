-- 唯品会运营三模块互通：每日销量与库存监控配置、分级强提醒记录、智能补货执行跟踪表。

CREATE TABLE IF NOT EXISTS vip_monitoring_settings (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled boolean NOT NULL DEFAULT true,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  webhook_channels jsonb NOT NULL DEFAULT '[]'::jsonb,
  last_scan_at timestamptz,
  last_digest_date date,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_by bigint REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO vip_monitoring_settings (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS vip_monitoring_alerts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  alert_key text NOT NULL UNIQUE,
  severity text NOT NULL CHECK (severity IN ('P0', 'P1', 'P2')),
  alert_type text NOT NULL CHECK (
    alert_type IN (
      'STOCKOUT_URGENT',
      'SALES_SPIKE',
      'DECISION_BLOCKED',
      'SALES_DROP',
      'BROKEN_SIZE',
      'HIGH_RETURN',
      'OVERSTOCK'
    )
  ),
  style_no text NOT NULL,
  title text NOT NULL,
  summary text NOT NULL,
  metrics jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'OPEN' CHECK (
    status IN ('OPEN', 'ACKNOWLEDGED', 'SNOOZED', 'RESOLVED')
  ),
  snoozed_until timestamptz,
  action_note text NOT NULL DEFAULT '',
  resolved_reason text NOT NULL DEFAULT '',
  first_triggered_at timestamptz NOT NULL DEFAULT now(),
  last_triggered_at timestamptz NOT NULL DEFAULT now(),
  last_notified_at timestamptz,
  handled_by bigint REFERENCES users(id),
  handled_by_name text,
  handled_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_vip_monitoring_alerts_status_severity
  ON vip_monitoring_alerts (status, severity, last_triggered_at DESC);

CREATE INDEX IF NOT EXISTS idx_vip_monitoring_alerts_style
  ON vip_monitoring_alerts (upper(btrim(style_no)));

CREATE TABLE IF NOT EXISTS vip_replenishment_orders (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  style_no text NOT NULL,
  action_type text NOT NULL CHECK (action_type IN ('ORDERED', 'DEFERRED')),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (
    status IN ('ACTIVE', 'ARRIVED', 'CANCELLED')
  ),
  total_qty integer NOT NULL DEFAULT 0 CHECK (total_qty >= 0),
  sku_items jsonb NOT NULL DEFAULT '[]'::jsonb,
  expected_arrival_date date,
  defer_until date,
  note text NOT NULL DEFAULT '',
  created_by bigint NOT NULL REFERENCES users(id),
  created_by_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_vip_replenishment_orders_style_status
  ON vip_replenishment_orders (upper(btrim(style_no)), status, created_at DESC);
