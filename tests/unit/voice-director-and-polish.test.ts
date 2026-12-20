import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

const metered = vi.hoisted(() => ({
  fetch: vi.fn(),
}));

vi.mock("../../apps/api/src/ai-metering.js", () => ({
  aiFetch: (...args: unknown[]) => metered.fetch(...args),
}));

vi.mock("../../apps/api/src/modules/workspace/agent-media.js", () => ({
  inspectAudio: vi.fn(async () => ({ duration: 2.5 })),
}));

import {
  buildHeuristicVoiceDirection,
  planWorkflowVoiceDirections,
} from "../../apps/api/src/modules/aigc/voice-director.js";
import {
  BailianVoiceError,
  synthesizeBailianVoice,
} from "../../apps/api/src/modules/aigc/bailian-voice-provider.js";
import {
  buildJianyingDraftFiles,
  buildPolishAudioFilterChain,
  buildPolishVisualFilterExpr,
} from "../../apps/api/src/modules/workspace/workflow-post-edit.js";
import { employeeSkillDocumentId } from "../../apps/api/src/modules/workspace/employee-skills.js";
import { employeeTemplate } from "../../packages/contracts/src/assistant-employees.js";
import { teamMemberSkillPromptLimit } from "../../packages/contracts/src/assistant-team.js";

const sampleShots = [
  {
    id: "shot-1",
    order: 1,
    title: "前 3 秒钩子（破局抓人）",
    type: "broll_video" as const,
    caption: "诗意，不该只是博物馆里的标本。",
    camera: "特写快推",
    action: "细雨滑过草木染深蓝真丝纹理",
    props: "",
    scene: "",
    characterNames: [],
    durationSec: 5,
    storyboardPrompt: "",
    status: "completed" as const,
  },
  {
    id: "shot-2",
    order: 2,
    title: "工艺升级（非遗与当代融合）",
    type: "broll_video" as const,
    caption: "在江南的烟雨与丝线之间，我们寻回被时光遗忘的东方风雅。",
    camera: "近景跟拍",
    action: "染坊老匠人提起蓝布",
    props: "",
    scene: "",
    characterNames: [],
    durationSec: 9,
    storyboardPrompt: "",
    status: "completed" as const,
  },
  {
    id: "shot-3",
    order: 3,
    title: "品牌收尾（视觉定格与 CTA）",
    type: "broll_video" as const,
    caption: "传承美，发现美，感受美。序缇——传承有序，简约不凡。",
    camera: "定格留白",
    action: "人物从容回眸",
    props: "",
    scene: "",
    characterNames: [],
    durationSec: 8,
    storyboardPrompt: "",
    status: "completed" as const,
  },
];

describe("AI 剧情情绪配音导演与视频精修精剪师", () => {
  it("启发式情绪导演为全片起承转合编排有起伏的指令与语速", () => {
    const map = buildHeuristicVoiceDirection(sampleShots);
    expect(map["shot-1"].emotionPreset).toBe("hook_suspense");
    expect(map["shot-2"].emotionPreset).toBe("poetic_warm");
    expect(map["shot-3"].emotionPreset).toBe("grand_cta");
    expect(map["shot-1"].instruction).toContain("悬念");
    expect(map["shot-3"].instruction).toContain("呼吸停顿");
    const uniqueLabels = new Set(Object.values(map).map((v) => v.emotionLabel));
    expect(uniqueLabels.size).toBe(3);
  });

  it("LLM 导演编排会严格 clamp 越界参数，异常时优雅降级启发式引擎", async () => {
    const llmRes = await planWorkflowVoiceDirections({
      title: "衣上诗意",
      shots: sampleShots,
      emotionPreset: "auto",
      callLlm: async () =>
        JSON.stringify({
          shots: [
            {
              id: "shot-1",
              emotionPreset: "viral_energetic",
              emotionLabel: "燃情开场",
              instruction: "饱满抓人，重音突出诗意",
              rate: 9.9,
              pitch: 0.1,
            },
          ],
        }),
    });
    expect(llmRes.engine).toBe("llm");
    expect(llmRes.directions["shot-1"].emotionLabel).toBe("燃情开场");
    expect(llmRes.directions["shot-1"].rate).toBe(1.25);
    expect(llmRes.directions["shot-1"].pitch).toBe(0.92);

    const fallbackRes = await planWorkflowVoiceDirections({
      title: "衣上诗意",
      shots: sampleShots,
      emotionPreset: "auto",
      callLlm: async () => {
        throw new Error("llm timeout");
      },
    });
    expect(fallbackRes.engine).toBe("heuristic");
    expect(fallbackRes.directions["shot-3"].emotionPreset).toBe("grand_cta");
  });

  it("百炼 synthesizeBailianVoice 透传情绪指令并按参数拒绝优雅降级（未知结果绝不重试）", async () => {
    const conn = { workspaceId: "llm-beijingvoice", apiKey: "sk-test-123456" };
    const voiceId = "cosyvoice-v3.5-plus-xuti-001";
    const fakeMp3 = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00]);
    const origFetch = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(fakeMp3, { status: 200 })),
    );
    try {
      // 1) 参数拒绝：instruction + rate/pitch → 仅保留 instruction → 成功
      metered.fetch.mockReset();
      metered.fetch
        .mockResolvedValueOnce(
          Response.json(
            { code: "InvalidParameter", message: "bad rate" },
            { status: 400 },
          ),
        )
        .mockResolvedValueOnce(
          Response.json({
            request_id: "00000000-0000-4000-8000-000000000001",
            output: {
              finish_reason: "stop",
              audio: {
                url: "https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/demo.mp3",
              },
            },
            usage: { characters: 10 },
          }),
        );
      const out = await synthesizeBailianVoice(conn, {
        model: "cosyvoice-v3.5-plus",
        voiceId,
        text: "诗意，不该只是标本。",
        instruction: "悬念开场，尾音微扬",
        rate: 0.94,
        pitch: 0.98,
      });
      expect(out.bytes.length).toBe(fakeMp3.length);
      expect(metered.fetch).toHaveBeenCalledTimes(2);
      const firstBody = JSON.parse(
        String((metered.fetch.mock.calls[0][2] as RequestInit).body),
      );
      const secondBody = JSON.parse(
        String((metered.fetch.mock.calls[1][2] as RequestInit).body),
      );
      expect(firstBody.input).toMatchObject({
        instruction: "悬念开场，尾音微扬",
        rate: 0.94,
        pitch: 0.98,
      });
      expect(secondBody.input).toMatchObject({
        instruction: "悬念开场，尾音微扬",
      });
      expect(secondBody.input.rate).toBeUndefined();

      // 2) 结果未知（502 InternalError）：绝不重试以防重复扣费
      metered.fetch.mockReset();
      metered.fetch.mockResolvedValueOnce(
        Response.json({ code: "InternalError" }, { status: 502 }),
      );
      await expect(
        synthesizeBailianVoice(conn, {
          model: "cosyvoice-v3.5-plus",
          voiceId,
          text: "测试未知状态",
          instruction: "温柔叙事",
          rate: 0.95,
        }),
      ).rejects.toBeInstanceOf(BailianVoiceError);
      expect(metered.fetch).toHaveBeenCalledTimes(1);
    } finally {
      vi.stubGlobal("fetch", origFetch);
    }
  });

  it("云端精修滤镜与剪映草稿输出独立配音轨及 OTIO 时间线清单", () => {
    const polish = {
      enabled: true,
      preset: "commercial_luxury" as const,
      trimSilence: true,
      audioMastering: true,
      visualPolish: true,
      colorGrade: "cinema_oriental" as const,
      smoothFps: 60 as const,
      preferLocalGpu: false,
    };
    const vf = buildPolishVisualFilterExpr(polish);
    const af = buildPolishAudioFilterChain(polish);
    expect(vf).toContain("hqdn3d");
    expect(vf).toContain("unsharp");
    expect(vf).toContain("colorbalance");
    expect(af).toContain("silenceremove");
    expect(af).toContain("loudnorm=I=-14");

    const draft = buildJianyingDraftFiles({
      id: "00000000-0000-4000-8000-000000000123",
      title: "衣上诗意",
      aspectRatio: "9:16",
      polishConfig: polish,
      shots: [
        {
          ...sampleShots[0],
          audioAssetId: "audio-1",
          audioLabel: "音色 · 范范的声音1",
          audioEmotionLabel: "悬念破题",
          audioInstruction: "开场略压低带悬念",
          audioRate: 0.94,
          audioPitch: 0.98,
        },
      ],
    });
    const content = JSON.parse(draft.draftContentJson);
    expect(content.fps).toBe(60);
    expect(content.materials.audios).toHaveLength(1);
    expect(content.tracks.some((t: { type: string }) => t.type === "audio")).toBe(
      true,
    );
    const otio = JSON.parse(draft.otioTimelineJson);
    expect(otio.OTIO_SCHEMA).toBe("Timeline.1");
    expect(otio.tracks.children[0].children[0].metadata.xuti.audioEmotion).toBe(
      "悬念破题",
    );
  });

  it("视频精修师技能文档合法、角色匹配准确且 Python 精修脚本可导入探测", async () => {
    const skillText = (
      await readFile(
        resolve("docs/employee-skills/xuti-video-polish/SKILL.md"),
        "utf8",
      )
    ).trim();
    expect(skillText.length).toBeGreaterThan(200);
    expect(skillText.length).toBeLessThanOrEqual(teamMemberSkillPromptLimit);
    expect(
      employeeSkillDocumentId({
        ...employeeTemplate("custom"),
        name: "视频精修师1",
      }),
    ).toBe("xuti-video-polish");
    expect(
      employeeSkillDocumentId({
        ...employeeTemplate("video"),
        name: "精剪师",
      }),
    ).toBe("xuti-video-polish");

    const pyOut = execFileSync(
      "python",
      [
        "-c",
        "import json, sys; sys.path.insert(0, 'apps/desktop/scripts'); import video_edit_batch as m; print(json.dumps(m.detect_local_gpu_polish_tools()))",
      ],
      { encoding: "utf8" },
    );
    const tools = JSON.parse(pyOut);
    expect(tools).toHaveProperty("realesrgan");
    expect(tools).toHaveProperty("rife");
    expect(tools).toHaveProperty("deepfilter");
    expect(tools).toHaveProperty("face_restore");
  });
});
