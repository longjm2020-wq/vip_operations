import type { EmployeeTask } from "../../../packages/contracts/src/assistant-employees.js";

/** 任务看板四列泳道标识。 */
export type EmployeeBoardColumnKey = "queued" | "running" | "needs_user" | "done";

/** 任务看板过滤条件。 */
export type EmployeeBoardFilters = {
  search: string;
  origin: "all" | "dispatch" | "direct";
  employeeId?: string;
  statusBucket?: "all" | "active" | "queued" | "needs_user" | "done" | "failed";
};

/** 看板顶部 KPI 汇总统计。 */
export type EmployeeBoardSummary = {
  total: number;
  running: number;
  queued: number;
  needsUser: number;
  done: number;
  failed: number;
};

/** 按任务当前状态和人工补充标记确定所属 Kanban 泳道。 */
export function boardColumnOf(task: EmployeeTask): EmployeeBoardColumnKey {
  if (task.inputRequestId || task.status === "NEEDS_USER") return "needs_user";
  if (task.status === "QUEUED" || task.status === "PLANNING") return "queued";
  if (
    task.status === "RUNNING" ||
    task.status === "REVIEWING" ||
    task.steps.some((step) => step.status === "REWORK")
  )
    return "running";
  return "done";
}

/** 计算单条任务的量化进度百分比（0–100）。 */
export function taskProgressPercent(task: EmployeeTask): number {
  if (task.status === "DONE") return 100;
  if (task.status === "FAILED" || task.status === "CANCELED") {
    const totalSteps = task.stepCount ?? task.steps.length;
    const doneSteps =
      task.completedSteps ??
      task.steps.filter((step) => step.status === "DONE").length;
    return totalSteps > 0 ? Math.round((doneSteps / totalSteps) * 100) : 0;
  }
  const totalSteps = task.stepCount ?? task.steps.length;
  if (totalSteps > 0) {
    const doneSteps =
      task.completedSteps ??
      task.steps.filter((step) => step.status === "DONE").length;
    return Math.max(8, Math.min(96, Math.round((doneSteps / totalSteps) * 100)));
  }
  switch (task.status) {
    case "QUEUED":
      return 8;
    case "PLANNING":
      return 18;
    case "RUNNING":
      return 45;
    case "REVIEWING":
      return 82;
    case "NEEDS_USER":
      return 60;
    default:
      return 0;
  }
}

/** 汇总全量任务看板 KPI 数据。 */
export function summarizeEmployeeBoard(
  tasks: EmployeeTask[],
): EmployeeBoardSummary {
  const summary: EmployeeBoardSummary = {
    total: tasks.length,
    running: 0,
    queued: 0,
    needsUser: 0,
    done: 0,
    failed: 0,
  };
  for (const task of tasks) {
    if (task.inputRequestId || task.status === "NEEDS_USER") {
      summary.needsUser++;
    } else if (task.status === "QUEUED") {
      summary.queued++;
    } else if (
      task.status === "PLANNING" ||
      task.status === "RUNNING" ||
      task.status === "REVIEWING"
    ) {
      summary.running++;
    } else if (task.status === "DONE") {
      summary.done++;
    } else {
      summary.failed++;
    }
  }
  return summary;
}

/** 判断某位员工是否参与或负责指定任务。 */
export function taskInvolvesEmployee(
  task: EmployeeTask,
  employeeId: string,
): boolean {
  return (
    task.employeeId === employeeId ||
    task.employeeIds.includes(employeeId) ||
    task.profiles.some((p) => p.id === employeeId)
  );
}

/** 按关键词、派单来源、员工、状态桶筛选看板任务。 */
export function filterEmployeeBoardTasks(
  tasks: EmployeeTask[],
  filters: EmployeeBoardFilters,
): EmployeeTask[] {
  const keyword = filters.search.trim().toLowerCase();
  const bucket = filters.statusBucket || "all";

  return tasks.filter((task) => {
    if (filters.origin !== "all" && task.origin !== filters.origin) {
      return false;
    }
    if (
      filters.employeeId &&
      !taskInvolvesEmployee(task, filters.employeeId)
    ) {
      return false;
    }
    if (bucket !== "all") {
      const col = boardColumnOf(task);
      if (bucket === "active" && col !== "running" && task.status !== "PLANNING")
        return false;
      if (bucket === "queued" && task.status !== "QUEUED") return false;
      if (bucket === "needs_user" && col !== "needs_user") return false;
      if (bucket === "done" && task.status !== "DONE") return false;
      if (
        bucket === "failed" &&
        task.status !== "FAILED" &&
        task.status !== "CANCELED"
      )
        return false;
    }
    if (keyword) {
      const haystack = [
        task.goal,
        task.stage,
        task.summary,
        ...task.profiles.map((p) => p.profile.name),
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(keyword)) return false;
    }
    return true;
  });
}

/** 按四列 Kanban 泳道分组并按最近更新时间降序排序。 */
export function groupTasksByBoardColumn(tasks: EmployeeTask[]): {
  key: EmployeeBoardColumnKey;
  title: string;
  items: EmployeeTask[];
}[] {
  const buckets: Record<EmployeeBoardColumnKey, EmployeeTask[]> = {
    queued: [],
    running: [],
    needs_user: [],
    done: [],
  };
  const sorted = [...tasks].sort(
    (a, b) =>
      new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
  );
  for (const task of sorted) {
    buckets[boardColumnOf(task)].push(task);
  }
  return [
    { key: "queued", title: "排队与规划", items: buckets.queued },
    { key: "running", title: "执行与验收", items: buckets.running },
    { key: "needs_user", title: "待我补充", items: buckets.needs_user },
    { key: "done", title: "已完成与结束", items: buckets.done },
  ];
}
