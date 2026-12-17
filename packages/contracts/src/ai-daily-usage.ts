import type { UserAiAmountBucket } from "./user-ai-quota.js";

export type AiUsageCategory = "text" | "image" | "video" | "audio" | "other";

export interface AiChannelUsageSummary {
  channelKey: string;
  channelLabel: string;
  requests: number;
  succeeded: number;
  failed: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  cacheHitRate: number | null;
  totalTokens: number;
  costCny: number;
  amounts: UserAiAmountBucket[];
  modelsCount: number;
  lastCalledAt: string | null;
}

export interface AiModelUsageSummary {
  model: string;
  channelKey: string;
  channelLabel: string;
  requests: number;
  succeeded: number;
  failed: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  cacheHitRate: number | null;
  totalTokens: number;
  costCny: number;
  amounts: UserAiAmountBucket[];
  lastCalledAt: string | null;
  lastError: string | null;
}

export interface AiDailyModelPoint {
  model: string;
  channelKey: string;
  channelLabel: string;
  requests: number;
  succeeded: number;
  failed: number;
  totalTokens: number;
  costCny: number;
}

export interface AiDailyChannelPoint {
  channelKey: string;
  channelLabel: string;
  requests: number;
  succeeded: number;
  failed: number;
  totalTokens: number;
  costCny: number;
}

export interface AiDailyTypePoint {
  type: AiUsageCategory;
  label: string;
  requests: number;
  totalTokens: number;
  costCny: number;
}

export interface AiDailyBucket {
  day: string;
  requests: number;
  succeeded: number;
  failed: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  cacheHitRate: number | null;
  totalTokens: number;
  costCny: number;
  amounts: UserAiAmountBucket[];
  byModel: AiDailyModelPoint[];
  byChannel: AiDailyChannelPoint[];
  byType: AiDailyTypePoint[];
}

export interface AiDailyDetailRow {
  id: string;
  day: string;
  channelKey: string;
  channelLabel: string;
  model: string;
  requests: number;
  succeeded: number;
  failed: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
  costCny: number;
  amounts: UserAiAmountBucket[];
}

export interface AiDailyUsageOverviewResponse {
  days: number;
  generatedAt: string;
  timezone: "Asia/Shanghai";
  usdToCnyRate: number;
  filters: {
    channel: string;
    model: string;
  };
  availableChannels: Array<{ key: string; label: string }>;
  availableModels: string[];
  summary: {
    requests: number;
    succeeded: number;
    failed: number;
    inputTokens: number;
    outputTokens: number;
    cachedTokens: number;
    cacheHitRate: number | null;
    totalTokens: number;
    costCny: number;
    estimatedCostCny?: number;
    amounts: UserAiAmountBucket[];
    activeDays: number;
    activeChannels: number;
    activeModels: number;
  };
  daily: AiDailyBucket[];
  channels: AiChannelUsageSummary[];
  models: AiModelUsageSummary[];
  dailyDetails: AiDailyDetailRow[];
}
