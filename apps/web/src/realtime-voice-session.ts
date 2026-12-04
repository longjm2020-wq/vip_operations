import { api } from "./api.js";
import {
  realtimeModel,
  isRealtimeToolName,
  type RealtimeDeepTaskState,
  type RealtimeToolName,
  type RealtimeToolResult,
} from "../../../packages/contracts/src/assistant-realtime.js";
import { assistantPublicText } from "../../../packages/contracts/src/ai-presentation.js";
import { isPresentationToolName } from "../../../packages/contracts/src/assistant-presentation.js";
import {
  isPageTaskToolName,
  isPageToolName,
  pageTaskFinishSchema,
  pageTaskStartSchema,
  pageToolArgumentError,
  pageWaitSchema,
  parsePageToolArguments,
  type PageActionInput,
  type PageObservation,
  type PageObserveInput,
  type PageTaskToolName,
  type PageToolName,
} from "../../../packages/contracts/src/assistant-page.js";
import { RealtimeSpokenTurns } from "../../../packages/contracts/src/realtime-spoken-turn.js";
import {
  RealtimePageController,
  captureScreenContext,
} from "./realtime-page-controller.js";
import { runPresentationTool } from "./voice-presentation-store.js";

type VoiceState = "idle" | "connecting" | "listening" | "thinking" | "speaking";

export type RealtimeCaption = {
  id: string;
  role: "user" | "assistant";
  text: string;
};
export type RealtimeOptions = {
  includePersonalContext: boolean;
  includeMemory: boolean;
  autoExecution?: true;
  desktopDeviceId?: string;
  nativeDesktopDeviceId?: string;
  browserExecution?: true;
  model?: string;
};
export type RealtimeCallbacks = {
  state: (state: VoiceState) => void;
  captions: (captions: RealtimeCaption[]) => void;
  note: (text: string) => void;
  error: (text: string) => void;
  blocked: (blocked: boolean) => void;
  result: (result?: RealtimeToolResult) => void;
  navigate: (id: string) => void;
  business: () => void;
  preparePage?: () => void;
  navigatePage?: (path: string) => void;
};
type CaptionItem = RealtimeCaption & {
  key: string;
  user?: string;
  response?: string;
  final?: boolean;
  saved?: boolean;
};
type RealtimeEvent = {
  type?: string;
  session?: { model?: string };
  response?: { id?: string; status?: string };
  item_id?: string;
  response_id?: string;
  call_id?: string;
  name?: string;
  arguments?: string;
  transcript?: string;
  delta?: string;
  error?: { code?: string };
};

// One owner for every media resource, even when getUserMedia/SDP returns after stop.
// Business execution stays behind the authenticated website API, never in a data channel.
export class RealtimeVoiceSession {
  readonly id = crypto.randomUUID();
  private pc?: RTCPeerConnection;
  private dc?: RTCDataChannel;
  private audio?: HTMLAudioElement;
  private stream?: MediaStream;
  private closed = false;
  private ready = false;
  private registered = false;
  private muted = false;
  private talking = false;
  private responding = false;
  private playing = false;
  private heard = false;
  private lastUser = "";
  private items: CaptionItem[] = [];
  private handledUsers = new Set<string>();
  private hasGroundedData = false;
  private autoExecution = false;
  private spokenTurns = new RealtimeSpokenTurns();
  private responseUsers = new Map<string, string>();
  private interruptedResponses = new Set<string>();
  private currentResponse = "";
  private playingResponse = "";
  private toolIds = new Set<string>();
  private pendingTools = 0;
  private followup = false;
  private followupAllowTools = false;
  private page?: RealtimePageController;
  private pageTaskControl = false;
  private latestObservation?: PageObservation;
  private pageTask?: {
    goal: string;
    status: "active" | "paused" | "completed" | "needs_user";
    finishFailures: number;
  };
  private saving = false;
  private healthBusy = false;
  private connectTimer?: ReturnType<typeof setTimeout>;
  private disconnectTimer?: ReturnType<typeof setTimeout>;
  private expiry?: ReturnType<typeof setTimeout>;
  private heartbeat?: ReturnType<typeof setInterval>;
  private deepPollTimer?: ReturnType<typeof setInterval>;
  private activeDeepTasks = new Set<string>();
  private announcedDeepTasks = new Set<string>();
  private pendingAnnouncements: {
    id: string;
    text: string;
    status: "DONE" | "FAILED";
  }[] = [];
  private announcementInFlight = false;
  private toolQueue: Promise<void> = Promise.resolve();

  constructor(private cb: RealtimeCallbacks) {}
  private path(suffix = "") {
    return `/my-workspace/assistant/realtime/sessions/${this.id}${suffix}`;
  }
  private sendEvent(event: object) {
    if (!this.closed && this.dc?.readyState === "open")
      this.dc.send(JSON.stringify(event));
  }
  private phase() {
    if (!this.closed)
      this.cb.state(
        this.talking
          ? "listening"
          : this.playing
            ? "speaking"
            : this.responding || this.pendingTools
              ? "thinking"
              : "listening",
      );
  }
  private addCaption(
    key: string,
    role: "user" | "assistant",
    text: string,
    final: boolean,
    user?: string,
    response?: string,
  ) {
    let item = this.items.find((v) => v.key === key);
    if (!item) {
      item = { id: crypto.randomUUID(), key, role, text: "", user };
      this.items.push(item);
      this.items = this.items.slice(-40);
    }
    item.text = (final ? text : item.text + text).slice(0, 12000);
    item.final = final;
    if (user) item.user = user;
    if (response) item.response = response;
    if (response && this.interruptedResponses.has(response)) item.saved = true;
    this.cb.captions(
      this.items
        .filter((i) => i.text)
        .map(({ id, role, text }) => ({
          id,
          role,
          text: role === "assistant" ? assistantPublicText(text) : text,
        })),
    );
  }
  private async flush() {
    if (
      !this.registered ||
      this.saving ||
      this.pendingTools ||
      this.responding ||
      this.playing
    )
      return;
    const completedUsers = new Set(
      this.items
        .filter((i) => i.role === "assistant" && i.final)
        .map((i) => i.user),
    );
    const eligible = this.items.filter(
      (i) =>
        i.final &&
        !i.saved &&
        i.text &&
        !this.handledUsers.has(i.role === "user" ? i.key : i.user || "") &&
        (i.role !== "user" || completedUsers.has(i.key)),
    );
    // Keep each final unload request below the browser's 64 KiB keepalive budget.
    const items: CaptionItem[] = [];
    let bytes = 32;
    for (const item of eligible) {
      const size =
        new TextEncoder().encode(
          JSON.stringify({ id: item.id, role: item.role, text: item.text }),
        ).length + 1;
      if (bytes + size > 48000) break;
      items.push(item);
      bytes += size;
    }
    if (!items.length) return;
    this.saving = true;
    try {
      await api(
        this.path("/captions"),
        "POST",
        {
          messages: items.map(({ id, role, text }) => ({ id, role, text })),
        },
        undefined,
        { keepalive: this.closed },
      );
      items.forEach((i) => {
        i.saved = true;
      });
      this.cb.result();
    } catch {
      this.cb.note(
        "通话字幕暂未保存，可在本轮字幕中查看；业务结果以任务记录为准",
      );
    } finally {
      this.saving = false;
    }
    if (items.every((i) => i.saved) && eligible.length > items.length)
      void this.flush();
  }
  private discardUnheard(response: string) {
    if (!response) return;
    this.interruptedResponses.add(response);
    this.items
      .filter((i) => i.response === response)
      .forEach((i) => {
        i.saved = true;
      });
  }
  private async executeTool(
    callId: string,
    args: string,
    user: string,
    tool: RealtimeToolName,
    response?: string,
  ) {
    if (this.closed) return;
    const spokenTurn = this.autoExecution
      ? await this.spokenTurns.read(user)
      : undefined;
    if (
      this.closed ||
      (response && this.interruptedResponses.has(response)) ||
      (this.autoExecution && !!user && user !== this.lastUser)
    ) {
      this.pendingTools--;
      this.phase();
      this.resumeToolResponse();
      return;
    }
    let result: RealtimeToolResult;
    let toolOk = false;
    try {
      const value = JSON.parse(args) as { request?: unknown; mode?: unknown };
      if (typeof value.request !== "string")
        throw Error("语音操作参数不完整，请重新描述");
      const mode =
        value.mode === "deep_plan" || value.mode === "standard"
          ? value.mode
          : undefined;
      const screenContext =
        tool === "workspace_request" ? captureScreenContext() : undefined;
      result = (
        await api(
          this.path("/tool"),
          "POST",
          {
            callId,
            request: value.request,
            tool,
            ...(mode ? { mode } : {}),
            ...(screenContext ? { screenContext } : {}),
            ...(spokenTurn ? { spokenTurn } : {}),
          },
          undefined,
          { signal: AbortSignal.timeout(180000) },
        )
      ).data as RealtimeToolResult;
      toolOk = true;
      if (result.deepTaskId && result.deepTaskStatus === "RUNNING") {
        this.trackDeepTask(result.deepTaskId);
      }
      this.cb.result(result);
      if (result.navigation && !this.closed)
        this.cb.navigate(result.navigation);
    } catch (e) {
      result = {
        text:
          (e as Error).name === "TimeoutError"
            ? "等待操作结果超时，请在任务或完整对话中核验，不要重复提交"
            : assistantPublicText((e as Error).message),
      };
    }
    if (this.closed) return;
    this.handledUsers.add(user);
    this.sendEvent({
      type: "conversation.item.create",
      item: {
        type: "function_call_output",
        call_id: callId,
        output: JSON.stringify(result),
      },
    });
    this.pendingTools--;
    this.followup = true;
    const isSyncWorkspaceData =
      toolOk &&
      tool === "workspace_request" &&
      !result.deepTaskId &&
      !result.desktopTaskId &&
      !result.browserTaskId;
    if (isSyncWorkspaceData) {
      this.hasGroundedData = true;
    }
    this.followupAllowTools = isSyncWorkspaceData && !result.navigation;
    this.resumeToolResponse();
  }
  private async executePageTool(
    callId: string,
    name: PageToolName | PageTaskToolName,
    rawArgs: string,
    response?: string,
  ) {
    if (this.closed) return;
    let output: unknown;
    let allowNextTool = true;
    try {
      if (!this.page) {
        throw Error("本次通话未启用网站内操作，请在网站内模式重新开始通话");
      }
      if (isPageTaskToolName(name) && !this.pageTaskControl) {
        throw Error("本次通话未启用连续网页任务，请重新开始通话");
      }
      const parsedJson: unknown = JSON.parse(rawArgs || "{}");
      if (!parsedJson || typeof parsedJson !== "object" || Array.isArray(parsedJson)) {
        throw Error("工具参数必须是 JSON 对象，请按字段修正后重新调用");
      }
      if (
        this.pageTaskControl &&
        name !== "page_observe" &&
        name !== "page_task_start" &&
        this.pageTask?.status !== "active"
      ) {
        output = {
          dispatched: false,
          code: "PAGE_TASK_REQUIRED",
          text: "请先用 page_task_start 记录本轮完整目标，再根据当前真实页面逐步执行。",
        };
      } else if (name === "page_task_start") {
        const parsed = pageTaskStartSchema.safeParse(parsedJson);
        if (!parsed.success)
          throw Error("page_task_start 只接受必填的完整目标 goal 字符串");
        this.pageTask = {
          goal: parsed.data.goal,
          status: "active",
          finishFailures: 0,
        };
        this.cb.preparePage?.();
        await new Promise((r) => setTimeout(r, 40));
        if (this.closed) return;
        const observation = this.page.observe();
        this.latestObservation = observation;
        output = {
          observation,
          text: "已记录本轮目标。请依据当前真实页面逐步执行；完成后用最新 snapshotId 和可见原文 evidence 调用 page_task_finish。",
        };
      } else if (name === "page_wait") {
        const parsed = pageWaitSchema.safeParse(parsedJson);
        if (!parsed.success)
          throw Error("page_wait 只接受 1 到 10 的整数 seconds");
        await new Promise((r) => setTimeout(r, parsed.data.seconds * 1000));
        if (this.closed) return;
        this.cb.preparePage?.();
        await new Promise((r) => setTimeout(r, 40));
        if (this.closed) return;
        const observation = this.page.observe();
        this.latestObservation = observation;
        output = {
          observation,
          text: "等待结束，已重新观察当前页面，请根据实际进展继续。",
        };
      } else if (name === "page_task_finish") {
        const parsed = pageTaskFinishSchema.safeParse(parsedJson);
        if (!parsed.success)
          throw Error(
            "page_task_finish 必须提供 outcome、summary、snapshotId 和页面原文 evidence",
          );
        const observed = this.latestObservation;
        const snapshotValid = !!(
          observed &&
          observed.ready !== false &&
          observed.snapshotId === parsed.data.snapshotId &&
          this.page.currentSnapshot(parsed.data.snapshotId) &&
          this.page.currentEvidence(parsed.data.snapshotId, parsed.data.evidence)
        );
        if (!snapshotValid) {
          this.pageTask!.finishFailures++;
          output = {
            dispatched: false,
            code: "PAGE_TASK_EVIDENCE",
            retryable: this.pageTask!.finishFailures < 3,
            text: "请先调用 page_observe 获取最新快照并复制一处连续原文作为 evidence，再结束任务。",
          };
        } else {
          this.pageTask!.status = parsed.data.outcome;
          allowNextTool = false;
          output = {
            observation: observed,
            text: assistantPublicText(parsed.data.summary),
          };
          if (parsed.data.outcome === "needs_user") {
            this.cb.note(
              `任务需要你操作：${assistantPublicText(parsed.data.summary)}`,
            );
          }
        }
      } else {
        const parsed = parsePageToolArguments(name as PageToolName, parsedJson);
        if (!parsed.success)
          throw Error(pageToolArgumentError(name as PageToolName, parsed.error));
        this.cb.preparePage?.();
        await new Promise((r) => setTimeout(r, 40));
        if (this.closed) return;
        if (name === "page_observe") {
          const query = (parsed.data as PageObserveInput).query;
          const observation = this.page.observe(query);
          this.latestObservation = observation;
          if (observation.ready !== false) this.hasGroundedData = true;
          output = observation;
        } else {
          const actionResult = await this.page.action(
            parsed.data as PageActionInput,
            {
              isCurrent: () =>
                !this.closed &&
                (!response || !this.interruptedResponses.has(response)),
            },
          );
          if (this.closed) return;
          this.latestObservation = actionResult.observation;
          if (this.pageTask && actionResult.dispatched) {
            this.pageTask.finishFailures = 0;
          }
          output = actionResult;
        }
      }
    } catch (error) {
      output = {
        dispatched: false,
        text: assistantPublicText((error as Error).message),
      };
    }
    if (this.closed || (response && this.interruptedResponses.has(response))) {
      this.pendingTools--;
      this.phase();
      this.resumeToolResponse();
      return;
    }
    this.sendEvent({
      type: "conversation.item.create",
      item: {
        type: "function_call_output",
        call_id: callId,
        output: JSON.stringify(output),
      },
    });
    this.pendingTools--;
    this.followup = true;
    if (allowNextTool) this.followupAllowTools = true;
    this.resumeToolResponse();
  }
  private resumeToolResponse() {
    if (this.closed || this.pendingTools || this.responding || this.talking)
      return;
    if (!this.followup) {
      this.flushAnnouncements();
      return;
    }
    const allowTools = this.followupAllowTools;
    this.followup = false;
    this.followupAllowTools = false;
    this.responding = true;
    this.sendEvent(
      allowTools
        ? { type: "response.create" }
        : {
            type: "response.create",
            response: { tool_choice: "none" },
          },
    );
    this.phase();
  }
  private event(raw: string) {
    if (this.closed) return;
    let e: RealtimeEvent;
    try {
      e = JSON.parse(raw);
    } catch {
      return;
    }
    if (!e || typeof e !== "object") return;
    switch (e.type) {
      case "session.created":
      case "session.updated": {
        if (
          e.session?.model !== realtimeModel &&
          !String(e.session?.model || "").startsWith(realtimeModel + "-20")
        ) {
          this.fail("实时语音返回与配置不一致，通话已停止");
          return;
        }
        this.ready = true;
        clearTimeout(this.connectTimer);
        this.stream?.getAudioTracks().forEach((t) => {
          t.enabled = !this.muted;
        });
        this.cb.note("实时通话中，可以随时开口打断小序");
        this.phase();
        break;
      }
      case "input_audio_buffer.speech_started":
        if (this.playing) this.discardUnheard(this.playingResponse);
        if (this.responding) this.discardUnheard(this.currentResponse);
        this.talking = true;
        this.heard = true;
        this.playing = false;
        this.lastUser = String(e.item_id || crypto.randomUUID());
        this.addCaption(this.lastUser, "user", "", false);
        this.phase();
        break;
      case "input_audio_buffer.speech_stopped":
        this.talking = false;
        this.heard = false;
        this.phase();
        break;
      case "conversation.item.input_audio_transcription.completed":
        this.spokenTurns.finish(e.item_id, e.transcript);
        if (typeof e.transcript === "string" && e.transcript.trim())
          this.addCaption(String(e.item_id), "user", e.transcript.trim(), true);
        void this.flush();
        break;
      case "conversation.item.input_audio_transcription.failed":
        this.spokenTurns.finish(e.item_id);
        // Audio is still heard natively. Missing captions must not end a call.
        break;
      case "response.created":
        this.responding = true;
        this.currentResponse = String(e.response?.id || "");
        this.responseUsers.set(String(e.response?.id), this.lastUser);
        this.phase();
        break;
      case "response.output_audio_buffer.started":
      case "output_audio_buffer.started":
        this.playing = true;
        this.playingResponse = e.response_id || this.currentResponse;
        this.phase();
        break;
      case "output_audio_buffer.stopped":
      case "output_audio_buffer.cleared":
        this.playing = false;
        this.phase();
        this.flushAnnouncements();
        void this.flush();
        break;
      case "response.output_audio_transcript.delta":
        if (typeof e.delta === "string")
          this.addCaption(
            String(e.item_id),
            "assistant",
            e.delta,
            false,
            this.responseUsers.get(String(e.response_id)),
            e.response_id,
          );
        break;
      case "response.output_audio_transcript.done":
        if (typeof e.transcript === "string")
          this.addCaption(
            String(e.item_id),
            "assistant",
            e.transcript,
            true,
            this.responseUsers.get(String(e.response_id)),
            e.response_id,
          );
        break;
      case "response.function_call_arguments.done": {
        if (
          isPresentationToolName(e.name) &&
          typeof e.call_id === "string" &&
          !this.toolIds.has(e.call_id) &&
          !(e.response_id && this.interruptedResponses.has(e.response_id))
        ) {
          // The panel runs locally; only the function output returns to the model.
          this.toolIds.add(e.call_id);
          const output = runPresentationTool(
            e.name,
            String(e.arguments),
            this.id,
            () => this.cb.result(),
            {
              requireGroundedChart: true,
              hasGroundedData: this.hasGroundedData,
            },
          );
          this.sendEvent({
            type: "conversation.item.create",
            item: {
              type: "function_call_output",
              call_id: e.call_id,
              output: JSON.stringify(output),
            },
          });
          this.followup = true;
          if (!output.ok) this.followupAllowTools = true;
          this.resumeToolResponse();
          return;
        }
        if (
          (isPageToolName(e.name) || isPageTaskToolName(e.name)) &&
          typeof e.call_id === "string" &&
          !this.toolIds.has(e.call_id) &&
          !(e.response_id && this.interruptedResponses.has(e.response_id))
        ) {
          this.toolIds.add(e.call_id);
          this.pendingTools++;
          this.phase();
          const callId = e.call_id;
          const toolName = e.name;
          const rawArgs = String(e.arguments || "{}");
          const responseId = e.response_id;
          this.toolQueue = this.toolQueue.then(() =>
            this.executePageTool(callId, toolName, rawArgs, responseId),
          );
          return;
        }
        if (
          !isRealtimeToolName(e.name) ||
          (e.response_id && this.interruptedResponses.has(e.response_id)) ||
          typeof e.call_id !== "string" ||
          this.toolIds.has(e.call_id)
        )
          return;
        this.toolIds.add(e.call_id);
        const user =
          this.responseUsers.get(String(e.response_id)) ||
          (this.autoExecution ? "" : this.lastUser);
        this.handledUsers.add(user);
        this.pendingTools++;
        this.cb.business();
        this.phase();
        const callId = e.call_id;
        const tool = e.name;
        this.toolQueue = this.toolQueue.then(() =>
          this.executeTool(
            callId,
            String(e.arguments),
            user,
            tool,
            e.response_id,
          ),
        );
        break;
      }
      case "response.done":
        this.responding = false;
        this.announcementInFlight = false;
        if (e.response?.status === "failed") {
          this.fail("实时回复未完成，请检查语音服务后重新开始");
          return;
        }
        if (e.response?.status === "cancelled") {
          this.discardUnheard(String(e.response.id || ""));
        }
        this.phase();
        this.resumeToolResponse();
        this.flushAnnouncements();
        void this.flush();
        break;
      case "error": {
        const code = String(e.error?.code || "");
        if (
          [
            "response_cancel_not_active",
            "input_audio_buffer_commit_empty",
            "conversation_already_has_active_response",
          ].includes(code)
        ) {
          this.phase();
          return;
        }
        this.fail(
          code.includes("rate_limit")
            ? "实时语音额度不足或请求受限，请检查服务额度"
            : "实时语音服务返回错误，请结束后重试或检查设置",
        );
        break;
      }
    }
  }
  async start(options: RealtimeOptions) {
    this.autoExecution = options.autoExecution === true;
    this.cb.state("connecting");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
      if (this.closed) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      this.stream = stream;
      stream.getAudioTracks().forEach((t) => {
        t.enabled = false;
        t.onended = () => this.fail("麦克风已断开，请重新连接后开始");
      });
      this.connectTimer = setTimeout(
        () => this.fail("实时语音连接超时，请检查网络后重试"),
        40000,
      );
      const pc = new RTCPeerConnection();
      this.pc = pc;
      const audio = new Audio();
      audio.autoplay = true;
      this.audio = audio;
      pc.ontrack = (e) => {
        if (this.closed) return;
        audio.srcObject = e.streams[0] || new MediaStream([e.track]);
        void this.play();
      };
      pc.onconnectionstatechange = () => {
        if (this.closed) return;
        clearTimeout(this.disconnectTimer);
        if (["failed", "closed"].includes(pc.connectionState))
          this.fail("实时音频连接已断开，请重新开始");
        else if (pc.connectionState === "disconnected")
          this.disconnectTimer = setTimeout(
            () => this.fail("实时音频网络连接已中断，请重新开始"),
            5000,
          );
      };
      stream.getAudioTracks().forEach((t) => pc.addTrack(t, stream));
      const dc = pc.createDataChannel("oai-events");
      this.dc = dc;
      dc.onmessage = (e) => this.event(String(e.data));
      dc.onerror = () => this.fail("实时通话连接发生错误，请重新开始");
      dc.onclose = () => {
        if (!this.closed) this.fail("实时通话已断开，请重新开始");
      };
      const offer = await pc.createOffer();
      if (this.closed) return;
      await pc.setLocalDescription(offer);
      const result = (
        await api(
          "/my-workspace/assistant/realtime/sessions",
          "POST",
          {
            id: this.id,
            sdp: offer.sdp,
            ...options,
          },
          undefined,
          { signal: AbortSignal.timeout(35000) },
        )
      ).data as {
        sdp: string;
        expiresAt: string;
        pageControl?: boolean;
        pageTaskControl?: boolean;
      };
      this.registered = true;
      if (this.closed) {
        await api(this.path("/close"), "POST", {}).catch(() => {});
        return;
      }
      if (
        result.pageControl === true &&
        typeof document !== "undefined" &&
        (this.autoExecution || !options.desktopDeviceId) &&
        !options.browserExecution
      ) {
        this.page = new RealtimePageController({
          navigate: this.cb.navigatePage,
        });
        this.pageTaskControl = result.pageTaskControl === true;
      }
      await pc.setRemoteDescription({ type: "answer", sdp: result.sdp });
      if (this.closed) return;
      this.expiry = setTimeout(
        () => this.stop("本次通话已到服务时限，点击即可重新开始"),
        Math.max(0, new Date(result.expiresAt).getTime() - Date.now()),
      );
      this.heartbeat = setInterval(() => {
        if (this.healthBusy || this.closed) return;
        this.healthBusy = true;
        void this.pollHealth(true).finally(() => {
          this.healthBusy = false;
        });
      }, 15000);
    } catch (e) {
      if (this.closed) return;
      const name = (e as Error).name;
      this.fail(
        name === "NotAllowedError"
          ? "麦克风权限被拒绝，请在浏览器或桌面客户端中允许后重试"
          : name === "NotFoundError"
            ? "未检测到麦克风，请连接后重试"
            : name === "NotReadableError"
              ? "麦克风被其他程序占用，请释放后重试"
              : name === "TimeoutError"
                ? "实时语音连接超时，请检查网络后重试"
                : assistantPublicText(
                    (e as Error).message || "实时语音连接失败",
                  ),
      );
    }
  }
  stop(reason = "语音已结束，麦克风已关闭") {
    if (this.closed) return;
    if (this.playing) this.discardUnheard(this.playingResponse);
    if (this.responding) this.discardUnheard(this.currentResponse);
    this.closed = true;
    this.page?.close();
    this.latestObservation = undefined;
    clearTimeout(this.connectTimer);
    clearTimeout(this.disconnectTimer);
    clearTimeout(this.expiry);
    clearInterval(this.heartbeat);
    clearInterval(this.deepPollTimer);
    this.deepPollTimer = undefined;
    this.activeDeepTasks.clear();
    this.pendingAnnouncements.length = 0;
    this.announcementInFlight = false;
    this.stream?.getTracks().forEach((t) => {
      t.onended = null;
      t.stop();
    });
    this.dc?.close();
    this.pc?.close();
    if (this.audio) {
      this.audio.pause();
      this.audio.srcObject = null;
    }
    this.responding = false;
    this.playing = false;
    void this.flush();
    // Also close a CREATING reservation when SDP initialization is still pending.
    void api(this.path("/close"), "POST", {}, undefined, {
      keepalive: true,
    }).catch(() => {});
    this.cb.state("idle");
    this.cb.blocked(false);
    this.cb.note(reason);
  }
  private fail(message: string) {
    if (this.closed) return;
    this.stop("");
    this.cb.error(message);
  }
  toggleMute() {
    this.muted = !this.muted;
    this.stream?.getAudioTracks().forEach((t) => {
      t.enabled = this.ready && !this.muted;
    });
    if (this.muted) {
      this.sendEvent({ type: "input_audio_buffer.clear" });
      this.heard = false;
      this.talking = false;
    }
    this.phase();
    return this.muted;
  }
  interrupt() {
    if (this.playing) this.discardUnheard(this.playingResponse);
    if (this.responding || (this.autoExecution && this.pendingTools))
      this.discardUnheard(this.currentResponse);
    if (this.responding) this.sendEvent({ type: "response.cancel" });
    if (this.playing) this.sendEvent({ type: "output_audio_buffer.clear" });
    this.playing = false;
    this.responding = false;
    this.announcementInFlight = false;
    this.phase();
  }
  private trackDeepTask(taskId: string) {
    if (this.closed || this.announcedDeepTasks.has(taskId)) return;
    this.activeDeepTasks.add(taskId);
    this.cb.note("深度推理大脑正在后台策划方案，你可以继续和小序聊天");
    if (!this.deepPollTimer) {
      this.deepPollTimer = setInterval(() => {
        if (this.closed || this.healthBusy) return;
        this.healthBusy = true;
        void this.pollHealth(false).finally(() => {
          this.healthBusy = false;
        });
      }, 3000);
    }
  }
  private async pollHealth(fatalOnError: boolean) {
    try {
      const response = (
        await api(this.path(), "GET", undefined, undefined, {
          signal: AbortSignal.timeout(8000),
        })
      ).data as { deepTasks?: RealtimeDeepTaskState[] } | undefined;
      if (this.closed) return;
      const tasks = Array.isArray(response?.deepTasks)
        ? response!.deepTasks
        : [];
      let hasRunning = false;
      for (const task of tasks) {
        if (task.status === "RUNNING") {
          hasRunning = true;
          continue;
        }
        if (this.announcedDeepTasks.has(task.id)) continue;
        this.announcedDeepTasks.add(task.id);
        this.activeDeepTasks.delete(task.id);
        const text =
          task.summary ||
          task.error ||
          (task.status === "DONE"
            ? "深度策划方案已完成"
            : "深度策划未能完成，请查看完整对话");
        this.cb.result({
          text,
          ...(task.messageId ? { messageId: task.messageId } : {}),
          deepTaskId: task.id,
          deepTaskStatus: task.status,
        });
        this.cb.note(
          task.status === "DONE"
            ? "深度策划方案已完成，小序即将为你汇报"
            : "深度策划未能完成，请查看完整对话",
        );
        this.pendingAnnouncements.push({
          id: task.id,
          text,
          status: task.status,
        });
      }
      if (!hasRunning && this.activeDeepTasks.size === 0 && this.deepPollTimer) {
        clearInterval(this.deepPollTimer);
        this.deepPollTimer = undefined;
      }
      this.flushAnnouncements();
      void this.flush();
    } catch {
      if (fatalOnError && !this.closed) {
        this.fail("登录、通话设置或网络连接已变化，请重新开始");
      }
    }
  }
  private flushAnnouncements() {
    if (
      this.closed ||
      !this.ready ||
      this.announcementInFlight ||
      !this.pendingAnnouncements.length ||
      this.talking ||
      this.playing ||
      this.responding ||
      this.pendingTools
    )
      return;
    const next = this.pendingAnnouncements.shift()!;
    this.announcementInFlight = true;
    this.responding = true;
    this.sendEvent({
      type: "conversation.item.create",
      item: {
        type: "message",
        role: "user",
        content: [
          {
            type: "input_text",
            text:
              next.status === "DONE"
                ? `[系统通知：后台深度策划任务已完成] 请用自然、简短的中文口语主动向用户汇报以下核心结果（不要复述中括号说明，不要编造额外信息），并提醒完整方案与文档已保存在对话和文件中：\n${next.text}`
                : `[系统通知：后台深度策划任务未能完成] 请简短温和地告知用户以下情况，并建议在完整对话中查看或重新发起：\n${next.text}`,
          },
        ],
      },
    });
    this.sendEvent({
      type: "response.create",
      response: { tool_choice: "none" },
    });
    this.phase();
  }
  send() {
    if (this.heard && !this.muted) {
      this.sendEvent({ type: "input_audio_buffer.commit" });
      this.sendEvent({ type: "response.create" });
      this.heard = false;
    }
  }
  async play() {
    try {
      await this.audio?.play();
      if (!this.closed) this.cb.blocked(false);
    } catch {
      if (!this.closed) this.cb.blocked(true);
    }
  }
}
