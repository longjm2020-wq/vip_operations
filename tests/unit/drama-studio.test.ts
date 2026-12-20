import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { extractVideoTailFrame } from "../../apps/api/src/modules/aigc/drama-studio.js";
import { runMedia } from "../../apps/api/src/modules/workspace/agent-media.js";
import {
  estimateDramaEpisodeMetrics,
  parseDramaScriptToShots,
} from "../../packages/contracts/src/drama-studio.js";

describe("短剧工业化中台契约、尾帧提取与迁移", () => {
  it("parseDramaScriptToShots 识别场景、角色匹配与首尾钩子，estimateDramaEpisodeMetrics 精确核算", () => {
    const script = [
      "【总裁办公室 · 日】",
      "林晚：（推门而入）这份合同第三页谁改了签名？",
      "顾沉：（抬眸微笑）林总终于发现破绽了？",
      "【落地窗前 · 日】",
      "林晚：五年前那场失火案，你也在现场。",
    ].join("\n");
    const shots = parseDramaScriptToShots(
      script,
      {
        characters: [
          {
            id: "ch-1",
            characterId: "11111111-1111-4111-8111-111111111111",
            name: "林晚",
            role: "女主",
            costumeState: "米白西装",
            voiceName: "知性女声",
          },
        ],
        scenes: [{ id: "sc-1", name: "办公室", lighting: "冷白" }],
        props: [],
        styleRules: "",
      },
      8,
    );
    expect(shots).toHaveLength(3);
    expect(shots[0].title).toBe("黄金 3 秒钩子");
    expect(shots[0].characterId).toBe("11111111-1111-4111-8111-111111111111");
    expect(shots[0].scene).toBe("总裁办公室 · 日");
    expect(shots[2].title).toBe("下集悬念卡点");
    expect(shots[2].scene).toBe("落地窗前 · 日");

    const metrics = estimateDramaEpisodeMetrics(
      shots.map((s, i) => (i === 0 ? { ...s, approved: true } : s)),
    );
    expect(metrics.shotCount).toBe(3);
    expect(metrics.approvedCount).toBe(1);
    expect(metrics.totalDurationSec).toBeGreaterThanOrEqual(9);
    expect(metrics.estimatedCostCny).toBeGreaterThan(0);
  });

  it("extractVideoTailFrame 从真实 MP4 精准抽取可解码 PNG 尾帧", async () => {
    const dir = await mkdtemp(join(tmpdir(), "xuti-drama-tail-test-"));
    try {
      const mp4Path = join(dir, "sample.mp4");
      await runMedia([
        "-y", "-f", "lavfi", "-i", "color=c=crimson:s=360x640:d=1.5",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-threads", "2",
        mp4Path,
      ]);
      const tailPng = await extractVideoTailFrame(await readFile(mp4Path));
      const meta = await sharp(tailPng).metadata();
      expect(meta.format).toBe("png");
      expect(meta.width).toBe(360);
      expect(meta.height).toBe(640);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 45000);

  it("迁移 165_drama_series_studio.sql 可在 PostgreSQL/PGlite 干净执行", async () => {
    const db = new PGlite();
    try {
      await db.exec("CREATE TABLE public.users (id bigint PRIMARY KEY);");
      await db.exec(
        await readFile("packages/database/migrations/165_drama_series_studio.sql", "utf8"),
      );
      await db.exec("INSERT INTO public.users (id) VALUES (1);");
      await db.query(
        "INSERT INTO public.drama_series (id, user_id, title) VALUES ($1, 1, '测试短剧')",
        ["22222222-2222-4222-8222-222222222222"],
      );
      await db.query(
        "INSERT INTO public.drama_episodes (id, series_id, user_id, episode_no, title) VALUES ($1, $2, 1, 1, '第 1 集')",
        ["33333333-3333-4333-8333-333333333333", "22222222-2222-4222-8222-222222222222"],
      );
      const count = await db.query<{ c: number }>("SELECT count(*)::int AS c FROM public.drama_episodes");
      expect(count.rows[0].c).toBe(1);
    } finally {
      await db.close();
    }
  }, 30000);
});
