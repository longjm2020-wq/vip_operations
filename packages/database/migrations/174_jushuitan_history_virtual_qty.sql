-- 为聚水潭每日库存历史表补充「虚拟库存数」（virtual_qty），并更新发布触发函数与幂等回填。
ALTER TABLE jushuitan_inventory_history_records
  ADD COLUMN IF NOT EXISTS virtual_qty bigint;

CREATE OR REPLACE FUNCTION publish_jushuitan_inventory_history(target_run uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
 source jushuitan_inventory_runs%ROWTYPE;
 day_date date;
 accepted integer;
BEGIN
 SELECT * INTO source FROM jushuitan_inventory_runs WHERE id=target_run AND status='COMPLETE' AND finished_at IS NOT NULL;
 IF NOT FOUND OR source.received_count=0 THEN RETURN; END IF;
 IF (SELECT count(*) FROM jushuitan_inventory_snapshots WHERE run_id=target_run)<>source.received_count THEN RETURN; END IF;
 day_date := (source.finished_at AT TIME ZONE 'Asia/Shanghai')::date;
 INSERT INTO jushuitan_inventory_history_days(business_date,warehouse_name,run_id,captured_at,record_count)
 VALUES(day_date,source.warehouse_name,source.id,source.finished_at,source.received_count)
 ON CONFLICT(business_date,warehouse_name) DO UPDATE SET
  run_id=excluded.run_id,captured_at=excluded.captured_at,record_count=excluded.record_count
 WHERE (excluded.captured_at,excluded.run_id)>(jushuitan_inventory_history_days.captured_at,jushuitan_inventory_history_days.run_id);
 GET DIAGNOSTICS accepted=ROW_COUNT;
 IF accepted=0 THEN RETURN; END IF;
 DELETE FROM jushuitan_inventory_history_records WHERE business_date=day_date AND warehouse_name=source.warehouse_name;
 INSERT INTO jushuitan_inventory_history_records(business_date,warehouse_name,sku_code,sku_id,
  physical_qty,reserved_qty,in_transit_qty,transfer_transit_qty,incoming_qty,return_qty,virtual_qty)
 SELECT day_date,source.warehouse_name,r.sku_code,s.id,r.physical_qty,r.reserved_qty,
  r.in_transit_qty,r.transfer_transit_qty,r.incoming_qty,r.return_qty,r.virtual_qty
 FROM jushuitan_inventory_snapshots r LEFT JOIN skus s ON s.sku_code=r.sku_code WHERE r.run_id=source.id;
END $$;

UPDATE jushuitan_inventory_history_records hr
SET virtual_qty = snap.virtual_qty
FROM jushuitan_inventory_history_days d
JOIN jushuitan_inventory_snapshots snap ON snap.run_id = d.run_id
WHERE hr.business_date = d.business_date
  AND hr.warehouse_name = d.warehouse_name
  AND hr.sku_code = snap.sku_code
  AND hr.virtual_qty IS NULL
  AND snap.virtual_qty IS NOT NULL;
