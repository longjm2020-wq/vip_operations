import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import type { Request, Response } from "express";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Studio } from "../../packages/aigc-engine/index.mjs";
import type { Actor } from "../../apps/api/src/core.js";
import type { Tx } from "../../packages/database/src/index.js";
import { extractChatAigcHandoff } from "../../packages/contracts/src/chat-aigc-handoff.js";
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

import { handleDramaStudio } from "../../apps/api/src/modules/aigc/drama-studio.js";

const XUTI_BRAND_FILM_TEXT = `一、品牌宣传片策划思路
以非遗草木染与当代都市通勤为双线，呈现《序缇》东方秩序美学。
二、60 秒品牌宣传片分镜脚本
• 00:00-00:05 | 视觉破题
画面：超微距镜头，一滴细雨滑过草木染深蓝真丝纹理；快速切至江南青石板巷口，一抹素雅衣角轻轻拂过雕花窗棂。
旁白：“诗意，不该只是博物馆里的标本。”
• 00:05-00:22 | 工艺升级（非遗与当代融合）
画面：染坊内老匠人提起浸染好的蓝布，水色浓淡如江南烟雨；切特写，绣娘指尖丝线穿梭，勾勒出极简暗纹；丝线一拉无缝转场至现代工作室，设计师在立裁人台上利落剪裁出当代廓形。
旁白：“在江南的烟雨与丝线之间，我们寻回被时光遗忘的东方风雅，用当代极简的剪裁，让非遗手艺重新呼吸。”
• 00:22-00:48 | 生活兑现（面料与版型实证）
画面：都市清晨，女性身着序缇新中式服饰走出写字楼，长镜头跟拍行走时的衣摆垂坠与面料光泽；依次切入午后茶室执杯、美术馆驻足、傍晚拂花等日常片段，展现不同场景下的挺括与松弛。
旁白：“掬水月在手，弄花香满衣。当快节奏冲淡了日常，一件懂你的衣裳，就是随身携带的东方秩序。”
• 00:48-01:00 | 品牌收尾（视觉定格与 CTA）
画面：极简留白空间内，人物从容回眸，画面淡出至干净素色背景，居中呈现序缇 Logo 与广告语。
旁白：“传承美，发现美，感受美。序缇——传承有序，简约不凡。”
三、拍摄与交付自检要点
• 质感实证：全程用微距面料、领口盘扣/暗纹细节与动态行走画面替代空泛口号。
• 视觉规范：片尾 Logo 保持比例完整与充足留白，字幕层级简洁，确保手机端缩略图清晰可读。
如需继续推进，我可以为您：
• 导出完整的 Word/PPT 策划案文档；
• 直接生成 60 秒知性女声旁白配音（MP3）；
• 拆解为逐镜分镜脚本，在 AIGC 视频/短剧工坊中启动画面生成。`;

const MULTI_EPISODE_SCRIPT = `第 1 集《无名来信》（60~90 秒）
场 1 | 日 | 外 | 江南老城区青石板巷 | 沈清禾
△ 细雨绵绵。沈清禾撑伞快步前行，手里攥着无署名信笺。
沈清禾（画外音）：三年前他们说，做慢时尚必死。
场 2 | 日 | 内 | 旧草木染作坊后院 | 沈清禾、顾老先生
顾老先生：不卖布，不招人，请回吧。
沈清禾：这抹蓝，染足七遍，每遍都要等风来。

第 2 集《七遍等风》（60~90 秒）
场 1 | 日 | 内 | 旧草木染作坊正堂 | 沈清禾、顾老先生
△ 暖黄灯光下，顾老先生打开雕花樟木箱取出绣样。
顾老先生：这是失传的"有序纹"。
沈清禾：太美了，我想把它做成系列。`;

const DETAIL_COPY_TEXT = `电商详情页卖点策划案
商品名称：序缇桑蚕丝提花连衣裙
品类：女装连衣裙
主色：烟雨靛蓝
面料成分：100% 桑蚕丝（重磅真丝提花）
品牌名称：序缇
品牌调性：东方极简 · 当代松弛
核心卖点：
- 精选非遗灵感暗纹提花面料，光泽温润且透气亲肤
- 立体高腰剪裁，修饰腰臀比例并兼顾日常行走松弛感
- 领口手工一字盘扣工艺，微距细节凸显新中式质感
- 一衣多穿覆盖通勤、茶室与晚宴多场景穿搭
如需继续推进，我可以为您直接生成详情页视觉排版。`;

const fullActor: Actor = {
  id: "21",
  username: "creator",
  displayName: "创作测试",
  permissions: ["aigc.use", "product.read"],
  roleCodes: ["USER"],
};

const noProductActor: Actor = {
  id: "22",
  username: "aigc_only",
  displayName: "仅 AIGC 权限",
  permissions: ["aigc.use"],
  roleCodes: ["USER"],
};

function createMockRes() {
  let statusCode = 200;
  let body: unknown;
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      body = payload;
      return res;
    },
    getStatus: () => statusCode,
    getBody: () => body,
  };
  return res;
}

beforeAll(async () => {
  const pg = (fixture.database = new PGlite());
  await pg.exec(
    "CREATE TABLE users(id bigint PRIMARY KEY); INSERT INTO users VALUES(21),(22);",
  );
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

describe("主对话 → AIGC 创作工坊无缝衔接", () => {
  it("精准解析 60 秒时间轴品牌短片并剔除交付说明与引导尾注", () => {
    const plan = extractChatAigcHandoff(
      XUTI_BRAND_FILM_TEXT,
      "帮我写一条序缇 60 秒品牌宣传片分镜脚本",
    );
    expect(plan).not.toBeNull();
    expect(plan?.kind).toBe("video_script");
    if (!plan || plan.kind !== "video_script") return;

    expect(plan.targetDurationSec).toBe(60);
    expect(plan.shotCount).toBeGreaterThanOrEqual(4);
    expect(plan.creativeBrief).toContain("微距面料");
    expect(plan.scriptText).not.toContain("如需继续推进");
    expect(plan.voiceoverText).toContain("诗意，不该只是博物馆里的标本。");
    expect(plan.voiceoverText).toContain("传承有序，简约不凡。");
    expect(plan.voiceoverText).not.toContain("超微距镜头");
    expect(plan.voiceoverText).not.toContain("导出完整的 Word/PPT");

    const shots = parseDramaScriptToShots(plan.scriptText, {}, 12, 60);
    expect(shots.length).toBeGreaterThanOrEqual(5);
    expect(shots.some((s) => s.speaker === "画面")).toBe(false);
    expect(shots.every((s) => s.durationSec >= 4 && s.durationSec <= 10)).toBe(
      true,
    );
    expect(shots[0].dialogue).toContain("诗意，不该只是博物馆里的标本");
    expect(shots[0].action).toContain("超微距镜头");
    const craftSubShots = shots.filter((s) => s.title.includes("工艺升级"));
    expect(craftSubShots.length).toBeGreaterThanOrEqual(2);
    expect(craftSubShots.every((s) => s.action.trim().length > 0)).toBe(true);
    expect(craftSubShots.every((s) => s.dialogue.trim().length > 0)).toBe(true);
    expect(
      shots.some((s) => s.action.includes("拍摄与交付") || s.action.includes("导出完整")),
    ).toBe(false);
  });

  it("识别多集短剧脚本并返回 episodeCount = 2 与分集详情", () => {
    const plan = extractChatAigcHandoff(MULTI_EPISODE_SCRIPT, "输出第一、二集短剧脚本");
    expect(plan).not.toBeNull();
    expect(plan?.kind).toBe("video_script");
    if (!plan || plan.kind !== "video_script") return;

    expect(plan.episodeCount).toBe(2);
    expect(plan.episodes).toHaveLength(2);
    expect(plan.episodes?.[0].title).toContain("无名来信");
    expect(plan.episodes?.[1].title).toContain("七遍等风");
    expect(plan.shotCount).toBeGreaterThanOrEqual(4);
  });

  it("识别电商详情页卖点策划案并提取基础属性与卖点列表", () => {
    const plan = extractChatAigcHandoff(DETAIL_COPY_TEXT, "策划一条详情页文案");
    expect(plan).not.toBeNull();
    expect(plan?.kind).toBe("detail_copy");
    if (!plan || plan.kind !== "detail_copy") return;

    expect(plan.productName).toBe("序缇桑蚕丝提花连衣裙");
    expect(plan.material).toContain("桑蚕丝");
    expect(plan.primaryColor).toBe("烟雨靛蓝");
    expect(plan.brandName).toBe("序缇");
    expect(plan.sellingPoints.length).toBeGreaterThanOrEqual(3);
  });

  it("普通问答回复返回 null，不误触发衔接栏", () => {
    expect(
      extractChatAigcHandoff(
        "今天杭州天气多云转小雨，气温 14~19℃，建议出门携带雨伞并注意保暖。",
        "杭州今天天气怎么样",
      ),
    ).toBeNull();
  });

  it("POST /drama/handoff 真实落库至 AI 智能成片与短剧工坊并校验 product.read 权限", async () => {
    const plan = extractChatAigcHandoff(
      XUTI_BRAND_FILM_TEXT,
      "帮我写一条序缇 60 秒品牌宣传片分镜脚本",
    );
    expect(plan?.kind).toBe("video_script");
    if (!plan || plan.kind !== "video_script") return;

    const wfRes = createMockRes();
    const handledWf = await handleDramaStudio(
      {} as Studio,
      fullActor,
      "/drama/handoff",
      { method: "POST" } as Request,
      wfRes as unknown as Response,
      async () => ({
        target: "workflow",
        title: plan.title,
        scriptText: plan.scriptText,
        aspectRatio: plan.aspectRatio,
        genre: plan.genre,
        visualStyle: "电影写实",
        targetDurationSec: plan.targetDurationSec,
        creativeBrief: plan.creativeBrief,
      }),
    );
    expect(handledWf).toBe(true);
    expect(wfRes.getStatus()).toBe(201);
    const wfBody = wfRes.getBody() as {
      target: string;
      workflowId: string;
      shotCount: number;
      href: string;
    };
    expect(wfBody.target).toBe("workflow");
    expect(wfBody.shotCount).toBeGreaterThanOrEqual(4);
    expect(wfBody.href).toBe(
      `/aigc?view=talk-video&mode=workflow&workflow=${encodeURIComponent(wfBody.workflowId)}&tab=shots`,
    );

    const wfRows = (
      await fixture.database!.query<{
        stage: string;
        shots: unknown[];
        assets_config: { creativeBrief?: string };
      }>(
        "SELECT stage, shots, assets_config FROM public.commerce_talk_workflows WHERE id=$1::uuid",
        [wfBody.workflowId],
      )
    ).rows;
    expect(wfRows).toHaveLength(1);
    expect(wfRows[0].stage).toBe("review_script");
    expect(wfRows[0].shots.length).toBeGreaterThanOrEqual(4);
    expect(wfRows[0].assets_config.creativeBrief).toContain("微距面料");

    // 缺少 product.read 时请求 workflow 应抛出 403
    const deniedRes = createMockRes();
    await expect(
      handleDramaStudio(
        {} as Studio,
        noProductActor,
        "/drama/handoff",
        { method: "POST" } as Request,
        deniedRes as unknown as Response,
        async () => ({
          target: "workflow",
          title: plan.title,
          scriptText: plan.scriptText,
          aspectRatio: "9:16",
        }),
      ),
    ).rejects.toMatchObject({ status: 403 });

    // 落库至短剧工坊并自动提取圣经场景
    const dramaRes = createMockRes();
    const handledDrama = await handleDramaStudio(
      {} as Studio,
      noProductActor,
      "/drama/handoff",
      { method: "POST" } as Request,
      dramaRes as unknown as Response,
      async () => ({
        target: "drama",
        title: plan.title,
        scriptText: plan.scriptText,
        aspectRatio: plan.aspectRatio,
        genre: plan.genre,
        visualStyle: "电影写实",
        targetDurationSec: plan.targetDurationSec,
        creativeBrief: plan.creativeBrief,
      }),
    );
    expect(handledDrama).toBe(true);
    expect(dramaRes.getStatus()).toBe(201);
    const dramaBody = dramaRes.getBody() as {
      target: string;
      seriesId: string;
      episodeCount: number;
      shotCount: number;
      href: string;
    };
    expect(dramaBody.target).toBe("drama");
    expect(dramaBody.episodeCount).toBe(1);
    expect(dramaBody.shotCount).toBeGreaterThanOrEqual(4);
    expect(dramaBody.href).toBe(
      `/aigc?view=drama&series=${encodeURIComponent(dramaBody.seriesId)}&tab=board`,
    );

    const seriesRows = (
      await fixture.database!.query<{ bible: { scenes: Array<{ name: string }> } }>(
        "SELECT bible FROM public.drama_series WHERE id=$1::uuid",
        [dramaBody.seriesId],
      )
    ).rows;
    expect(seriesRows).toHaveLength(1);
    expect(seriesRows[0].bible.scenes.length).toBeGreaterThanOrEqual(2);
  });
});
