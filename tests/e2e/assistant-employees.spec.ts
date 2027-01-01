import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  employeeTemplate,
  type Employee,
  type EmployeeTask,
  type EmployeeTaskCreate,
} from "../../packages/contracts/src/assistant-employees.js";
import { defaultTeamSettings } from "../../packages/contracts/src/assistant-team.js";
import {
  classifyKnowledgeNote,
  type KnowledgeNote,
} from "../../packages/contracts/src/assistant-knowledge.js";
import { selectAssistantPanel } from "./assistant-controls.js";

const root = "/my-workspace/assistant/employees";
async function setup(page: Page, count = 0, conflict = false) {
  const skills = await Promise.all(
    [
      ["xuti-product-retouch", "修图师"],
      ["xuti-product-video", "视频师"],
      ["xuti-product-copy", "文案师"],
      ["xuti-research", "研究员"],
      ["xuti-quality-review", "质检员"],
      ["xuti-asset-catalog", "资产管理员"],
      ["xuti-video-edit", "剪辑师"],
      ["xuti-publication-package", "发布员"],
      ["xuti-market-intelligence", "情报员"],
      ["xuti-business-analysis", "数据分析师"],
    ].map(async ([id, name]) => ({
      id,
      name,
      content: (
        await readFile(`docs/employee-skills/${id}/SKILL.md`, "utf8")
      ).trim(),
    })),
  );
  const employees: Employee[] = Array.from({ length: count }, (_, i) => ({
    ...employeeTemplate(i === 1 ? "video" : i === 2 ? "review" : "image"),
    id: randomUUID(),
    name:
      [
        "修图师",
        "视频师",
        "质检员",
        "文案师",
        "研究员",
        "资产管理员",
        "剪辑师",
        "发布员",
        "情报员",
        "数据分析师",
      ][i] || `员工${i + 1}`,
    version: 1,
    archived: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    activeTasks: 0,
    queuedTasks: 0,
  }));
  const tasks: EmployeeTask[] = [],
    submissions: EmployeeTaskCreate[] = [],
    controls: string[] = [],
    personal: unknown[] = [];
  await page.addInitScript(() =>
    localStorage.setItem("xuti-workspace-tools-open:7", "false"),
  );
  await page.context().route("**/api/v1/**", async (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      path = url.pathname.replace("/api/v1", "");
    let data: unknown = [];
    if (path === "/auth/me")
      data = {
        id: "7",
        username: "test",
        displayName: "测试用户",
        permissions: ["analytics.read", "analytics.manage", "aigc.use"],
        roleCodes: [],
        csrfToken: "fixture",
      };
    else if (path === "/my-workspace")
      data = {
        version: 1,
        note: "",
        todos: [],
        schedule: [],
        shortcuts: [],
        available: [],
        defaults: { name: "我的工作台", description: "", tools: [] },
      };
    else if (path === "/my-workspace/appearance")
      data = { mode: "dark", version: 1 };
    else if (path === "/my-workspace/activity")
      data = { items: [], serverTime: new Date().toISOString() };
    else if (path === "/my-workspace/assistant/desktop")
      data = { devices: [], tasks: [] };
    else if (path === "/my-workspace/assistant/browser")
      data = { sessions: [], tasks: [], ready: false };
    else if (path === "/my-workspace/assistant/knowledge/overview")
      data = { total: 0, recent: [] };
    else if (path === "/my-workspace/assistant/knowledge")
      data = { notes: [], links: [] };
    else if (path.endsWith("/voice") || path.endsWith("/realtime"))
      data = {
        ready: false,
        enabled: false,
        canManage: false,
        message: "未开启",
      };
    else if (path === "/my-workspace/assistant/capabilities")
      data = {
        defaultModel: "engine/strong",
        models: [{ id: "engine/strong", name: "通用助手", vision: true }],
        imageModels: [],
      };
    else if (path === "/my-workspace/assistant") {
      if (req.method() === "POST") personal.push(req.postDataJSON());
      data = {
        ready: true,
        state: "IDLE",
        version: 0,
        messages: [],
        error: "",
        availabilityMessage: "已就绪",
      };
    } else if (path === `${root}/catalog`)
      data = {
        ready: true,
        notice: "",
        models: [
          {
            id: "engine/strong",
            name: "工作模型甲",
            model: "model/strong",
            vision: true,
            pdf: true,
            structured: true,
            tier: "strong",
          },
          {
            id: "engine/backup",
            name: "工作模型乙",
            model: "model/backup",
            vision: true,
            pdf: true,
            structured: true,
            tier: "standard",
          },
        ],
        imageModels: [
          {
            id: "image/one",
            name: "图像模型",
            model: "model/image",
            reference: true,
            aspects: ["1:1"],
          },
        ],
        videoModels: [],
      };
    else if (path === `${root}/skills`) data = skills;
    else if (path === `${root}/skills/apply`) {
      const applied: string[] = [],
        kept: string[] = [],
        unmatched: string[] = [];
      for (const e of employees.filter((e) => !e.archived)) {
        const skill = skills.find((s) => s.name === e.name);
        if (e.skill) kept.push(e.name);
        else if (!skill) unmatched.push(e.name);
        else {
          e.skill = skill.content;
          e.version++;
          applied.push(e.name);
        }
      }
      data = { applied, kept, unmatched };
    } else if (path === root) {
      if (req.method() === "POST") {
        if (conflict) {
          await route.fulfill({
            status: 409,
            json: {
              error: { message: "员工资料已在其他页面更新，请重新载入后核对" },
            },
          });
          return;
        }
        const body = req.postDataJSON(),
          old = employees.find((e) => e.id === body.id),
          saved = {
            ...body.profile,
            id: body.id,
            version: body.version + 1,
            archived: false,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            activeTasks: 0,
            queuedTasks: 0,
          };
        if (old) Object.assign(old, saved);
        else employees.push(saved);
        data = saved;
      } else data = { employees, maxEmployees: 120 };
    } else if (path === `${root}/tasks`) {
      if (req.method() === "POST") {
        const body = req.postDataJSON() as EmployeeTaskCreate;
        submissions.push(body);
        const selected = employees.filter((e) =>
          body.employeeId
            ? e.id === body.employeeId
            : !body.employeeIds?.length || body.employeeIds.includes(e.id),
        );
        const task: EmployeeTask = {
          id: body.id,
          goal: body.goal,
          engine: "native",
          status: "QUEUED",
          stage: "等待员工调度",
          plan: "",
          steps: [],
          artifacts: [],
          summary: "",
          error: "",
          members: defaultTeamSettings().members,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          origin: body.employeeId ? "direct" : "dispatch",
          employeeId: body.employeeId,
          employeeIds: selected.map((e) => e.id),
          profiles: selected.map((e) => ({
            id: e.id,
            version: e.version,
            profile: e,
          })),
          paused: false,
          modelCalls: 0,
          maxModelCalls: 40,
          attachments: [],
        };
        tasks.unshift(task);
        data = task;
      } else
        data = tasks
          .filter(
            (t) =>
              !url.searchParams.get("employeeId") ||
              t.employeeIds.includes(url.searchParams.get("employeeId")!),
          )
          .map((t) => ({
            ...t,
            summaryOnly: true,
            stepCount: t.steps.length,
            completedSteps: t.steps.filter((s) => s.status === "DONE").length,
            resultFiles: t.artifacts.filter((a) => a.status === "ACCEPTED").flatMap((a) => a.files),
            steps: [],
            artifacts: [],
          }));
    } else if (path.startsWith(`${root}/tasks/`)) {
      const task = tasks.find((t) => path.includes(t.id));
      if (task && path.endsWith("/control")) {
        const action = req.postDataJSON().action;
        controls.push(action);
        task.paused = action === "pause";
        task.status = action === "stop" ? "CANCELED" : "QUEUED";
        task.stage = action === "pause" ? "已暂停，等待继续" : "等待员工调度";
      }
      data = task;
    }
    await route.fulfill({ json: { data } });
  });
  return { employees, tasks, submissions, controls, personal, skills };
}

test("对话中的总目标先确认，取消时保留草稿，只有提交才派单", async ({ page }, testInfo) => {
  const state = await setup(page, 1);
  const fileId = randomUUID();
  await page.route("**/api/v1/my-workspace/assistant/files", (route) => route.fulfill({
    json: { data: { id: fileId, name: "清单.txt", mime: "text/plain", size: 6,
      source: "upload", createdAt: new Date().toISOString() } },
  }));
  const posts: unknown[] = [];
  await page.route("**/api/v1" + root + "/goals", async (route) => {
    if (route.request().method() === "POST") posts.push(route.request().postDataJSON());
    await route.fulfill({ json: { data: [] } });
  });
  await page.goto("/my-workspace");
  const composer = page.locator(".assistant-compose:visible").first();
  const prompt = "总目标：每周整理上新清单，连续4周，模型预算12元";
  await composer.getByText(/告诉小序你想完成什么/).first().click({ timeout: 25000 });
  const input = composer.locator("textarea").first();
  await input.fill(prompt);
  await composer.getByLabel("上传助理附件").setInputFiles({
    name: "清单.txt", mimeType: "text/plain", buffer: Buffer.from("清单"),
  });
  await expect(composer.locator(".agent-attachments")).toContainText("清单.txt");
  await expect(composer.getByText("确认团队目标")).toBeVisible();
  await input.press("Enter");
  const review = page.getByRole("region", { name: "目标工作台" });
  await expect(review.getByRole("heading", { name: "确认目标和预算" })).toBeVisible();
  await expect(review.getByLabel("执行方式")).toHaveValue("weekly");
  await expect(review.getByLabel("执行轮数")).toHaveValue("4");
  await expect(review.getByLabel("工作模型总预算", { exact: false })).toHaveValue("12");
  await expect(review.locator(".agent-attachments")).toContainText("清单.txt");
  await review.screenshot({ path: testInfo.outputPath("goal-review.png"), animations: "disabled" });
  await review.getByRole("button", { name: /取\s*消/ }).click();
  await expect(input).toHaveValue(prompt);
  await expect(composer.locator(".agent-attachments")).toContainText("清单.txt");
  expect(posts).toHaveLength(0);
  await input.press("Enter");
  await review.getByLabel("执行轮数").fill("3");
  await review.getByRole("button", { name: /开始执行/ }).click();
  await expect.poll(() => posts.length).toBe(1);
  expect(posts[0]).toMatchObject({
    goal: prompt.slice(4), mode: "weekly", rounds: 3, budget: 12, attachmentIds: [fileId],
  });
  expect(state.personal).toHaveLength(0);
  expect(state.submissions).toHaveLength(0);
});

test("自然语言建议团队协作，可改为本次只对话", async ({ page }, testInfo) => {
  const state = await setup(page, 2);
  const goals: unknown[] = [];
  await page.route("**/api/v1" + root + "/goals", async (route) => {
    if (route.request().method() === "POST") goals.push(route.request().postDataJSON());
    await route.fulfill({ json: { data: [] } });
  });
  await page.goto("/my-workspace");
  const composer = page.locator(".assistant-compose:visible").first();
  await composer.getByText(/告诉小序你想完成什么/).first().click({ timeout: 25000 });
  const input = composer.locator("textarea").first();
  const picker = composer.getByRole("button", { name: /^AI 工作模式/ });
  await input.fill("调研竞品和写上新文案有什么区别？");
  await expect(picker).toHaveText("智能模式");
  const message = "先调研竞品，再分析价格，最后写出上新文案和拍摄脚本";
  await input.fill(message);
  await expect(picker).toHaveText("建议团队协作");
  await input.press("Enter");
  const review = page.getByRole("region", { name: "目标工作台" });
  await expect(review.getByLabel("总目标")).toHaveValue(message);
  await expect(review).toContainText("调研、数据分析、文案、视频策划");
  await review.screenshot({ path: testInfo.outputPath("suggestion.png"), animations: "disabled" });
  await review.getByRole("button", { name: "本次只对话" }).click();
  await expect(input).toHaveValue(message);
  await expect(composer.getByRole("button", { name: "本条目标：本次只对话" })).toBeVisible();
  expect(state.personal).toHaveLength(0);
  await input.press("Enter");
  await expect.poll(() => state.personal.length).toBe(1);
  expect(state.personal[0]).toMatchObject({ message, explicitChat: true });
  expect(goals).toHaveLength(0);
  expect(state.submissions).toHaveLength(0);
});

test("直接描述每周任务，核对时间后才安排", async ({ page }, testInfo) => {
  const state = await setup(page, 2);
  const goals: unknown[] = [];
  await page.route("**/api/v1" + root + "/goals", async (route) => {
    if (route.request().method() === "POST") goals.push(route.request().postDataJSON());
    await route.fulfill({ json: { data: [] } });
  });
  await page.goto("/my-workspace");
  const composer = page.locator(".assistant-compose:visible").first();
  await composer.getByText(/告诉小序你想完成什么/).first().click({ timeout: 25000 });
  const input = composer.locator("textarea").first();
  const message = "每周一上午九点整理销售数据，给我补货建议，连续四周，模型预算十二元";
  await input.fill(message);
  await expect(composer.getByText("建议团队协作")).toBeVisible();
  await input.press("Enter");
  const review = page.getByRole("region", { name: "目标工作台" });
  await expect(review.getByLabel("执行方式")).toHaveValue("weekly");
  await expect(review.getByLabel("执行轮数")).toHaveValue("4");
  await expect(review.getByLabel("首次开始")).toHaveValue(/T09:00$/);
  await expect(review.getByLabel("工作模型总预算")).toHaveValue("12");
  await review.screenshot({ path: testInfo.outputPath("weekly.png"), animations: "disabled" });
  await page.setViewportSize({ width: 390, height: 840 });
  await expect(review.getByLabel("首次开始")).toBeVisible();
  expect(await review.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(2);
  expect(goals).toHaveLength(0);
  await review.getByRole("button", { name: "安排目标" }).click();
  await expect.poll(() => goals.length).toBe(1);
  expect(goals[0]).toMatchObject({goal: message, budget: 12, mode: "weekly", rounds: 4, startAt: expect.any(String)});
  expect(state.personal).toHaveLength(0);
  expect(state.submissions).toHaveLength(0);
});

test("持续经营先显示预算和数据范围，简报可从对话直达目标", async ({page},testInfo)=>{
  await setup(page,2);
  const goals: Record<string,unknown>[]=[];
  await page.route("**/api/v1"+root+"/goals",async route=>{
    const req=route.request();
    if(req.method()==="POST")goals.push({...req.postDataJSON(),version:1,status:"ACTIVE",
      nextDueAt:new Date().toISOString(),completed:0,history:[],note:""});
    await route.fulfill({json:{data:goals}});
  });
  await page.route("**/api/v1"+root+"/operating-notices",route=>route.fulfill({json:{data:goals.length?[{
    id:goals[0].id,key:"first",message:"派单暂停，请核对",name:"店铺经营"
  }]:[]}}));
  await page.goto("/my-workspace");
  const composer=page.locator(".assistant-compose:visible").first();
  await composer.getByText(/告诉小序你想完成什么/).first().click({timeout:25000});
  const input=composer.locator("textarea").first();
  await input.fill("未来30天，每天分析店铺经营数据，寻找增长机会，每周向我汇报成果");
  await expect(composer.getByText("建议团队协作")).toBeVisible();
  await input.press("Enter");
  const review=page.getByRole("region",{name:"目标工作台"});
  await expect(review.getByLabel("执行轮数")).toHaveValue("30");
  await expect(review.getByLabel("持续经营")).toBeChecked();
  await expect(review.getByLabel("每轮使用经营罗盘汇总")).not.toBeChecked();
  await expect(review.getByRole("button",{name:/开始执行/})).toBeDisabled();
  await review.getByRole("button",{name:"填入最低预算"}).click();
  await review.getByLabel("每轮使用经营罗盘汇总").check();
  await expect(review).toContainText("未更新至昨日会暂停派单");
  await review.screenshot({path:testInfo.outputPath("operations.png"),animations:"disabled"});
  await review.getByRole("button",{name:/开始执行/}).click();
  await expect.poll(()=>goals.length).toBe(1);
  expect(goals[0]).toMatchObject({operations:"compass",budget:15,rounds:30});
  await expect(review.getByRole("region",{name:"经营简报"})).toBeVisible();
  Object.assign(goals[0],{status:"BLOCKED",note:"请更新报表后重新派单"});
  await page.reload();
  await page.getByRole("tab",{name:"对话",exact:true}).click();
  const notice=page.getByRole("button",{name:/经营简报 · 派单暂停/});
  await expect(notice).toBeVisible({timeout:15000});
  await notice.click();
  await expect(review.getByRole("button",{name:"重新派单"})).toBeVisible();
  await expect(review.getByRole("region",{name:"经营简报"})).toContainText("请更新报表");
  await page.setViewportSize({width:390,height:840});
  expect(await review.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(2);
});

async function openEmployee(page: Page, name: string) {
  await page
    .getByRole("button", { name: `打开员工：${name}`, exact: true })
    .click();
  await expect(
    page.getByRole("region", { name: "AI 员工工作台" }),
  ).toBeVisible();
}

async function overviewFixture(
  page: Page,
  titles: string[],
  archivedEmployee?: number,
  prepare?: (ctx: {
    notes: KnowledgeNote[];
    links: { sourceId: string; targetId: string }[];
    employees: Awaited<ReturnType<typeof setup>>["employees"];
  }) => void,
) {
  const { employees } = await setup(page, 10);
  if (archivedEmployee !== undefined)
    employees[archivedEmployee].archived = true;
  const notes: KnowledgeNote[] = titles.map((title) => {
    const content = `正文：${title}`;
    const { category, tags } = classifyKnowledgeNote(title, content);
    return {
      id: randomUUID(),
      title,
      content,
      version: 1,
      employeeIds: [],
      updatedAt: new Date().toISOString(),
      category,
      tags,
      tagsLocked: false,
    };
  });
  const path = "/api/v1/my-workspace/assistant/knowledge";
  const links: { sourceId: string; targetId: string }[] = [];
  prepare?.({ notes, links, employees });
  const requests: string[] = [];
  await page.route("**" + path + "**", async (route) => {
    const request = route.request();
    const suffix = new URL(request.url()).pathname.slice(path.length);
    requests.push(request.method() + " " + suffix);
    if (request.method() === "GET" && suffix === "/overview") {
      return route.fulfill({
        json: {
          data: {
            total: notes.length,
            recent: notes.slice(0, 3).map(({ id, title }) => ({ id, title })),
          },
        },
      });
    }
    if (request.method() === "GET" && !suffix) {
      return route.fulfill({
        json: {
          data: {
            notes: notes.map(
              ({
                id,
                title,
                version,
                updatedAt,
                employeeIds,
                category,
                tags,
                tagsLocked,
              }) => ({
                id,
                title,
                version,
                updatedAt,
                employeeIds,
                category,
                tags,
                tagsLocked,
              }),
            ),
            links,
          },
        },
      });
    }
    if (request.method() === "POST" && !suffix) {
      const body = request.postDataJSON();
      const existing = notes.findIndex((n) => n.id === body.id);
      if (existing !== -1) notes.splice(existing, 1);
      const saved = {
        ...body,
        version: body.version + 1,
        updatedAt: new Date().toISOString(),
      };
      notes.unshift(saved);
      return route.fulfill({ json: { data: saved } });
    }
    const [, id, operation] = suffix.split("/");
    const index = notes.findIndex((n) => n.id === id);
    if (index < 0) return route.fulfill({ status: 404 });
    if (request.method() === "POST" && operation === "delete") {
      notes.splice(index, 1);
      return route.fulfill({ json: { data: {} } });
    }
    return route.fulfill({ json: { data: notes[index] } });
  });
  await page.goto("/my-workspace");
  return { notes, requests, links, employees };
}

test("公司知识库卡片原位切换图谱和最近三篇，图谱按实际引用方向和员工授权打开对应笔记", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-11-22T09:00:00Z"));
  const titles = [
    "商品上新规范",
    "主图验收标准",
    "仓库交接",
    "拍摄清单",
    "尺码标准",
    "退货须知",
  ];
  const { notes, requests, employees } = await overviewFixture(
    page,
    titles,
    1,
    ({ notes: initialNotes, links: initialLinks, employees: initialEmployees }) => {
      initialLinks.push({
        sourceId: initialNotes[0].id,
        targetId: initialNotes[1].id,
      });
      initialNotes[1].employeeIds = initialEmployees
        .slice(0, 4)
        .map((employee) => employee.id);
    },
  );
  const card = page.getByRole("region", { name: "公司知识库速览" });
  const panel = page.getByRole("region", { name: "公司知识库", exact: true });
  const graph = card.getByRole("region", { name: "知识图谱速览" });
  const listView = card.getByRole("radio", { name: "笔记列表" });
  const graphView = card.getByRole("radio", { name: "知识图谱" });
  const columns = page.locator(".workspace-columns");
  const fullDirectoryGets = () =>
    requests.filter((value) => value === "GET ").length;
  const overviewGets = () =>
    requests.filter((value) => value === "GET /overview").length;
  await expect(graphView).toBeChecked();
  expect(overviewGets()).toBe(0);
  await expect(columns).toHaveAttribute("data-tools-open", "false");
  await expect(graph.locator(".kgraph-edge.grant")).toHaveCount(2);
  await expect(graph.getByRole("button", { name: /^打开笔记 / })).toHaveCount(
    4,
  );
  await expect(
    graph.getByRole("button", { name: /^查看授权员工 / }),
  ).toHaveCount(2);
  await expect(graph.getByText("已显示 4 / 共 6 篇")).toBeVisible();
  await expect(graph.getByText("员工 2 / 3 位")).toBeVisible();
  await expect(
    graph.getByRole("button", { name: "打开笔记 " + titles[5] }),
  ).toHaveCount(0);
  const initialDirectoryGets = fullDirectoryGets();
  expect(initialDirectoryGets).toBeGreaterThanOrEqual(1);
  const edge = graph.locator(".kgraph-edge:not(.grant)");
  await expect(edge).toHaveCount(1);
  await expect(edge).toHaveAttribute("marker-end", /^url\(#/);
  const startNearNode = await edge.evaluate(
    (el, ids) => {
      const line = el as SVGLineElement;
      return ids.map((id) => {
        const node = line.ownerSVGElement!.querySelector<SVGGElement>(
          `[data-vertex="${id}"]`,
        )!;
        const { e: x, f: y } = node.transform.baseVal.consolidate()!.matrix;
        return (
          Math.hypot(x - line.x1.baseVal.value, y - line.y1.baseVal.value) <
          Math.hypot(x - line.x2.baseVal.value, y - line.y2.baseVal.value)
        );
      });
    },
    [notes[0].id, notes[1].id],
  );
  expect(startNearNode).toEqual([true, false]);
  await expect(
    graph.getByRole("button", { name: "查看授权员工 " + employees[1].name }),
  ).toHaveCount(0);
  await graph
    .getByRole("button", { name: "查看授权员工 " + employees[0].name })
    .press("Enter");
  await expect(graph.getByText(employees[0].name + "可查阅")).toBeVisible();
  await expect(
    graph.getByRole("button", { name: titles[1], exact: true }),
  ).toBeVisible();
  await expect(columns).toHaveAttribute("data-tools-open", "false");
  await card.getByText("笔记列表", { exact: true }).click();
  await expect(listView).toBeChecked();
  const list = card.getByRole("list", { name: "最近更新的笔记" });
  await expect(list.getByRole("button")).toHaveText(titles.slice(0, 3));
  await expect(graph).toHaveCount(0);
  await expect(columns).toHaveAttribute("data-tools-open", "false");
  await card.getByText("知识图谱", { exact: true }).click();
  await graph
    .getByRole("button", { name: "打开笔记 " + titles[3] })
    .press("Enter");
  await expect(panel.getByRole("heading", { name: titles[3] })).toBeVisible();
  await expect(
    panel.getByText(notes[3].content, { exact: true }),
  ).toBeVisible();
  await panel.getByRole("button", { name: "返回知识库" }).click();
  await expect(
    panel.getByRole("region", { name: "知识图谱", exact: true }),
  ).toBeVisible();
  await expect(
    panel.getByRole("button", { name: "打开笔记 " + titles[5] }),
  ).toBeVisible();
  await expect(
    panel.getByRole("button", { name: "查看授权员工 " + employees[3].name }),
  ).toBeVisible();
  await expect(
    panel.getByRole("button", { name: "查看授权员工 " + employees[1].name }),
  ).toHaveCount(0);
  expect(fullDirectoryGets()).toBe(initialDirectoryGets);
});

test("工作台知识库速览只取最近三篇，直接打开所选笔记并同步改名、删除", async ({
  page,
}) => {
  const titles = ["营销日历", "商品质检说明", "发货地址", "最早的笔记"];
  const { notes, requests } = await overviewFixture(page, titles);
  const card = page.getByRole("region", { name: "公司知识库速览" });
  const panel = page.getByRole("region", { name: "公司知识库", exact: true });
  await card.getByText("笔记列表", { exact: true }).click();
  await expect(card).toContainText("4 篇");
  for (const title of titles.slice(0, 3))
    await expect(
      card.getByRole("button", { name: title, exact: true }),
    ).toBeVisible();
  await expect(card).not.toContainText(titles[3]);
  expect(requests).toContain("GET /overview");
  await card.getByRole("button", { name: titles[1], exact: true }).click();
  await expect(panel.getByRole("heading", { name: titles[1] })).toBeVisible();
  await expect(
    panel.getByText(notes[1].content, { exact: true }),
  ).toBeVisible();
  await panel.getByRole("button", { name: "编辑笔记" }).click();
  const editor = page.getByRole("dialog");
  await expect(editor.getByLabel("笔记标题")).toHaveValue(titles[1]);
  await editor.getByLabel("笔记标题").fill("新版质检说明");
  await editor.getByRole("button", { name: "保存笔记" }).click();
  await expect(
    panel.getByRole("heading", { name: "新版质检说明" }),
  ).toBeVisible();
  await expect(
    card.getByRole("button", { name: "新版质检说明" }),
  ).toBeVisible();
  await expect(card.getByRole("button", { name: titles[1] })).toHaveCount(0);
  await panel.getByRole("button", { name: "删除笔记" }).click();
  await page.getByRole("button", { name: "删除", exact: true }).click();
  await expect(card.getByRole("button", { name: "新版质检说明" })).toHaveCount(
    0,
  );
  await expect(card.getByRole("button", { name: titles[3] })).toBeVisible();
  await expect(card).toContainText("3 篇");
});

test("工作台知识库速览可从空库直接建笔记、随后打开知识图谱", async ({
  page,
}) => {
  const { notes } = await overviewFixture(page, []);
  const card = page.getByRole("region", { name: "公司知识库速览" });
  await expect(card.getByRole("radio", { name: "知识图谱" })).toBeChecked();
  await expect(card.getByText("暂无笔记", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("region", { name: "公司知识库", exact: true }),
  ).toBeHidden();
  await card.getByText("笔记列表", { exact: true }).click();
  await expect(card.getByText("暂无笔记", { exact: true })).toBeVisible();
  await card.getByRole("button", { name: "新建笔记" }).click();
  const editor = page.getByRole("dialog");
  await expect(editor.getByLabel("笔记标题")).toHaveValue("");
  await editor.getByLabel("笔记标题").fill("服装尺码");
  await editor.getByLabel("正文 · Markdown").fill("尺码以厘米计。");
  await editor.getByRole("button", { name: "保存笔记" }).click();
  await expect(card.getByRole("button", { name: "服装尺码" })).toBeVisible();
  await expect(card).toContainText("1 篇");
  expect(notes).toHaveLength(1);
  await card.getByRole("button", { name: "打开公司知识库" }).click();
  await expect(page.getByRole("region", { name: "知识图谱" })).toBeVisible();
});

test("工作台知识库速览在大屏、矮屏和手机均位于员工下方，滚动卡片不会遮住输入框", async ({
  page,
}) => {
  const titles = ["主图规范", "客服回复范例", "供应商入驻资料"];
  await overviewFixture(page, titles);
  const card = page.getByRole("region", { name: "公司知识库速览" });
  await card.getByText("笔记列表", { exact: true }).click();
  for (const size of [
    { width: 1440, height: 900 },
    { width: 1024, height: 640 },
    { width: 390, height: 740 },
  ]) {
    await page.setViewportSize(size);
    const last = card.getByRole("button", { name: titles[2] });
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    await last.click({ trial: true });
    await assertKnowledgeCardLayout(page);
  }
});

async function assertKnowledgeCardLayout(page: Page) {
  const card = page.getByRole("region", { name: "公司知识库速览" });
  const employee = page.getByRole("region", { name: "AI 员工列表" });
  const composer = page.locator(".assistant-compose:visible");
  const cardBox = (await card.boundingBox())!;
  const employeeBox = (await employee.boundingBox())!;
  expect(cardBox.y).toBeGreaterThanOrEqual(
    employeeBox.y + employeeBox.height - 1,
  );
  const shelf = (await page.locator(".workspace-shelf-cards").boundingBox())!;
  const composeBox = (await composer.boundingBox())!;
  const visibleBottom = Math.min(
    cardBox.y + cardBox.height,
    shelf.y + shelf.height,
  );
  if (
    cardBox.x < composeBox.x + composeBox.width &&
    cardBox.x + cardBox.width > composeBox.x
  )
    expect(visibleBottom).toBeLessThanOrEqual(composeBox.y + 1);
  const input = composer.locator("textarea");
  await expect(input).toBeInViewport();
  await input.click({ trial: true });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
}

test("公司知识库卡片的图谱在桌面和手机能原位查看，场景输入仍可操作", async ({
  page,
}, testInfo) => {
  const titles = ["主图规范", "商品上新", "素材清单", "尺码表"];
  await overviewFixture(page, titles, undefined, ({ notes, links, employees }) => {
    links.push(
      { sourceId: notes[1].id, targetId: notes[0].id },
      { sourceId: notes[1].id, targetId: notes[3].id },
      { sourceId: notes[0].id, targetId: notes[2].id },
    );
    notes[0].employeeIds.push(employees[0].id);
    notes[3].employeeIds.push(employees[2].id);
  });
  const card = page.getByRole("region", { name: "公司知识库速览" });
  await expect(card.getByRole("radio", { name: "知识图谱" })).toBeChecked();
  const graph = card.getByRole("region", { name: "知识图谱速览" });
  await expect(graph.locator(".kgraph-edge")).toHaveCount(5);
  for (const size of [
    { width: 1440, height: 900 },
    { width: 390, height: 740 },
  ]) {
    await page.setViewportSize(size);
    const node = graph.getByRole("button", { name: "打开笔记 主图规范" });
    await node.scrollIntoViewIfNeeded();
    await node.click({ trial: true });
    await assertKnowledgeCardLayout(page);
    if (size.width === 1440) {
      await page.mouse.move(10, 10);
      await card.screenshot({
        path: testInfo.outputPath("knowledge-card-graph-example.png"),
      });
    } else {
      const input = page.locator(".assistant-compose:visible textarea");
      await input.click();
      await expect(input).toBeFocused();
      await page.keyboard.insertText("请核对主图规范");
      await expect(input).toHaveValue("请核对主图规范");
    }
  }
});

test("桌面分屏打开右侧知识库并展示 10 位员工与知识图谱卡片时，不应出现多余滚动条", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 960 });
  await overviewFixture(
    page,
    ["A_可复用穿戴商品视频自动拆解编译系统_v3.2.18_正式版"],
    undefined,
    ({ notes, employees }) => {
      notes[0].employeeIds.push(employees[0].id, employees[1].id);
    },
  );
  const card = page.getByRole("region", { name: "公司知识库速览" });
  await expect(card.getByRole("radio", { name: "知识图谱" })).toBeChecked();
  await card.getByRole("button", { name: "打开公司知识库" }).click();
  await expect(
    page.getByRole("region", { name: "公司知识库", exact: true }),
  ).toBeVisible();
  const shelf = page.locator(".workspace-shelf-cards");
  await expect(card.getByRole("region", { name: "知识图谱速览" })).toBeVisible();
  for (const size of [
    { width: 1920, height: 960 },
    { width: 1440, height: 900 },
  ]) {
    await page.setViewportSize(size);
    const metrics = await shelf.evaluate((el) => ({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }));
    expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.clientHeight + 1);
    await assertKnowledgeCardLayout(page);
  }
});

test("知识图谱按真实引用和员工授权连线，支持缩放和版本回查", async ({ page }) => {
  const { employees } = await setup(page, 2);
  const first = {
    id: randomUUID(), title: "商品上新规范", employeeIds: [employees[0].id],
    updatedAt: new Date().toISOString(), version: 2,
  };
  const second = { ...first, id: randomUUID(), title: "素材验收标准", employeeIds: [] };
  const path = "/api/v1/my-workspace/assistant/knowledge";
  await page.context().route("**" + path + "**", async route => {
    const suffix = new URL(route.request().url()).pathname.slice(path.length);
    const data = suffix === "/overview"
      ? { total: 2, recent: [first, second].map(({id,title}) => ({id,title})) }
      : suffix === ""
      ? { notes: [first, second], links: [{sourceId:first.id,targetId:second.id}] }
      : suffix.endsWith("/versions/1")
        ? { ...first, version:1, content:"历史封面尺寸" }
        : { ...first, content:"参见 [[素材验收标准]]" };
    await route.fulfill({json:{data}});
  });
  await page.goto("/my-workspace?assistant=knowledge");
  const graph = page.getByRole("region", { name: "知识图谱", exact: true });
  await expect(graph.locator(".kgraph-edge.grant")).toHaveCount(1);
  await expect(graph.locator(".kgraph-edge:not(.grant)")).toHaveCount(1);
  await expect(graph.getByRole("button", {name:"查看授权员工 "+employees[1].name})).toHaveCount(0);
  const transform = graph.locator("svg > g").first();
  const initial = await transform.getAttribute("transform");
  await graph.getByRole("button", {name:"放大图谱"}).click();
  await expect(transform).not.toHaveAttribute("transform", initial!);
  await graph.getByRole("button", {name:"图谱全览"}).click();
  await expect(transform).toHaveAttribute("transform", initial!);
  await graph.getByRole("button", {name:"查看授权员工 "+employees[0].name}).press("Enter");
  await expect(graph.getByText(employees[0].name+"可查阅")).toBeVisible();
  await graph.getByRole("button", {name:first.title,exact:true}).click();
  await expect(page.getByRole("heading", {name:first.title})).toBeVisible();
  await page.getByRole("button",{name:"上一版"}).click();
  await expect(page.getByText("历史封面尺寸")).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
      writeText:async (value: string) => sessionStorage.setItem("test-copied-version",value),
    }});
  });
  await page.getByRole("link",{name:"复制版本链接"}).click();
  await expect(page.getByText("已复制第 1 版链接",{exact:true})).toBeVisible();
  const copied = await page.evaluate(() => sessionStorage.getItem("test-copied-version"));
  expect(copied).toBe(new URL("/my-workspace?assistant=knowledge&note="+first.id+"&version=1",page.url()).href);
  await page.goto(copied!);
  await expect(page.getByText("历史封面尺寸")).toBeVisible();
});

test("旧团队书签进入员工派单，档案仍可只读查看", async ({ page }) => {
  await setup(page, 2);
  const calls: string[] = [];
  const root = "/my-workspace/assistant/team";
  const run = {
    id: randomUUID(),
    goal: "旧版商品素材研究",
    engine: "deerflow",
    status: "DONE",
    stage: "已交付",
    summary: "旧研究的完整结论",
    members: [],
    steps: [],
    artifacts: [],
  };
  await page.route(
    "**/api/v1/my-workspace/assistant/team/**",
    async (route) => {
      const path = new URL(route.request().url()).pathname.replace(
        "/api/v1",
        "",
      );
      calls.push(route.request().method() + " " + path);
      const data =
        path === root + "/runs" ? [run] : path.endsWith(run.id) ? run : [];
      await route.fulfill({ json: { data } });
    },
  );
  await page.goto("/my-workspace?assistant=team");
  const panel = page.getByRole("region", { name: "AI 员工工作台" });
  await expect(
    panel.getByRole("button", { name: "员工管理", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("combobox", { name: "团队执行引擎" }),
  ).toHaveCount(0);
  expect(calls).toEqual([]);
  await page.goto("/my-workspace?assistant=tasks");
  await page.getByText("历史协作档案", { exact: true }).click();
  await page.getByRole("button", { name: /旧版商品素材研究/ }).click();
  await expect(page.getByText("旧研究的完整结论")).toBeVisible();
  await page.getByRole("tab", { name: "知识档案" }).click();
  await expect(page.getByText("尚无匹配的知识档案")).toBeVisible();
  expect(calls).toContain("GET " + root + "/library");
  expect(
    calls.every(
      (call) => call.startsWith("GET ") && !call.endsWith("/settings"),
    ),
  ).toBe(true);
});

test("紧凑员工栏保留切换、配置返回与新增，长称呼在手机不撑开布局", async ({
  page,
}) => {
  const f = await setup(page, 2);
  const longName = "面料细节与商品背景修饰专员";
  f.employees[0].name = longName;
  f.employees[0].activeTasks = 1;
  f.employees[0].queuedTasks = 2;
  await page.goto("/my-workspace");
  await openEmployee(page, longName);
  const panel = page.getByRole("region", { name: "AI 员工工作台" });
  const heading = panel.locator(".employee-panel-heading");
  await expect(page.locator(".workspace-tools-header")).toBeHidden();
  const rail = page.getByRole("navigation", { name: "工作台工具入口" });
  await expect(rail).toBeVisible();
  await expect(
    rail.getByRole("button", { name: "展开右侧工具栏", exact: true }),
  ).toHaveCount(0);
  await expect(
    heading.getByRole("button", { name: "收起右侧工具栏", exact: true }),
  ).toBeVisible();
  await expect(heading.locator(".employee-avatar")).toHaveCount(1);
  await expect(panel.getByRole("combobox", { name: "选择员工" })).toHaveCount(
    1,
  );
  await expect(panel.getByRole("tablist")).toHaveCount(0);
  await expect(panel.locator(".employee-profile-heading")).toHaveCount(0);
  await expect(heading.getByRole("status")).toHaveText("执行中 1");
  expect((await heading.boundingBox())!.height).toBeLessThanOrEqual(40);
  const draft = "只整理背景，保留所有面料纹理";
  await panel.getByRole("textbox", { name: "交办员工任务" }).fill(draft);
  await page.mouse.move(200, 700);
  await expect(page.locator(".ant-tooltip:visible")).toHaveCount(0);
  await page.screenshot({ path: ".local/employees-compact-desktop.png" });
  await heading.getByRole("button", { name: "员工配置", exact: true }).click();
  await expect(panel.getByRole("textbox", { name: "员工称呼" })).toHaveValue(
    longName,
  );
  await heading
    .getByRole("button", { name: "返回员工聊天", exact: true })
    .click();
  await expect(
    panel.getByRole("textbox", { name: "交办员工任务" }),
  ).toHaveValue(draft);
  const chooseEmployee = async (name: string) => {
    await heading.getByRole("combobox", { name: "选择员工" }).click();
    await page
      .locator(".ant-select-dropdown:visible")
      .getByText(name, { exact: true })
      .click();
    await expect(page.locator(".ant-select-dropdown:visible")).toHaveCount(0);
  };
  await chooseEmployee("视频师");
  await expect(
    panel.getByRole("textbox", { name: "交办员工任务" }),
  ).toHaveValue("");
  await chooseEmployee("任务执行群");
  await heading.getByRole("button", { name: "员工管理", exact: true }).click();
  await expect(
    panel.getByRole("button", { name: "配齐岗位技能", exact: true }),
  ).toBeVisible();
  await heading
    .getByRole("button", { name: "返回任务执行群", exact: true })
    .click();
  await panel.getByRole("button", { name: "新建群" }).click();
  await expect(panel.getByRole("combobox", { name: "指定入群员工" })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(rail).toBeHidden();
  await chooseEmployee(longName);
  await expect(
    panel.getByRole("textbox", { name: "交办员工任务" }),
  ).toHaveValue(draft);
  expect((await heading.boundingBox())!.height).toBeLessThanOrEqual(40);
  expect(
    await heading.evaluate(
      (element) => element.scrollWidth <= element.clientWidth + 1,
    ),
  ).toBe(true);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
  await page.screenshot({ path: ".local/employees-compact-mobile.png" });
  await heading
    .getByRole("button", { name: "收起右侧工具栏", exact: true })
    .click();
  await expect(panel).toBeHidden();
  await expect(rail).toBeVisible();
  await rail
    .getByRole("button", { name: "更多工作台工具", exact: true })
    .click();
  await expect(page.locator(".ant-dropdown:visible").getByRole("menuitem")).toHaveText([
    "公司知识库", "任务与文件", "助理设置",
  ]);
  await page.keyboard.press("Escape");
  await rail
    .getByRole("button", { name: "展开右侧工具栏", exact: true })
    .click();
  await expect(
    panel.getByRole("textbox", { name: "交办员工任务" }),
  ).toHaveValue(draft);
  await heading.getByRole("button", { name: "新建员工", exact: true }).click();
  await expect(panel.getByRole("textbox", { name: "员工称呼" })).toBeVisible();
  await heading
    .getByRole("button", { name: "返回任务执行群", exact: true })
    .click();
  await expect(
    panel.getByRole("button", { name: "收起新建" }),
  ).toBeVisible();
  expect(f.employees).toHaveLength(2);
  expect(f.submissions).toHaveLength(0);
  expect(f.personal).toHaveLength(0);
});

test("新建员工保存到目录，固定工作模型作用于配置，刷新后仍有入口", async ({
  page,
}) => {
  const f = await setup(page);
  await page.goto("/my-workspace");
  await page.getByRole("button", { name: "新建 AI 员工", exact: true }).click();
  await page.getByRole("textbox", { name: "员工称呼" }).fill("商品修图师");
  await page.getByRole("button", { name: "模型", exact: true }).click();
  await page.getByRole("combobox", { name: "工作模型策略" }).click();
  await page.getByText("固定型号", { exact: true }).click();
  await page.getByRole("combobox", { name: "工作模型型号" }).click();
  await page.getByText("工作模型甲 · model/strong", { exact: true }).click();
  await page.getByRole("button", { name: "保存员工", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "打开员工：商品修图师", exact: true }),
  ).toBeVisible();
  expect(f.employees[0].workModel).toEqual({
    mode: "fixed",
    modelIds: ["engine/strong"],
  });
  await page.reload();
  await expect(
    page.getByRole("button", { name: "打开员工：商品修图师", exact: true }),
  ).toBeVisible();
  expect(f.submissions).toHaveLength(0);
});
test("员工草稿相互隔离，切换工具保留草稿，独立交办可暂停继续且不进入主聊天", async ({
  page,
}) => {
  const f = await setup(page, 2);
  await page.goto("/my-workspace");
  await openEmployee(page, "修图师");
  await page
    .getByRole("textbox", { name: "交办员工任务" })
    .fill("保留衣服版型，只整理图片背景");
  await page
    .getByRole("button", { name: "打开员工：视频师", exact: true })
    .click();
  await expect(page.getByRole("textbox", { name: "交办员工任务" })).toHaveValue(
    "",
  );
  await openEmployee(page, "修图师");
  await expect(page.getByRole("textbox", { name: "交办员工任务" })).toHaveValue(
    "保留衣服版型，只整理图片背景",
  );
  await selectAssistantPanel(page, "独立浏览器");
  await openEmployee(page, "修图师");
  await expect(page.getByRole("textbox", { name: "交办员工任务" })).toHaveValue(
    "保留衣服版型，只整理图片背景",
  );
  await page.getByRole("button", { name: "发送员工任务", exact: true }).click();
  await expect(page.getByText("你交办", { exact: true })).toBeVisible();
  expect(f.submissions[0].employeeId).toBe(f.employees[0].id);
  expect(f.personal).toHaveLength(0);
  await page.getByRole("button", { name: "暂停任务", exact: true }).click();
  await expect(page.getByText("已暂停", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "继续任务", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "暂停任务", exact: true }),
  ).toBeEnabled();
  await expect(
    page.locator(".employee-task-actions .anticon-loading"),
  ).toHaveCount(0);
  expect(f.controls).toEqual(["pause", "resume"]);
  await page
    .getByRole("button", { name: "收起右侧工具栏", exact: true })
    .click();
  await expect(
    page.getByRole("region", { name: "AI 员工工作台" }),
  ).not.toBeVisible();
  expect(f.controls).toHaveLength(2);
});
test("待补充的员工任务直接接收附件，保留原单并可切换新交办", async ({
  page,
}) => {
  const f = await setup(page, 2);
  const fileId = randomUUID(),
    requestId = randomUUID();
  await page.route("**/api/v1/my-workspace/assistant/files", (route) =>
    route.fulfill({
      json: {
        data: {
          id: fileId,
          name: "原图.png",
          mime: "image/png",
          size: 24,
          source: "upload",
          createdAt: new Date().toISOString(),
        },
      },
    }),
  );
  await page.goto("/my-workspace");
  await openEmployee(page, "修图师");
  await page
    .getByRole("textbox", { name: "交办员工任务" })
    .fill("制作商品详情图，其他由你决定");
  await page.getByRole("button", { name: "发送员工任务", exact: true }).click();
  await expect.poll(() => f.tasks.length).toBe(1);
  const task = f.tasks[0];
  Object.assign(task, {
    status: "NEEDS_USER",
    stage: "待补充资料",
    summary: "请上传商品原图",
    inputRequestId: requestId,
  });
  await expect(page.getByRole("textbox", { name: "补充员工任务" })).toBeVisible(
    { timeout: 10000 },
  );
  await page.getByRole("button", { name: "另开任务" }).click();
  await expect(
    page.getByRole("textbox", { name: "交办员工任务" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "补充这项任务" }).click();
  const send = page.getByRole("button", { name: "提交补充资料" });
  await expect(send).toBeDisabled();
  await page
    .locator(".employee-composer input[type=file]")
    .setInputFiles({
      name: "原图.png",
      mimeType: "image/png",
      buffer: Buffer.from("test attachment"),
    });
  await expect(send).toBeEnabled();
  const replies: unknown[] = [];
  await page.route(`**/tasks/${task.id}/supplement`, (route) => {
    replies.push(route.request().postDataJSON());
    Object.assign(task, {
      status: "QUEUED",
      stage: "已收到补充资料，等待员工",
      summary: "",
      inputRequestId: undefined,
    });
    return route.fulfill({ json: { data: task } });
  });
  await send.click();
  await expect(page.getByText("已收到补充资料，等待员工")).toBeVisible();
  expect(replies).toEqual([{ requestId, text: "", attachmentIds: [fileId] }]);
  expect(f.submissions).toHaveLength(1);
  expect(f.personal).toHaveLength(0);
  // Older runs have no verified input checkpoint. Copying their request opens an editable draft.
  Object.assign(task, { status: "NEEDS_USER", stage: "需要核对任务" });
  await page
    .getByRole("button", { name: "沿用交办内容新建" })
    .click({ timeout: 10000 });
  await expect(page.getByRole("textbox", { name: "交办员工任务" })).toHaveValue(
    task.goal,
  );
  expect(f.submissions).toHaveLength(1);
});
test("小序派单独立提交，员工网格整齐展示，右栏不展示普通执行位置", async ({
  page,
}) => {
  const f = await setup(page, 10);
  await page.goto("/my-workspace");
  const entries = page.getByRole("button", { name: /打开员工：/ });
  await expect(entries).toHaveCount(10);
  const boxes = await entries.evaluateAll((nodes) =>
    nodes.map((n) => ({
      y: n.getBoundingClientRect().y,
      x: n.getBoundingClientRect().x,
    })),
  );
  expect(new Set(boxes.slice(0, 5).map((b) => Math.round(b.y))).size).toBe(1);
  expect(boxes[5].y).toBeGreaterThan(boxes[0].y);
  expect(
    await page
      .locator(".employee-entry-name")
      .evaluateAll((nodes) =>
        nodes.every((n) => n.scrollWidth <= n.clientWidth),
      ),
  ).toBe(true);
  await page.screenshot({ path: ".local/employees-home.png" });

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".sidebar")).toBeHidden();
  await expect
    .poll(() =>
      page
        .locator(".sidebar")
        .evaluate((element) => element.getBoundingClientRect().width),
    )
    .toBeLessThanOrEqual(1);
  await expect(page.locator(".workspace-team-shelf")).toBeVisible();
  const assertCompactShelf = async () => {
    const shelf = page.locator(".workspace-team-shelf");
    const prompt = page.locator(
      ".workspace-voice-slot .companion-voice-prompt",
    );
    await expect(prompt).toBeVisible();
    await expect(prompt.getByRole("button")).toBeInViewport();
    await expect
      .poll(async () => {
        const card = (await shelf.boundingBox())!;
        const voice = (await prompt.boundingBox())!;
        return voice.y - (card.y + card.height);
      })
      .toBeGreaterThanOrEqual(0);
    await expect
      .poll(() =>
        shelf.evaluate((element) => {
          const bounds = element.getBoundingClientRect();
          const center = element
            .closest(".workspace-center")!
            .getBoundingClientRect();
          return (
            bounds.left >= center.left &&
            bounds.right <= center.right &&
            element.scrollWidth <= element.clientWidth + 1
          );
        }),
      )
      .toBe(true);
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      )
      .toBe(true);
    // Finite sidebar/column transitions must settle before taking a responsive screenshot.
    await page.evaluate(async () => {
      const animations = document.getAnimations().filter((animation) => {
        const target = (animation.effect as KeyframeEffect | null)?.target;
        return (
          target instanceof Element &&
          !!target.closest(".sidebar, .workspace-columns") &&
          Number.isFinite(
            Number(animation.effect?.getComputedTiming().iterations),
          )
        );
      });
      await Promise.allSettled(
        animations.map((animation) => animation.finished),
      );
    });
  };
  await assertCompactShelf();
  await expect
    .poll(() =>
      page
        .locator(".workspace-team-shelf")
        .evaluate((e) => e.getBoundingClientRect().right <= innerWidth),
    )
    .toBe(true);
  await page.screenshot({ path: ".local/employees-home-mobile.png" });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await selectAssistantPanel(page, "独立浏览器");
  await expect(page.locator(".workspace-center")).toHaveCSS(
    "container-name",
    "workspace-center",
  );
  await expect
    .poll(
      async () =>
        (await page.locator(".workspace-center").boundingBox())!.width,
    )
    .toBeLessThan(850);
  await assertCompactShelf();
  await page.screenshot({ path: ".local/employees-home-narrow-center.png" });
  await page
    .getByRole("button", { name: "关闭浏览器面板", exact: true })
    .click();

  await page.getByRole("button", { name: "执行群", exact: true }).click();
  await expect(page.locator(".workspace-execution-controls")).not.toBeVisible();
  await page.getByRole("button", { name: "新建群" }).click();
  await page
    .getByRole("textbox", { name: "执行群任务描述" })
    .fill("根据商品素材修图，通过验收后制作视频");
  await page.getByRole("button", { name: "自动建群并开工" }).click();
  expect(f.submissions[0].employeeId).toBeUndefined();
  await expect(
    page.getByRole("button", { name: "返回执行群列表" }),
  ).toBeVisible();
  await page.screenshot({ path: ".local/employees-dispatch.png" });
});
test("员工独立会话双引擎同时执行，停止一单不影响同账号其他会话", async ({
  page,
}, testInfo) => {
  const { employees } = await setup(page, 14);
  employees[3].kind = "writing";
  employees[4].kind = "research";
  employees.slice(5).forEach((e) => {
    e.kind = "custom";
  });
  ["导演", "编剧", "商业视觉创意总监", "本机资产契约守门员"].forEach(
    (name, i) => {
      employees[10 + i].name = name;
    },
  );
  const tasks = employees.slice(0, 4).map((e, i) => ({
    id: randomUUID(),
    prompt: "完成本次委派",
    material: e.name,
    effort: "low",
    agent: {
      employeeId: e.id,
      name: e.name,
      phase: i === 2 ? "review" : "execute",
      title: ["检查主图素材", "规划商品分镜", "复核上新资料", "撰写商品卖点"][
        i
      ],
    },
  }));
  await page.addInitScript(() => {
    const w = window as any;
    w.xutiDesktop = {
      version: "1.19.0",
      subscriptionOptions: true,
      subscriptionEngines: true,
      employeeAgents: true,
    };
    const bus = new EventTarget();
    w.startedAgents = [];
    w.stoppedAgents = [];
    const calls = new Map();
    const reply = (id: string, data: unknown) =>
      bus.dispatchEvent(
        new MessageEvent("message", {
          data: { channel: "xuti-desktop", id, ok: true, data },
        }),
      );
    w.completeAgent = (id: string) =>
      reply(calls.get(id), {
        success: true,
        text: "交付" + id,
        recorded: true,
      });
    Object.assign(w.chrome || (w.chrome = {}), {
      webview: {
        addEventListener: bus.addEventListener.bind(bus),
        removeEventListener: bus.removeEventListener.bind(bus),
        postMessage: (req: any) => {
          if (req.action === "engine-chat") {
            calls.set(req.agentJob, req.id);
            w.startedAgents.push(req);
            return;
          }
          if (req.action === "engine-stop") {
            w.stoppedAgents.push(req.agentJob);
            w.completeAgent(req.agentJob);
          }
          const engines = ["codex", "antigravity"];
          queueMicrotask(() =>
            reply(
              req.id,
              req.action === "engine-list"
                ? {
                    runtimes: engines.map((engine) => ({
                      engine,
                      state: "就绪",
                    })),
                    accounts: engines.map((engine) => ({
                      engine,
                      profile: engine,
                      label: engine,
                      status: "已登录",
                      busy: false,
                    })),
                  }
                : {},
            ),
          );
        },
      },
    });
  });
  const current = new Set<string>(),
    replies = new Map<string, string>();
  let issued = 0,
    slots = 0;
  await page.route("**/assistant/subscriptions/inference", async (route) => {
    const input = route.request().postDataJSON();
    if (input.op === "start") slots = input.agentSlots;
    if (input.op === "finish" && input.agent) {
      replies.set(input.id, input.answer);
      current.delete(input.id);
    }
    const task =
      input.op === "poll" && issued < tasks.length
        ? tasks[issued++]
        : undefined;
    if (task) current.add(task.id);
    await route.fulfill({
      json: {
        data: {
          active: true,
          agents: {
            current: [...current],
            task,
            waiting: tasks.length - issued,
          },
        },
      },
    });
  });
  await page.setViewportSize({ width: 1340, height: 866 });
  await page.goto("/my-workspace?assistant=employees");
  await page.getByText("全员管理", { exact: true }).first().click();
  const panel = page.locator(".employee-directory");
  await expect(panel).toContainText("在职 14 / 120");
  await expect(panel).toContainText("Codex 2 / 2");
  await expect(panel).toContainText("Antigravity 2 / 2");
  await expect(panel.locator(".employee-session")).toHaveCount(4);
  await page.screenshot({
    path: testInfo.outputPath("parallel.png"),
    animations: "disabled",
  });
  expect(slots).toBe(4);
  const starts = await page.evaluate(() => (window as any).startedAgents);
  expect(starts.map((s: any) => s.agentJob)).toEqual(tasks.map((t) => t.id));
  expect(starts.every((s: any) => s.previous === "")).toBe(true);
  current.delete(tasks[0].id);
  await expect
    .poll(() => page.evaluate(() => (window as any).stoppedAgents))
    .toEqual([tasks[0].id]);
  await page.evaluate(
    (ids) => ids.forEach((id) => (window as any).completeAgent(id)),
    tasks
      .slice(1)
      .reverse()
      .map((t) => t.id),
  );
  await expect.poll(() => replies.size).toBe(3);
  for (const task of tasks.slice(1))
    expect(replies.get(task.id)).toBe("交付" + task.id);
  expect(replies.has(tasks[0].id)).toBe(false);
  await expect(panel.locator(".employee-session")).toHaveCount(0);
  await panel.locator(".employee-directory-card").first().click();
  await page.getByRole("button", { name: "员工配置", exact: true }).click();
  await page.getByRole("button", { name: "模型", exact: true }).click();
  await page
    .locator(".employee-agent-choice")
    .getByText("Antigravity", { exact: true })
    .click();
  await page.getByRole("button", { name: "保存员工", exact: true }).click();
  await expect.poll(() => employees[0].preferredEngine).toBe("antigravity");
});

test("120 位在职员工可分页查找和派单，工作台场景保留 18 个头像", async ({
  page,
}) => {
  const f = await setup(page, 121);
  f.employees[120].name = "已离岗资料专员";
  f.employees[120].archived = true;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/my-workspace");
  const shelf = page.getByRole("region", { name: "AI 员工列表" });
  const panel = page.getByRole("region", { name: "AI 员工工作台" });
  await expect(shelf.getByRole("button", { name: /打开员工：/ })).toHaveCount(
    18,
  );
  await shelf.getByRole("button", { name: "全部员工", exact: true }).click();
  await expect(panel).toContainText("在职 120 / 120");
  const directory = panel.locator(".employee-directory");
  const pages = panel.getByRole("group", { name: "员工列表分页" });
  await pages.getByRole("button", { name: "下一页" }).click();
  await expect(
    directory.getByRole("button", { name: /员工16\b/ }),
  ).toBeVisible();
  const search = panel.getByRole("textbox", { name: "搜索员工" });
  await search.fill("已离岗资料专员");
  await expect(
    directory.getByRole("button", { name: /已离岗资料专员.*已归档/ }),
  ).toBeVisible();
  await search.fill("员工120");
  await directory.getByRole("button", { name: /员工120\b/ }).click();
  await expect(
    panel.getByRole("textbox", { name: "交办员工任务" }),
  ).toHaveAttribute("placeholder", "交给员工120的任务…");
  const switcher = panel.getByRole("combobox", { name: "选择员工" });
  const popup = page.locator(".ant-select-dropdown:visible");
  await switcher.click();
  await switcher.fill("员工119");
  await popup.getByText("员工119", { exact: true }).click();
  await expect(
    panel.getByRole("textbox", { name: "交办员工任务" }),
  ).toHaveAttribute("placeholder", "交给员工119的任务…");
  await switcher.click();
  await switcher.fill("任务执行群");
  await popup.getByText("任务执行群", { exact: true }).click();
  await panel.getByRole("button", { name: "新建群" }).click();
  const dispatch = panel.getByRole("combobox", { name: "指定入群员工" });
  await dispatch.click();
  await dispatch.fill("员工120");
  await popup.getByText("员工120", { exact: true }).click();
  await dispatch.press("Escape");
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    )
    .toBe(true);
  await panel
    .getByRole("textbox", { name: "执行群任务描述" })
    .fill("请指定员工处理商品图片");
  await panel.getByRole("button", { name: "自动建群并开工" }).click();
  await expect
    .poll(() => f.submissions[0]?.employeeIds)
    .toEqual([f.employees[119].id]);
});

test("150 个未结束任务可筛选定位并停止最早的一项", async ({ page }) => {
  const f = await setup(page);
  const now = new Date().toISOString();
  f.tasks.push(
    ...Array.from({ length: 180 }, (_, index): EmployeeTask => ({
      id: randomUUID(),
      goal:
        index < 30 ? `已结束任务 ${30 - index}` : `未结束任务 ${180 - index}`,
      status: index < 30 ? "DONE" : "QUEUED",
      stage: index < 30 ? "已完成" : "等待员工调度",
      plan: "",
      steps: [],
      artifacts: [],
      summary: "",
      error: "",
      members: [],
      createdAt: now,
      updatedAt: now,
      origin: "dispatch",
      employeeIds: [],
      profiles: [],
      paused: false,
      modelCalls: 0,
      maxModelCalls: 40,
      attachments: [],
    })),
  );
  await page.goto("/my-workspace");
  await page.getByRole("button", { name: "执行群", exact: true }).click();
  const panel = page.getByRole("region", { name: "AI 员工工作台" });
  await expect(panel.locator(".task-group-card")).toHaveCount(180);
  await panel.getByText("进行中 (150)").click();
  await expect(panel.locator(".task-group-card")).toHaveCount(150);
  await panel.getByText("未结束任务 1").click();
  await panel.getByRole("button", { name: "停止任务" }).click();
  expect(f.controls).toEqual(["stop"]);
  expect(f.tasks.at(-1)?.status).toBe("CANCELED");
});

test("配置冲突保留输入；手机右栏可收起且不横向溢出", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setup(page, 1, true);
  await page.goto("/my-workspace");
  await openEmployee(page, "修图师");
  await page.getByRole("button", { name: "员工配置", exact: true }).click();
  await page
    .getByRole("textbox", { name: "员工称呼" })
    .fill("保留我的配置草稿");
  await page.getByRole("button", { name: "保存员工", exact: true }).click();
  await expect(
    page.getByText("员工资料已在其他页面更新，请重新载入后核对", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.getByRole("textbox", { name: "员工称呼" })).toHaveValue(
    "保留我的配置草稿",
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
  await page.screenshot({ path: ".local/employees-mobile.png" });
  await page
    .getByRole("button", { name: "收起右侧工具栏", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "打开员工：修图师", exact: true }),
  ).toBeVisible();
});

test("任务详情读取真实产物与生成型号，复用文件需再次明确交办", async ({
  page,
}) => {
  const f = await setup(page, 1);
  await page.goto("/my-workspace");
  await openEmployee(page, "修图师");
  await page
    .getByRole("textbox", { name: "交办员工任务" })
    .fill("制作商品参考图");
  await page.getByRole("button", { name: "发送员工任务", exact: true }).click();
  await expect.poll(() => f.tasks.length).toBe(1);
  const file = {
    id: randomUUID(),
    name: "商品说明.txt",
    mime: "text/plain",
    size: 30,
    source: "generated" as const,
    createdAt: new Date().toISOString(),
  };
  Object.assign(f.tasks[0], {
    status: "DONE",
    stage: "已验收并交付",
    summary: "已按素材完成产物",
    mediaJobs: [
      {
        id: randomUUID(),
        title: "商品参考图",
        kind: "image",
        model: "model/image",
        status: "DONE",
        stage: "已生成",
      },
    ],
    artifacts: [
      {
        id: randomUUID(),
        runId: f.tasks[0].id,
        stepId: "make",
        memberId: "writing",
        attempt: 1,
        title: "商品产物",
        kind: "document",
        content: "实际产物说明",
        fileIds: [file.id],
        files: [file],
        citations: [],
        status: "ACCEPTED",
        review: "素材核对通过",
        tags: [],
        createdAt: new Date().toISOString(),
      },
    ],
  });
  await expect(page.getByText("已验收并交付", { exact: true })).toBeVisible({
    timeout: 10000,
  });
  await expect(page.getByRole("link", { name: /商品说明\.txt/ })).toBeVisible();
  await page.getByText("任务详情", { exact: true }).click();
  await expect(page.getByText(/生成型号：model\/image/)).toBeVisible();
  await expect(
    page.getByRole("article", { name: "交付：商品产物" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "将产物用于下一次任务", exact: true })
    .click();
  expect(f.submissions).toHaveLength(1);
  await page
    .getByRole("textbox", { name: "交办员工任务" })
    .fill("根据这个产物继续修订说明");
  await page.getByRole("button", { name: "发送员工任务", exact: true }).click();
  await expect.poll(() => f.submissions.length).toBe(2);
  expect(f.submissions[1].attachmentIds).toEqual([file.id]);
});

test("岗位技能批量补空，模板预览和 MD 导入下载不提前保存或发起任务", async ({
  page,
}) => {
  const f = await setup(page, 2);
  f.employees[1].skill = "保留原有视频规范";
  await page.goto("/my-workspace?assistant=employees");
  await page.getByRole("button", { name: "员工管理", exact: true }).click();
  await page.getByRole("button", { name: "配齐岗位技能", exact: true }).click();
  await expect(
    page.getByText("已配置 1 位，保留已有技能 1 位", { exact: true }),
  ).toBeVisible();
  expect(f.employees[0].skill).toBe(f.skills[0].content);
  expect(f.employees[1].skill).toBe("保留原有视频规范");
  await openEmployee(page, "修图师");
  await page.getByRole("button", { name: "员工配置", exact: true }).click();
  await page.getByRole("button", { name: "技能与知识", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "员工技能", exact: true }),
  ).toHaveValue(f.skills[0].content);
  await page.getByRole("combobox", { name: "选择岗位技能模板" }).click();
  await page.getByText("剪辑师", { exact: true }).click();
  await page.getByRole("button", { name: "填入模板", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "剪辑师 · 时间线与成片", exact: true }),
  ).toBeVisible();
  expect(f.employees[0].skill).toBe(f.skills[0].content);
  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "下载 MD", exact: true }).click();
  expect(await readFile((await (await downloaded).path())!, "utf8")).toBe(
    f.skills.find((s) => s.name === "剪辑师")!.content,
  );
  const fileInput = page.locator(".employee-skill-controls input[type=file]");
  await fileInput.setInputFiles({
    name: "custom.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("# 自定义修图规范\n保留面料纹理和所有扣件。"),
  });
  await expect(
    page.getByRole("heading", { name: "自定义修图规范" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "保存员工", exact: true }).click();
  await expect
    .poll(() => f.employees[0].skill)
    .toBe("# 自定义修图规范\n保留面料纹理和所有扣件。");
  await page.reload();
  await openEmployee(page, "修图师");
  await page.getByRole("button", { name: "员工配置", exact: true }).click();
  await page.getByRole("button", { name: "技能与知识", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "员工技能", exact: true }),
  ).toHaveValue(f.employees[0].skill);
  await fileInput.setInputFiles({
    name: "large.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("x".repeat(6001)),
  });
  await expect(
    page.getByText("技能文档需为 1 至 6000 字符", { exact: true }),
  ).toBeVisible();
  expect(f.submissions).toHaveLength(0);
  expect(f.personal).toHaveLength(0);
  await page.screenshot({ path: ".local/employee-skill-editor.png" });
});

test("知识库导入先生成草稿，保存授权并能安全处理其他设备的修改", async ({ page }) => {
  const { employees } = await setup(page, 1);
  const notes: KnowledgeNote[] = [];
  const path = "/api/v1/my-workspace/assistant/knowledge";
  await page.route("**/api/v1/my-workspace/assistant/knowledge**", async route => {
    const req = route.request();
    if(req.method() === "POST") {
      const body = req.postDataJSON();
      if(body.version !== (notes.at(-1)?.version || 0)) {
        await route.fulfill({status:409,json:{error:{message:"笔记已在其他页面更新或删除，请重新载入后核对"}}});
        return;
      }
      const newNote = { ...body, version:body.version + 1, updatedAt:new Date().toISOString() };
      notes.push(newNote);
      await route.fulfill({json:{data:newNote}});
      return;
    }
    const url = new URL(req.url());
    const note = notes.at(-1);
    if (url.pathname === path + "/overview") {
      await route.fulfill({json:{data:{total:note ? 1 : 0,recent:note ? [{id:note.id,title:note.title}] : []}}});
      return;
    }
    const data = url.pathname === path ? {
      notes:note && note.content.includes(url.searchParams.get("q") || "") ? [note] : [],links:[],
    } : note;
    await route.fulfill({json:{data}});
  });
  await page.goto("/my-workspace?assistant=knowledge");
  const panel = page.getByRole("region", { name:"公司知识库", exact:true });
  await panel.locator('input[type="file"]').setInputFiles({name:"上新规范.md", mimeType:"text/markdown", buffer:Buffer.from("# 图片\n首图不能有水印。")});
  const editor = page.getByRole("dialog");
  await expect(editor.getByLabel("笔记标题")).toHaveValue("上新规范");
  await expect(editor.getByLabel("正文 · Markdown")).toHaveValue("# 图片\n首图不能有水印。");
  expect(notes).toHaveLength(0);
  await editor.getByRole("combobox").click();
  await page.locator(".ant-select-item-option-content").filter({ hasText:employees[0].name }).click();
  await editor.getByLabel("笔记标题").click();
  await editor.getByRole("button", {name:"保存笔记"}).click();
  await expect(panel.getByText("第 1 版", {exact:true})).toBeVisible();
  expect(notes[0].employeeIds).toEqual([employees[0].id]);
  await panel.getByRole("button",{name:"编辑笔记",exact:true}).click();
  await editor.getByLabel("正文 · Markdown").fill("本机自己的草稿");
  notes.push({...notes[0],version:2,content:"另一台电脑的修订",employeeIds:[]});
  await editor.getByRole("button",{name:"保存笔记"}).click();
  await editor.getByRole("button",{name:"查看线上版本"}).click();
  await expect(editor.getByText("另一台电脑的修订",{exact:true})).toBeVisible();
  await editor.getByRole("button",{name:"保留草稿，按线上权限继续编辑"}).click();
  await expect(editor.getByLabel("正文 · Markdown")).toHaveValue("本机自己的草稿");
  await editor.getByRole("button",{name:"保存笔记"}).click();
  await expect(panel.getByText("第 3 版", {exact:true})).toBeVisible();
  expect(notes.at(-1)?.employeeIds).toEqual([]);
  await panel.getByRole("button",{name:"返回知识库",exact:true}).click();
  await panel.getByText("笔记列表",{exact:true}).click();
  await panel.getByRole("textbox",{name:"搜索笔记标题或正文"}).fill("不匹配");
  await expect(panel.getByText("没有匹配的笔记")).toBeVisible();
  await panel.getByRole("textbox",{name:"搜索笔记标题或正文"}).fill("自己的草稿");
  await expect(panel.getByRole("button",{name:/上新规范/})).toBeVisible();
});

test("CLI 命令库查询与本机确认", async ({page}, info) => {
  const stateEmployees = await setup(page, 3);
  const id = randomUUID(), requestId = randomUUID();
  const posted: unknown[] = [];
  const pastJob = {
    id: randomUUID(),
    title: "CLI · 历史盘点",
    status: "DONE",
    scriptKind: "silent_data_batch",
    createdAt: new Date().toISOString(),
  };
  await page.route("**/api/v1/my-workspace/assistant/desktop**", async route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    const json = (data: unknown) => route.fulfill({json:{data}});
    if (path.endsWith("/desktop")) return json({devices:[{
      id, name:"测试电脑", online:true, platform:"windows", crossWindowAuthorized:true,
      localPythonWorker:true, localFolderPicker:true,
    }], tasks:[], scriptJobs:[]});
    if (path.endsWith("/pick-folder")) return json({requestId});
    if (path.includes("/pick-folder/")) return json({status:"DONE",path:"D:\\样例"});
    const job = {id:requestId,title:"CLI · 复制并批量改名",scriptKind:"silent_data_batch"};
    if (req.method() === "GET" && path.endsWith("/cli/jobs")) return json([pastJob]);
    if (path.endsWith("/cli/jobs")) {
      posted.push(req.postDataJSON());
      return json({...job,status:"QUEUED"});
    }
    if (path.endsWith("/cli/jobs/"+requestId)) return json({...job,status:"DONE",localOutputDir:"D:\\样例\\结果"});
    return route.fallback();
  });
  await page.route("**/api/v1/my-workspace/assistant/cli/**", async route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    const json = (data: unknown) => route.fulfill({json:{data}});
    if (path.endsWith("/grants")) return json([]);
    if (path.endsWith("/executions")) {
      return json({
        total: 1,
        done: 1,
        failed: 0,
        deniedOrApproval: 0,
        avgDurationMs: 42,
        items: [{
          id: randomUUID(),
          callerType: "ai_employee",
          employeeId: stateEmployees.employees[0].id,
          teamRunId: randomUUID(),
          stepId: "s1",
          commandId: "table.merge",
          rawCommand: "xuti table merge",
          sanitizedParams: { inputDir: "D:\\样例" },
          deviceId: id,
          workspaceGrantId: randomUUID(),
          localScriptJobId: randomUUID(),
          status: "DONE",
          durationMs: 42,
          resultSummary: { rowsProcessed: 18 },
          artifactFileId: null,
          errorCode: "",
          errorNote: "",
          createdAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
        }],
      });
    }
    if (path.endsWith("/execute")) {
      return json({
        executionId: randomUUID(),
        commandId: "employee.list",
        status: "DONE",
        durationMs: 12,
        data: { employees: stateEmployees.employees },
      });
    }
    return route.fallback();
  });
  await page.goto("/my-workspace?assistant=cli");
  const cli = page.locator(".workspace-cli");
  await cli.getByText("执行审计", { exact: true }).click();
  const audit = cli.getByLabel("CLI 执行审计");
  await expect(audit).toContainText("table.merge");
  await expect(audit).toContainText("AI 员工");
  await expect(audit).toContainText("42 ms");
  await cli.getByText("命令执行", { exact: true }).click();
  await expect(cli.locator(".wc-menu button")).toHaveCount(12);
  await cli.getByText("运行命令",{exact:true}).click();
  await expect(cli.locator(".wc-output")).toContainText("3 条");
  await expect(cli.locator(".wc-output")).toContainText("接单中");
  await expect(cli.locator(".wc-output")).toContainText("accepting");
  await page.screenshot({path:info.outputPath("cli.png")});
  await cli.getByLabel("命令行").fill("xuti shell run");
  await cli.getByLabel("命令行").press("Enter");
  await expect(cli).toContainText("未登记的命令");
  await cli.getByText("files rename-copy",{exact:true}).click();
  await expect(cli).toContainText("测试电脑");
  await expect(cli).toContainText("CLI · 历史盘点");
  await cli.getByText("选择文件夹",{exact:true}).click();
  await expect(cli).toContainText("D:\\样例");
  // 修改前缀不得清空已选文件夹
  await cli.getByLabel("文件名前缀").fill("2027春装_");
  await expect(cli).toContainText("D:\\样例");
  expect(posted).toHaveLength(0);
  await cli.getByText("确认执行",{exact:true}).click();
  await expect(cli.locator(".wc-output")).toContainText("结果");
  await expect(cli.locator(".wc-output")).toContainText("样例");
  expect(posted).toHaveLength(1);
  expect(posted[0]).toMatchObject({
    command:"files rename-copy",
    deviceId:id,
    requestId,
    prefix:"2027春装_",
  });
  expect(posted[0]).not.toHaveProperty("inputDir");
});

test("工作流库保存不派单，加载后确认只提交一次",async ({page})=>{
  const {submissions}=await setup(page,3);
  const ref={id:randomUUID(),revision:1};
  const saved:unknown[]=[];
  await page.route("**/employees/workflows",async route=>{
    if(route.request().method()==="POST"){
      saved.push({...route.request().postDataJSON(),ref});
      await route.fulfill({json:{data:ref}});
    } else await route.fulfill({json:{data:{saved,learned:[],routes:[],versions:[]}}});
  });
  await page.goto("/my-workspace?assistant=employees");
  await page.getByText("全员管理",{exact:true}).first().click();
  await page.getByRole("button",{name:"工作流库"}).click();
  const dialog=page.getByRole("dialog");
  await dialog.getByRole("button",{name:"批量商业精修"}).click();
  await expect(dialog.getByRole("button",{name:"确认发单"})).toBeDisabled();
  await dialog.getByRole("button",{name:"自定义"}).click();
  await dialog.getByLabel("工作流名称").fill("每周重点");
  await dialog.getByLabel("交付要求").fill("整理本周关注的三个方向");
  await dialog.getByRole("button",{name:"保存为个人流程"}).click();
  await dialog.getByRole("button",{name:"每周重点"}).click();
  expect(saved).toEqual([{name:"每周重点",goal:"整理本周关注的三个方向",mode:"adaptive",ref}]);
  expect(submissions).toHaveLength(0);
  await dialog.getByRole("button",{name:"确认发单"}).click();
  await expect(dialog).toBeHidden();
  expect(submissions).toHaveLength(1);
  expect(submissions[0]).toMatchObject({goal:"整理本周关注的三个方向",reviewMode:"adaptive",attachmentIds:[],carryHistory:false});
});
