import { z } from "zod";

/** 可选上限值：null 表示不限，非负数字表示严格上限 */
const nullableIntLimit = (max: number) =>
  z
    .union([z.number().int().min(0).max(max), z.null()])
    .optional()
    .transform((v) => (v === undefined ? null : v));

const nullableMoneyLimit = z
  .union([z.number().min(0).max(1_000_000), z.null()])
  .optional()
  .transform((v) =>
    v === undefined || v === null ? null : Math.round(v * 10000) / 10000,
  );

/** 更新单个用户账号 AI 算力使用上限的请求校验 Schema */
export const userAiQuotaUpdateSchema = z
  .object({
    enabled: z.boolean(),
    dailyRequestLimit: nullableIntLimit(1_000_000),
    monthlyRequestLimit: nullableIntLimit(10_000_000),
    dailyTokenLimit: nullableIntLimit(10_000_000_000),
    monthlyTokenLimit: nullableIntLimit(100_000_000_000),
    dailyCostCnyLimit: nullableMoneyLimit,
    monthlyCostCnyLimit: nullableMoneyLimit,
    note: z.string().trim().max(200).optional().default(""),
  })
  .strict();

export type UserAiQuotaUpdateInput = z.infer<typeof userAiQuotaUpdateSchema>;

export interface UserAiQuotaConfig {
  enabled: boolean;
  dailyRequestLimit: number | null;
  monthlyRequestLimit: number | null;
  dailyTokenLimit: number | null;
  monthlyTokenLimit: number | null;
  dailyCostCnyLimit: number | null;
  monthlyCostCnyLimit: number | null;
  note: string;
  updatedAt: string | null;
}

export interface UserAiAmountBucket {
  unit: string;
  amount: number;
}

export interface UserAiPeriodUsage {
  requests: number;
  tokens: number;
  costCny: number;
  amounts: UserAiAmountBucket[];
}

export type UserAiQuotaStatus = "unlimited" | "normal" | "warning" | "exceeded";

export interface UserAiUsageSummaryRow {
  userId: string;
  username: string;
  displayName: string;
  status: string;
  roleNames: string[];
  quota: UserAiQuotaConfig;
  quotaStatus: UserAiQuotaStatus;
  exceededReasons: string[];
  today: UserAiPeriodUsage;
  month: UserAiPeriodUsage;
  window: {
    requests: number;
    succeeded: number;
    failed: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    costCny: number;
    amounts: UserAiAmountBucket[];
    lastCalledAt: string | null;
    lastModel: string | null;
    lastFeatureId: string | null;
    lastError: string | null;
  };
}

export interface UserAiUsageOverviewResponse {
  days: number;
  generatedAt: string;
  timezone: "Asia/Shanghai";
  usdToCnyRate: number;
  summary: {
    totalUsers: number;
    activeAiUsers: number;
    limitedUsers: number;
    warningUsers: number;
    exceededUsers: number;
    requests: number;
    succeeded: number;
    failed: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    costCny: number;
    estimatedCostCny?: number;
    amounts: UserAiAmountBucket[];
    unattributed: {
      requests: number;
      totalTokens: number;
      costCny?: number;
      estimatedCostCny?: number;
      amounts: UserAiAmountBucket[];
    };
  };
  users: UserAiUsageSummaryRow[];
}

export interface UserAiUsageDetailResponse {
  days: number;
  generatedAt: string;
  user: UserAiUsageSummaryRow;
  byFeature: Array<{
    featureId: string;
    featureName: string;
    group: string;
    requests: number;
    succeeded: number;
    failed: number;
    totalTokens: number;
    costCny: number;
    amounts: UserAiAmountBucket[];
    lastCalledAt: string | null;
    lastError: string | null;
  }>;
  byModel: Array<{
    model: string;
    source: string;
    requests: number;
    succeeded: number;
    failed: number;
    totalTokens: number;
    costCny: number;
    amounts: UserAiAmountBucket[];
    lastCalledAt: string | null;
    lastError: string | null;
  }>;
  daily: Array<{
    day: string;
    requests: number;
    succeeded: number;
    failed: number;
    totalTokens: number;
    costCny: number;
  }>;
  recentCalls: Array<{
    id: string;
    featureId: string;
    featureName: string;
    source: string;
    model: string;
    status: string;
    inputTokens: number | null;
    outputTokens: number | null;
    totalTokens: number | null;
    amount: number | null;
    amountUnit: string | null;
    estimatedCostCny?: number | null;
    httpStatus: number | null;
    errorCode: string | null;
    startedAt: string;
    completedAt: string | null;
  }>;
}
