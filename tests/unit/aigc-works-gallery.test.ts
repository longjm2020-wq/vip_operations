import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { groupWorksByProject } from "../../apps/web/src/aigc/works-grouping.js";
import { CloudStore } from "../../packages/aigc-engine/vendor/cloud/store.mjs";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("groupWorksByProject", () => {
  const sampleWorks = [
    {
      id: "d-0",
      projectId: "proj-detail-1",
      category: "detail_page",
      moduleId: "DP-00",
      sourceProjectName: "XFW15X32281L",
      title: "XFW15X32281L · 产品多视角解析图",
      updatedAt: "2026-12-22T10:00:00.000Z",
      cover: { path: "asset-dp-00", name: "dp00.png", mime: "image/png" },
      images: [{ path: "asset-dp-00", name: "dp00.png", mime: "image/png" }],
    },
    ...Array.from({ length: 9 }, (_, i) => ({
      id: `d-${i + 1}`,
      projectId: "proj-detail-1",
      category: "detail_page",
      moduleId: `DP-0${i + 1}`,
      sourceProjectName: "XFW15X32281L",
      title: `XFW15X32281L · 屏 ${i + 1}`,
      updatedAt: `2026-12-22T10:0${i + 1}:00.000Z`,
      cover: { path: `asset-dp-0${i + 1}`, name: `dp0${i + 1}.png`, mime: "image/png" },
      images: [{ path: `asset-dp-0${i + 1}`, name: `dp0${i + 1}.png`, mime: "image/png" }],
    })),
    ...Array.from({ length: 4 }, (_, i) => ({
      id: `m-${i + 1}`,
      projectId: "proj-detail-1",
      category: "main_image",
      moduleId: `MAIN-0${i + 1}`,
      sourceProjectName: "XFW15X32281L",
      title: `XFW15X32281L · 主图 ${i + 1}`,
      updatedAt: `2026-12-22T10:2${i}:00.000Z`,
      cover: { path: `asset-main-0${i + 1}`, name: `main0${i + 1}.png`, mime: "image/png" },
      images: [{ path: `asset-main-0${i + 1}`, name: `main0${i + 1}.png`, mime: "image/png" }],
    })),
    {
      id: "d-other",
      projectId: "proj-detail-2",
      category: "detail_page",
      moduleId: "DP-01",
      sourceProjectName: "秋冬羊绒开衫",
      title: "秋冬羊绒开衫 · 首屏开篇",
      updatedAt: "2026-12-22T11:00:00.000Z",
      cover: { path: "asset-other-01", name: "other.png", mime: "image/png" },
      images: [{ path: "asset-other-01", name: "other.png", mime: "image/png" }],
    },
    {
      id: "legacy-1",
      category: "digital_human",
      title: "原声口播",
      updatedAt: "2026-12-22T09:00:00.000Z",
      cover: { path: "asset-vid-1", name: "v1.mp4", mime: "video/mp4" },
      videos: [{ path: "asset-vid-1", name: "v1.mp4", mime: "video/mp4" }],
    },
    {
      id: "legacy-2",
      category: "digital_human",
      title: "衣上诗意 · 第1集",
      updatedAt: "2026-12-22T09:30:00.000Z",
      cover: { path: "asset-vid-2", name: "v2.mp4", mime: "video/mp4" },
      videos: [{ path: "asset-vid-2", name: "v2.mp4", mime: "video/mp4" }],
    },
    {
      id: "trashed-1",
      projectId: "proj-trash",
      category: "detail_page",
      sourceProjectName: "已删除款",
      title: "已删除款 · 首屏",
      updatedAt: "2026-12-22T12:00:00.000Z",
      deletedAt: "2026-12-22T12:05:00.000Z",
      cover: { path: "asset-trash", name: "trash.png", mime: "image/png" },
    },
  ];

  it("按项目聚合详情页与主图并按筛选拆分数量", () => {
    const allGroups = groupWorksByProject(sampleWorks, {
      filter: "all",
      search: "",
      trash: false,
    });
    expect(allGroups).toHaveLength(4);
    const p1 = allGroups.find((g) => g.projectId === "proj-detail-1")!;
    expect(p1.totalCount).toBe(14);
    expect(p1.detailCount).toBe(10);
    expect(p1.mainImageCount).toBe(4);
    // 封面应优先跳过 DP-00 解析图，选取 DP-01
    expect(p1.cover?.path).toBe("asset-dp-01");

    const detailOnly = groupWorksByProject(sampleWorks, {
      filter: "detail_page",
      search: "",
      trash: false,
    });
    expect(detailOnly).toHaveLength(2);
    expect(detailOnly.find((g) => g.projectId === "proj-detail-1")?.totalCount).toBe(10);

    const mainOnly = groupWorksByProject(sampleWorks, {
      filter: "main_image",
      search: "",
      trash: false,
    });
    expect(mainOnly).toHaveLength(1);
    expect(mainOnly[0].totalCount).toBe(4);
  });

  it("支持搜索项目或单屏标题，并严格区分回收站", () => {
    const byModuleTitle = groupWorksByProject(sampleWorks, {
      filter: "all",
      search: "主图 3",
      trash: false,
    });
    expect(byModuleTitle).toHaveLength(1);
    expect(byModuleTitle[0].projectId).toBe("proj-detail-1");

    const trashGroups = groupWorksByProject(sampleWorks, {
      filter: "all",
      search: "",
      trash: true,
    });
    expect(trashGroups).toHaveLength(1);
    expect(trashGroups[0].projectId).toBe("proj-trash");
  });

  it("无 projectId 的历史口播作品保持独立卡片", () => {
    const digitalGroups = groupWorksByProject(sampleWorks, {
      filter: "digital_human",
      search: "",
      trash: false,
    });
    expect(digitalGroups).toHaveLength(2);
    expect(digitalGroups.map((g) => g.title)).toEqual(["衣上诗意 · 第1集", "原声口播"]);
  });
});

describe("CloudStore thumb cache & updateWorksBatch", () => {
  it("区分 thumb 与 preview 路径，并在清理资产时同步删除两份缓存", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "xuti-thumb-cache-"));
    tempDirs.push(dir);
    const store = new CloudStore({
      dataDir: dir,
      kernel: { sha256: "test", revisions: [] },
    });
    await store.init();
    const asset = await store.putAsset({
      buffer: Buffer.from("fake-image"),
      name: "demo.png",
      kind: "product",
      mime: "image/png",
      ownerId: "1",
      source: "library",
    });

    const previewPath = store.getPreviewPath(asset.path, "preview")!;
    const thumbPath = store.getPreviewPath(asset.path, "thumb")!;
    expect(thumbPath).toMatch(/\.thumb\.webp$/);
    expect(previewPath).toMatch(/\.webp$/);
    expect(previewPath).not.toBe(thumbPath);

    await writeFile(previewPath, "p");
    await writeFile(thumbPath, "t");
    await store.discardLibraryAssets([asset.path], "1");

    await expect(access(previewPath)).rejects.toThrow();
    await expect(access(thumbPath)).rejects.toThrow();
  });

  it("批量收藏/取消收藏/移入回收站/恢复生效，且拒绝回收站项目下的作品", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "xuti-works-batch-"));
    tempDirs.push(dir);
    const store = new CloudStore({
      dataDir: dir,
      kernel: { sha256: "test", revisions: [] },
    });
    await store.init();
    await store.mutate((data: any) => {
      data.detailProjects ||= {};
      data.detailProjects["p-active"] = { id: "p-active", ownerId: "1", name: "正常项目" };
      data.detailProjects["p-trashed"] = {
        id: "p-trashed",
        ownerId: "1",
        name: "回收站项目",
        deletedAt: "2026-12-22T00:00:00.000Z",
      };
      data.appState.works.push(
        { id: "w1", ownerId: "1", projectId: "p-active", title: "1" },
        { id: "w2", ownerId: "1", projectId: "p-active", title: "2" },
        { id: "w3", ownerId: "1", projectId: "p-trashed", title: "3" },
      );
    });

    await store.updateWorksBatch(["w1", "w2"], "favorite");
    expect(store.data.appState.works.filter((w: any) => w.favorite)).toHaveLength(2);

    await store.updateWorksBatch(["w1", "w2"], "unfavorite");
    expect(store.data.appState.works.filter((w: any) => w.favorite)).toHaveLength(0);

    await store.updateWorksBatch(["w1", "w2"], "trash");
    expect(store.data.appState.works.filter((w: any) => w.deletedAt)).toHaveLength(2);

    await store.updateWorksBatch(["w1", "w2"], "restore");
    expect(store.data.appState.works.filter((w: any) => w.deletedAt)).toHaveLength(0);

    await expect(store.updateWorksBatch(["w3"], "favorite")).rejects.toThrow("请先从项目回收站恢复项目");
  });
});
