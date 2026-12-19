import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import type { Context } from "../../apps/api/src/core.js";
import { videoGenerationSchema } from "../../packages/contracts/src/assistant-agent.js";
const fixture = vi.hoisted(() => ({
  config: {
    videoSecrets: { TEST_KEY: "fixture-only", AGENTAI_API_KEY: "", BAILIAN_VIDEO_API_KEY: "bailian-key" },
    enabledVideoProviders: undefined as string[] | undefined,
  } as Record<string, unknown> & { videoSecrets: Record<string, string> },
  extraProviders: [] as Array<Record<string, unknown>>,
  submit: vi.fn(),
  poll: vi.fn(),
  save: vi.fn(),
  files: vi.fn(),
  downloads: [] as {
    status: number;
    location?: string;
    body?: string;
    size?: number;
  }[],
  requested: [] as string[],
}));
vi.mock("node:dns/promises", () => ({
  lookup: async () => [{ address: "8.8.8.8", family: 4 }],
}));
vi.mock("node:https", async () => {
  const { EventEmitter } = await import("node:events"),
    { Readable } = await import("node:stream");
  return {
    request: (
      url: URL,
      _options: unknown,
      callback: (response: unknown) => void,
    ) => {
      fixture.requested.push(url.href);
      const req = new EventEmitter() as import("node:events").EventEmitter & {
        end: () => void;
      };
      req.end = () => {
        const result = fixture.downloads.shift() || {
          status: 200,
          body: "video-bytes",
        };
        const response = Readable.from([Buffer.from(result.body || "")]);
        Object.assign(response, {
          statusCode: result.status,
          headers: {
            location: result.location,
            "content-length": String(result.size || 0),
          },
        });
        queueMicrotask(() => callback(response));
      };
      return req;
    },
  };
});
vi.mock("../../apps/api/src/modules/aigc/config.js", () => ({
  engineConfig: async () => fixture.config,
}));
vi.mock("../../packages/database/src/index.js", () => ({
  db: {},
  one: (...args: unknown[]) => fixture.save(...args),
}));
vi.mock("../../apps/api/src/modules/workspace/agent-files.js", () => ({
  ownedAgentFiles: (...args: unknown[]) => fixture.files(...args),
  openAgentImage: (content: Buffer) => sharp(content),
}));
vi.mock("../../apps/api/src/modules/workspace/agent-models.js", () => ({
  modelRef: (id: string) => "engine/" + id.replaceAll("/", "-"),
}));
vi.mock("../../packages/aigc-engine/team-video.mjs", () => ({
  videoProviders: () => [
    ...fixture.extraProviders,
    {
      id: "fixture",
      label: "测试视频",
      protocol: "agentai",
      keyEnv: "TEST_KEY",
      baseUrl: "https://example.com",
      models: [
        {
          id: "first",
          model: "fixture-first",
          label: "首帧",
          inputMode: "first-frame",
          maxImages: 1,
          durations: [5, 10, 30, 60],
          aspects: ["16:9"],
          resolutions: ["720p"],
        },
      ],
    },
  ],
  videoKey: (config: typeof fixture.config) => config.videoSecrets.TEST_KEY,
  selectVideoRoute: () => ({
    id: "fixture",
    label: "测试视频",
    protocol: "agentai",
    keyEnv: "TEST_KEY",
    baseUrl: "https://example.com",
    resolution: "720p",
    model: {
      id: "first",
      model: "fixture-first",
      label: "首帧",
      inputMode: "first-frame",
      maxImages: 1,
      durations: [5, 10, 30, 60],
      aspects: ["16:9"],
      resolutions: ["720p"],
    },
  }),
  validateVideoInput: vi.fn(),
  preflightAgentAiVideo: async () => undefined,
  submitVideo: (...args: unknown[]) => fixture.submit(...args),
  pollVideo: (...args: unknown[]) => fixture.poll(...args),
  withJobSignal: (_s: AbortSignal, work: () => Promise<unknown>) => work(),
}));
import {
  publicTeamVideoCatalog,
  resolveTeamVideoModel,
  publicVideoAddress,
  downloadTeamVideo,
  generateTeamVideo,
  signTeamVideoRefUrl,
  readSignedTeamVideoRef,
} from "../../apps/api/src/modules/workspace/team-video.js";
const context: Context = {
  actor: {
    id: "1",
    username: "test",
    displayName: "Test",
    permissions: ["aigc.use"],
    roleCodes: ["SUPER_ADMIN"],
  },
  requestId: "test",
  key: "test",
};
beforeEach(() => {
  vi.clearAllMocks();
  fixture.downloads = [];
  fixture.requested = [];
  fixture.config.videoSecrets.TEST_KEY = "fixture-only";
  fixture.config.videoSecrets.AGENTAI_API_KEY = "";
  fixture.submit.mockResolvedValue("remote-1");
  fixture.save.mockResolvedValue({ id: "job", status: "RUNNING" });
  fixture.poll.mockResolvedValue({ pending: false, state: "failed" });
});
afterEach(() => vi.unstubAllEnvs());
describe("team video model adapter", () => {
  it("only exposes configured video models to permitted users without credentials", async () => {
    const result = await publicTeamVideoCatalog(context);
    expect(result[0]).toMatchObject({
      model: "fixture-first",
      minImages: 1,
      maxImages: 1,
      durations: [5, 10, 30],
    });
    expect(JSON.stringify(result)).not.toContain("fixture-only");
    expect(
      await publicTeamVideoCatalog({
        ...context,
        actor: { ...context.actor, permissions: [] },
      }),
    ).toEqual([]);
    fixture.config.videoSecrets.TEST_KEY = "";
    expect(await publicTeamVideoCatalog(context)).toEqual([]);
  });
  it("does not change a fixed model or silently extend unsupported duration", async () => {
    const model = (await publicTeamVideoCatalog(context))[0];
    await expect(
      resolveTeamVideoModel(context, model.id, {
        referenceIds: ["ref"],
        duration: 7,
        aspectRatio: "16:9",
      }),
    ).rejects.toThrow();
    await expect(
      resolveTeamVideoModel(context, "not-available"),
    ).rejects.toThrow();
    await expect(
      resolveTeamVideoModel(context, model.id, {
        referenceIds: ["ref"],
        duration: 5,
        aspectRatio: "16:9",
      }),
    ).resolves.toHaveProperty("info.id", model.id);
    await expect(
      resolveTeamVideoModel(context, model.id, {
        referenceIds: ["ref"],
        duration: 30,
        aspectRatio: "16:9",
      }),
    ).resolves.toHaveProperty("info.id", model.id);
    expect(
      videoGenerationSchema.safeParse({
        title: "视频",
        prompt: "商品展示",
        referenceIds: ["126c22ac-edac-4a99-8770-a4974fbe00f7"],
        duration: 30,
        aspectRatio: "16:9",
      }).success,
    ).toBe(true);
    expect(
      videoGenerationSchema.safeParse({
        title: "视频",
        prompt: "商品展示",
        referenceIds: ["126c22ac-edac-4a99-8770-a4974fbe00f7"],
        duration: 31,
        aspectRatio: "16:9",
      }).success,
    ).toBe(false);
  });
  it("resumes a saved AgentAI receipt after model retirement without uploading or generating again", async () => {
    fixture.config.videoSecrets.AGENTAI_API_KEY = "fixture-agentai-key";
    fixture.poll.mockResolvedValue({
      pending: false,
      state: "success",
      url: "https://example.com/paid.mp4",
    });
    const job = {
      id: "job",
      lease_id: "lease",
      input: {
        generation: true,
        model: "vo-3.1",
        providerRequestId: "already-paid-task",
        videoSelection: {
          providerId: "agentai",
          modelId: "vo-3.1",
          signature: "old-settings",
        },
        title: "旧任务",
        prompt: "商品展示",
        referenceIds: ["126c22ac-edac-4a99-8770-a4974fbe00f7"],
        duration: 8,
        aspectRatio: "16:9",
      },
    };
    const bytes = await generateTeamVideo(
      context,
      job,
      async () => {},
      new AbortController().signal,
    );
    expect(bytes.toString()).toBe("video-bytes");
    expect(fixture.poll).toHaveBeenCalledWith(
      fixture.config,
      { protocol: "agentai", model: { model: "vo-3.1" } },
      "already-paid-task",
    );
    expect(fixture.submit).not.toHaveBeenCalled();
    expect(fixture.files).not.toHaveBeenCalled();
    fixture.poll.mockClear();
    await expect(
      generateTeamVideo(
        context,
        { ...job, input: { ...job.input, providerParameterMismatch: true } },
        async () => {},
        new AbortController().signal,
      ),
    ).rejects.toThrow(/调整请求参数/);
    expect(fixture.poll).not.toHaveBeenCalled();
    expect(fixture.submit).not.toHaveBeenCalled();
  });
  it("blocks private, loopback and credential-bearing video result URLs", async () => {
    for (const address of [
      "127.0.0.1",
      "10.1.2.3",
      "172.16.0.1",
      "192.168.1.1",
      "169.254.169.254",
      "::1",
      "::ffff:127.0.0.1",
      "fc00::1",
      "fe80::1",
    ])
      expect(publicVideoAddress(address)).toBe(false);
    expect(publicVideoAddress("8.8.8.8")).toBe(true);
    for (const url of [
      "http://example.com/a.mp4",
      "https://secret:pass@example.com/a.mp4",
      "https://127.0.0.1/a.mp4",
      "https://[::1]/a.mp4",
    ])
      await expect(
        downloadTeamVideo(url, new AbortController().signal),
      ).rejects.toThrow();
  });
  it("records the remote receipt once and does not retry failed paid generation", async () => {
    const selected = await resolveTeamVideoModel(context);
    fixture.files.mockResolvedValue([
      {
        mime: "image/png",
        content: await sharp({
          create: { width: 32, height: 32, channels: 3, background: "white" },
        })
          .png()
          .toBuffer(),
      },
    ]);
    const job = {
      id: "job",
      lease_id: "lease",
      input: {
        generation: true,
        videoSelection: selected.selection,
        model: selected.info.model,
        title: "片段",
        prompt: "产品展示",
        referenceIds: ["126c22ac-edac-4a99-8770-a4974fbe00f7"],
        duration: 5,
        aspectRatio: "16:9",
      },
    };
    await expect(
      generateTeamVideo(
        context,
        job,
        async () => {},
        new AbortController().signal,
      ),
    ).rejects.toThrow("未生成可下载成片");
    expect(fixture.submit).toHaveBeenCalledTimes(1);
    expect(fixture.save.mock.calls[0][4]).toContain("remote-1");
    expect(fixture.poll).toHaveBeenCalledTimes(1);
    fixture.submit.mockRejectedValueOnce(
      Object.assign(new Error("供应商调整了参数"), {
        taskId: "paid-adjusted",
        parameterMismatch: true,
      }),
    );
    fixture.poll.mockClear();
    await expect(
      generateTeamVideo(
        context,
        job,
        async () => {},
        new AbortController().signal,
      ),
    ).rejects.toThrow("已保存远端任务编号");
    expect(fixture.save.mock.calls.at(-1)?.[4]).toContain("paid-adjusted");
    expect(fixture.submit).toHaveBeenCalledTimes(2);
    expect(fixture.poll).not.toHaveBeenCalled();
    fixture.save.mockResolvedValueOnce({ id: "job", status: "CANCELED" });
    await expect(
      generateTeamVideo(
        context,
        job,
        async () => {},
        new AbortController().signal,
      ),
    ).rejects.toThrow("任务已中断");
    expect(fixture.save.mock.calls.at(-1)?.[4]).toContain("remote-1");
    expect(fixture.poll).not.toHaveBeenCalled();
    fixture.submit.mockClear();
    job.input.videoSelection.signature = "changed";
    await expect(
      generateTeamVideo(
        context,
        job,
        async () => {},
        new AbortController().signal,
      ),
    ).rejects.toThrow("配置已变化");
    expect(fixture.submit).not.toHaveBeenCalled();
  });
  it("downloads an actual bounded public result and checks every redirect", async () => {
    expect(
      (
        await downloadTeamVideo(
          "https://example.com/video.mp4",
          new AbortController().signal,
        )
      ).toString(),
    ).toBe("video-bytes");
    fixture.downloads = [
      { status: 302, location: "https://127.0.0.1/internal" },
    ];
    await expect(
      downloadTeamVideo(
        "https://example.com/redirect",
        new AbortController().signal,
      ),
    ).rejects.toThrow("公开网络");
    expect(fixture.requested).not.toContain("https://127.0.0.1/internal");
    fixture.downloads = [{ status: 200, size: 101 * 1024 * 1024 }];
    await expect(
      downloadTeamVideo(
        "https://example.com/large.mp4",
        new AbortController().signal,
      ),
    ).rejects.toThrow("超过100MB");
  });

  it("signs and verifies time-limited bailian video reference URLs strictly", async () => {
    const secret = "test-video-ref-secret-value";
    vi.stubEnv("COMPASS_MAIL_KEY", secret);
    const fileId = randomUUID();
    const jobId = randomUUID();
    const signedUrl = signTeamVideoRefUrl(
      { publicBaseUrl: "https://vip.example.com", sessionSecret: secret },
      fileId,
      jobId,
      3600,
    );
    const parsed = new URL(signedUrl);
    expect(parsed.pathname).toBe(
      `/api/v1/my-workspace/assistant/employees/video-ref/${fileId}`,
    );
    const expires = parsed.searchParams.get("expires")!;
    const sig = parsed.searchParams.get("signature")!;

    const pngBuf = await sharp({
      create: {
        width: 320,
        height: 480,
        channels: 3,
        background: { r: 210, g: 90, b: 60 },
      },
    })
      .png()
      .toBuffer();

    fixture.save
      .mockResolvedValueOnce({
        user_id: "1",
        kind: "video",
        status: "RUNNING",
        input: { referenceIds: [fileId] },
      })
      .mockResolvedValueOnce({ mime: "image/png", content: pngBuf });

    const fetched = await readSignedTeamVideoRef(fileId, jobId, expires, sig);
    expect(fetched.mime).toBe("image/jpeg");
    expect((await sharp(fetched.buffer).metadata()).format).toBe("jpeg");

    // 篡改签名或跨任务引用其他 fileId 均被拒绝
    await expect(
      readSignedTeamVideoRef(
        fileId,
        jobId,
        expires,
        "a".repeat(64),
      ),
    ).rejects.toMatchObject({ status: 403 });

    fixture.save.mockResolvedValueOnce({
      user_id: "1",
      kind: "video",
      status: "RUNNING",
      input: { referenceIds: [randomUUID()] },
    });
    await expect(
      readSignedTeamVideoRef(fileId, jobId, expires, sig),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("完全排除已停用的阿里云百炼视频以及不在 enabledVideoProviders 白名单内的供应商", async () => {
    fixture.extraProviders = [
      {
        id: "bailian",
        label: "阿里云百炼 · 北京",
        protocol: "bailian",
        keyEnv: "BAILIAN_VIDEO_API_KEY",
        baseUrl: "https://dashscope.aliyuncs.com",
        models: [
          {
            id: "minimax-h3",
            model: "MiniMax/MiniMax-H3",
            label: "MiniMax/MiniMax-H3",
            inputMode: "first-frame",
            maxImages: 1,
            durations: [5, 10],
            aspects: ["16:9"],
            resolutions: ["720p"],
          },
        ],
      },
      {
        id: "disabled-vendor",
        label: "停用渠道",
        protocol: "agentai",
        keyEnv: "TEST_KEY",
        baseUrl: "https://example.invalid",
        models: [
          {
            id: "legacy",
            model: "legacy-video",
            label: "旧视频",
            inputMode: "first-frame",
            maxImages: 1,
            durations: [5],
            aspects: ["16:9"],
            resolutions: ["720p"],
          },
        ],
      },
    ];
    fixture.config.enabledVideoProviders = ["fixture"];
    fixture.config.publicBaseUrl = "https://vip.example.com";
    fixture.config.sessionSecret = "test-secret";

    try {
      const list = await publicTeamVideoCatalog({
        requestId: randomUUID(),
        actor: {
          id: "1",
          username: "admin",
          displayName: "管理员",
          roleCodes: ["SUPER_ADMIN"],
          permissions: ["aigc.use"],
        },
      } as Context);
      expect(list.map((item) => item.model)).toEqual(["fixture-first"]);
      expect(list.some((item) => /百炼|MiniMax-H3/i.test(item.name))).toBe(false);
    } finally {
      fixture.extraProviders = [];
      fixture.config.enabledVideoProviders = undefined;
    }
  });
});
