import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  db,
  one,
  rows,
  type Tx,
} from "../../../packages/database/src/index.js";
import { encryptSecret, decryptSecret } from "./modules/analytics/secrets.js";
import { assertUserAiQuota } from "./ai-user-quota.js";

const jobs = "public.subscription_agent_jobs";
const lease = "public.subscription_inference";
const maxQueue = 24;

/** 入队等待桌面端领取的最大排队窗口（秒） */
export const AGENT_QUEUE_WAIT_SECONDS = 95;
/** 桌面端领取后单次复杂岗位执行的窗口（秒） */
export const AGENT_EXECUTION_TIMEOUT_SECONDS = 420;
/** 队列总轮询等待上限（毫秒），覆盖排队与执行窗口并留出缓冲 */
export const AGENT_TOTAL_WAIT_MS =
  (AGENT_QUEUE_WAIT_SECONDS + AGENT_EXECUTION_TIMEOUT_SECONDS + 10) * 1000;

export type DispatchAgentResult =
  | "legacy"
  | { status: "ok"; reply: Record<string, unknown> }
  | { status: "timeout" }
  | undefined;

// Called with the desktop lease locked. Claim at most one payload per poll:
// a single attachment set can already be several MB. Never replay a claim.
export async function claimAgent(
  tx: Tx,
  owner: string,
  client: string,
  slots: number,
) {
  const key = [owner, client];
  const pending = await rows(
    tx,
    `SELECT job_id, request_cipher IS NOT NULL AS waiting FROM ${jobs}
     WHERE owner_id=$1::bigint AND client_id=$2::uuid AND deadline>now()
       AND answer_cipher IS NULL ORDER BY queued_at,job_id`,
    ...key,
  );
  const current: string[] = pending
    .filter((j) => !j.waiting)
    .map((j) => j.job_id);
  const next = pending.find((j) => j.waiting);
  let claimed;
  if (next && current.length < slots) {
    claimed = await one(
      tx,
      `WITH item AS (
        SELECT job_id,request_cipher,caller_user_id FROM ${jobs}
        WHERE owner_id=$1::bigint AND client_id=$2::uuid AND job_id=$3::uuid
          AND request_cipher IS NOT NULL AND deadline>now() FOR UPDATE
      ) UPDATE ${jobs} j SET request_cipher=NULL,deadline=now()+interval '${AGENT_EXECUTION_TIMEOUT_SECONDS} seconds'
        FROM item WHERE j.job_id=item.job_id
        RETURNING item.job_id,item.request_cipher,item.caller_user_id::text AS caller_user_id`,
      ...key,
      next.job_id,
    );
    if (claimed) current.push(claimed.job_id);
  }
  return { current, waiting: pending.length - current.length, claimed };
}

export async function readAgentClaim(
  owner: string,
  claim: Awaited<ReturnType<typeof claimAgent>>,
) {
  const { current, waiting, claimed } = claim;
  if (!claimed) return { current, waiting };
  const quotaOwner = claimed.caller_user_id ? String(claimed.caller_user_id) : owner;
  try {
    await assertUserAiQuota(quotaOwner);
    return {
      current,
      waiting,
      task: {
        id: claimed.job_id,
        ...JSON.parse(decryptSecret(claimed.request_cipher)),
      },
    };
  } catch (error) {
    await removeJob(owner, claimed.job_id);
    throw error;
  }
}

function removeJob(owner: string, id: string) {
  return db.$executeRawUnsafe(
    `DELETE FROM ${jobs} WHERE owner_id=$1::bigint AND job_id=$2::uuid`,
    owner,
    id,
  );
}

export async function finishAgent(
  owner: string,
  client: string,
  id: string,
  cipher: string,
) {
  const count = await db.$executeRawUnsafe(
    `UPDATE ${jobs} j SET answer_cipher=$4 FROM ${lease} l
     WHERE j.owner_id=$1::bigint AND j.client_id=$2::uuid AND j.job_id=$3::uuid
       AND l.owner_id=j.owner_id AND l.client_id=j.client_id AND l.online_until>now()
       AND j.deadline>now() AND j.request_cipher IS NULL AND j.answer_cipher IS NULL`,
    owner,
    client,
    id,
    cipher,
  );
  return { accepted: count === 1 };
}

// undefined = offline, queue full, or replaced. Only a legacy web client with
// a live lease can explicitly select the old single mailbox. Returns
// { status: "timeout" } when the desktop lease stays online past the deadline.
export async function dispatchAgent(
  owner: string,
  task: object,
  signal?: AbortSignal,
  options?: { callerUserId?: string; timeoutMs?: number },
): Promise<DispatchAgentResult> {
  const id = randomUUID();
  const cipher = encryptSecret(JSON.stringify(task));
  const callerUserId = options?.callerUserId ?? null;
  const assigned = await db.$transaction(async (tx) => {
    const desktop = await one(
      tx,
      `SELECT client_id, agent_slots FROM ${lease}
       WHERE owner_id=$1::bigint AND online_until>now() FOR UPDATE`,
      owner,
    );
    if (!desktop) return;
    if (!desktop.agent_slots) return "legacy" as const;
    const key = [owner, desktop.client_id];
    await tx.$executeRawUnsafe(
      `DELETE FROM ${jobs} WHERE owner_id=$1::bigint AND (client_id<>$2::uuid OR deadline<=now())`,
      ...key,
    );
    return one(
      tx,
      `INSERT INTO ${jobs}(owner_id,client_id,job_id,request_cipher,deadline,caller_user_id)
       SELECT $1::bigint,$2::uuid,$3::uuid,$4,now()+interval '${AGENT_QUEUE_WAIT_SECONDS} seconds',$6::bigint
       WHERE (SELECT count(*) FROM ${jobs} WHERE owner_id=$1::bigint)<$5::int
       RETURNING job_id`,
      ...key,
      id,
      cipher,
      maxQueue,
      callerUserId,
    );
  });
  if (!assigned || assigned === "legacy") return assigned;
  try {
    const maxWaitMs = Math.max(
      AGENT_TOTAL_WAIT_MS,
      (options?.timeoutMs ?? 0) + AGENT_QUEUE_WAIT_SECONDS * 1000 + 5000,
    );
    const end = Date.now() + maxWaitMs;
    while (Date.now() < end) {
      await delay(120, undefined, { signal });
      const row = await one(
        db,
        `SELECT j.answer_cipher,
                (j.deadline > now()) AS within_deadline,
                (l.owner_id IS NOT NULL AND l.online_until > now()) AS lease_online
         FROM ${jobs} j
         LEFT JOIN ${lease} l
           ON l.owner_id = j.owner_id AND l.client_id = j.client_id
         WHERE j.owner_id = $1::bigint AND j.job_id = $2::uuid`,
        owner,
        id,
      );
      if (!row || !row.lease_online) return undefined;
      if (row.answer_cipher)
        return {
          status: "ok",
          reply: JSON.parse(decryptSecret(row.answer_cipher)),
        };
      if (!row.within_deadline) return { status: "timeout" };
    }
    return { status: "timeout" };
  } finally {
    await removeJob(owner, id).catch(() => {});
  }
}
