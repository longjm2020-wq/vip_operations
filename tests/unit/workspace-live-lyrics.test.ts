import { describe, expect, test } from "vitest";
import {
  cleanLyricSegment,
  computeLyricStepDurationMs,
  extractModelLyricEntries,
  splitReplyIntoLyricLines,
} from "../../apps/web/src/workspace-live-lyrics-model.js";

describe("工作台首页实况副驾歌词滚动模型", () => {
  test("cleanLyricSegment 剥离小序前缀与末尾冗余句逗并保留问号/感叹号", () => {
    expect(cleanLyricSegment("小序：我可以直接根据你的实时指引来调整，")).toBe(
      "我可以直接根据你的实时指引来调整",
    );
    expect(cleanLyricSegment("小序: 下一步要点右上角的保存按钮吗？")).toBe(
      "下一步要点右上角的保存按钮吗？",
    );
    expect(cleanLyricSegment("已经帮你打开记事本了。")).toBe(
      "已经帮你打开记事本了",
    );
  });

  test("splitReplyIntoLyricLines 将长句与多句回复切分为节奏均匀的歌词行", () => {
    const sample =
      "小序：我可以直接根据你的实时指引和反馈来调整，比如你提供按钮文字我来精准点击，或者告诉我下一步去哪。需要我现在圈出导出按钮吗？";
    const lines = splitReplyIntoLyricLines(sample);
    expect(lines).toEqual([
      "我可以直接根据你的实时指引和反馈来调整",
      "比如你提供按钮文字我来精准点击",
      "或者告诉我下一步去哪",
      "需要我现在圈出导出按钮吗？",
    ]);
  });

  test("extractModelLyricEntries 仅提取小序回复并保持流式增量下稳定的行 ID", () => {
    const step1 = extractModelLyricEntries({
      captions: [
        { key: "user:1", source: "user", text: "帮我看看当前窗口点哪里" },
        {
          key: "model:1",
          source: "model",
          text: "我看到你打开了资源管理器，",
        },
      ],
    });
    expect(step1).toEqual([
      { id: "model:1#0", turnKey: "model:1", text: "我看到你打开了资源管理器" },
    ]);

    const step2 = extractModelLyricEntries({
      captions: [
        { key: "user:1", source: "user", text: "帮我看看当前窗口点哪里" },
        {
          key: "model:1",
          source: "model",
          text: "我看到你打开了资源管理器，你可以先点击左侧的下载目录，然后再点新建文件夹。",
        },
      ],
      hudAnswer: {
        key: "hud-answer-1",
        text: "右上角第三个图标就是视图切换按钮。",
      },
    });
    expect(step2.map((item) => item.id)).toEqual([
      "model:1#0",
      "model:1#1",
      "model:1#2",
      "hud-answer-1#0",
    ]);
    expect(step2.map((item) => item.text)).toEqual([
      "我看到你打开了资源管理器",
      "你可以先点击左侧的下载目录",
      "然后再点新建文件夹",
      "右上角第三个图标就是视图切换按钮",
    ]);
  });

  test("computeLyricStepDurationMs 控制单句步进时长在舒适区间", () => {
    expect(computeLyricStepDurationMs("好的")).toBe(1350);
    expect(computeLyricStepDurationMs("我可以直接根据你的实时指引和反馈来调整")).toBe(2185);
    expect(
      computeLyricStepDurationMs(
        "这是一句非常非常长的小序看屏说明文字用来验证上限截断不会拖慢滚动节奏",
      ),
    ).toBe(2800);
  });
});
