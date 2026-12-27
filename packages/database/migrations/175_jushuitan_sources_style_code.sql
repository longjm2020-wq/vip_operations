-- 为聚水潭匹配来源明细记录保存原始款式编码，用于区分标准款号与连字符/别名来源。
ALTER TABLE jushuitan_inventory_sources
  ADD COLUMN IF NOT EXISTS style_code text NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS jushuitan_sources_run_target
  ON jushuitan_inventory_sources(run_id, target_code);
