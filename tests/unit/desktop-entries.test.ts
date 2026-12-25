import { describe, expect, it } from "vitest";
import { desktopEntryIntent } from "../../packages/contracts/src/desktop-folder-creation.js";
import {
  classifyAssistantExecution,
  shouldSearchAssistantPublicWeb,
} from "../../packages/contracts/src/assistant-execution.js";
import { planWork } from "../../apps/web/src/assistant-work-mode.js";
import { canInterpret } from "../../apps/web/src/assistant-work-intent.js";

const instruction =
  "在电脑桌面新建一个叫操作电脑测试文件夹，在目录下新建10个记事本文件";
const here = {
  id: "1",
  name: "工作电脑",
  online: true,
  crossWindowAuthorized: true,
};
const base = {
  devices: [here],
  local: here.id,
  preferred: here.id,
  native: true,
  desktop: true,
  extension: false,
  enabled: true,
};
describe("desktop entry plans", () => {
  it("routes a named computer folder to a verified desktop plan without observing a window", () => {
    const text = "在我的电脑新建文件夹自动化测试1225，然后在目录下新建100个记事本";
    expect(classifyAssistantExecution(text)).toEqual({ kind: "desktop" });
    expect(shouldSearchAssistantPublicWeb(text)).toBe(false);
    expect(desktopEntryIntent(text)).toMatchObject({
      plan: {
        parentName: "自动化测试1225",
        createParent: true,
        textFileNames: Array.from({ length: 100 }, (_, i) =>
          "记事本" + String(i + 1).padStart(3, "0") + ".txt"),
      },
    });
    for (const mode of ["smart", "assist", "independent"] as const) {
      const plan = planWork(text, mode, base);
      expect(plan).toMatchObject({
        kind: "files", id: here.id, instruction: text,
        summary: "桌面 / 自动化测试1225 · 100 个文本文件（记事本001.txt 至 记事本100.txt）",
      });
      expect(canInterpret(text, plan, base)).toBe(false);
    }
  });
  it("compiles the single-parent example without inserting any subdirectories", () => {
    expect(desktopEntryIntent(instruction)).toEqual({
      plan: {
        parentName: "操作电脑测试",
        createParent: true,
        textFileNames: Array.from(
          { length: 10 },
          (_, i) => "记事本" + String(i + 1).padStart(2, "0") + ".txt",
        ),
      },
      steps: ["ensure_desktop_entries", "verify"],
    });
    expect(classifyAssistantExecution(instruction)).toEqual({
      kind: "desktop",
    });
    expect(shouldSearchAssistantPublicWeb(instruction)).toBe(false);
  });
  it.each(["smart", "independent", "assist"] as const)(
    "uses code in %s with no VM and respects pause and authorization",
    (mode) => {
      expect(planWork(instruction, mode, base)).toMatchObject({
        kind: "files",
        id: "1",
        instruction,
      });
      expect(
        planWork(instruction, mode, {
          ...base,
          route: "desktop",
          enabled: false,
        }),
      ).toMatchObject({ kind: "blocked" });
      expect(
        planWork(instruction, mode, {
          ...base,
          devices: [{ ...here, crossWindowAuthorized: false }],
        }),
      ).toMatchObject({ kind: "blocked" });
    },
  );
  it.each([
    ["请在本机上创建一个名为样品的文件夹", "样品", true, []],
    ["在这台电脑上新建文件夹「库存」，然后在里面新建两个文本文件", "库存", true, ["记事本01.txt", "记事本02.txt"]],
    ["在桌面新建一个名为样品的文件夹", "样品", true, []],
    [
      "在电脑桌面新建文件夹测试并在其内新建两个记事本",
      "测试",
      true,
      ["记事本01.txt", "记事本02.txt"],
    ],
    [
      "请用命令行在我的电脑桌面新建一个叫测试的文件夹，在里面建 2 个空白文本文件",
      "测试",
      true,
      ["记事本01.txt", "记事本02.txt"],
    ],
    [
      "在桌面“样品”下新建两个文本文档，分别命名为红色、蓝色",
      "样品",
      false,
      ["红色.txt", "蓝色.txt"],
    ],
    [
      "在桌面创建２个txt文件，文件名为“样品01.txt” 至 “样品02.txt”",
      "",
      false,
      ["样品01.txt", "样品02.txt"],
    ],
    [
      "在桌面创建３份文本文件，命名为1.txt到3.txt",
      "",
      false,
      ["1.txt", "2.txt", "3.txt"],
    ],
    [
      "在电脑桌面新建文件夹「笔记」\n在该目录下新建一个记事本文件",
      "笔记",
      true,
      ["记事本01.txt"],
    ],
  ] as const)(
    "parses %s",
    (message, parentName, createParent, textFileNames) => {
      expect(desktopEntryIntent(message)).toMatchObject({
        plan: { parentName, createParent, textFileNames },
      });
    },
  );
  it("honors a named computer and never substitutes a different receiver", () => {
    const request = "在电脑「工作电脑」上桌面新建文件夹“样品”";
    expect(classifyAssistantExecution(request)).toEqual({
      kind: "desktop",
      deviceName: "工作电脑",
    });
    expect(
      planWork(request, "smart", { ...base, preferred: "2" }),
    ).toMatchObject({ kind: "files", id: "1" });
    expect(
      planWork(request, "smart", {
        ...base,
        devices: [here, { ...here, id: "2" }],
      }),
    ).toMatchObject({ kind: "blocked" });
  });
  it.each([
    "在桌面新建0个记事本文件",
    "在我的电脑新建文件夹样品，然后在目录下新建101个记事本",
    "在我的电脑新建文件夹样品，然后在目录下新建两百个记事本",
    "在我的电脑新建文件夹样品，然后在目录下新建100个记事本并删除原文件",
    "在本机上新建文件夹「../库存」，然后在里面新建两个文本文件",
    "在桌面新建101个记事本文件",
    "在桌面新建 10 个文件夹",
    "在桌面新建一个文件夹",
    "在桌面新建一个叫“../目录”的文件夹，在里面新建三份文本文件",
    "在桌面新建3个文本文件，命名为 X01 至 X05",
    "在桌面新建2个txt文件，命名为“a”、“A”",
    "在桌面新建1个记事本文件，命名为“CON”",
    instruction + "，删除旧文件",
    instruction + "，写入客户资料",
    instruction + "，并运行命令",
  ])("requires correction before any write for %s", (message) => {
    expect(desktopEntryIntent(message)).toBe("invalid");
    expect(planWork(message, "smart", base)).toMatchObject({ kind: "blocked" });
    expect(canInterpret(message, planWork(message, "smart", base), base)).toBe(false);
  });
  it.each([
    "怎么在桌面新建10个记事本文件？",
    "不要在桌面新建10个记事本文件",
    "在桌面右键点击新建文本文件",
    "打开记事本",
    "在我的电脑上打开记事本",
    "在我的电脑上新建两个记事本",
    "在我的电脑下载目录下新建一个叫库存的文件夹",
    "在本机上进入文件夹样品，然后在目录下新建100个记事本",
    "如何在我的电脑新建文件夹样品？",
    "不要在我的电脑新建文件夹样品",
    "在桌面新建文件夹“样品”，在里面新建2个子文件夹，命名为A01至A02",
    "在桌面新建文件夹“样品”，在里面新建2个子文件夹，命名为A01至A02，然后在每个子文件夹内新建一个同名文本文件",
  ])("leaves other workflows alone for %s", (message) => {
    expect(desktopEntryIntent(message)).toBeUndefined();
  });
});
