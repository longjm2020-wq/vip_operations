export type GoalSheet = {
  name: string;
  headers: string[];
  rows: string[][];
  label: number;
  metrics: number[];
};
export function chartNumber(value: string) {
  const text = value
    ?.trim()
    .replace(/^[¥￥$]\s*/, "")
    .replace(/％$/, "%");
  if (!text || !/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?%?$/.test(text))
    return null;
  const n = Number(text.replace(/[,%]/g, ""));
  return Number.isFinite(n) ? n : null;
}

export function goalSheet(name: string, data: string[][]): GoalSheet | null {
  const start = data.findIndex(
    (row) => row.filter((v) => v?.trim()).length >= 2,
  );
  if (start < 0) return null;
  const headers = Array.from(
    data[start],
    (v, i) => v?.trim() || "列 " + (i + 1),
  );
  const rows = data
    .slice(start + 1)
    .filter(
      (r) =>
        r.some((v) => v?.trim()) &&
        !r.some((v) =>
          /^(合计|小计|总计|全年合计|汇总|total)$/i.test(v?.trim()),
        ),
    );
  if (!rows.length) return null;
  const date = headers.findIndex((h) =>
    /周次|周序|自然周|周期|月份|日期|时间|星期|季度|week|date|month/i.test(h),
  );
  const label =
    date >= 0
      ? date
      : Math.max(
          0,
          headers.findIndex((h) => /名称|品类|款号|商品|渠道|项目/.test(h)),
        );
  const metrics = headers.flatMap((header, i) => {
    if (
      i === label ||
      /编号|序号|编码|款号|货号|条码|时间|日期|^年$|^月$|^周$|^id$|^sku$/i.test(
        header,
      )
    )
      return [];
    const samples = rows
      .map((r) => r[i])
      .filter((v) => chartNumber(v) !== null);
    if (
      samples.length < 2 ||
      (samples.some((v) => /[%％]$/.test(v)) &&
        !samples.every((v) => /[%％]$/.test(v)))
    )
      return [];
    return [i];
  });
  const rank = (i: number) =>
    /GMV|销售额|成交额|销售目标/i.test(headers[i]) ? 0 : 1;
  metrics.sort((a, b) => rank(a) - rank(b));
  return { name, headers, rows, metrics, label };
}
