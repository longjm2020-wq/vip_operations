import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Context } from "../../apps/api/src/core.js";
import type { Tx } from "../../packages/database/src/index.js";
import { parseDramaScriptToShots } from "../../packages/contracts/src/drama-studio.js";

const fixture = vi.hoisted(() => ({ database: null as PGlite | null }));

vi.mock("../../packages/database/src/index.js", async (original) => {
  const actual =
    await original<typeof import("../../packages/database/src/index.js")>();
  const wrap = (connection: Pick<PGlite, "query">) => ({
    $queryRawUnsafe: async (sql: string, ...parameters: unknown[]) =>
      (await connection.query(sql, parameters)).rows,
    $executeRawUnsafe: async (sql: string, ...parameters: unknown[]) =>
      (await connection.query(sql, parameters)).affectedRows || 0,
  });
  return {
    ...actual,
    db: {
      $queryRawUnsafe: async (sql: string, ...parameters: unknown[]) =>
        (await fixture.database!.query(sql, parameters)).rows,
      $executeRawUnsafe: async (sql: string, ...parameters: unknown[]) =>
        (await fixture.database!.query(sql, parameters)).affectedRows || 0,
      $transaction: (work: (tx: Tx) => Promise<unknown>) =>
        fixture.database!.transaction((tx) => work(wrap(tx) as unknown as Tx)),
    },
  };
});

import {
  assistantToolDefinitions,
  executeAssistantTool,
  type AssistantToolSession,
} from "../../apps/api/src/modules/workspace/assistant-tools.js";

const SAMPLE_EP1 = `场 1 | 日 | 外 | 江南老城区青石板巷 | 沈清禾
△ 细雨绵绵。沈清禾撑着素色油纸伞快步前行，特写她攥紧的无署名信笺。
△ [音效] 雨滴敲打伞面与青石板的脚步声。
沈清禾（画外音）：三年前他们说，做慢时尚必死。
场 2 | 日 | 内 | 旧草木染作坊后院 | 沈清禾、顾老先生
△ 木门推开。满院靛蓝染布在雨雾中轻摆，顾老先生背对镜头翻动染缸。
顾老先生：不卖布，不招人，请回吧。
△ 沈清禾停步，指尖轻触最深的那匹蓝布。
沈清禾：这抹蓝，染足七遍，每遍都要等风来。
△ [片尾强卡点] 顾老先生猛然回头，眼神震动紧盯沈清禾。
顾老先生：你从哪学来的眼力？`;

const SAMPLE_EP2 = `场 1 | 日 | 内 | 旧草木染作坊正堂 | 沈清禾、顾老先生
△ 暖黄灯光下，顾老先生打开雕花樟木箱，取出一卷泛黄的绣样展开。
△ [特写] 绣样上鹤立云间、兰生石畔，丝线泛着温润光泽。
顾老先生：这是失传的"有序纹"。
沈清禾：太美了，我想把它做成系列。
顾老先生（轻叹）：会绣它的人，城南只剩陆阿婆一个。
顾老先生：可她早就封针了。
场 2 | 日 | 外 | 染坊外青石板巷口 | 沈清禾、周明远
△ 雨势渐小，周明远撑黑伞拦在巷口。
周明远：沈设计师，那块地明天就签约拆迁。
沈清禾：给我七天，我让这条巷子自己说话。`;

const aigcActor: Context = {
  actor: {
    id: "11",
    username: "director",
    displayName: "导演测试",
    permissions: ["product.read", "product.update", "aigc.use"],
    roleCodes: ["USER"],
  },
  requestId: "drama-tool-test",
};

const noAigcActor: Context = {
  actor: {
    id: "12",
    username: "viewer",
    displayName: "无权限测试",
    permissions: ["product.read", "product.update"],
    roleCodes: ["USER"],
  },
  requestId: "drama-tool-denied",
};

beforeAll(async () => {
  const pg = (fixture.database = new PGlite());
  await pg.exec("CREATE TABLE users(id bigint PRIMARY KEY); INSERT INTO users VALUES(11),(12);");
  await pg.exec(
    await readFile(
      "packages/database/migrations/134_commerce_talk_workflows.sql",
      "utf8",
    ),
  );
  await pg.exec(
    await readFile(
      "packages/database/migrations/165_drama_series_studio.sql",
      "utf8",
    ),
  );
}, 30000);

afterAll(async () => {
  await fixture.database?.close();
});

beforeEach(async () => {
  await fixture.database!.exec(
    "TRUNCATE drama_episodes, drama_series, commerce_talk_workflows CASCADE",
  );
});

describe("主对话直连短剧工坊 create_drama_project 与增强拆镜器", () => {
  it("parseDramaScriptToShots 精准解析标准分场、△动作与括号画外音并按目标时长分配", () => {
    const shots = parseDramaScriptToShots(
      SAMPLE_EP1,
      {
        characters: [
          { id: "c1", name: "沈清禾", role: "女主", costumeState: "", voiceName: "" },
          { id: "c2", name: "顾老先生", role: "匠人", costumeState: "", voiceName: "" },
        ],
        scenes: [],
        props: [],
        styleRules: "",
      },
      10,
      75,
    );

    expect(shots.length).toBeGreaterThanOrEqual(7);
    expect(shots[0].scene).toContain("江南老城区青石板巷");
    expect(shots[0].action.startsWith("△")).toBe(false);
    expect(shots[0].title).toBe("黄金 3 秒钩子");
    expect(shots.at(-1)?.title).toBe("下集悬念卡点");

    const voShot = shots.find(
      (s) => s.speaker === "沈清禾" && s.dialogue.includes("慢时尚"),
    );
    expect(voShot?.action).toContain("画外音");
    expect(shots.some((s) => s.scene.includes("旧草木染作坊后院"))).toBe(true);

    const totalSec = shots.reduce((sum, s) => sum + s.durationSec, 0);
    expect(totalSec).toBeGreaterThanOrEqual(60);
    expect(totalSec).toBeLessThanOrEqual(90);
    expect(shots.every((s) => s.durationSec >= 4 && s.durationSec <= 10)).toBe(
      true,
    );
  });

  it("工具清单按 aigc.use 权限暴露且执行时拒绝越权调用", async () => {
    expect(
      assistantToolDefinitions(noAigcActor).some(
        (t) => t.function.name === "create_drama_project",
      ),
    ).toBe(false);
    expect(
      assistantToolDefinitions(aigcActor).some(
        (t) => t.function.name === "create_drama_project",
      ),
    ).toBe(true);

    const deniedSession: AssistantToolSession = {
      evidence: [],
      actions: [],
      memorySuggestions: [],
    };
    const deniedResult = await executeAssistantTool(
      noAigcActor,
      "create_drama_project",
      JSON.stringify({
        title: "越权测试",
        episodes: [{ title: "第1集", scriptText: SAMPLE_EP1 }],
      }),
      deniedSession,
      true,
      [],
    );
    expect(deniedResult).toMatchObject({
      ok: false,
      summary: "该能力不可用或无权访问",
    });
  });

  it("有权限时创建剧集圣经、2 集多镜分镜、第 1 集智能成片工作流并生成直达卡片", async () => {
    const session: AssistantToolSession = {
      evidence: [],
      actions: [],
      memorySuggestions: [],
    };
    const result = (await executeAssistantTool(
      aigcActor,
      "create_drama_project",
      JSON.stringify({
        title: "东方有序",
        genre: "非遗匠心",
        aspectRatio: "9:16",
        visualStyle: "江南冷暖电影写实",
        logline: "年轻设计师寻访失传有序纹拯救老染坊。",
        styleRules: "冷雨青蓝外景与暖黄木作坊内景对比，全程保持角色服装与面容一致。",
        characters: [
          { name: "沈清禾", role: "女主", costumeState: "素色棉麻风衣", voiceName: "知性女声" },
          { name: "顾老先生", role: "老匠人", costumeState: "靛蓝粗布盘扣衫", voiceName: "沉稳老年男声" },
        ],
        scenes: [
          { name: "旧草木染作坊后院", lighting: "阴雨天柔光" },
          { name: "旧草木染作坊正堂", lighting: "暖黄吊灯侧光" },
        ],
        episodes: [
          { title: "无名来信", scriptText: SAMPLE_EP1, targetDurationSec: 75 },
          { title: "七遍等风", scriptText: SAMPLE_EP2, targetDurationSec: 75 },
        ],
      }),
      session,
      true,
      [],
    )) as {
      ok: boolean;
      seriesId: string;
      dramaHref: string;
      firstWorkflowId?: string;
      firstWorkflowHref?: string;
      episodes: Array<{ shotCount: number; totalDurationSec: number }>;
      totalShotCount: number;
      totalDurationSec: number;
    };

    expect(result.ok).toBe(true);
    expect(result.dramaHref).toContain(
      `/aigc?view=drama&series=${result.seriesId}&tab=board`,
    );
    expect(result.firstWorkflowId).toBeTruthy();
    expect(result.firstWorkflowHref).toContain(
      `/aigc?view=talk-video&mode=workflow&workflow=${result.firstWorkflowId}`,
    );
    expect(result.episodes).toHaveLength(2);
    expect(result.episodes[0].shotCount).toBeGreaterThanOrEqual(7);
    expect(result.episodes[1].shotCount).toBeGreaterThanOrEqual(7);
    expect(result.episodes[0].totalDurationSec).toBeGreaterThanOrEqual(60);
    expect(result.episodes[0].totalDurationSec).toBeLessThanOrEqual(90);
    expect(result.episodes[1].totalDurationSec).toBeGreaterThanOrEqual(60);
    expect(result.episodes[1].totalDurationSec).toBeLessThanOrEqual(90);

    const seriesCount = await fixture.database!.query<{ cnt: string }>(
      "SELECT count(*)::text AS cnt FROM drama_series",
    );
    const epCount = await fixture.database!.query<{ cnt: string }>(
      "SELECT count(*)::text AS cnt FROM drama_episodes",
    );
    const wfCount = await fixture.database!.query<{ cnt: string }>(
      "SELECT count(*)::text AS cnt FROM commerce_talk_workflows",
    );
    expect(seriesCount.rows[0].cnt).toBe("1");
    expect(epCount.rows[0].cnt).toBe("2");
    expect(wfCount.rows[0].cnt).toBe("1");

    expect(session.evidence).toHaveLength(1);
    expect(session.evidence[0].title).toContain("东方有序");
    expect(session.evidence[0].href).toBe(result.dramaHref);
    expect(session.evidence[0].rows?.length).toBeGreaterThanOrEqual(3);
  });
});
