import { one, rows, db } from "../../../../../packages/database/src/index.js";
import {
  bailianVideoProvider,
  pollBailianVideo,
  // @ts-expect-error The JavaScript adapter is validated by provider contract tests.
} from "../../../../../packages/aigc-engine/vendor/cloud/bailian-video.mjs";
import { engineConfig, storedSettings } from "./config.js";

const conflict = (message: string) =>
  Object.assign(new Error(message), { statusCode: 409 });
async function persistCheck(revision: number, check: Record<string, unknown>) {
  await rows(
    db,
    "UPDATE aigc_settings SET config=jsonb_set(config,'{bailianVideoCheck}',$1::jsonb,true) WHERE id=1 AND revision=$2",
    JSON.stringify(check),
    revision,
  );
  return check;
}
/** 阿里云百炼视频（MiniMax/MiniMax-H3）已停用，禁止发起新的付费测试任务。 */
export async function startVideoCheck(_input: unknown, _userId: string) {
  throw Object.assign(
    new Error(
      "阿里云百炼视频模型（MiniMax/MiniMax-H3）已停用，百炼/百炼北京仅接入实时语音与复刻配音模型",
    ),
    { statusCode: 409 },
  );
}
export async function videoCheckStatus() {
  const setting = await storedSettings();
  const check = setting.config.bailianVideoCheck;
  const missingFailureDetails =
    check?.state === "failed" && check.diagnosticVersion !== 1;
  if (
    !check ||
    (check.state !== "pending" && !missingFailureDetails) ||
    !check.taskId
  )
    return check || null;
  const config = await engineConfig();
  const provider = bailianVideoProvider(config),
    route = { ...provider, model: provider.models[0], resolution: "768P" };
  const result = await pollBailianVideo(
    { ...config, bailianTestDiagnostics: true },
    route,
    check.taskId,
  );
  if (result.pending) return check;
  return persistCheck(setting.revision, {
    ...check,
    state: result.url ? "succeeded" : "failed",
    completedAt: new Date().toISOString(),
    detailsCheckedAt: new Date().toISOString(),
    diagnosticVersion: 1,
    ...(result.url
      ? { videoUrl: result.url }
      : {
          errorCode: result.errorCode || null,
          message: `百炼任务结束于 ${result.state}${result.errorCode ? `（${result.errorCode}）` : ""}；${result.errorHint || "未重复提交"}${result.errorDiagnostic ? `：${result.errorDiagnostic}` : ""}`,
        }),
  });
}
