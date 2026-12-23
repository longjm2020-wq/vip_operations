import { describe, expect, it } from "vitest";
import {
  buildCharacterFaceLockDirective,
  pickCharacterViewAssetIds,
} from "../../apps/api/src/modules/aigc/digital-human-characters.js";
import { buildSingleFrameStoryboardPrompt } from "../../apps/api/src/modules/aigc/commerce-talk-workflow.js";
import { applyCharacterFaceLockToMediaInputs } from "../../apps/api/src/modules/workspace/agent-jobs.js";
import { compileDetailPrompts } from "../../packages/aigc-engine/vendor/cloud/detail-workspace.mjs";
import type {
  DigitalHumanCharacter,
  WorkflowCharacterAngle,
} from "../../packages/contracts/src/commerce-talk-workflow.js";

describe("全项目角色库人脸锁定（唯一事实源）", () => {
  const character: DigitalHumanCharacter = {
    id: "11111111-1111-4111-8111-111111111111",
    name: "序缇模特",
    persona: "东方知性极简气质",
    faceAssetId: "face-uuid",
    frontAssetId: "front-uuid",
    backAssetId: "back-uuid",
    sideAssetId: "side-uuid",
    voiceId: "",
    voiceName: "",
    voiceProvider: "",
    voiceModel: "",
    authorized: true,
    employeeIds: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  it("pickCharacterViewAssetIds 在全部 7 种视角下始终把 faceAssetId 排在第 0 位", () => {
    const angles: WorkflowCharacterAngle[] = [
      "auto",
      "front_closeup",
      "front_medium",
      "side_profile",
      "back_turn",
      "walking_full",
      "over_shoulder",
    ];
    for (const angle of angles) {
      const picked = pickCharacterViewAssetIds(character, angle);
      expect(picked[0]).toBe("face-uuid");
    }
    expect(pickCharacterViewAssetIds(character, "back_turn")[1]).toBe("back-uuid");
    expect(pickCharacterViewAssetIds(character, "side_profile")[1]).toBe("side-uuid");
  });

  it("buildCharacterFaceLockDirective 输出显式中英双语锁脸硬约束", () => {
    const text = buildCharacterFaceLockDirective({
      name: "序缇模特",
      persona: "清冷高级感",
      faceRefLabel: "<IMAGE_1>",
      extraRefLabels: ["<IMAGE_2>"],
    });
    expect(text).toContain("STRICT IDENTITY & FACE LOCK");
    expect(text).toContain("<IMAGE_1>");
    expect(text).toContain("序缇模特");
    expect(text).toContain("zero face-swap");
  });

  it("compileDetailPrompts 将角色库 faceAssetId 强制置顶在 bound_assets[0] 并输出精确映射，且不污染规格表", () => {
    const project = {
      id: "p-lock",
      name: "香云纱连衣裙 · 详情页",
      mode: "autonomous",
      productionMode: "flatlay_ai",
      renderMode: "direct",
      outputTypes: ["detail_page"],
      outputRatios: { parse_sheet: "16:9", detail_page: "9:16", main_image: "1:1" },
      product: { name: "香云纱连衣裙", category: "连衣裙", material: "100%桑蚕丝" },
      brand: { name: "序缇" },
      person: { name: "序缇模特", identityNotes: "知性东方骨相" },
      linkedLibraries: {
        character: {
          id: character.id,
          name: "序缇模特",
          faceAssetId: "asset-face",
          viewAssetIds: ["asset-face", "asset-front"],
          lockedFace: true,
        },
      },
      assets: {
        person: ["asset-front", "asset-face"],
        product: ["prod-1", "prod-2", "prod-3"],
        scene: ["scene-1"],
        brand: [],
      },
      editorialConfig: { productCategory: "apparel", visualStylePreset: "morandi_orient" },
      modules: [
        { id: "DP-01", name: "封面开篇", type: "hero", enabled: true },
        { id: "DP-06A", name: "全景展示", type: "model", enabled: true },
        { id: "DP-03B", name: "尺码表", type: "size", enabled: true },
      ],
    };

    const compiled = compileDetailPrompts(project);
    const hero = compiled.units.find((u: any) => u.moduleId === "DP-01");
    const model = compiled.units.find((u: any) => u.moduleId === "DP-06A");
    const size = compiled.units.find((u: any) => u.moduleId === "DP-03B");

    expect(hero.bound_assets[0]).toBe("asset-face");
    expect(hero.positive_prompt).toContain("STRICT IDENTITY & FACE LOCK");
    expect(hero.positive_prompt).toContain("<IMAGE_1>：【最高优先级 · 角色库人脸锁死主锚点】");
    expect(hero.negative_prompt).toContain("严禁换脸");

    expect(model.bound_assets[0]).toBe("asset-face");
    expect(size.bound_assets).not.toContain("asset-face");
    expect(size.positive_prompt).not.toContain("STRICT IDENTITY & FACE LOCK");
  });

  it("buildSingleFrameStoryboardPrompt 在引用角色视图时注入 <IMAGE_1> 锁脸指令", () => {
    const prompt = buildSingleFrameStoryboardPrompt({
      shot: {
        id: "s1",
        order: 1,
        title: "开场亮相",
        type: "talking_head",
        caption: "欢迎来到直播间",
        camera: "中景",
        action: "自然微笑",
        props: "",
        scene: "极简展厅",
        characterNames: ["序缇模特"],
        characterId: character.id,
        characterAngle: "side_profile",
        durationSec: 5,
        storyboardPrompt: "",
        status: "pending",
      },
      assetsConfig: { aspectRatio: "9:16" },
      shotChar: { name: "序缇模特", persona: "知性东方骨相", hasFaceAnchor: true },
      hasRefs: true,
      charRefCount: 2,
    });
    expect(prompt).toContain("STRICT IDENTITY & FACE LOCK");
    expect(prompt).toContain("<IMAGE_1>");
    expect(prompt).toContain("<IMAGE_2>");
  });

  it("applyCharacterFaceLockToMediaInputs 自动将 face 视图排到首位并追加锁脸指令", () => {
    const files = [
      { id: "prod-1", name: "dress.png", metadata: { kind: "product" } },
      {
        id: "char-front",
        name: "front.png",
        metadata: { kind: "character", characterName: "序缇模特", characterViewSlot: "front" },
      },
      {
        id: "char-face",
        name: "face.png",
        metadata: { kind: "character", characterName: "序缇模特", characterViewSlot: "face" },
      },
    ];
    const res = applyCharacterFaceLockToMediaInputs(files, "身穿香云纱连衣裙站在庭院");
    expect(res.locked).toBe(true);
    expect(res.files.map((f) => f.id)).toEqual(["char-face", "char-front", "prod-1"]);
    expect(res.prompt).toContain("STRICT IDENTITY & FACE LOCK");
    expect(res.prompt).toContain("<IMAGE_1>");
  });
});
