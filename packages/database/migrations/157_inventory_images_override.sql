-- 允许通过「批量导入库存图片（货号+图片URL）」明确导入更新的图片优先于唯品会/罗盘同步图展示。
-- 若导入的外链图片加载失败，前端仍按来源顺序自动回退到平台图或档案图。
ALTER TABLE inventory_images
  ADD COLUMN IF NOT EXISTS override_platform BOOLEAN NOT NULL DEFAULT false;
