import type { Item } from "./api.js";

export type WorkProjectGroup = {
  groupKey: string;
  projectId: string | null;
  title: string;
  items: Item[];
  cover: Item | undefined;
  totalCount: number;
  detailCount: number;
  mainImageCount: number;
  videoCount: number;
  digitalCount: number;
  allFavorited: boolean;
  hasFavorited: boolean;
  updatedAt: string;
  categoryLabel: string;
  summaryText: string;
  canOpenProject: boolean;
  openKind: "detail" | "video" | "digital" | "talk-video" | null;
  hasVideo: boolean;
};

export function isImageFile(file?: Item) {
  return Boolean(
    file?.mime?.startsWith("image/") ||
      /\.(png|jpg|jpeg|webp)$/i.test(file?.name || ""),
  );
}

export function isVideoFile(file?: Item) {
  return Boolean(
    /video|\.mp4|\.webm|\.mov/i.test(`${file?.mime || ""} ${file?.name || ""}`),
  );
}

export function workCategory(work: Item): string {
  return work.category || "video";
}

export function workPrimaryFile(work: Item): Item | undefined {
  return work.cover || work.images?.[0] || work.videos?.[0];
}

function isParseSheet(work: Item): boolean {
  return String(work.moduleId || "").toUpperCase() === "DP-00";
}

/** 计算项目内单张作品的排序权重：首屏 DP-01 最前，其次其余详情屏、主图，解析图 DP-00 靠后 */
function moduleOrderWeight(work: Item): number {
  const id = String(work.moduleId || "").toUpperCase();
  const cat = workCategory(work);
  if (id === "DP-01") return 1;
  if (id.startsWith("DP-") && id !== "DP-00") return 2;
  if (cat === "detail_page" && !isParseSheet(work)) return 3;
  if (id.startsWith("MAIN-") || cat === "main_image") return 4;
  if (isParseSheet(work)) return 6;
  return 5;
}

export function shortItemTitle(work: Item, projectTitle: string): string {
  const raw = String(work.title || work.sourceProjectName || "未命名作品").trim();
  const prefix = `${projectTitle} · `;
  if (projectTitle && raw.startsWith(prefix)) {
    return raw.slice(prefix.length).trim() || raw;
  }
  const idx = raw.indexOf(" · ");
  if (idx > 0 && raw.slice(0, idx) === String(work.sourceProjectName || "")) {
    return raw.slice(idx + 3).trim() || raw;
  }
  return raw;
}

/** 从作品列表中推导可展示的项目名称 */
function resolveGroupTitle(items: Item[], projectMeta?: Item): string {
  if (projectMeta?.name) return String(projectMeta.name);
  const named = items.find((item) => item.sourceProjectName);
  if (named?.sourceProjectName) return String(named.sourceProjectName);
  const firstTitle = String(items[0]?.title || "未命名作品").trim();
  if (items.length === 1) return firstTitle;
  const sep = firstTitle.indexOf(" · ");
  return sep > 0 ? firstTitle.slice(0, sep).trim() : firstTitle;
}

function buildCategoryLabel(stats: {
  detailCount: number;
  mainImageCount: number;
  videoCount: number;
  digitalCount: number;
}): string {
  const tags: string[] = [];
  if (stats.detailCount > 0) tags.push("详情页");
  if (stats.mainImageCount > 0) tags.push("主图");
  if (stats.videoCount > 0) tags.push("短视频");
  if (stats.digitalCount > 0) tags.push("数字人");
  return tags.slice(0, 2).join(" · ") || "作品";
}

function buildSummaryText(stats: {
  detailCount: number;
  mainImageCount: number;
  videoCount: number;
  digitalCount: number;
}): string {
  const parts: string[] = [];
  if (stats.detailCount > 0) parts.push(`详情页 ${stats.detailCount}`);
  if (stats.mainImageCount > 0) parts.push(`主图 ${stats.mainImageCount}`);
  if (stats.videoCount > 0) parts.push(`短视频 ${stats.videoCount}`);
  if (stats.digitalCount > 0) parts.push(`数字人 ${stats.digitalCount}`);
  return parts.join(" · ");
}

/**
 * 将平铺的作品列表按项目分组聚合，确保「1 个项目 = 1 张作品集卡片」。
 * 兼容早期未写入 projectId 的独立作品（各自保留为独立卡片）。
 */
export function groupWorksByProject(
  works: Item[],
  options: {
    filter: string;
    search: string;
    trash: boolean;
    projectsIndex?: Map<string, Item>;
  },
): WorkProjectGroup[] {
  const { filter, search, trash, projectsIndex } = options;
  const keyword = search.trim().toLowerCase();

  const filtered = (works || [])
    .filter((w) => Boolean(w.deletedAt) === trash)
    .filter((w) => {
      const cat = workCategory(w);
      return filter === "all" || cat === filter;
    });

  const buckets = new Map<string, { projectId: string | null; items: Item[] }>();
  for (const work of filtered) {
    const pid =
      typeof work.projectId === "string" && work.projectId.trim()
        ? work.projectId.trim()
        : null;
    const groupKey = pid
      ? filter === "all"
        ? `project:${pid}`
        : `project:${pid}:${filter}`
      : `work:${work.id}`;
    const bucket = buckets.get(groupKey);
    if (bucket) bucket.items.push(work);
    else buckets.set(groupKey, { projectId: pid, items: [work] });
  }

  const groups: WorkProjectGroup[] = [];
  for (const [groupKey, bucket] of buckets.entries()) {
    const projectMeta = bucket.projectId
      ? projectsIndex?.get(bucket.projectId)
      : undefined;
    const title = resolveGroupTitle(bucket.items, projectMeta);

    if (keyword) {
      const titleMatch = title.toLowerCase().includes(keyword);
      const itemMatch = bucket.items.some((item) =>
        `${item.title || ""} ${item.sourceProjectName || ""} ${item.moduleId || ""}`
          .toLowerCase()
          .includes(keyword),
      );
      if (!titleMatch && !itemMatch) continue;
    }

    const sortedItems = [...bucket.items].sort((a, b) => {
      const diff = moduleOrderWeight(a) - moduleOrderWeight(b);
      if (diff !== 0) return diff;
      const modA = String(a.moduleId || "");
      const modB = String(b.moduleId || "");
      if (modA !== modB) return modA.localeCompare(modB, undefined, { numeric: true });
      return String(b.updatedAt || b.createdAt || "").localeCompare(
        String(a.updatedAt || a.createdAt || ""),
      );
    });

    const coverWork =
      sortedItems.find((item) => !isParseSheet(item) && workPrimaryFile(item)) ||
      sortedItems.find((item) => workPrimaryFile(item));
    const cover = coverWork ? workPrimaryFile(coverWork) : undefined;

    let detailCount = 0;
    let mainImageCount = 0;
    let videoCount = 0;
    let digitalCount = 0;
    let updatedAt = "";
    let favCount = 0;

    for (const item of sortedItems) {
      const cat = workCategory(item);
      if (cat === "detail_page") detailCount++;
      else if (cat === "main_image") mainImageCount++;
      else if (cat === "digital_human") digitalCount++;
      else videoCount++;
      if (item.favorite) favCount++;
      const ts = String(item.updatedAt || item.createdAt || "");
      if (ts > updatedAt) updatedAt = ts;
    }

    const hasVideo = sortedItems.some(
      (item) => (item.videos || []).length > 0 || isVideoFile(workPrimaryFile(item)),
    );
    const openKind =
      projectMeta && !projectMeta.deletedAt
        ? (projectMeta.kind as "detail" | "video" | "digital" | "talk-video")
        : null;

    groups.push({
      groupKey,
      projectId: bucket.projectId,
      title,
      items: sortedItems,
      cover,
      totalCount: sortedItems.length,
      detailCount,
      mainImageCount,
      videoCount,
      digitalCount,
      allFavorited: sortedItems.length > 0 && favCount === sortedItems.length,
      hasFavorited: favCount > 0,
      updatedAt,
      categoryLabel: buildCategoryLabel({
        detailCount,
        mainImageCount,
        videoCount,
        digitalCount,
      }),
      summaryText: buildSummaryText({
        detailCount,
        mainImageCount,
        videoCount,
        digitalCount,
      }),
      canOpenProject: Boolean(openKind && bucket.projectId),
      openKind,
      hasVideo,
    });
  }

  return groups.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
