import "dotenv/config";
import { Worker } from "bullmq";
import { validateIntegrationMode } from "../../api/src/integrations/vip/index.js";
import { startVopScheduler } from "./vop-scheduler.js";
import { startAssistantJobs } from "./assistant-jobs.js";
import { startAssistantTeamJobs } from "./assistant-team-jobs.js";
import { startSupplyLogistics } from "./supply-logistics.js";
import { startVipMonitoring } from "./vip-monitoring.js";
import { startInventoryLogistics } from "./inventory-logistics.js";
import { startJushuitanInventory } from "./jushuitan-inventory.js";
import { startCompassMail } from "./compass-mail.js";
import { startCompetitorCrawler } from "./competitor-crawler.js";
import { startCompetitorCloudLogin } from "./competitor-cloud-login.js";
import { startCompassBrowserUpdate } from "./compass-browser-update.js";
import { startRecycleCleanup } from "../../api/src/modules/projects/recycle.js";
import { runScheduledAutonomousEvolutionPass } from "../../api/src/modules/workspace/ambition-visionary.js";
import { runWorkspaceLearningPass } from "../../api/src/modules/workspace/workspace-learning.js";
const stopRecycleCleanup = startRecycleCleanup();
let learningPass: Promise<void> | undefined;
const learningTick = () => {
  if (learningPass) return;
  learningPass = runWorkspaceLearningPass()
    .catch(() => console.warn("workspace_learning_scheduler_failed"))
    .finally(() => { learningPass = undefined; });
};
const learningTimer = setInterval(learningTick, 60_000);
learningTimer.unref();
learningTick();
const stopLearningScheduler = async () => {
  clearInterval(learningTimer);
  await learningPass;
};
// 后台自治进化默认关闭，仅显式配置 ENABLE_VISIONARY_AUTONOMOUS_CRON=true 时开启，避免无人值守时持续消耗模型 Token。
const enableVisionaryCron =
  process.env.ENABLE_VISIONARY_AUTONOMOUS_CRON === "true";
const evolutionTimer = enableVisionaryCron
  ? setInterval(() => {
      void runScheduledAutonomousEvolutionPass();
    }, 30 * 60 * 1000)
  : null;
evolutionTimer?.unref?.();
const stopEvolutionScheduler = async () => {
  if (evolutionTimer) clearInterval(evolutionTimer);
};
const stopAssistantJobs = startAssistantJobs();
const stopAssistantTeamJobs = startAssistantTeamJobs();
const stopCompassMail = startCompassMail();
const stopCompetitorCrawler = startCompetitorCrawler();
const stopCompetitorCloudLogin = startCompetitorCloudLogin();
const stopCompassBrowserUpdate = startCompassBrowserUpdate();
const stopInventoryLogistics = startInventoryLogistics();
const stopJushuitanInventory = startJushuitanInventory();
const stopSupplyLogistics = startSupplyLogistics();
const stopVipMonitoring = startVipMonitoring();
validateIntegrationMode();
const stopVop =
  process.env.VIP_MODE === "catalog" ? startVopScheduler() : async () => {};
export function connection() {
  const u = new URL(process.env.REDIS_URL || "redis://127.0.0.1:6379");
  return {
    host: u.hostname,
    port: Number(u.port || 6379),
    ...(u.password ? { password: decodeURIComponent(u.password) } : {}),
    maxRetriesPerRequest: null,
  };
}
const worker = new Worker(
  "erp-system",
  async (job) => {
    if (job.name !== "health-check")
      throw Error("Unsupported task; real VOP is disabled");
    if (job.data.retryOnce && job.attemptsMade === 0)
      throw Error("Controlled retry test");
    return { ok: true, mode: "disabled" };
  },
  { connection: connection(), concurrency: 2 },
);
worker.on("completed", (job) =>
  console.log(JSON.stringify({ event: "completed", jobId: job.id })),
);
worker.on("failed", (job, error) =>
  console.warn(
    JSON.stringify({ event: "failed", jobId: job?.id, error: error.message }),
  ),
);
worker.on("error", () => console.error("Queue unavailable"));
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    void Promise.all([
      worker.close(),
      stopAssistantJobs(),
      stopAssistantTeamJobs(),
      stopVop(),
      stopSupplyLogistics(),
      stopVipMonitoring(),
      stopInventoryLogistics(),
      stopJushuitanInventory(),
      stopCompassMail(),
      stopCompetitorCrawler(),
      stopCompetitorCloudLogin(),
      stopCompassBrowserUpdate(),
      stopRecycleCleanup(),
      stopEvolutionScheduler(),
      stopLearningScheduler(),
    ]).then(() => process.exit(0));
  });
console.log(
  process.env.VIP_MODE === "catalog"
    ? "Worker ready. VOP schedule catalog sync enabled."
    : "Worker ready. Internal schedules and competitor collection are enabled.",
);
