/** 详情页与主图默认宽高比（含 16:9 多视角产品解析图） */
export const DEFAULT_DETAIL_RATIOS = Object.freeze({
  parse_sheet: "16:9",
  detail_page: "9:16",
  main_image: "1:1",
});

export function detailOutputRatio(project, type) {
  return project.outputRatios?.[type] ?? DEFAULT_DETAIL_RATIOS[type];
}
