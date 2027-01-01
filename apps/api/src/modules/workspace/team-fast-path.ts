import {
  employeeMemberId, isRetouchPreset, employeeWritingTemplates, supportsSampleRetouch, employeeInspectionGoal, employeeBatchPrefix,
} from "../../../../../packages/contracts/src/assistant-employees.js";
import type { TeamArtifact, TeamPlanStep } from "../../../../../packages/contracts/src/assistant-team.js";
import { exclusiveWork } from "./team-dispatch.js";
import type { TeamExecutionInput } from "./team-executor.js";

const complexWork = /联网|搜索|调研|执行|先.{0,30}再|清单|批量|逐个|同步|投放|外发|导出|打开|转发|计算|对比|多款|跨款|查证|最新|引用|链接|视频|分镜|脚本|修图|图片|生图|配图|海报|文件|附件|表格|文档|下载|上传|发布|上架|发送|审批|严格|验收|质检|合同|支付|退款|下单|操作电脑|命令|目录|多步|分步|分别|协作|然后|接着|再写|https?:|www\.|[a-z]:[\\/]|\b(?:pdf|pptx?|docx?|xlsx?|csv|cli|api|sql|python|html)\b/iu;

export function planningDifficulty(input: TeamExecutionInput) {
  const ctx = input.employeeContext;
  if (!ctx || ctx.goalId || (!ctx.reviewMode || ctx.reviewMode === "strict") || ctx.creativeSpec ||
      input.attachmentIds.length || input.goal.length > 800 || complexWork.test(input.goal))
    return "complex";
  return ctx.origin === "direct" && input.goal.length <= 100 ? "simple" : "standard";
}

// Only server-owned templates can isolate inputs or override the per-task serial default.
export function directEmployeePlan(input: TeamExecutionInput): {
  summary: string;
  steps: TeamPlanStep[];
  sources?: Map<string, string>;
} | undefined {
  const ctx = input.employeeContext;
  if (!ctx || ctx.origin !== "direct" || ctx.goalId || !supportsSampleRetouch(ctx.creativeSpec) ||
      ctx.employees.length !== 1 || input.useKnowledge || input.hasConversationContext) return;
  const { id, profile } = ctx.employees[0];
  if (ctx.employeeId !== id) return;
  const memberId = employeeMemberId(id);
  const goal = input.goal.trim();
  const files = input.attachmentIds;
  if (goal === employeeInspectionGoal && profile.kind === "image" && files.length) {
    return { summary: "直接读取原图并检查像素与重复项", steps: [{
      id: "inspect", memberId, title: "素材体检", instruction: goal,
      dependencies: [], difficulty: "simple", deliverable: "text", acceptance: ["每张图片都有检测结果"],
    }] };
  }
  if (goal.startsWith(employeeBatchPrefix) && !files.length && !ctx.creativeSpec &&
      ["writing","research","custom"].includes(profile.kind) && !exclusiveWork.test(goal)) {
    const [task, ...items] = goal.slice(employeeBatchPrefix.length).split(/\r?\n/u).map((v) => v.trim()).filter(Boolean);
    if (task && items.length >= 2 && items.length <= profile.maxSteps && new Set(items).size === items.length &&
        items.every((item) => item.length + task.length <= 3800) && !/图片|生成视频|生图|附件|文档|下载|表格|文件/u.test(task)) {
      return { summary: "按对象独立完成同一要求", steps: items.map((item, index): TeamPlanStep => ({
        id: "object_" + (index+1), memberId, title: "第 " + (index+1) + " 项 · " + item.slice(0,50),
        instruction: task + "\n仅处理本项资料：" + item, dependencies: [], difficulty: "standard",
        deliverable: profile.kind === "research" ? "research" : "text", acceptance: ["独立交付本项，不得混入其他条目内容。"],
      })) };
    }
  }
  if (isRetouchPreset(goal) && profile.kind === "image" &&
      files.length >= 2 && files.length <= profile.maxSteps && new Set(files).size === files.length) {
    const steps = files.map((_, index): TeamPlanStep => ({
      id: "retouch_" + (index + 1), memberId,
      title: index ? "独立精修第 " + (index + 1) + " 张" : "首张试修",
      instruction: "只处理当前绑定的一张原图，调用 generate_image 精修一次，交付真实图片。不得拼图或使用其他款式替代。",
      deliverable: "image", difficulty: "standard",
      dependencies: index ? ["retouch_1"] : [],
      acceptance: ["对照原图核查商品本色、版型、面料细节和人物身份，成品不得串款。"],
    }));
    return { summary: "首张试修通过后，各原图独立精修。", steps,
      sources: new Map(steps.map((step, index) => [step.id, files[index]])) };
  }
  if (ctx.creativeSpec || profile.kind !== "writing" || (!ctx.reviewMode || ctx.reviewMode === "strict") || files.length ||
      goal.length > 4000 || complexWork.test(goal)) return;
  const template = employeeWritingTemplates.find((t) => goal.startsWith(t.prefix) && goal.slice(t.prefix.length).trim());
  if (!template && (goal.length > 240 ||
      !/^(?:请|帮我|请帮我)?(?:写|撰写|起草|润色|改写|优化)(?:一[篇份段条个])?.{0,48}(?:文案|短文|标题|简介|介绍|通知|说明|邮件)/u.test(goal))) return;
  return {
    summary: "直接交办 · " + (template?.title ?? "单篇文稿"),
    steps: [{
      id: "write", memberId, title: template?.title ?? "文稿交付",
      instruction: template?.instruction ?? "根据任务目标一次完成构思、撰写和自查，直接交付正文。",
      dependencies: [], difficulty: goal.length > 240 || template?.title === "周度复盘" ? "standard" : "simple",
      deliverable: "text", acceptance: ["符合用户要求和岗位规范，保留已知事实，不虚构数据或来源。"],
    }],
  };
}

/** Keep source lines together, without inventing attributes or merging different SKUs. */
export function productFacts(content: string) {
  const lines = content.split(/[\r\n]+/u).map((line) => line.trim()).filter((line) =>
    /(?:款号|货号|SKU|颜色|色调|版型|面料|材质|尺码|卖点|禁忌|限制|红线|不得|禁止|必须)/iu.test(line));
  const facts = [...new Set(lines)];
  if (!facts.some((line) => /款号|货号|SKU|版型|面料|材质/iu.test(line)) || facts.join("\n").length > 800) return;
  return facts;
}

export function compactDependency(artifact: TeamArtifact, step: TeamPlanStep, goal: string) {
  if (artifact.content.length <= 1400 || !["image", "video"].includes(step.deliverable) ||
      /全文|完整|逐字|原文|逐句|脚本|分镜|字幕|口播|台词|逐条|排版|翻译|改写|精确|对照|逐镜/u.test(
        [goal, step.title, step.instruction, ...step.acceptance].join("\n"))) return;
  return productFacts(artifact.content);
}
