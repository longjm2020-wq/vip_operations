import { describe, expect, it } from "vitest";
import {
  buildSkillSignature,
  classifyFailureAndRecover,
  computeExecutionWaves,
  computeReadySteps,
  deriveTaskRunStatus,
  detectLocalCompoundPlan,
  isCompoundTaskRequest,
  validateTaskGraph,
  verifyStepReceipt,
  type TaskStep,
} from "../../packages/contracts/src/task-engine.js";
import { aiFeatures } from "../../packages/contracts/src/ai-management.js";
import { classifyFeatureUsageCategory } from "../../apps/api/src/ai-daily-usage.js";
import { buildDeliveryReport } from "../../apps/api/src/modules/workspace/task-engine.js";

describe("通用任务执行引擎 · 契约与核心调度", () => {
  it("准确识别多步复合指令并严格拦截高危或提问语句", () => {
    expect(
      isCompoundTaskRequest(
        "先在桌面新建文件夹「春装」并加10个子目录，再去百度搜索春款流行趋势，最后汇总给我",
      ),
    ).toBe(true);
    expect(
      isCompoundTaskRequest(
        "帮我在桌面建一个目录「样衣」里面建5个空白文本，顺便用汽水音乐播放《爱你》",
      ),
    ).toBe(true);

    // 高危语句与纯提问必须拦截
    expect(isCompoundTaskRequest("先删除桌面全部文件再帮我汇总")).toBe(false);
    expect(isCompoundTaskRequest("先帮我运行 powershell 脚本再建目录")).toBe(false);
    expect(isCompoundTaskRequest("先输入我的密码登录再看订单")).toBe(false);
    expect(isCompoundTaskRequest("请问怎么先建文件夹再搜索百度？")).toBe(false);
    // 简短单步操作不误触发复合引擎
    expect(isCompoundTaskRequest("打开记事本")).toBe(false);
  });

  it("本地规则快速拆解多步复合任务并生成并行波次与汇总依赖", () => {
    const plan = detectLocalCompoundPlan(
      "先在桌面新建文件夹「春装」里面加10个子目录，再去百度搜索春款流行趋势，最后汇总结果给我",
    );
    expect(plan).not.toBeNull();
    expect(plan!.steps).toHaveLength(3);
    expect(plan!.steps[0].tool).toBe("desktop.file_plan");
    expect(plan!.steps[0].channel).toBe("local_code");
    expect(plan!.steps[0].params.folderName).toBe("春装");
    expect(plan!.steps[0].params.count).toBe(10);
    expect(plan!.steps[1].tool).toBe("browser.background");
    expect(plan!.steps[1].channel).toBe("background_browser");
    expect(plan!.steps[2].tool).toBe("assistant.synthesize");
    expect(plan!.steps[2].dependsOn).toEqual(["s1", "s2"]);

    const check = validateTaskGraph(plan!.steps);
    expect(check.ok).toBe(true);
    if (check.ok) {
      // 第一阶段 s1(本机代码) 与 s2(后台浏览) 无依赖可并行，且按通道优先级排序
      expect(check.waves).toEqual([["s1", "s2"], ["s3"]]);
    }
    // 无引号写法与逗号隔开两句写法均应精准提取「春装」，绝不误提取为「子」
    const unquoted = detectLocalCompoundPlan(
      "先在桌面新建文件夹春装里面加10个子目录，再去百度搜索春款流行趋势，最后汇总结果给我",
    );
    expect(unquoted).not.toBeNull();
    expect(unquoted!.steps[0].params.folderName).toBe("春装");
    expect(unquoted!.steps[0].params.count).toBe(10);
    expect(unquoted!.steps[0].title).toContain("春装");

    const splitSentence = detectLocalCompoundPlan(
      "先给我在桌面弄个春装目录，往里加12个子目录，再去百度搜索春款流行趋势，最后汇总给我",
    );
    expect(splitSentence).not.toBeNull();
    expect(splitSentence!.steps).toHaveLength(3);
    expect(splitSentence!.steps[0].params.folderName).toBe("春装");
    expect(splitSentence!.steps[0].params.count).toBe(12);

    const namedFolder = detectLocalCompoundPlan(
      "先在桌面建一个叫样衣库的文件夹并在里面新建5个空白文本，顺便用汽水音乐播放《爱你》",
    );
    expect(namedFolder).not.toBeNull();
    expect(namedFolder!.steps[0].params.folderName).toBe("样衣库");
    expect(namedFolder!.steps[0].params.fileKind).toBe("texts");
    expect(namedFolder!.steps[0].params.count).toBe(5);
  });

  it("DAG 安全校验拒绝环依赖、非法通道降级、路径穿越与非 HTTPS 链接", () => {
    const baseStep: TaskStep = {
      stepId: "s1",
      title: "后台建目录",
      tool: "desktop.file_plan",
      channel: "local_code",
      dependsOn: [],
      risk: "reversible_write",
      optional: false,
      params: { folderName: "春装", fileKind: "folders", count: 5 },
      verification: {
        mode: "file_count_verified",
        description: "核验 5 个子目录",
        expectedCount: 5,
        mustNotOverwrite: true,
        requireNonEmptyOutput: false,
      },
      status: "PENDING",
      attempts: 0,
      maxAttempts: 2,
    };

    // 1. 独立桌面工具不允许非法指定 foreground_assist 通道
    const illegalChannel: TaskStep = {
      ...baseStep,
      stepId: "s2",
      tool: "desktop.app_isolated",
      channel: "foreground_assist",
      params: { appName: "画图" },
    };
    expect(validateTaskGraph([illegalChannel]).ok).toBe(false);

    // 2. 路径穿越字符拦截
    const badPath: TaskStep = {
      ...baseStep,
      params: { folderName: "..\\Windows", fileKind: "folder", count: 1 },
    };
    expect(validateTaskGraph([badPath]).ok).toBe(false);

    // 3. 环依赖拦截
    const cycleA: TaskStep = { ...baseStep, stepId: "s1", dependsOn: ["s2"] };
    const cycleB: TaskStep = {
      ...baseStep,
      stepId: "s2",
      dependsOn: ["s1"],
    };
    expect(computeExecutionWaves([cycleA, cycleB])).toBeNull();
    expect(validateTaskGraph([cycleA, cycleB]).ok).toBe(false);

    // 4. 非 HTTPS 网址拦截
    const badUrl: TaskStep = {
      ...baseStep,
      tool: "browser.background",
      channel: "background_browser",
      params: { url: "http://example.com/test" },
    };
    expect(validateTaskGraph([badUrl]).ok).toBe(false);
  });

  it("自动结果验收器严格校验文件落盘数量、防覆盖与网页正文完整性", () => {
    const fileStep: TaskStep = {
      stepId: "s1",
      title: "建12个子目录",
      tool: "desktop.file_plan",
      channel: "local_code",
      dependsOn: [],
      risk: "reversible_write",
      optional: false,
      params: { folderName: "春装", fileKind: "folders", count: 12 },
      verification: {
        mode: "file_count_verified",
        description: "核验 12 个文件夹",
        expectedCount: 12,
        mustNotOverwrite: true,
        requireNonEmptyOutput: false,
      },
      status: "RUNNING",
      attempts: 1,
      maxAttempts: 2,
    };

    // 数量不足应验收失败
    const shortRes = verifyStepReceipt(fileStep, {
      summary: "仅核验 8 个",
      verifiedCount: 8,
      noOverwriteConfirmed: true,
    });
    expect(shortRes.passed).toBe(false);

    // 潜在覆盖风险应验收失败
    const overwriteRes = verifyStepReceipt(fileStep, {
      summary: "已创建 12 个",
      verifiedCount: 12,
      noOverwriteConfirmed: false,
    });
    expect(overwriteRes.passed).toBe(false);

    // 完整核验通过
    const okRes = verifyStepReceipt(fileStep, {
      summary: "已创建并核验 12 个文件夹",
      verifiedCount: 12,
      durationMs: 43,
      noOverwriteConfirmed: true,
    });
    expect(okRes.passed).toBe(true);
    expect(okRes.details.join(" ")).toContain("43 毫秒");
  });

  it("失败诊断器区分网页自动重试与独立桌面绝不接管主桌面原则", () => {
    const webStep: TaskStep = {
      stepId: "s1",
      title: "后台浏览小红书",
      tool: "browser.background",
      channel: "background_browser",
      dependsOn: [],
      risk: "read_only",
      optional: false,
      params: { url: "https://www.xiaohongshu.com/" },
      verification: {
        mode: "browser_content_read",
        description: "读取有效正文",
        mustNotOverwrite: true,
        requireNonEmptyOutput: true,
      },
      status: "RUNNING",
      attempts: 1,
      maxAttempts: 3,
    };
    const webRecover = classifyFailureAndRecover(
      webStep,
      "WEB_INCOMPLETE",
      "网页内容不完整",
    );
    expect(webRecover.shouldAutoRetry).toBe(true);
    expect(webRecover.nextStatus).toBe("RETRYING");

    const isolatedStep: TaskStep = {
      ...webStep,
      stepId: "s2",
      title: "AI 独立桌面点歌",
      tool: "desktop.music_play",
      channel: "isolated_desktop",
      maxAttempts: 1,
    };
    const isoRecover = classifyFailureAndRecover(
      isolatedStep,
      "ISOLATED_DESKTOP_UNAVAILABLE",
      "独立桌面未连接",
    );
    expect(isoRecover.shouldAutoRetry).toBe(false);
    expect(isoRecover.nextStatus).toBe("FAILED");
    expect(isoRecover.recoveryHint).toContain("未接管主桌面");
  });

  it("根据依赖完成情况解锁下游步骤、推导整单状态并生成交付报告与技能签名", () => {
    const plan = detectLocalCompoundPlan(
      "先在桌面新建文件夹「春款」里面加3个子目录，再去百度搜索春款趋势，最后汇总结果给我",
    )!;
    const [s1, s2, s3] = plan.steps;
    expect(computeReadySteps(plan.steps).map((s) => s.stepId)).toEqual(["s1", "s2"]);

    const afterWave1: TaskStep[] = [
      {
        ...s1,
        status: "PASSED",
        receipt: { summary: "已核验 3 个文件夹", verifiedCount: 3 },
        verificationResult: {
          passed: true,
          checkedAt: new Date().toISOString(),
          summary: "已通过文件核验（共 3 项，不覆盖已有文件）。",
          details: [],
        },
      },
      {
        ...s2,
        status: "PASSED",
        receipt: { summary: "已读取百度搜索结果", outputText: "2026 春款流行趋势摘要……" },
        verificationResult: {
          passed: true,
          checkedAt: new Date().toISOString(),
          summary: "后台网页读取验收通过。",
          details: [],
        },
      },
      s3,
    ];
    expect(computeReadySteps(afterWave1).map((s) => s.stepId)).toEqual(["s3"]);
    expect(deriveTaskRunStatus(afterWave1, true)).toBe("RUNNING");

    const allDone: TaskStep[] = [
      afterWave1[0],
      afterWave1[1],
      {
        ...s3,
        status: "PASSED",
        receipt: { summary: "交付汇总完成", outputText: "全部步骤已核验通过" },
        verificationResult: {
          passed: true,
          checkedAt: new Date().toISOString(),
          summary: "交付汇总报告已生成并核验。",
          details: [],
        },
      },
    ];
    expect(deriveTaskRunStatus(allDone, true)).toBe("COMPLETED");
    const report = buildDeliveryReport(
      "测试复合目标",
      allDone,
      { saved: true, name: "春款目录+百度趋势汇总" },
    );
    expect(report.completedCount).toBe(3);
    expect(report.failedCount).toBe(0);
    expect(report.skillSaved).toBe(true);
    expect(buildSkillSignature(allDone)).toBe(
      "desktop.file_plan:local_code:folders->browser.background:background_browser:百度->assistant.synthesize:cloud_synthesis:*",
    );
  });

  it("中央 AI 模型管理已完整登记 assistant_task_planner 且归类为文本推理", () => {
    const entry = aiFeatures.find((f) => f.id === "assistant_task_planner");
    expect(entry).toBeDefined();
    expect(entry?.kind).toBe("structured");
    expect(entry?.group).toBe("小序");
    expect(classifyFeatureUsageCategory("assistant_task_planner")).toBe("text");
  });
});
