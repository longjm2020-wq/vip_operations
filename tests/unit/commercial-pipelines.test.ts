import { describe, expect, it, vi } from "vitest";
import type { Context } from "../../apps/api/src/core.js";

const mockDispatch = vi.hoisted(() =>
  vi.fn(async () => ({
    id: "11111111-1111-4111-8111-111111111111",
    groupName: "XT-01 · 商业批量精修与质检",
    status: "QUEUED",
  })),
);

vi.mock("../../apps/api/src/modules/workspace/assistant-employees.js", () => ({
  createDispatchedEmployeeTaskGroup: mockDispatch,
}));

import {
  commercialPipelineRegistry,
  launchCommercialPipeline,
} from "../../apps/api/src/modules/workspace/commercial-pipelines.js";

const actorCtx: Context = {
  actor: {
    id: "1",
    username: "ops",
    displayName: "运营",
    permissions: ["analytics.read", "analytics.manage"],
  },
  requestId: "req-1",
};

describe("一键商业产线注册与派单启动", () => {
  it("注册全部 3 套商业产线模板且字段完整", () => {
    expect(commercialPipelineRegistry.map((p) => p.id)).toEqual([
      "new_arrival_full",
      "retouch_and_qa",
      "video_matrix_batch",
    ]);
    for (const p of commercialPipelineRegistry) {
      expect(p.deliverables.length).toBeGreaterThanOrEqual(2);
      expect(p.recommendedRoles.length).toBeGreaterThanOrEqual(2);
    }
  });

  it("拦截缺少或非法 Windows 路径的本机产线请求", async () => {
    await expect(
      launchCommercialPipeline(actorCtx, {
        pipelineId: "retouch_and_qa",
        channelPreset: "taobao",
        outputs: [],
      }),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      launchCommercialPipeline(actorCtx, {
        pipelineId: "video_matrix_batch",
        localDir: "/etc/passwd",
        channelPreset: "douyin",
        outputs: [],
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("合法参数自动拼装目标并调用多岗位协作派单", async () => {
    mockDispatch.mockClear();
    const res = await launchCommercialPipeline(actorCtx, {
      pipelineId: "retouch_and_qa",
      styleNo: "XT-01",
      localDir: "D:\\拍摄原片\\XT-01",
      channelPreset: "vipshop",
      outputs: ["主图 3:4", "色差报告"],
      note: "保持织纹细节",
    });
    expect(mockDispatch).toHaveBeenCalledTimes(1);
    const firstArg = mockDispatch.mock.calls[0] as unknown[];
    const params = firstArg[1] as { goal: string; groupName: string };
    expect(params.goal).toContain("XT-01");
    expect(params.goal).toContain("D:\\拍摄原片\\XT-01");
    expect(params.goal).toContain("preserveTextureGuard");
    expect(res.taskId).toBe("11111111-1111-4111-8111-111111111111");
  });
});
