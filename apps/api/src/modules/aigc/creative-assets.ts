import { randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import Busboy from "busboy";
import sharp from "sharp";
import type { Studio } from "../../../../../packages/aigc-engine/index.mjs";
import {
  creativeAssetKinds,
  upsertCreativeAssetSchema,
  type CreativeAsset,
  type CreativeAssetKind,
} from "../../../../../packages/contracts/src/commerce-talk-workflow.js";
import {
  db,
  one,
  rows,
  type Row,
  type Tx,
} from "../../../../../packages/database/src/index.js";
import { fail, parse, type Actor } from "../../core.js";
import { maxAssetBytes } from "./persistence.js";

const assetUrl = (assetId?: string | null) =>
  assetId ? `/api/v1/aigc/assets/${assetId}` : undefined;

const grantsSubquery = `ARRAY(
  SELECT g.employee_id
  FROM public.aigc_creative_asset_grants g
  JOIN public.personal_assistant_employees e
    ON (e.user_id, e.id) = (g.user_id, g.employee_id) AND NOT e.archived
  WHERE g.user_id = a.user_id AND g.asset_id = a.id
  ORDER BY g.employee_id
) AS employee_ids`;

function assetView(row: Row): CreativeAsset {
  const imageAssetId = (row.image_asset_id as string) || undefined;
  return {
    id: String(row.id),
    kind: row.kind as CreativeAssetKind,
    name: String(row.name),
    description: String(row.description || ""),
    tags: Array.isArray(row.tags)
      ? row.tags.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
      : [],
    imageAssetId,
    imageUrl: assetUrl(imageAssetId),
    employeeIds: Array.isArray(row.employee_ids)
      ? row.employee_ids.filter((x): x is string => typeof x === "string")
      : [],
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

async function syncCreativeAssetGrants(
  tx: Tx,
  userId: string,
  assetId: string,
  employeeIds: readonly string[],
) {
  const unique = [...new Set(employeeIds.map((id) => id.toLowerCase()))];
  if (unique.length) {
    const valid = await rows(
      tx,
      `SELECT id FROM public.personal_assistant_employees
       WHERE user_id=$1::bigint AND id=ANY($2::uuid[]) AND NOT archived
       ORDER BY id FOR SHARE`,
      userId,
      unique,
    );
    if (valid.length !== unique.length) {
      fail("INVALID_EMPLOYEES", "请选择当前账号下的在职 AI 员工", 400);
    }
  }
  await tx.$executeRawUnsafe(
    `DELETE FROM public.aigc_creative_asset_grants
     WHERE user_id=$1::bigint AND asset_id=$2::uuid`,
    userId,
    assetId,
  );
  if (unique.length) {
    await tx.$executeRawUnsafe(
      `INSERT INTO public.aigc_creative_asset_grants(user_id, asset_id, employee_id)
       SELECT $1::bigint, $2::uuid, e FROM unnest($3::uuid[]) e`,
      userId,
      assetId,
      unique,
    );
  }
}

async function ownedAsset(actor: Actor, id: string): Promise<Row> {
  const row = await one(
    db,
    `SELECT a.*, ${grantsSubquery}
     FROM public.aigc_creative_assets a
     WHERE a.id=$1::uuid AND a.user_id=$2::bigint`,
    id,
    actor.id,
  );
  if (!row) fail("CREATIVE_ASSET_NOT_FOUND", "找不到该创作素材", 404);
  return row;
}

/** 列出当前账号的服饰 / 道具 / 场景持久化素材库 */
export async function listCreativeAssets(
  actor: Actor,
  kind?: CreativeAssetKind,
): Promise<CreativeAsset[]> {
  const list = kind
    ? await rows(
        db,
        `SELECT a.*, ${grantsSubquery}
         FROM public.aigc_creative_assets a
         WHERE a.user_id=$1::bigint AND a.kind=$2
         ORDER BY a.updated_at DESC
         LIMIT 100`,
        actor.id,
        kind,
      )
    : await rows(
        db,
        `SELECT a.*, ${grantsSubquery}
         FROM public.aigc_creative_assets a
         WHERE a.user_id=$1::bigint
         ORDER BY a.updated_at DESC
         LIMIT 150`,
        actor.id,
      );
  return list.map(assetView);
}

/** 上传或更换服饰 / 道具 / 场景参考图 */
async function uploadCreativeAssetImage(
  studio: Studio,
  actor: Actor,
  assetRow: Row,
  req: Request,
) {
  const maxBytes = Math.min(maxAssetBytes(), 20 * 1024 * 1024);
  let uploaded: { filename: string; mime: string; buffer: Buffer } | undefined;

  await new Promise<void>((resolve, reject) => {
    const bb = Busboy({
      headers: req.headers,
      limits: { fileSize: maxBytes, files: 1, fields: 4 },
    });
    bb.on("file", (_name, stream, info) => {
      const chunks: Buffer[] = [];
      let truncated = false;
      stream.on("data", (c: Buffer) => chunks.push(c));
      stream.on("limit", () => {
        truncated = true;
      });
      stream.on("end", () => {
        if (truncated) {
          reject(
            Object.assign(new Error("素材参考图须小于 20 MB"), {
              statusCode: 413,
            }),
          );
          return;
        }
        uploaded = {
          filename: info.filename || "asset.png",
          mime: info.mimeType || "image/png",
          buffer: Buffer.concat(chunks),
        };
      });
    });
    bb.on("error", reject);
    bb.on("finish", resolve);
    req.pipe(bb);
  });

  if (!uploaded || !uploaded.buffer.length) {
    fail("EMPTY_FILE", "请上传有效的参考图", 400);
  }

  let normalized: Buffer;
  try {
    const meta = await sharp(uploaded.buffer, {
      limitInputPixels: 100_000_000,
    }).metadata();
    if (!meta.format || !["jpeg", "png", "webp"].includes(meta.format)) {
      throw Error("unsupported");
    }
    normalized = await sharp(uploaded.buffer, { limitInputPixels: 100_000_000 })
      .autoOrient()
      .resize({
        width: 2048,
        height: 2048,
        fit: "inside",
        withoutEnlargement: true,
      })
      .png()
      .toBuffer();
  } catch {
    fail("INVALID_IMAGE", "参考图须为有效的 JPG、PNG 或 WebP 图片", 400);
  }

  const stored = await studio.store.putAsset({
    buffer: normalized,
    name: `${String(assetRow.name)}.png`,
    kind: `creative_asset_${String(assetRow.kind)}`,
    mime: "image/png",
    ownerId: actor.id,
    projectId: String(assetRow.id),
    source: `aigc-creative-asset:${assetRow.kind}:${assetRow.id}`,
  });

  const updated = await one(
    db,
    `UPDATE public.aigc_creative_assets a
     SET image_asset_id=$2::uuid, updated_at=now()
     WHERE a.id=$1::uuid
     RETURNING a.*, ${grantsSubquery}`,
    assetRow.id,
    stored.path,
  );
  return { asset: assetView(updated!), assetId: stored.path };
}

/**
 * 将已校验的图片 Buffer 直接新建为创作资产库条目（复刻 uploadCreativeAssetImage 的规范化与持久化逻辑）。
 */
export async function createCreativeAssetFromBuffer(
  studio: Studio,
  actor: Actor,
  input: {
    kind: CreativeAssetKind;
    name: string;
    description?: string;
    tags?: string[];
    employeeIds?: string[];
    buffer: Buffer;
  },
): Promise<{ asset: CreativeAsset; assetId: string }> {
  let normalized: Buffer;
  try {
    const meta = await sharp(input.buffer, {
      limitInputPixels: 100_000_000,
    }).metadata();
    if (!meta.format || !["jpeg", "png", "webp"].includes(meta.format)) {
      throw Error("unsupported");
    }
    normalized = await sharp(input.buffer, { limitInputPixels: 100_000_000 })
      .autoOrient()
      .resize({
        width: 2048,
        height: 2048,
        fit: "inside",
        withoutEnlargement: true,
      })
      .png()
      .toBuffer();
  } catch {
    fail("INVALID_IMAGE", "当前仅支持将 JPG、PNG 或 WebP 图片存入创作资产库", 400);
  }

  const id = randomUUID();
  const stored = await studio.store.putAsset({
    buffer: normalized,
    name: `${input.name}.png`,
    kind: `creative_asset_${input.kind}`,
    mime: "image/png",
    ownerId: actor.id,
    projectId: id,
    source: `aigc-creative-asset:${input.kind}:${id}`,
  });

  const created = await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(
      `INSERT INTO public.aigc_creative_assets
       (id, user_id, kind, name, description, tags, image_asset_id)
       VALUES ($1::uuid, $2::bigint, $3, $4, $5, $6::text[], $7::uuid)`,
      id,
      actor.id,
      input.kind,
      input.name,
      input.description || "",
      input.tags || [],
      stored.path,
    );
    if (input.employeeIds?.length) {
      await syncCreativeAssetGrants(tx, actor.id, id, input.employeeIds);
    }
    return one(
      tx,
      `SELECT a.*, ${grantsSubquery}
       FROM public.aigc_creative_assets a
       WHERE a.id=$1::uuid AND a.user_id=$2::bigint`,
      id,
      actor.id,
    );
  });

  return { asset: assetView(created!), assetId: stored.path };
}

/** 持久化创作素材库 REST API（挂载于 /api/v1/aigc/commerce-video/creative-assets） */
export async function handleCreativeAssets(
  studio: Studio,
  actor: Actor,
  suffix: string,
  req: Request,
  res: Response,
  readBody: () => Promise<unknown>,
) {
  if (suffix === "/creative-assets" && req.method === "GET") {
    const rawKind = typeof req.query?.kind === "string" ? req.query.kind : "";
    const kind = creativeAssetKinds.includes(rawKind as CreativeAssetKind)
      ? (rawKind as CreativeAssetKind)
      : undefined;
    const assets = await listCreativeAssets(actor, kind);
    return res.json({ assets });
  }

  if (suffix === "/creative-assets" && req.method === "POST") {
    const input = parse(upsertCreativeAssetSchema, await readBody());
    const id = randomUUID();
    const created = await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(
        `INSERT INTO public.aigc_creative_assets
         (id, user_id, kind, name, description, tags)
         VALUES ($1::uuid, $2::bigint, $3, $4, $5, $6::text[])`,
        id,
        actor.id,
        input.kind,
        input.name,
        input.description,
        input.tags,
      );
      if (input.employeeIds?.length) {
        await syncCreativeAssetGrants(tx, actor.id, id, input.employeeIds);
      }
      return one(
        tx,
        `SELECT a.*, ${grantsSubquery}
         FROM public.aigc_creative_assets a
         WHERE a.id=$1::uuid AND a.user_id=$2::bigint`,
        id,
        actor.id,
      );
    });
    return res.status(201).json({ asset: assetView(created!) });
  }

  const match = /^\/creative-assets\/([a-f0-9-]{36})(?:\/(image))?$/i.exec(
    suffix,
  );
  if (!match) return res.status(404).json({ error: "找不到该创作素材接口" });

  const [, assetId, sub] = match;
  const assetRow = await ownedAsset(actor, assetId);

  if (sub === "image" && req.method === "POST") {
    return res
      .status(201)
      .json(await uploadCreativeAssetImage(studio, actor, assetRow, req));
  }

  if (!sub && req.method === "PATCH") {
    const input = parse(
      upsertCreativeAssetSchema.omit({ kind: true }).partial(),
      await readBody(),
    );
    const updated = await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(
        `UPDATE public.aigc_creative_assets
         SET name=COALESCE($2, name),
             description=COALESCE($3, description),
             tags=COALESCE($4::text[], tags),
             updated_at=now()
         WHERE id=$1::uuid`,
        assetRow.id,
        input.name ?? null,
        input.description ?? null,
        input.tags ?? null,
      );
      if (input.employeeIds !== undefined) {
        await syncCreativeAssetGrants(
          tx,
          actor.id,
          String(assetRow.id),
          input.employeeIds,
        );
      }
      return one(
        tx,
        `SELECT a.*, ${grantsSubquery}
         FROM public.aigc_creative_assets a
         WHERE a.id=$1::uuid AND a.user_id=$2::bigint`,
        assetRow.id,
        actor.id,
      );
    });
    return res.json({ asset: assetView(updated!) });
  }

  if (!sub && req.method === "DELETE") {
    await db.$executeRawUnsafe(
      "DELETE FROM public.aigc_creative_assets WHERE id=$1::uuid AND user_id=$2::bigint",
      assetRow.id,
      actor.id,
    );
    return res.json({ deleted: true });
  }

  return res.status(405).json({ error: "不支持此操作" });
}
