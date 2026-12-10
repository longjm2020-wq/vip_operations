import { db, one, type Tx } from "../../../packages/database/src/index.js";

export type StoredAssistantPickerConfig = {
  configured: boolean;
  allowedModels: string[];
  revision: number;
  updatedAt: string | null;
};

export const defaultAssistantPickerConfig = (): StoredAssistantPickerConfig => ({
  configured: false,
  allowedModels: [],
  revision: 1,
  updatedAt: null,
});

/** 确保工作台对话模型列表配置表存在（与迁移 147 定义一致，兼容最小单测环境） */
export async function ensureAssistantPickerTable(tx: Tx) {
  await tx.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS public.assistant_chat_model_picker (
      id integer PRIMARY KEY CHECK (id = 1),
      configured boolean NOT NULL DEFAULT false,
      allowed_models jsonb NOT NULL DEFAULT '[]'::jsonb,
      revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
      updated_by bigint REFERENCES public.users(id),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
}

/** 读取超级管理员配置的工作台对话可选模型列表；表未就绪时回退为默认模式 */
export async function readAssistantModelPickerConfig(): Promise<StoredAssistantPickerConfig> {
  try {
    const row = await one(
      db,
      "SELECT configured, allowed_models, revision, updated_at FROM public.assistant_chat_model_picker WHERE id=1",
    );
    if (!row) return defaultAssistantPickerConfig();
    const rawList = Array.isArray(row.allowed_models)
      ? row.allowed_models
      : [];
    const allowedModels = [
      ...new Set(
        rawList
          .filter((item): item is string => typeof item === "string")
          .map((item) => item.trim())
          .filter(Boolean),
      ),
    ];
    return {
      configured: Boolean(row.configured),
      allowedModels,
      revision: Number(row.revision) > 0 ? Number(row.revision) : 1,
      updatedAt: row.updated_at
        ? new Date(String(row.updated_at)).toISOString()
        : null,
    };
  } catch {
    return defaultAssistantPickerConfig();
  }
}
