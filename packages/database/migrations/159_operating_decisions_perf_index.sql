-- 加速「经营决策」与款号 360° 诊断按款号查询罗盘销售明细，消除 compass_records 全表扫描
CREATE INDEX IF NOT EXISTS compass_records_import_style_key_date
  ON public.compass_records (import_id, upper(btrim(style_no)), business_date);

CREATE INDEX IF NOT EXISTS product_operating_decisions_table_row_idx
  ON public.product_operating_decisions (table_id, row_id);
