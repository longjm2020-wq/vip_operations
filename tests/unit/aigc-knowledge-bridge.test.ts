import { describe, expect, test } from "vitest";
import {
  AIGC_KNOWLEDGE_DOMAIN_CATEGORIES,
  AIGC_KNOWLEDGE_DOMAIN_META,
  aigcKnowledgeConfigSchema,
  aigcKnowledgeDomains,
  detailKnowledgeEnhanceSchema,
  digitalHumanKnowledgeAssistSchema,
  dramaKnowledgeAssistSchema,
} from "../../packages/contracts/src/aigc-knowledge.js";
import { dramaBibleSchema } from "../../packages/contracts/src/drama-studio.js";
import { workflowAssetsConfigSchema } from "../../packages/contracts/src/commerce-talk-workflow.js";
import { buildAigcKnowledgePromptBlock } from "../../apps/api/src/modules/aigc/aigc-knowledge.js";

describe("AIGC 四大板块知识库增强契约与安全边界", () => {
  test("四大创作板块均有完整的推荐知识分类与展示文案", () => {
    expect([...aigcKnowledgeDomains]).toEqual([
      "talk_video",
      "detail",
      "digital_human",
      "drama",
    ]);
    for (const domain of aigcKnowledgeDomains) {
      expect(AIGC_KNOWLEDGE_DOMAIN_CATEGORIES[domain].length).toBeGreaterThanOrEqual(3);
      expect(AIGC_KNOWLEDGE_DOMAIN_META[domain].label.length).toBeGreaterThan(0);
      expect(AIGC_KNOWLEDGE_DOMAIN_META[domain].hint.length).toBeGreaterThan(0);
    }
    expect(AIGC_KNOWLEDGE_DOMAIN_CATEGORIES.drama[0]).toBe("剧本与内容");
    expect(AIGC_KNOWLEDGE_DOMAIN_CATEGORIES.detail[0]).toBe("视觉与品牌");
    expect(AIGC_KNOWLEDGE_DOMAIN_CATEGORIES.talk_video[0]).toBe("视频与导演");
  });

  test("提示词拼装保留非保密章节并严格脱敏保密授权笔记的 heading", () => {
    const result = buildAigcKnowledgePromptBlock(
      [
        {
          noteId: "11111111-1111-4111-8111-111111111111",
          title: "品牌视觉 VI 规范",
          category: "视觉与品牌",
          heading: "主色与字体阶梯",
          excerpt: "品牌主色统一为 #2F70E3，详情页标题简洁克制。",
          pinned: true,
          confidential: false,
        },
        {
          noteId: "22222222-2222-4222-8222-222222222222",
          title: "内部爆款转化心法",
          category: "运营与增长",
          heading: "绝密选品内部阈值",
          excerpt: "前三秒先抛痛点反差，再展示面料垂坠特写。",
          pinned: false,
          confidential: true,
        },
      ],
      6500,
    );

    expect(result.promptBlock).toContain("【公司知识库增强指引】");
    expect(result.promptBlock).toContain("品牌视觉 VI 规范");
    expect(result.promptBlock).toContain("保密授权·仅内化方法论");
    expect(result.promptBlock).toContain("严禁在输出中原文照搬");
    expect(result.confidentialHitCount).toBe(1);
    expect(result.hits).toHaveLength(2);
    expect(result.hits[0].heading).toBe("主色与字体阶梯");
    expect(result.hits[0].pinned).toBe(true);
    // 保密笔记绝不向前端暴露具体章节名
    expect(result.hits[1].confidential).toBe(true);
    expect(result.hits[1].heading).toBe("");
  });

  test("提示词拼装严格遵守 maxChars 总长度上限", () => {
    const longExcerpt = "核心规范内容。".repeat(200);
    const result = buildAigcKnowledgePromptBlock(
      [
        {
          noteId: "11111111-1111-4111-8111-111111111111",
          title: "笔记 A",
          category: "视频与导演",
          heading: "H1",
          excerpt: longExcerpt,
          pinned: true,
          confidential: false,
        },
        {
          noteId: "22222222-2222-4222-8222-222222222222",
          title: "笔记 B",
          category: "后期与剪辑",
          heading: "H2",
          excerpt: longExcerpt,
          pinned: false,
          confidential: false,
        },
      ],
      1100,
    );
    expect(result.hits).toHaveLength(1);
    expect(result.hits[0].title).toBe("笔记 A");
  });

  test("旧版剧集圣经与工作流配置缺少知识库字段时无缝兼容默认值", () => {
    const bible = dramaBibleSchema.parse({
      characters: [],
      scenes: [],
      props: [],
      styleRules: "冷调电影感",
    });
    expect(bible.knowledgeEnabled).toBe(true);
    expect(bible.knowledgeNoteIds).toEqual([]);

    const wfAssets = workflowAssetsConfigSchema.parse({});
    expect(wfAssets.knowledgeEnabled).toBe(true);
    expect(wfAssets.knowledgeNoteIds).toEqual([]);

    expect(aigcKnowledgeConfigSchema.parse({}).knowledgeEnabled).toBe(true);
    expect(
      detailKnowledgeEnhanceSchema.parse({}).knowledgeEnabled,
    ).toBe(true);
    expect(
      digitalHumanKnowledgeAssistSchema.parse({
        mode: "qa_reply",
        prompt: "这件风衣起球吗？",
      }).knowledgeEnabled,
    ).toBe(true);
    expect(
      dramaKnowledgeAssistSchema.parse({ action: "smart_split" }).targetShotCount,
    ).toBe(8);
  });
});
