-- 记录每次聚水潭同步中未匹配到网站商品的聚水潭原始库存行，以及页面显示条数与表格实际条数差异备注，
-- 支持「能匹配上的先匹配发布，未匹配到的生成可下载表格」全量核对闭环。
CREATE TABLE IF NOT EXISTS jushuitan_inventory_unmatched_sources (
  run_id uuid NOT NULL REFERENCES jushuitan_inventory_runs(id) ON DELETE CASCADE,
  source_sku text NOT NULL,
  style_code text NOT NULL DEFAULT '',
  mapped_code text NOT NULL DEFAULT '',
  color_size text NOT NULL DEFAULT '',
  quantities jsonb NOT NULL,
  PRIMARY KEY(run_id, source_sku)
);

CREATE INDEX IF NOT EXISTS jushuitan_unmatched_sources_run_style
  ON jushuitan_inventory_unmatched_sources(run_id, style_code, source_sku);

ALTER TABLE jushuitan_inventory_runs
  ADD COLUMN IF NOT EXISTS unmatched_source_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS count_mismatch_note text NOT NULL DEFAULT '';
