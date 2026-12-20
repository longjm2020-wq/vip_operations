import { describe, expect, it } from "vitest";
import { concurrencyForKind } from "../../apps/worker/src/assistant-jobs.js";

describe("工作台文件队列按类型多路并发配置", () => {
  it("默认并发均已解除单槽串行", () => {
    expect(concurrencyForKind("image", {})).toBe(4);
    expect(concurrencyForKind("video", {})).toBe(3);
    expect(concurrencyForKind("audio", {})).toBe(4);
    expect(concurrencyForKind("document", {})).toBe(3);
  });

  it("支持环境变量覆盖并严格钳制在安全区间内", () => {
    expect(concurrencyForKind("image", { ASSISTANT_IMAGE_JOB_CONCURRENCY: "6" })).toBe(6);
    expect(concurrencyForKind("image", { ASSISTANT_IMAGE_JOB_CONCURRENCY: "99" })).toBe(8);
    expect(concurrencyForKind("image", { ASSISTANT_IMAGE_JOB_CONCURRENCY: "0" })).toBe(1);
    expect(concurrencyForKind("video", { ASSISTANT_VIDEO_JOB_CONCURRENCY: "abc" })).toBe(3);
    expect(concurrencyForKind("video", { ASSISTANT_VIDEO_JOB_CONCURRENCY: "10" })).toBe(6);
  });
});
