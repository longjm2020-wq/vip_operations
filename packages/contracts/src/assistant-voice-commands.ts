import {
  workspaceTools,
  availableWorkspaceTools,
  type WorkspaceActor,
} from "./personal-workspace.js";

const workspaceHome = {
  id: "workspace",
  title: "我的工作台",
  description: "返回小序智能工作台主界面",
  path: "/my-workspace",
} as const;

type ExtraNavTool = {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly path: string;
  readonly allow: (actor: WorkspaceActor) => boolean;
};

const isSupplierOnlyActor = (actor: WorkspaceActor) =>
  Boolean(actor.roleCodes?.includes("SUPPLIER")) ||
  (actor.permissions.length > 0 &&
    actor.permissions.every((p) => p === "supply.portal"));

/**
 * 除个人工作台快捷入口外的全站活跃导航页面：
 * 保持 workspaceTools 严谨的快捷方式契约，同时让小序可按账号权限直达全站 17 个页面。
 */
const extraNavigationTools: readonly ExtraNavTool[] = [
  {
    id: "operations",
    title: "运营中心",
    description: "统筹补货建议、采购单、入库与供应商协作",
    path: "/operations",
    allow: (actor) =>
      actor.permissions.includes("inventory.read") ||
      actor.permissions.includes("purchase.read") ||
      actor.permissions.includes("supply.manage"),
  },
  {
    id: "aigc",
    title: "AIGC创作",
    description: "商拍修图、视频工坊、数字人与创作资产库",
    path: "/aigc",
    allow: (actor) => actor.permissions.includes("aigc.use"),
  },
  {
    id: "color-size-mappings",
    title: "颜色尺码映射",
    description: "维护颜色与尺码标准编码对照表",
    path: "/color-size-mappings",
    allow: (actor) => actor.permissions.includes("product.read"),
  },
  {
    id: "ai-settings",
    title: "AI模型管理",
    description: "查看全站算力消耗、模型路由与渠道连接",
    path: "/settings/ai",
    allow: (actor) => actor.permissions.includes("analytics.manage"),
  },
  {
    id: "help",
    title: "使用手册",
    description: "查看全站功能与智能操作使用指南",
    path: "/help",
    allow: (actor) => !isSupplierOnlyActor(actor),
  },
];

// Home and site-wide navigation targets stay decoupled from configurable workspace shortcuts.
export function assistantNavigationTools(actor: WorkspaceActor) {
  return [
    workspaceHome,
    ...availableWorkspaceTools(actor),
    ...extraNavigationTools
      .filter((tool) => tool.allow(actor))
      .map(({ id, title, description, path }) => ({
        id,
        title,
        description,
        path,
      })),
  ];
}

export type VoiceCommand =
  | { kind: "navigate"; toolId: string; title: string }
  | { kind: "sync"; syncKind: "compass" | "jushuitan" };

const workspaceToolAliases: Record<string, string> = {
  运营中心: "operations",
  采购管理: "operations",
  采购单: "operations",
  补货建议: "operations",
  供应商管理: "operations",
  供应商对账: "operations",
  AIGC: "aigc",
  aigc: "aigc",
  AIGC创作: "aigc",
  AI创作: "aigc",
  创作中心: "aigc",
  商拍创作: "aigc",
  AI模型管理: "ai-settings",
  模型管理: "ai-settings",
  算力管理: "ai-settings",
  算力看板: "ai-settings",
  颜色尺码: "color-size-mappings",
  颜色尺码映射: "color-size-mappings",
  尺码映射: "color-size-mappings",
  颜色映射: "color-size-mappings",
  使用手册: "help",
  帮助手册: "help",
  帮助中心: "help",
  选款: "selection",
  选款池: "selection",
  商品: "products",
  库存: "inventory",
  项目管理: "projects",
  项目: "projects",
  协作表格: "tables",
  表格: "tables",
  SOP: "sops",
  sop: "sops",
};

// Recognize a single explicit imperative, never mentions, questions, negations or compound requests.
export function parseVoiceCommand(text: string): VoiceCommand | undefined {
  const command = text
    .trim()
    .replace(/[。.!！]+$/, "")
    .trim()
    .replace(/^小序[，,、\s]*/, "")
    .replace(/^(?:请|麻烦)?(?:帮我|替我)?(?:现在|马上)?/, "");
  if (
    /^(?:开始)?(?:更新|同步)(?:唯品会)?(?:魔方)?罗盘(?:数据|报表)(?:一下|吧)?$/.test(
      command,
    )
  )
    return { kind: "sync", syncKind: "compass" };
  if (/^(?:开始)?(?:同步|更新)聚水潭库存(?:一下|吧)?$/.test(command))
    return { kind: "sync", syncKind: "jushuitan" };
  const match =
    /^(?:打开|进入|前往|切换到|返回到?|回到?|切回到?)(?:唯品会)?(.+?)(?:页面)?(?:一下|吧)?$/.exec(
      command,
    );
  const name = match?.[1];
  const aliasId = name ? workspaceToolAliases[name] : undefined;
  const allNavigable = [...workspaceTools, ...extraNavigationTools];
  const target = ["我的工作台", "工作台", "首页"].includes(name || "")
    ? workspaceHome
    : allNavigable.find(
        (tool) => tool.title === name || (aliasId && tool.id === aliasId),
      );
  if (target)
    return { kind: "navigate", toolId: target.id, title: target.title };
}
