export const MAX_DETAIL_MODULES = 80;
export const isMainImageModule = module => module.id.startsWith("MAIN-") || module.type === "main";

export function requestedMainImageCount(project) {
  const count = project.mainImageCount ?? project.modules?.filter(isMainImageModule).length;
  return Number.isInteger(count) && count > 0 ? Math.min(count, MAX_DETAIL_MODULES) : 5;
}

/** 高定默认主图机位分配池（前 5 张为核心标准配置，后续为平台扩展池） */
const presets = [
  ["产品中景正面图", "front", "medium"],
  ["产品中景侧面图", "side", "medium"],
  ["产品中景背面图", "back", "medium"],
  ["产品全景正面图", "front", "full"],
  ["产品多角度细节特写 4 宫格图", "multi", "closeup"],
  ["纯白底 / 浅灰底标准货架图", "front", "full"],
  ["核心卖点信息图", "custom", "medium"],
  ["强氛围感场景图 / 礼盒陈列图", "custom", "full"],
  ["材质工艺微距对比图", "multi", "closeup"],
];
function newMainImage(index) {
  const [name, angle, shotSize] = presets[index - 1] || [`主图 ${index}`, "custom", "medium"];
  return {
    id: `MAIN-${String(index).padStart(3, "0")}`, name, type: "main", enabled: true, required: false,
    content: { headline: "", subheadline: "", body: "", data_blocks: [] },
    layout: { template: "editorial", text_position: "auto", image_position: "center", whitespace_level: "medium", grid: null },
    shot: { shot_size: shotSize, angle, pose: "", camera_notes: "" },
    asset_bindings: { brand_asset_ids: [], person_asset_ids: [], product_asset_ids: [], scene_asset_ids: [] },
    locks: { product_truth: true, person_truth: true, brand_rules: true },
    prompt_overrides: { positive: "", negative: "" }, trigger_tags: [],
  };
}

export function resizeMainImages(modules, count) {
  if (!Number.isInteger(count) || count < 1 || count > MAX_DETAIL_MODULES) throw new Error("主图数量须为 1–80 的整数");
  const current = modules.filter(isMainImageModule);
  if (current.length === count) return modules;
  const retained = new Set(current.slice(0, count).map(module => module.id));
  const next = modules.filter(module => !isMainImageModule(module) || retained.has(module.id));
  const used = new Set(modules.map(module => module.id));
  let number = 1;
  for (let index = current.length; index < count; index++) {
    while (used.has(`MAIN-${String(number).padStart(3, "0")}`)) number++;
    const added = newMainImage(number++);
    used.add(added.id);
    const lastMain = next.findLastIndex(isMainImageModule);
    next.splice(lastMain < 0 ? next.length : lastMain + 1, 0, added);
  }
  return next;
}
