import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { request as httpsRequest } from "node:https";
import type { Request } from "express";
import { z } from "zod";
import {
  db,
  one,
  rows,
  type Row,
} from "../../../../../packages/database/src/index.js";
import {
  type AgentAiAudioInput,
  type AgentAiAudioQuote,
  type AgentAiAudioState,
  type AgentAiAudioTask,
} from "../../../../../packages/contracts/src/agentai-audio.js";
import {
  fail,
  parse,
  requirePermission,
  type Context,
} from "../../core.js";
import { recordAiReceipt } from "../../ai-metering.js";
import { requireAIConfiguration } from "../analytics/ai.js";
import { decryptSecret } from "../analytics/secrets.js";

const origin = "https://agentai.token6688.com";
const source = "agentai.token6688.com";
const AGENTAI_AUDIO_DISABLED_MESSAGE =
  "AgentAI 音频模型已停用（费用过高，不接入），请使用阿里云百炼语音服务";
const uuid = z.string().uuid();
const MiB = 1024 * 1024;
const hash = (s: string | Buffer) =>
  createHash("sha256").update(s).digest("hex");
const credentialFingerprint = (encrypted: string) =>
  hash(decryptSecret(encrypted));
const iso = (v: unknown) => new Date(String(v)).toISOString();
export function audioTaskView(row: Row): AgentAiAudioTask {
  return {
    id: row.id,
    kind: row.kind,
    model: row.model,
    name: row.name,
    status: row.status,
    providerTaskId: row.provider_task_id || null,
    voiceId: row.provider_voice_id || null,
    characters: Number(row.characters),
    estimatedCny: row.estimated_cny === null ? null : Number(row.estimated_cny),
    maxCny: row.max_cny === null ? null : Number(row.max_cny),
    errorNote: row.error_note,
    resultHref:
      row.kind === "speech" && row.status === "completed" && row.output_url
        ? `/api/v1/ai-model-management/agentai/audio/tasks/${row.id}/result`
        : null,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}
async function ownedTask(c: Context, id: unknown) {
  requireAIConfiguration(c);
  const task = await one(
    db,
    "SELECT * FROM public.agentai_audio_tasks WHERE id=$1::uuid AND actor_id=$2::bigint",
    parse(uuid, id),
    c.actor.id,
  );
  if (!task) fail("NOT_FOUND", "音频任务不存在", 404);
  return task;
}
function headers(encrypted: string, json = true) {
  return {
    authorization: `Bearer ${decryptSecret(encrypted)}`,
    "X-Schedule-Strategy": "balanced",
    ...(json ? { "content-type": "application/json" } : {}),
  };
}
async function readJson(response: Response) {
  if (!response.body) throw Error("EMPTY_RESPONSE");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MiB) throw Error("RESPONSE_LIMIT");
      chunks.push(value);
    }
    const result = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!result || typeof result !== "object" || Array.isArray(result))
      throw Error("INVALID_RESPONSE");
    return result as Row;
  } finally {
    void reader.cancel().catch(() => {});
  }
}
async function remoteJson(
  path: string,
  encrypted: string,
  options: RequestInit = {},
) {
  const response = await fetch(origin + path, {
    ...options,
    headers: { ...headers(encrypted), ...options.headers },
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) {
    void response.body?.cancel();
    fail(
      "AGENTAI_AUDIO_REQUEST_FAILED",
      `AgentAI 语音请求失败（HTTP ${response.status}），请核对权限与余额`,
      502,
    );
  }
  return readJson(response);
}
export async function readAgentAiAudio(c: Context): Promise<AgentAiAudioState> {
  requireAIConfiguration(c);
  await db.$executeRawUnsafe(
    "UPDATE public.agentai_audio_tasks SET status='uncertain',error_note='提交结果待核对，未自动重新提交；请核对 AgentAI 调用日志',updated_at=now() WHERE actor_id=$1::bigint AND status='submitting' AND created_at<now()-interval '2 minutes'",
    c.actor.id,
  );
  return {
    ready: false,
    voices: [],
    tasks: (
      await rows(
        db,
        "SELECT * FROM public.agentai_audio_tasks WHERE actor_id=$1::bigint ORDER BY created_at DESC LIMIT 30",
        c.actor.id,
      )
    ).map(audioTaskView),
    maxCharacters: 5000,
    consentStatementVersion: "voice-v1",
  };
}
export function audioParams(body: AgentAiAudioInput) {
  if (body.model === "speech-2.8" && body.responseFormat !== "mp3")
    fail("AGENTAI_AUDIO_FORMAT", "MMX 语音当前输出 MP3", 400);
  return {
    input: body.input,
    voice: body.voice,
    speed: body.speed,
    emotion: body.emotion,
    ...(body.model === "speech-2.8"
      ? { version: "2.8", tier: body.tier }
      : { response_format: body.responseFormat }),
  };
}
export async function estimateAgentAiAudio(
  c: Context,
  _input: unknown,
): Promise<AgentAiAudioQuote> {
  requireAIConfiguration(c);
  fail("AGENTAI_AUDIO_DISABLED", AGENTAI_AUDIO_DISABLED_MESSAGE, 410);
}
export async function createAgentAiSpeech(c: Context, _input: unknown) {
  requireAIConfiguration(c);
  fail("AGENTAI_AUDIO_DISABLED", AGENTAI_AUDIO_DISABLED_MESSAGE, 410);
}

export async function commerceClonedVoices(actor: Context["actor"]) {
  requirePermission(actor, "aigc.use");
  return [];
}

export async function advanceCommerceSpeech(
  c: Context,
  _input: { requestId: string; text: string; voiceId: string; maxCny?: number },
): Promise<{ task: AgentAiAudioTask; audio?: { bytes: Buffer } }> {
  requirePermission(c.actor, "aigc.use");
  fail("AGENTAI_AUDIO_DISABLED", AGENTAI_AUDIO_DISABLED_MESSAGE, 410);
}
export function inspectVoiceSample(name: string, bytes: Buffer) {
  if (!bytes.length || bytes.length >= 20 * MiB)
    fail("FILE_LIMIT", "请选择小于20MiB的声音样本", 400);
  const ext = name.toLowerCase().match(/\.(mp3|wav|m4a)$/)?.[1];
  const wav =
    bytes.subarray(0, 4).toString() === "RIFF" &&
    bytes.subarray(8, 12).toString() === "WAVE";
  const mp3 =
    bytes.subarray(0, 3).toString() === "ID3" ||
    (bytes[0] === 255 && (bytes[1] & 224) === 224);
  const m4a = bytes.subarray(4, 8).toString() === "ftyp";
  if (
    (ext === "wav" && wav) ||
    (ext === "mp3" && mp3) ||
    (ext === "m4a" && m4a)
  )
    return {
      name: "voice-sample." + ext,
      mime:
        ext === "mp3"
          ? "audio/mpeg"
          : ext === "wav"
            ? "audio/wav"
            : "audio/mp4",
    };
  fail("FILE_INVALID", "请上传格式与扩展名一致的MP3、WAV或M4A声音样本", 400);
}
export async function createAgentAiVoice(
  c: Context,
  _input: unknown,
  _file: { name: string; content: Buffer },
) {
  requireAIConfiguration(c);
  fail("AGENTAI_AUDIO_DISABLED", AGENTAI_AUDIO_DISABLED_MESSAGE, 410);
}
export async function uploadAgentAiVoice(c: Context, _req: Request) {
  requireAIConfiguration(c);
  fail("AGENTAI_AUDIO_DISABLED", AGENTAI_AUDIO_DISABLED_MESSAGE, 410);
}
export async function syncAgentAiVoices(c: Context) {
  requireAIConfiguration(c);
  fail("AGENTAI_AUDIO_DISABLED", AGENTAI_AUDIO_DISABLED_MESSAGE, 410);
}
export async function refreshAgentAiAudio(c: Context, id: unknown) {
  return refreshAudioTask(await ownedTask(c, id));
}
async function refreshAudioTask(task: Row) {
  if (
    ["completed", "failed", "uncertain"].includes(task.status) ||
    !task.provider_task_id
  )
    return audioTaskView(task);
  const lease = await one(
    db,
    "UPDATE public.agentai_audio_tasks SET last_polled_at=now() WHERE id=$1::uuid AND (last_polled_at IS NULL OR last_polled_at<now()-interval '3 seconds') RETURNING id",
    task.id,
  );
  if (!lease) return audioTaskView(task);
  const data = await remoteJson(
    "/v1/tasks/" + encodeURIComponent(task.provider_task_id),
    task.credential_encrypted,
  );
  if ((data.id || data.task_id) !== task.provider_task_id)
    fail("AGENTAI_AUDIO_TASK_MISMATCH", "语音任务回执不匹配", 502);
  if (typeof data.model === "string" && data.model !== task.model)
    fail("AGENTAI_AUDIO_MODEL_MISMATCH", "语音任务型号与提交不一致", 502);
  if (data.is_final !== true || data.cdn_pending === true)
    return audioTaskView(task);
  const completed = data.status === "completed" && !data.error;
  const output =
    completed && task.kind === "speech"
      ? safeAudioUrl(data.output_url)?.href
      : null;
  if (completed && task.kind === "speech" && !output)
    fail("AGENTAI_AUDIO_RESULT_INVALID", "语音结果地址无效，请稍后核对", 502);
  if (task.kind === "clone" && task.provider_voice_id)
    await db.$executeRawUnsafe(
      "UPDATE public.agentai_audio_voices SET status=$4 WHERE actor_id=$1::bigint AND credential_fingerprint=$2 AND id=$3",
      task.actor_id,
      credentialFingerprint(task.credential_encrypted),
      task.provider_voice_id,
      completed ? "ready" : "expired",
    );
  await recordAiReceipt(
    task.kind === "clone" ? "agentai_voice_clone" : "agentai_speech",
    source,
    task.model,
    data,
  );
  const updated = await one(
    db,
    "UPDATE public.agentai_audio_tasks SET status=$2,output_url=$3,error_note=$4,updated_at=now() WHERE id=$1::uuid RETURNING *",
    task.id,
    completed ? "completed" : "failed",
    output,
    completed
      ? ""
      : "供应商语音任务失败；请在 AgentAI 调用日志核对原因，未自动重新提交",
  );
  return audioTaskView(updated!);
}
export function safeAudioUrl(value: unknown) {
  if (typeof value !== "string" || value.length > 4096) return null;
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      (url.port && url.port !== "443") ||
      isIP(url.hostname) ||
      !url.hostname.includes(".") ||
      /(?:^|\.)(localhost|local|internal|invalid|test|example|onion)$/.test(
        url.hostname,
      )
    )
      return null;
    return url;
  } catch {
    return null;
  }
}
// Keep families separate: Node matches IPv4 addresses against IPv4-mapped
// IPv6 ranges too, so one combined ::ffff:/96 block would reject public IPv4.
const blockedV4 = new BlockList();
const blockedV6 = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  blockedV4.addSubnet(address, prefix, "ipv4");
for (const [address, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["::ffff:0:0", 96],
  ["64:ff9b::", 96],
  ["100::", 64],
  ["2001::", 32],
  ["2001:db8::", 32],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const)
  blockedV6.addSubnet(address, prefix, "ipv6");
type DownloadPhase =
  "URL" | "DNS" | "CONNECT" | "RESPONSE" | "DOWNLOAD" | "REDIRECT";
class AudioDownloadError extends Error {
  constructor(
    readonly code: string,
    readonly phase: DownloadPhase,
    readonly retryable = false,
  ) {
    super(code);
  }
}
const totalDownloadMs = 25000;
const transportCodes = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "EAI_FAIL",
  "ECONNREFUSED",
  "ECONNRESET",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "EADDRNOTAVAIL",
  "ETIMEDOUT",
  "EPIPE",
  "ERR_STREAM_PREMATURE_CLOSE",
  "CERT_HAS_EXPIRED",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);
function transportError(error: unknown, phase: DownloadPhase) {
  if (error instanceof AudioDownloadError) return error;
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String(error.code)
      : "";
  return new AudioDownloadError(
    transportCodes.has(code) ? code : "AUDIO_TRANSPORT",
    phase,
    true,
  );
}
async function resolveAudioHost(host: string, deadline: number) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new AudioDownloadError("AUDIO_DEADLINE", "DNS");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      lookup(host, { all: true }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new AudioDownloadError(
                remaining <= 8000 ? "AUDIO_DEADLINE" : "AUDIO_DNS_TIMEOUT",
                "DNS",
              ),
            ),
          Math.min(8000, remaining),
        );
      }),
    ]);
  } catch (error) {
    throw transportError(error, "DNS");
  } finally {
    clearTimeout(timer);
  }
}
async function fetchAudioAddress(
  url: URL,
  address: { address: string; family: number },
  deadline: number,
): Promise<Buffer | URL> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new AudioDownloadError("AUDIO_DEADLINE", "CONNECT");
  return new Promise<Buffer | URL>((resolve, reject) => {
    let phase: DownloadPhase = "CONNECT",
      settled = false;
    const finish = (error?: AudioDownloadError, value?: Buffer | URL) => {
      if (settled) return;
      settled = true;
      clearTimeout(totalTimer);
      clearTimeout(connectTimer);
      if (error) reject(error);
      else resolve(value!);
    };
    const req = httpsRequest(
      url,
      {
        method: "GET",
        agent: false,
        family: address.family,
        // Every attempt connects only to an address checked before this request.
        lookup: (_host, options, done) => {
          if (typeof options === "object" && "all" in options && options.all) {
            (
              done as unknown as (
                error: null,
                values: { address: string; family: number }[],
              ) => void
            )(null, [address]);
          } else done(null, address.address, address.family);
        },
        timeout: Math.min(10000, remaining),
        headers: { accept: "audio/*,application/octet-stream" },
      },
      (response) => {
        clearTimeout(connectTimer);
        phase = "RESPONSE";
        if ([301, 302, 303, 307, 308].includes(response.statusCode || 0)) {
          try {
            if (!response.headers.location)
              throw new AudioDownloadError("AUDIO_REDIRECT", "REDIRECT");
            finish(undefined, new URL(response.headers.location, url));
          } catch {
            finish(new AudioDownloadError("AUDIO_REDIRECT", "REDIRECT"));
          }
          response.destroy();
          req.destroy();
          return;
        }
        if (response.statusCode !== 200) {
          const status = response.statusCode || 0;
          finish(
            new AudioDownloadError(
              `AUDIO_HTTP_${status}`,
              "RESPONSE",
              status >= 500 && status <= 599,
            ),
          );
          response.destroy();
          req.destroy();
          return;
        }
        if (Number(response.headers["content-length"] || 0) > 64 * MiB) {
          finish(new AudioDownloadError("AUDIO_LIMIT", "DOWNLOAD"));
          response.destroy();
          req.destroy();
          return;
        }
        phase = "DOWNLOAD";
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk) => {
          size += chunk.length;
          if (size > 64 * MiB) {
            const error = new AudioDownloadError("AUDIO_LIMIT", "DOWNLOAD");
            finish(error);
            req.destroy(error);
          } else chunks.push(chunk);
        });
        response.on("end", () =>
          finish(
            size
              ? undefined
              : new AudioDownloadError("AUDIO_EMPTY", "DOWNLOAD", true),
            size ? Buffer.concat(chunks) : undefined,
          ),
        );
        response.on("aborted", () =>
          finish(new AudioDownloadError("AUDIO_TRUNCATED", "DOWNLOAD", true)),
        );
        response.on("error", (error) =>
          finish(transportError(error, "DOWNLOAD")),
        );
      },
    );
    req.on("socket", (socket) => {
      socket.once("secureConnect", () => {
        clearTimeout(connectTimer);
        phase = "RESPONSE";
      });
    });
    req.on("error", (error) => finish(transportError(error, phase)));
    req.on("timeout", () => {
      const error = new AudioDownloadError("AUDIO_IDLE_TIMEOUT", phase, true);
      finish(error);
      req.destroy(error);
    });
    const totalTimer = setTimeout(() => {
      const error = new AudioDownloadError("AUDIO_DEADLINE", phase);
      finish(error);
      req.destroy(error);
    }, remaining);
    const connectTimer = setTimeout(
      () => {
        const error = new AudioDownloadError(
          "AUDIO_CONNECT_TIMEOUT",
          "CONNECT",
          true,
        );
        finish(error);
        req.destroy(error);
      },
      Math.min(5000, remaining),
    );
    req.end();
  });
}
async function downloadAudio(
  value: string,
  deadline: number,
  redirects = 0,
): Promise<Buffer> {
  const url = safeAudioUrl(value);
  if (!url) throw new AudioDownloadError("AUDIO_URL_INVALID", "URL");
  if (Date.now() >= deadline)
    throw new AudioDownloadError("AUDIO_DEADLINE", "URL");
  const addresses = await resolveAudioHost(url.hostname, deadline);
  if (
    !addresses.length ||
    addresses.length > 32 ||
    addresses.some(
      (a) =>
        ![4, 6].includes(a.family) ||
        isIP(a.address) !== a.family ||
        (a.family === 4
          ? blockedV4.check(a.address, "ipv4")
          : blockedV6.check(a.address, "ipv6")),
    )
  )
    throw new AudioDownloadError("AUDIO_DNS_PRIVATE", "DNS");
  const candidates = [...addresses]
    .sort((a, b) => a.family - b.family)
    .slice(0, 8);
  let last: AudioDownloadError | undefined;
  for (const address of candidates) {
    let result: Buffer | URL;
    try {
      result = await fetchAudioAddress(url, address, deadline);
    } catch (error) {
      last = transportError(error, "CONNECT");
      if (!last.retryable || Date.now() >= deadline) throw last;
      continue;
    }
    if (result instanceof URL) {
      if (redirects >= 3)
        throw new AudioDownloadError("AUDIO_REDIRECT_LIMIT", "REDIRECT");
      return downloadAudio(result.href, deadline, redirects + 1);
    }
    return result;
  }
  throw last || new AudioDownloadError("AUDIO_CONNECT_FAILED", "CONNECT");
}
/** Read-only download; retries never enter any model-generation endpoint. */
export const downloadAgentAiAudio = (value: string) =>
  downloadAudio(value, Date.now() + totalDownloadMs);
export async function agentAiAudioResult(c: Context, id: unknown) {
  return readAudioResult(await ownedTask(c, id));
}
async function readAudioResult(task: Row) {
  if (task.kind !== "speech" || task.status !== "completed" || !task.output_url)
    fail("AGENTAI_AUDIO_NOT_READY", "音频尚未完成", 409);
  const bytes = await downloadAgentAiAudio(task.output_url).catch((error) => {
    const safe = transportError(error, "DOWNLOAD");
    console.warn(
      JSON.stringify({
        event: "agentai_audio_download_failed",
        taskId: task.id,
        code: safe.code,
        phase: safe.phase,
      }),
    );
    fail("AGENTAI_AUDIO_DOWNLOAD_FAILED", "音频下载暂未完成，请稍后再试", 502);
  });
  return {
    bytes,
    mime: task.response_format === "wav" ? "audio/wav" : "audio/mpeg",
    filename: `xuti-audio-${task.id}.${task.response_format}`,
  };
}
