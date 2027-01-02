import { assertUserAiQuota } from "../../ai-user-quota.js";
import { requireAssistant } from "./assistant-memory.js";
import { Body, Controller, Get, Param, Post, Query, Req, Res } from "@nestjs/common";
import { Response } from "express";
import { z } from "zod";
import { AuthRequest, Public, context } from "../../http.js";
import { fail, parse } from "../../core.js";
import { interpretWork } from "./work-intent.js";
import { downloadFolderAttachment } from "./desktop-attachment.js";
import { localPythonEnvSchema } from "../../../../../packages/contracts/src/desktop-local-script.js";
import {
  submitWorkspaceBatch,
  listLocalScriptJobs,
  readLocalScriptJob,
  completeDesktopFolderPick,
  completeLocalScriptJob,
  downloadLocalScriptJobAsset,
  readDesktopFolderPick,
  reportLocalScriptProgress,
  requestDesktopFolderPick,
  requestDesktopPythonSetup,
  uploadLocalScriptPreview,
} from "./desktop-local-script.js";
import {
  acknowledgeDesktop,
  createDesktopPair,
  controlMacFileCopy,
  controlBackgroundCopy,
  controlFolderCreation,
  desktopControl,
  desktopIdentity,
  desktopState,
  liveAskDesktop,
  pairDesktop,
  permitDesktop,
  planDesktop,
  pollDesktop,
  queueDesktopTask,
  quickRunDesktopCopilot,
  revokeDesktop,
  setDesktopAuthorization,
  setDesktopPurpose,
  yieldDesktopObservation,
} from "./desktop.js";
import {
  createDesktopLiveStreamSession,
  exchangeDesktopLiveWebRtcSdp,
  getDesktopLiveStreamStatus,
  revokeDesktopLiveStreamToken,
  searchDesktopLiveWeb,
} from "./desktop-live-stream.js";

@Controller("api/v1/my-workspace/assistant/desktop")
export class AssistantDesktopController {
  @Get() async state(
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader("Cache-Control", "private, no-store");
    return desktopState(context(r));
  }
  @Post("cli/jobs")
  submitBatch(
    @Req() r: AuthRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader("Cache-Control", "private, no-store");
    return submitWorkspaceBatch(context(r), body);
  }

  @Get("cli/jobs")
  listBatchJobs(
    @Req() r: AuthRequest,
    @Query("limit") limit: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    requireAssistant(context(r));
    res.setHeader("Cache-Control", "private, no-store");
    const parsedNum = Number(limit ?? 20);
    const clamped = Number.isFinite(parsedNum)
      ? Math.max(1, Math.min(30, Math.trunc(parsedNum)))
      : 20;
    return listLocalScriptJobs(r.actor.id, clamped, "silent_data_batch");
  }

  @Get("cli/jobs/:id")
  async batchStatus(@Req() r: AuthRequest, @Param("id") id: string,
    @Res({ passthrough: true }) res: Response) {
    requireAssistant(context(r));
    res.setHeader("Cache-Control", "private, no-store");
    const job = await readLocalScriptJob(r.actor.id, parse(z.string().uuid(), id), {
      reconcileStalled: false,
    });
    if (!job || job.scriptKind !== "silent_data_batch") fail("NOT_FOUND", "找不到本机任务", 404);
    return job;
  }

  @Post("pair-code") async code(
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader("Cache-Control", "private, no-store");
    return createDesktopPair(context(r), r.cookies.session);
  }
  @Get("live-stream/status") async liveStreamStatus(
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader("Cache-Control", "private, no-store");
    return getDesktopLiveStreamStatus(context(r));
  }
  @Post("live-stream/ask") async askLiveFrame(
    @Req() r: AuthRequest,
    @Body() input: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader("Cache-Control", "private, no-store");
    const c = context(r);
    requireAssistant(c);
    const { deviceId, frame } = parse(z.object({deviceId:z.string().uuid(),frame:z.unknown()}).strict(), input);
    await assertUserAiQuota(c.actor.id);
    return liveAskDesktop(c,deviceId,frame,true);
  }
  @Post("live-stream/session") async liveStreamSession(
    @Req() r: AuthRequest,
    @Body() input: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader("Cache-Control", "private, no-store");
    return createDesktopLiveStreamSession(context(r), input);
  }
  @Post("live-stream/webrtc-sdp") async liveStreamWebRtcSdp(
    @Req() r: AuthRequest,
    @Body() input: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader("Cache-Control", "private, no-store");
    return exchangeDesktopLiveWebRtcSdp(context(r), input);
  }
  @Post("live-stream/revoke") async liveStreamRevoke(
    @Req() r: AuthRequest,
    @Body() input: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader("Cache-Control", "private, no-store");
    return revokeDesktopLiveStreamToken(context(r), input);
  }
  @Post("live-stream/search") async liveStreamSearch(
    @Req() r: AuthRequest,
    @Body() input: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader("Cache-Control", "private, no-store");
    return searchDesktopLiveWeb(context(r), input);
  }
  @Post("devices/:id/revoke") async revoke(
    @Req() r: AuthRequest,
    @Param("id") id: string,
  ) {
    return revokeDesktop(context(r), id);
  }
  @Post("devices/:id/purpose") async purpose(
    @Req() r: AuthRequest,
    @Param("id") id: string,
    @Body() input: unknown,
  ) {
    return setDesktopPurpose(context(r), id, input);
  }
  @Post("interpret") async interpret(@Req() r: AuthRequest, @Body() input: unknown) {
    return interpretWork(context(r), input);
  }
  @Post("tasks") async create(@Req() r: AuthRequest, @Body() input: unknown) {
    return queueDesktopTask(context(r), input);
  }
  @Post("copilot/quick-run") async copilotQuickRun(
    @Req() r: AuthRequest,
    @Body() input: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader("Cache-Control", "private, no-store");
    return quickRunDesktopCopilot(context(r), input);
  }
  @Post("devices/:id/authorization/revoke") async revokeAuthorization(
    @Req() r: AuthRequest,
    @Param("id") id: string,
  ) {
    await setDesktopAuthorization(context(r), id, false);
    return { revoked: true };
  }
  @Post("devices/:id/setup-python") async setupPython(
    @Req() r: AuthRequest,
    @Param("id") id: string,
  ) {
    return requestDesktopPythonSetup(context(r), id);
  }
  @Post("devices/:id/pick-folder") async requestPickFolder(
    @Req() r: AuthRequest,
    @Param("id") id: string,
  ) {
    return requestDesktopFolderPick(context(r), id);
  }
  @Get("devices/:id/pick-folder/:requestId") async getPickedFolder(
    @Req() r: AuthRequest,
    @Param("id") id: string,
    @Param("requestId") requestId: string,
  ) {
    resNoStore(r);
    return readDesktopFolderPick(context(r), id, requestId);
  }
  @Post("tasks/:id/control") async control(
    @Req() r: AuthRequest,
    @Param("id") id: string,
    @Body() input: unknown,
  ) {
    return desktopControl(context(r), id, input);
  }
  @Public() @Post("client/pair") async pair(
    @Req() r: AuthRequest,
    @Body() input: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader("Cache-Control", "no-store");
    if (r.get("Origin")) fail("FORBIDDEN", "请在本机助手配对", 403);
    return pairDesktop(input);
  }
  @Public() @Post("client/poll") async poll(
    @Req() r: AuthRequest,
    @Body() input: unknown,
  ) {
    const d = await desktopIdentity(
      r.get("Authorization"),
      r.get("Origin"),
      false,
    );
    const b = parse(
      z.union([
        z.object({ statusOnly: z.literal(true) }).strict(),
        z
          .object({
            localBrowser: z.literal(true).optional(),
            nativeActions: z.literal(true).optional(),
            windowContinuations: z.literal(true).optional(),
            desktopExplorer: z.literal(true).optional(),
            wecomApp: z.literal(true).optional(),
            platform: z.enum(["windows", "macos"]).optional(),
            fileCopyShortcuts: z.literal(true).optional(),
            fileCopyVerification: z.literal(true).optional(),
            backgroundFileCopy: z.literal(true).optional(),
            folderCreation: z.literal(true).optional(),
            folderNotes: z.literal(true).optional(),
            folderBatchNotes: z.literal(true).optional(),
            desktopEntries: z.literal(true).optional(),
            folderAttachment: z.literal(true).optional(),
            folderAttachments: z.literal(true).optional(),
            desktopFolderCopy: z.literal(true).optional(),
            localPythonWorker: z.literal(true).optional(),
            localPythonEnv: localPythonEnvSchema.optional(),
            localFolderPicker: z.literal(true).optional(),
            copilotCapable: z.literal(true).optional(),
            somCapable: z.literal(true).optional(),
            guideOverlayCapable: z.literal(true).optional(),
            mediaControls: z.literal(true).optional(),
            retainedTaskId: z.string().uuid().nullable().optional(),
          })
          .strict(),
      ]),
      input ?? {},
    );
    return "statusOnly" in b
      ? pollDesktop(d.c, d.deviceId, false, { statusOnly: true })
      : pollDesktop(d.c, d.deviceId, b.localBrowser, {
          nativeActions: b.nativeActions,
          windowContinuations: b.windowContinuations,
          desktopExplorer: b.desktopExplorer,
          wecomApp: b.wecomApp,
          fileCopyShortcuts: b.fileCopyShortcuts,
          fileCopyVerification: b.fileCopyVerification,
          backgroundFileCopy: b.backgroundFileCopy,
          folderCreation: b.folderCreation,
          folderNotes: b.folderNotes,
          folderBatchNotes: b.folderBatchNotes,
          desktopEntries: b.desktopEntries,
          folderAttachment: b.folderAttachment,
          folderAttachments: b.folderAttachments,
          desktopFolderCopy: b.desktopFolderCopy,
          localPythonWorker: b.localPythonWorker,
          localPythonEnv: b.localPythonEnv,
          localFolderPicker: b.localFolderPicker,
          copilotCapable: b.copilotCapable,
          somCapable: b.somCapable,
          guideOverlayCapable: b.guideOverlayCapable,
          mediaControls: b.mediaControls,
          platform: b.platform,
          retainedTaskId: b.retainedTaskId,
        });
  }
  @Public() @Post("client/authorization") async authorization(
    @Req() r: AuthRequest,
    @Body() input: unknown,
  ) {
    const d = await desktopIdentity(r.get("Authorization"), r.get("Origin"));
    const b = parse(z.object({ enabled: z.boolean() }).strict(), input);
    return setDesktopAuthorization(d.c, d.deviceId, b.enabled);
  }
  @Public() @Post("client/tasks/:id/control") async clientControl(
    @Req() r: AuthRequest,
    @Param("id") id: string,
    @Body() input: unknown,
  ) {
    const d = await desktopIdentity(r.get("Authorization"), r.get("Origin"));
    return desktopControl(d.c, id, input, d.deviceId);
  }
  @Public() @Post("client/tasks/:id/file-copy") async fileCopy(
    @Req() r: AuthRequest,
    @Param("id") id: string,
    @Body() input: unknown,
  ) {
    const d = await desktopIdentity(r.get("Authorization"), r.get("Origin"));
    return controlMacFileCopy(d.c, d.deviceId, id, input);
  }
  @Public() @Post("client/tasks/:id/background-copy") async backgroundCopy(
    @Req() r: AuthRequest, @Param("id") id: string, @Body() input: unknown,
  ) {
    const d = await desktopIdentity(r.get("Authorization"), r.get("Origin"));
    return controlBackgroundCopy(d.c, d.deviceId, id, input);
  }
  @Public() @Post("client/tasks/:id/folder-creation") async folderCreation(
    @Req() r: AuthRequest, @Param("id") id: string, @Body() input: unknown,
  ) {
    const d = await desktopIdentity(r.get("Authorization"), r.get("Origin"));
    return controlFolderCreation(d.c, d.deviceId, id, input);
  }
  @Public() @Get("client/tasks/:id/folder-attachment") async attachment(
    @Req() r: AuthRequest, @Res() res: Response, @Param("id") id: string,
  ) {
    const d = await desktopIdentity(r.get("Authorization"), r.get("Origin"));
    const content = await downloadFolderAttachment(d.c, d.deviceId, id, r.query);
    res.set({ "Cache-Control": "private, no-store", "Content-Type": "application/octet-stream",
      "Content-Disposition": "attachment", "Content-Length": String(content.length), "X-Content-Type-Options": "nosniff" }).end(content);
  }
  @Public() @Post("client/tasks/:id/plan") async plan(
    @Req() r: AuthRequest,
    @Param("id") id: string,
    @Body() input: unknown,
  ) {
    const d = await desktopIdentity(r.get("Authorization"), r.get("Origin"));
    return planDesktop(d.c, d.deviceId, id, input);
  }
  @Public() @Post("client/tasks/:id/permit") async permit(
    @Req() r: AuthRequest,
    @Param("id") id: string,
    @Body() input: unknown,
  ) {
    const d = await desktopIdentity(r.get("Authorization"), r.get("Origin"));
    return permitDesktop(d.c, d.deviceId, id, input);
  }
  @Public() @Post("client/tasks/:id/yield-observation") async yieldObservation(
    @Req() r: AuthRequest,
    @Param("id") id: string,
    @Body() input: unknown,
  ) {
    const d = await desktopIdentity(r.get("Authorization"), r.get("Origin"));
    return yieldDesktopObservation(d.c, d.deviceId, id, input);
  }
  @Public() @Post("client/tasks/:id/ack") async ack(
    @Req() r: AuthRequest,
    @Param("id") id: string,
    @Body() input: unknown,
  ) {
    const d = await desktopIdentity(r.get("Authorization"), r.get("Origin"));
    return acknowledgeDesktop(d.c, d.deviceId, id, input);
  }
  @Public() @Post("client/script-jobs/:id/progress") async scriptProgress(
    @Req() r: AuthRequest,
    @Param("id") id: string,
    @Body() input: unknown,
  ) {
    const d = await desktopIdentity(r.get("Authorization"), r.get("Origin"));
    return reportLocalScriptProgress(d.c, d.deviceId, id, input);
  }
  @Public() @Post("client/script-jobs/:id/preview") async scriptPreview(
    @Req() r: AuthRequest,
    @Param("id") id: string,
    @Body() input: unknown,
  ) {
    const d = await desktopIdentity(r.get("Authorization"), r.get("Origin"));
    return uploadLocalScriptPreview(d.c, d.deviceId, id, input);
  }
  @Public() @Get("client/script-jobs/:id/assets/:fileId") async scriptAsset(
    @Req() r: AuthRequest,
    @Param("id") id: string,
    @Param("fileId") fileId: string,
  ) {
    const d = await desktopIdentity(r.get("Authorization"), r.get("Origin"));
    const asset = await downloadLocalScriptJobAsset(d.c, d.deviceId, id, fileId);
    resNoStore(r);
    r.res?.setHeader("Content-Type", asset.mime);
    r.res?.setHeader("X-Content-Type-Options", "nosniff");
    r.res?.setHeader("Content-Length", String(asset.buffer.length));
    r.res?.end(asset.buffer);
  }
  @Public() @Post("client/script-jobs/:id/complete") async scriptComplete(
    @Req() r: AuthRequest,
    @Param("id") id: string,
    @Body() input: unknown,
  ) {
    const d = await desktopIdentity(r.get("Authorization"), r.get("Origin"));
    return completeLocalScriptJob(d.c, d.deviceId, id, input);
  }
  @Public() @Post("client/pick-folder") async clientPickFolder(
    @Req() r: AuthRequest,
    @Body() input: unknown,
  ) {
    const d = await desktopIdentity(r.get("Authorization"), r.get("Origin"));
    return completeDesktopFolderPick(d.c, d.deviceId, input);
  }
  @Public() @Post("client/live-ask") async clientLiveAsk(
    @Req() r: AuthRequest,
    @Body() input: unknown,
  ) {
    const d = await desktopIdentity(r.get("Authorization"), r.get("Origin"));
    return liveAskDesktop(d.c, d.deviceId, input);
  }
}

function resNoStore(r: AuthRequest) {
  r.res?.setHeader("Cache-Control", "private, no-store");
}
