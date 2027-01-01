import { describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import {
  employeeTemplate,
  employeeSampleRetouchGoal,
  employeeWritingTemplates,
  employeeMemberId,
} from "../../packages/contracts/src/assistant-employees.js";
import {
  defaultTeamSettings,
  type TeamArtifact,
  type TeamPlanStep,
} from "../../packages/contracts/src/assistant-team.js";
import {
  executeTeamRun,
  readTeamModelResponse,
  readTeamModelError,
  shouldAttachConversationContext,
  shouldSkipModelReview,
  teamModelErrorMessage,
  teamDelay,
  type TeamExecutionDependencies,
  type TeamExecutionInput,
  type TeamModelRequest,
  type TeamModelResult,
} from "../../apps/api/src/modules/workspace/team-executor.js";

function step(
  id: string,
  dependencies: string[] = [],
  deliverable: TeamPlanStep["deliverable"] = "text",
): TeamPlanStep {
  return {
    id,
    title: id,
    memberId: "writing",
    instruction: "写出完整可交付内容",
    dependencies,
    difficulty: "standard",
    deliverable,
    acceptance: ["包含完整正文且不编造事实"],
  };
}
function fixture(steps: TeamPlanStep[] = [step("write")]) {
  const input: TeamExecutionInput = {
    id: randomUUID(),
    goal: "创作一份使用说明",
    attachmentIds: [],
    useKnowledge: true,
    settings: defaultTeamSettings(),
    settingsVersion: 1,
  };
  const calls: TeamModelRequest[] = [];
  const artifacts: TeamArtifact[] = [];
  const save = vi.fn();
  let handler:
    | ((
        request: TeamModelRequest,
      ) => Promise<Partial<TeamModelResult> | undefined>)
    | undefined;
  const deps: TeamExecutionDependencies = {
    check: vi.fn(async () => {}),
    save,
    knowledge: vi.fn(async () => []),
    artifact: vi.fn(async (a) => {
      const i = artifacts.findIndex((item) => item.id === a.id);
      if (i < 0) artifacts.push(structuredClone(a));
      else artifacts[i] = structuredClone(a);
    }),
    call: vi.fn(async (request) => {
      calls.push(request);
      const override = await handler?.(request);
      const data =
        request.purpose === "plan"
          ? { summary: "实际协作计划", steps }
          : request.purpose === "execute"
            ? { status: "completed", content: "这是一份完整说明正文。" }
            : request.purpose === "review"
              ? { accepted: true, review: "正文满足全部验收项" }
              : { ids: [], summary: "无相关历史内容" };
      return {
        data,
        model: "actual/model",
        modelId: "engine/id",
        routeReason: "按任务难度选择",
        files: [],
        citations: [],
        ...override,
      };
    }),
  };
  return {
    input,
    deps,
    calls,
    artifacts,
    save,
    handle(fn: NonNullable<typeof handler>) {
      handler = fn;
    },
    run(signal = new AbortController().signal) {
      return executeTeamRun(input, deps, signal);
    },
  };
}

describe("team orchestration", () => {
  it("resumes an employee at a safe checkpoint without replanning or repeating accepted work", async () => {
    const id = randomUUID(),
      memberId = employeeMemberId(id),
      profile = employeeTemplate("writing");
    const steps = [
      { ...step("first"), memberId },
      { ...step("second", ["first"]), memberId },
    ];
    const f = fixture(steps);
    f.input.useKnowledge = false;
    f.input.employeeContext = {
      origin: "direct",
      employeeId: id,
      employees: [{ id, version: 1, profile }],
      maxModelCalls: 40,
    };
    f.input.settings.members = f.input.settings.members.map((m) =>
      m.id === "writing" ? { ...m, id: memberId } : m,
    );
    let checkpoint:
      | import("../../apps/api/src/modules/workspace/team-executor.js").TeamExecutionState
      | undefined;
    f.deps.pause = async (state) => {
      if (state.steps[0].status !== "DONE") return false;
      checkpoint = { ...state, employeePaused: true };
      return true;
    };
    const paused = await f.run();
    expect(paused.status).toBe("QUEUED");
    expect(
      f.calls.filter((r) => r.purpose === "execute").map((r) => r.step?.id),
    ).toEqual(["first"]);
    f.deps.resume = { state: checkpoint!, artifacts: paused.artifacts };
    f.deps.pause = async () => false;
    expect((await f.run()).status).toBe("DONE");
    expect(f.calls.filter((r) => r.purpose === "plan")).toHaveLength(1);
    expect(
      f.calls.filter((r) => r.purpose === "execute").map((r) => r.step?.id),
    ).toEqual(["first", "second"]);
    expect(f.artifacts.filter((a) => a.status === "ACCEPTED")).toHaveLength(2);
  });
  it("honors each employee's rework cap and refuses an unsafe resume", async () => {
    const id = randomUUID(),
      memberId = employeeMemberId(id),
      f = fixture([{ ...step("first"), memberId }]);
    f.input.employeeContext = {
      origin: "direct",
      employeeId: id,
      employees: [
        {
          id,
          version: 1,
          profile: { ...employeeTemplate("writing"), maxRevisions: 0 },
        },
      ],
      maxModelCalls: 40,
    };
    f.input.settings.members = f.input.settings.members.map((m) =>
      m.id === "writing" ? { ...m, id: memberId } : m,
    );
    f.handle(async (request) =>
      request.purpose === "review"
        ? { data: { accepted: false, review: "缺少事实依据" } }
        : undefined,
    );
    const result = await f.run();
    expect(result.status).toBe("NEEDS_USER");
    expect(f.calls.filter((r) => r.purpose === "execute")).toHaveLength(1);
    f.deps.resume = {
      state: {
        ...result.state,
        phase: "execute",
        employeePaused: true,
        steps: [{ ...result.state.steps[0], status: "RUNNING" }],
      },
      artifacts: result.artifacts,
    };
    await expect(f.run()).rejects.toThrow("不在可安全恢复");
  });
  it("separates deliverable quality requirements from the system review, archive and summary stages", async () => {
    const planned = step("write");
    planned.acceptance.push("已经独立验收通过", "已有归档证据", "主脑已汇总");
    const f = fixture([planned]);
    await f.run();
    const planning = f.calls.find((r) => r.purpose === "plan")!;
    expect(planning.prompt).toContain("acceptance 仅描述交付本身可核实");
    expect(planning.prompt).toContain(
      "不得把已通过独立验收、已有归档证据、主脑已汇总写为交付前提",
    );
    const review = f.calls.find((r) => r.purpose === "review")!;
    expect(review.member.role).toBe("coordinator");
    expect(review.prompt).toContain("作者或主脑的自评不能代替");
    expect(review.prompt).toContain("不作为本次拒收原因");
    expect(review.prompt).toContain(
      "其他内容、事实、来源和文件要求仍须逐项核实",
    );
    expect(f.calls.map((r) => r.purpose)).toEqual([
      "plan",
      "execute",
      "review",
    ]);
  });
  it("executes ready steps concurrently, waits for acceptance before dependencies, and archives actual results", async () => {
    const f = fixture([
      step("first"),
      step("parallel"),
      step("dependent", ["first", "parallel"]),
    ]);
    let running = 0,
      maxRunning = 0;
    f.handle(async (request) => {
      if (request.purpose === "execute") {
        running++;
        maxRunning = Math.max(maxRunning, running);
        if (request.step!.id === "dependent")
          expect(
            f.artifacts.filter((a) => a.status === "ACCEPTED"),
          ).toHaveLength(2);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running--;
      }
      return undefined;
    });
    const result = await f.run();
    expect(result.status).toBe("DONE");
    expect(maxRunning).toBe(2);
    expect(f.artifacts).toHaveLength(3);
    expect(f.artifacts.every((a) => a.status === "ACCEPTED")).toBe(true);
    expect(
      f.calls
        .filter((r) => r.purpose === "review")
        .every((r) => r.member.role === "coordinator"),
    ).toBe(true);
    expect(f.calls.filter((r) => r.purpose === "review")).toHaveLength(3);
    expect(result.state.steps[0].model).toBe("actual/model");
    expect(f.save.mock.calls.at(-1)?.[1]).toBe("DONE");
  });
  it("requires actual completed files and never accepts queued receipts as deliverables", async () => {
    const f = fixture([
      step("document", [], "document"),
      step("blocked", ["document"]),
      step("independent"),
    ]);
    f.handle(async (request) => {
      if (request.purpose === "execute" && request.step!.id === "document") {
        await request.onJob!("queued-job");
        return { data: { status: "completed", content: "任务已排队" } };
      }
      return undefined;
    });
    const result = await f.run();
    expect(result.status).toBe("NEEDS_USER");
    expect(result.state.steps[0].jobIds).toEqual(["queued-job"]);
    expect(result.state.steps[0].status).toBe("NEEDS_USER");
    expect(result.state.steps[1].status).toBe("NEEDS_USER");
    expect(
      f.calls.some((r) => r.purpose === "execute" && r.step?.id === "blocked"),
    ).toBe(false);
    expect(result.state.steps[2].status).toBe("DONE");
    expect(f.artifacts).toHaveLength(1);
  });
  it("passes actual output files to review and only accepted predecessor files to the next step", async () => {
    const f = fixture([
      step("document", [], "document"),
      step("followup", ["document"]),
    ]);
    const file = {
      id: randomUUID(),
      name: "真实文档.docx",
      mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      size: 1200,
      source: "generated" as const,
      createdAt: new Date().toISOString(),
    };
    f.handle(async (request) =>
      request.purpose === "execute" && request.step!.id === "document"
        ? { files: [file] }
        : undefined,
    );
    await f.run();
    expect(f.calls.find((r) => r.purpose === "review")?.fileIds).toEqual([
      file.id,
    ]);
    expect(
      f.calls.find((r) => r.purpose === "execute" && r.step!.id === "followup")
        ?.fileIds,
    ).toEqual([file.id]);
    expect(f.artifacts[0].files).toEqual([file]);
  });
  it("compares review against original source files and supplies rejected files for revision", async () => {
    const f = fixture([step("image", [], "image")]);
    const sourceId = randomUUID(),
      generatedId = randomUUID();
    f.input.attachmentIds = [sourceId];
    let reviews = 0;
    f.handle(async (request) => {
      if (request.purpose === "execute")
        return {
          files: [
            {
              id: generatedId,
              name: "产物.png",
              mime: "image/png",
              size: 1000,
              source: "generated",
              createdAt: new Date().toISOString(),
            },
          ],
        };
      if (request.purpose === "review")
        return {
          data: {
            accepted: ++reviews > 1,
            review: reviews === 1 ? "在原图上修改标题" : "修改符合要求",
          },
        };
      return undefined;
    });
    await f.run();
    const review = f.calls.filter((r) => r.purpose === "review");
    expect(review[0].fileIds).toEqual([sourceId, generatedId]);
    const revision = f.calls.filter((r) => r.purpose === "execute")[1];
    expect(revision.fileIds).toEqual([sourceId, generatedId]);
    expect(revision.prompt).toContain("previousDeliverable");
    expect(revision.prompt).toContain(generatedId);
    expect(f.artifacts.map((a) => a.status)).toEqual(["REJECTED", "ACCEPTED"]);
  });
  it("revises only after an actual rejection and stops at the configured limit", async () => {
    const f = fixture();
    f.input.settings.maxRevisions = 1;
    f.handle(async (request) =>
      request.purpose === "review"
        ? { data: { accepted: false, review: "缺少第二部分的实质内容" } }
        : undefined,
    );
    const result = await f.run();
    expect(result.status).toBe("NEEDS_USER");
    expect(result.state.steps[0].attempts).toBe(2);
    expect(f.calls.filter((r) => r.purpose === "execute")).toHaveLength(2);
    expect(f.artifacts.map((a) => a.status)).toEqual(["REJECTED", "REJECTED"]);
    expect(f.calls.filter((r) => r.purpose === "execute")[1].prompt).toContain(
      "缺少第二部分",
    );
  });
  it("returns the accepted original and saves the review without another provider request", async () => {
    const f = fixture();
    const result = await f.run();
    expect(result.status).toBe("DONE");
    expect(result.summary).toBe(f.artifacts[0].content);
    expect(f.artifacts[0]).toMatchObject({
      status: "ACCEPTED",
      review: "正文满足全部验收项",
    });
    expect(f.calls.map((r) => r.purpose)).toEqual([
      "plan",
      "execute",
      "review",
    ]);
  });
  it("stops after independent review if the lease is lost before the archive write", async () => {
    const f = fixture();
    const persist = f.deps.artifact;
    let live = true;
    f.deps.artifact = async (a) => {
      await persist(a);
      if (a.status === "DRAFT" && a.review) live = false;
    };
    f.deps.check = async () => {
      if (!live) throw Error("lease lost");
    };
    await expect(f.run()).rejects.toThrow("lease lost");
    expect(f.artifacts[0]).toMatchObject({
      status: "DRAFT",
      review: "正文满足全部验收项",
    });
  });
  it("asks once at intake when every deliverable lacks an essential input", async () => {
    const f = fixture([]);
    f.handle(async () => ({
      data: { summary: "请上传商品原图。", steps: [] },
    }));
    const result = await f.run();
    expect(result).toMatchObject({
      status: "NEEDS_USER",
      summary: "请上传商品原图。",
      artifacts: [],
      state: {
        phase: "awaiting_input",
        inputRequestId: expect.any(String),
        steps: [],
      },
    });
    expect(f.calls.map((r) => r.purpose)).toEqual(["plan"]);
  });
  it.each([false, true])(
    "only offers a reply when blocked steps have no tool side effects (used tools: %s)",
    async (usedTools) => {
      const f = fixture([
        step("done"),
        step("missing"),
        step("dependent", ["missing"]),
      ]);
      f.handle(async (r) =>
        r.purpose === "execute" && r.step?.id === "missing"
          ? {
              data: { status: "needs_input", content: "请上传原图" },
              usedTools,
            }
          : undefined,
      );
      const result = await f.run();
      expect(result.status).toBe("NEEDS_USER");
      expect(result.state.phase).toBe(
        usedTools ? "finished" : "awaiting_input",
      );
      expect(result.summary).toContain("请上传原图");
      expect(result.summary).not.toContain("前置步骤");
      expect(result.artifacts).toHaveLength(1);
      expect(result.artifacts[0].status).toBe("ACCEPTED");
      expect(f.calls.filter((r) => r.purpose === "review")).toHaveLength(1);
    },
  );
  it("does not mark an artifact accepted when the actual archive database write fails", async () => {
    const f = fixture(),
      persist = f.deps.artifact;
    f.deps.artifact = async (artifact) => {
      if (artifact.status === "ACCEPTED") throw Error("database unavailable");
      await persist(artifact);
    };
    const result = await f.run();
    expect(result.status).toBe("NEEDS_USER");
    expect(result.state.steps[0].status).toBe("NEEDS_USER");
    expect(result.artifacts[0].status).toBe("DRAFT");
    expect(f.artifacts[0].status).toBe("DRAFT");
    expect(f.artifacts[0].review).toBe("正文满足全部验收项");
  });
  it("does not retry failed provider work, and keeps independent accepted work", async () => {
    const f = fixture([step("failed"), step("usable")]);
    f.handle(async (request) => {
      if (request.purpose === "execute" && request.step!.id === "failed") {
        await request.onModel!({
          model: "selected/model",
          modelId: "engine/selected",
          routeReason: "本次任务指定模型",
        });
        throw Error("provider secret body");
      }
      return undefined;
    });
    const result = await f.run();
    expect(result.status).toBe("NEEDS_USER");
    expect(
      f.calls.filter((r) => r.purpose === "execute" && r.step!.id === "failed"),
    ).toHaveLength(1);
    expect(result.state.steps[0].error).not.toContain("secret");
    expect(result.state.steps[0]).toMatchObject({
      model: "selected/model",
      modelId: "engine/selected",
      routeReason: "本次任务指定模型",
    });
    expect(
      f.save.mock.calls.some(
        ([state]) =>
          state.steps[0]?.status === "RUNNING" &&
          state.steps[0]?.model === "selected/model",
      ),
    ).toBe(true);
    expect(f.artifacts[0].status).toBe("ACCEPTED");
  });
  it("requires verified citations for research", async () => {
    const f = fixture([step("research", [], "research")]);
    const result = await f.run();
    expect(result.status).toBe("NEEDS_USER");
    expect(f.artifacts).toHaveLength(0);
  });
  it("uses the first three accepted local matches without sending an archive index to a model", async () => {
    const f = fixture();
    f.deps.knowledge = async () => ["DRAFT", "ACCEPTED", "ACCEPTED", "ACCEPTED", "ACCEPTED"].map((status, i) => ({
      id: randomUUID(), status, content: "记录" + i, tags: [], citations: [], fileIds: [],
    } as unknown as TeamArtifact));
    await f.run();
    expect(f.calls.some((r) => r.purpose === "knowledge")).toBe(false);
    const data = JSON.parse(f.calls.find((r) => r.purpose === "execute")!.prompt);
    expect(data.knowledge.map((a: TeamArtifact) => a.content)).toEqual(["记录1", "记录2", "记录3"]);
  });

  function direct(kind: "writing" | "image", goal: string, steps = [step("write")]) {
    const id = randomUUID(), memberId = employeeMemberId(id);
    const f = fixture(steps.map((s) => ({ ...s, memberId })));
    f.input.goal = goal;
    f.input.useKnowledge = false;
    f.input.settings.concurrency = 1;
    f.input.employeeContext = {
      origin: "direct", employeeId: id, reviewMode: "fast",
      employees: [{ id, version: 1, profile: { ...employeeTemplate(kind), maxRevisions: 0 } }],
      maxModelCalls: 40,
    };
    f.input.settings.members = f.input.settings.members.map((m) =>
      m.id === "writing" ? { ...m, id: memberId } : m);
    return f;
  }
  it.each([...employeeWritingTemplates.map((t) => t.prefix + "棉衣售出20件"), "写一份风衣文案"])(
    "skips the planner for direct writing: %s", async (goal) => {
      const f = direct("writing", goal);
      expect((await f.run()).status).toBe("DONE");
      expect(f.calls.map((r) => r.purpose)).toEqual(["execute"]);
      expect(f.calls[0].prompt).toContain(goal);
    });
  it("retains planning for ambiguous, linked, strict and multi-stage work", async () => {
    for (const [goal, expected] of [["想一段开场白", "simple"], ["写一份文案然后发布", "complex"],
      ["写一份文案，参考 https://example.org", "complex"], ["简要分析".repeat(40), "standard"]]) {
      const f = direct("writing", goal);
      await f.run();
      expect(f.calls[0]).toMatchObject({ purpose: "plan", difficulty: expected });
    }
    const f = direct("writing", "写一份文案");
    f.input.employeeContext!.reviewMode = "strict";
    await f.run();
    expect(f.calls.map((r) => r.purpose)).toEqual(["plan", "execute", "review"]);
  });

  const generatedImage = () => ({ id: randomUUID(), name: "交付.jpg", mime: "image/jpeg",
    size: 2048, source: "generated" as const, createdAt: new Date().toISOString() });
  it.each(["fast", "strict"] as const)("gates fan-out, isolates each original and honors %s review", async (mode) => {
    const f = direct("image", employeeSampleRetouchGoal);
    f.input.employeeContext!.reviewMode = mode;
    f.input.attachmentIds = Array.from({ length: 4 }, () => randomUUID());
    let active = 0, peak = 0, approved = false;
    f.handle(async (req) => {
      if (req.purpose === "review") { approved = true; return; }
      if (req.purpose !== "execute") return;
      if (!approved) expect(req.fileIds).toEqual([f.input.attachmentIds[0]]);
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 8));
      active--;
      return { files: [generatedImage()] };
    });
    const result = await f.run();
    expect(result.status).toBe("DONE");
    expect(peak).toBe(3);
    expect(f.calls.map((r) => r.purpose).slice(0, 2)).toEqual(["execute", "review"]);
    expect(f.calls.filter((r) => r.purpose === "review")).toHaveLength(mode === "fast" ? 1 : 4);
    expect(f.calls.filter((r) => r.purpose === "execute").map((r) => r.fileIds)).toEqual(
      f.input.attachmentIds.map((id) => [id]));
  });
  it("resumes after sample approval without regenerating it and caps six originals at four in flight", async () => {
    const f = direct("image", employeeSampleRetouchGoal);
    f.input.employeeContext!.employees[0].profile.maxSteps = 6;
    f.input.attachmentIds = Array.from({length: 6}, () => randomUUID());
    f.deps.pause = async (state) => state.steps[0].status === "DONE";
    let active = 0, peak = 0;
    f.handle(async (req) => {
      if (req.purpose !== "execute") return;
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 8));
      active--;
      return { files: [generatedImage()] };
    });
    const paused = await f.run();
    expect(paused.status).toBe("QUEUED");
    expect(f.calls.map((r) => r.purpose)).toEqual(["execute", "review"]);
    f.deps.resume = { state: { ...paused.state, employeePaused: true }, artifacts: paused.artifacts };
    f.deps.pause = async () => false;
    expect((await f.run()).status).toBe("DONE");
    expect(peak).toBe(4);
    expect(f.calls.filter((r) => r.purpose === "execute").map((r) => r.retouchSourceId)).toEqual(f.input.attachmentIds);
    expect(f.calls.filter((r) => r.purpose === "review")).toHaveLength(1);
  });
  it("does not launch the remaining items after a rejected sample", async () => {
    const f = direct("image", employeeSampleRetouchGoal);
    f.input.attachmentIds = [randomUUID(), randomUUID(), randomUUID()];
    f.handle(async (req) => req.purpose === "review" ? { data: { accepted: false, review: "商品颜色错误" } }
      : { files: [generatedImage()] });
    expect((await f.run()).status).toBe("NEEDS_USER");
    expect(f.calls.map((r) => r.purpose)).toEqual(["execute", "review"]);
  });
  it("compacts long visual handoffs only when the full text isn't needed", async () => {
    for (const goal of ["准备主图", "按原文逐字排版"]) {
      const f = direct("image", goal, [step("facts"), { ...step("cover", ["facts"], "image"), instruction: "制作商品主图", acceptance: ["保持原色与版型"] }]);
      const content = "搭配参考。".repeat(400) + "\n款号：SKU-12，版型：直筒，颜色：杏色";
      f.handle(async (req) => req.purpose === "execute" && req.step?.id === "facts"
        ? { data: { status: "completed", content } } : { files: [generatedImage()] });
      await f.run();
      const req = f.calls.find((r) => r.step?.id === "cover")!;
      const dep = JSON.parse(req.prompt).dependencyResults[0];
      if (goal === "准备主图") {
        expect(dep.content).toBeUndefined();
        expect(dep.productFacts).toEqual(["款号：SKU-12，版型：直筒，颜色：杏色"]);
      } else expect(dep.content).toBe(content);
    }
  });
  it("interrupts before accepting late model output and does not dispatch dependent actions", async () => {
    const f = fixture([step("first"), step("later", ["first"])]),
      controller = new AbortController();
    f.handle(async (request) => {
      if (request.purpose === "execute") controller.abort();
      return undefined;
    });
    await expect(f.run(controller.signal)).rejects.toThrow();
    expect(f.artifacts).toHaveLength(0);
    expect(f.calls.some((r) => r.purpose === "review")).toBe(false);
    expect(f.calls.some((r) => r.step?.id === "later")).toBe(false);
  });
  it("rejects invalid cyclic/future dependencies before any execution", async () => {
    const f = fixture([step("a", ["b"]), step("b", ["a"])]);
    await expect(f.run()).rejects.toThrow();
    expect(f.calls).toHaveLength(1);
  });
  it("stops a pending media wait immediately on cancellation", async () => {
    const controller = new AbortController();
    const pending = teamDelay(60000, controller.signal);
    controller.abort(new Error("canceled"));
    await expect(pending).rejects.toThrow("canceled");
  });
  it("bounds model response bytes and does not expose rejected provider content", async () => {
    await expect(
      readTeamModelResponse(
        Response.json({ text: "private".repeat(50000) }),
        new AbortController().signal,
      ),
    ).rejects.toThrow("大小限制");
    await expect(
      readTeamModelResponse(
        new Response("private malformed body"),
        new AbortController().signal,
      ),
    ).rejects.toThrow("格式无效");
    await expect(
      readTeamModelResponse(
        Response.json({ good: true }),
        new AbortController().signal,
      ),
    ).resolves.toEqual({ good: true });
  });
  it("aborts a stalled provider body without waiting for its stream", async () => {
    const controller = new AbortController();
    const pending = readTeamModelResponse(
      new Response(new ReadableStream()),
      controller.signal,
    );
    controller.abort(new Error("canceled"));
    await expect(pending).rejects.toThrow("canceled");
  });
  it("retains only safe numeric codes and known error categories", () => {
    const safe = teamModelErrorMessage(404, {
      error: {
        code: 404,
        message: "secret request content",
        metadata: { error_type: "not_found", provider_code: "private-account" },
      },
    });
    expect(safe).toContain("HTTP 404，code=404，type=not_found");
    expect(safe).not.toMatch(/secret|private-account/);
    const unknown = teamModelErrorMessage(500, {
      error: {
        code: "secret-key",
        metadata: { error_type: "secret-workspace" },
      },
    });
    expect(unknown).toContain("HTTP 500");
    expect(unknown).not.toContain("secret");
    expect(
      teamModelErrorMessage(200, {
        error: { code: 503, metadata: { error_type: "provider_unavailable" } },
      }),
    ).toContain("模型供应端点不可用");
    const quota400 = teamModelErrorMessage(400, {
      error: {
        message:
          "Insufficient credits, this request requires a minimum balance of 0.05 credits. Please add your credit card and top-up your balance at https://my.runware.ai/wallet",
      },
    });
    expect(quota400).toContain("模型服务额度不足");
    expect(quota400).not.toMatch(/runware|wallet|0\.05|Insufficient/i);
  });
  it("discards oversized or malformed diagnostic bodies and returns only the safe HTTP classification", async () => {
    const signal = new AbortController().signal;
    await expect(
      readTeamModelError(
        Response.json(
          { error: { code: 404, message: "secret".repeat(2000) } },
          { status: 404 },
        ),
        signal,
      ),
    ).resolves.toBe(teamModelErrorMessage(404));
    await expect(
      readTeamModelError(new Response("secret-body", { status: 503 }), signal),
    ).resolves.toBe(teamModelErrorMessage(503));
  });
  it("fast reviewMode skips LLM review after 0-token referee passes, still blocks hard failures and keeps goal review", async () => {
    const id = randomUUID(),
      memberId = employeeMemberId(id);
    const fastOk = fixture([{ ...step("write"), memberId }]);
    fastOk.input.employeeContext = {
      origin: "direct",
      employeeId: id,
      employees: [{ id, version: 1, profile: employeeTemplate("writing") }],
      maxModelCalls: 40,
      reviewMode: "fast",
    };
    fastOk.input.settings.members = fastOk.input.settings.members.map((m) =>
      m.id === "writing" ? { ...m, id: memberId } : m,
    );
    const fastResult = await fastOk.run();
    expect(fastResult.status).toBe("DONE");
    expect(fastOk.calls.some((r) => r.purpose === "review")).toBe(false);
    expect(fastResult.artifacts.some((a) => a.status === "ACCEPTED")).toBe(true);

    // 0-Token 硬审未通过（空正文）仍会拦截退回返工，不会放行
    const hardFail = fixture([{ ...step("write"), memberId }]);
    hardFail.input.employeeContext = {
      origin: "direct",
      employeeId: id,
      employees: [
        {
          id,
          version: 1,
          profile: { ...employeeTemplate("writing"), maxRevisions: 0 },
        },
      ],
      maxModelCalls: 40,
      reviewMode: "fast",
    };
    hardFail.input.settings.members = hardFail.input.settings.members.map((m) =>
      m.id === "writing" ? { ...m, id: memberId } : m,
    );
    hardFail.handle(async (req) =>
      req.purpose === "execute"
        ? { data: { status: "completed", content: "" } }
        : undefined,
    );
    const blocked = await hardFail.run();
    expect(blocked.status).toBe("NEEDS_USER");
    expect(hardFail.calls.some((r) => r.purpose === "review")).toBe(false);

    // 无人值守定时目标即使传入 fast 也仍保留独立质检
    expect(
      shouldSkipModelReview({
        reviewMode: "fast",
        hasGoalId: true,
        codeRefereePassed: true,
      }),
    ).toBe(false);
    expect(
      shouldSkipModelReview({
        reviewMode: "fast",
        hasGoalId: false,
        codeRefereePassed: true,
      }),
    ).toBe(true);
    expect(
      shouldSkipModelReview({
        reviewMode: "strict",
        hasGoalId: false,
        codeRefereePassed: true,
      }),
    ).toBe(false);
  });
  it("attaches conversationContext only on plan and first execute attempt when non-empty", () => {
    const sample = JSON.stringify([{ role: "user", text: "上次要求" }]);
    expect(
      shouldAttachConversationContext({
        conversationContext: sample,
        purpose: "plan",
        attempt: 1,
      }),
    ).toBe(true);
    expect(
      shouldAttachConversationContext({
        conversationContext: sample,
        purpose: "execute",
        attempt: 1,
      }),
    ).toBe(true);
    expect(
      shouldAttachConversationContext({
        conversationContext: sample,
        purpose: "execute",
        attempt: 2,
      }),
    ).toBe(false);
    expect(
      shouldAttachConversationContext({
        conversationContext: sample,
        purpose: "knowledge",
        attempt: 1,
      }),
    ).toBe(false);
    expect(
      shouldAttachConversationContext({
        conversationContext: sample,
        purpose: "review",
        attempt: 1,
      }),
    ).toBe(false);
    expect(
      shouldAttachConversationContext({
        conversationContext: "[]",
        purpose: "plan",
        attempt: 1,
      }),
    ).toBe(false);
    expect(
      shouldAttachConversationContext({
        conversationContext: "",
        purpose: "execute",
        attempt: 1,
      }),
    ).toBe(false);
  });
});
