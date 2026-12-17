/**
 * 匹配全站款号、货号、商品编码、条码与供应商款式编码标识列，
 * 排除含“款号/条码”字样但实为状态、数量、时间或备注的非编码列。
 */
export function productCodeLabel(label: unknown, key?: unknown) {
  return (
    (typeof key === "string" &&
      /^(?:xutiStyleNo|styleNo|styleCode|productStyleNo|articleNo|barcode|skuCode|productCode|targetCode|sourceSku|mappedCode|supplierStyleNo|supplierStyleCode|supplierStyle|xutiStyle|spuCode|goodsNo|itemNo|vipStyleNo|vipBarcode|vipArticleNo|platformStyleNo|platformBarcode)$/.test(
        key,
      )) ||
    (typeof label === "string" &&
      /^(?:序缇款号|商品款号|唯品会?款号|平台款号|匹配款号|竞品款号|原款号|旧款号|子款号|款号|商品货号|唯品会?货号|款色货号|货号|商品条码|唯品会?条码|平台条码|条码|条形码|网站商品编码|聚水潭原始编码|商品编码|SKU(?:编码)?|供应商款号|供应商款式编码|款式编码|国标码|货号\/款号|款号\/货号)$/i.test(
        label.replace(/\s/g, ""),
      ))
  );
}

/** 清洗编号文本：过滤空白及常见占位符，严格保留前导零与原始格式。 */
export function codeText(value: unknown): string | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const text = String(value);
  return text.trim() &&
    !/^(?:[—–-]+|[•·]+|未填写.*|未填.*|待补充|未维护.*|暂无.*)$/.test(
      text.trim(),
    )
    ? text
    : undefined;
}
