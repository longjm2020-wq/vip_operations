import { useEffect, useState } from "react";
import {
  Alert,
  App,
  Button,
  Card,
  Descriptions,
  Divider,
  Drawer,
  Empty,
  Form,
  Input,
  InputNumber,
  Progress,
  Segmented,
  Space,
  Switch,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  theme,
} from "antd";
import { useQuery } from "@tanstack/react-query";
import type {
  UserAiAmountBucket,
  UserAiQuotaConfig,
  UserAiUsageDetailResponse,
  UserAiUsageOverviewResponse,
  UserAiUsageSummaryRow,
} from "../../../packages/contracts/src/user-ai-quota";
import { api, queryClient } from "./api";
import { Table } from "./data-table";
import { QueryState, when } from "./shared";

const { Text } = Typography;

/** 格式化 Token 数量，保留千分位悬停精度 */
export function formatCompactTokens(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 10_000) return `${(value / 1_000).toFixed(1)}K`;
  return Math.round(value).toLocaleString("zh-CN");
}

/** 格式化按币种分组的金额列表，不混淆未知与零费用 */
export function formatAmountBuckets(
  amounts: UserAiAmountBucket[] | undefined,
  costCny?: number,
): string {
  if (amounts && amounts.length > 0) {
    return amounts
      .map((item) => {
        if (item.unit === "CNY") return `¥${item.amount.toFixed(4).replace(/0+$/, "").replace(/\.$/, "") || "0"}`;
        if (item.unit === "USD") return `$${item.amount.toFixed(4).replace(/0+$/, "").replace(/\.$/, "") || "0"}`;
        return `${item.amount.toFixed(4).replace(/0+$/, "").replace(/\.$/, "") || "0"} ${item.unit}`;
      })
      .join(" / ");
  }
  if (costCny && costCny > 0) return `≈ ¥${costCny.toFixed(2)}`;
  return "¥0";
}

/** 汇总单条账号的算力上限简述 */
export function summarizeQuotaLimits(quota?: UserAiQuotaConfig): string[] {
  if (!quota || !quota.enabled) return [];
  const items: string[] = [];
  if (quota.dailyRequestLimit !== null)
    items.push(`日 ${quota.dailyRequestLimit.toLocaleString("zh-CN")} 次`);
  if (quota.monthlyRequestLimit !== null)
    items.push(`月 ${quota.monthlyRequestLimit.toLocaleString("zh-CN")} 次`);
  if (quota.dailyTokenLimit !== null)
    items.push(`日 ${formatCompactTokens(quota.dailyTokenLimit)} tok`);
  if (quota.monthlyTokenLimit !== null)
    items.push(`月 ${formatCompactTokens(quota.monthlyTokenLimit)} tok`);
  if (quota.dailyCostCnyLimit !== null)
    items.push(`日 ¥${quota.dailyCostCnyLimit}`);
  if (quota.monthlyCostCnyLimit !== null)
    items.push(`月 ¥${quota.monthlyCostCnyLimit}`);
  return items;
}

/** 渲染用户表格中的「算力上限状态」列 */
export function UserQuotaStatusCell({
  usage,
}: {
  usage?: UserAiUsageSummaryRow;
}) {
  if (!usage) return <Text type="secondary">加载中…</Text>;
  const items = summarizeQuotaLimits(usage.quota);
  const tagMap = {
    unlimited: { color: "default", text: "不限" },
    normal: { color: "blue", text: "已启用" },
    warning: { color: "orange", text: "接近上限" },
    exceeded: { color: "error", text: "已达上限" },
  } as const;
  const meta = tagMap[usage.quotaStatus];
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <div>
        <Tag color={meta.color} style={{ marginInlineEnd: 0 }}>
          {meta.text}
        </Tag>
      </div>
      {items.length > 0 ? (
        <Tooltip title={items.join(" · ")}>
          <Text
            type="secondary"
            style={{
              fontSize: 12,
              maxWidth: 190,
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {items.slice(0, 2).join(" · ")}
            {items.length > 2 ? ` 等${items.length}项` : ""}
          </Text>
        </Tooltip>
      ) : (
        <Text type="secondary" style={{ fontSize: 12 }}>
          仅监控不拦截
        </Text>
      )}
    </div>
  );
}

/** 渲染用户表格中的「今日 / 本月算力」列 */
export function UserPeriodUsageCell({
  usage,
}: {
  usage?: UserAiUsageSummaryRow;
}) {
  if (!usage) return <Text type="secondary">—</Text>;
  const { today, month, quota } = usage;

  // 计算当前最接近上限的一个比率用于紧凑进度条
  const ratios: Array<{ label: string; pct: number }> = [];
  if (quota.enabled) {
    if (quota.dailyRequestLimit !== null)
      ratios.push({
        label: "日次数",
        pct:
          quota.dailyRequestLimit === 0
            ? 100
            : Math.min(100, Math.round((today.requests / quota.dailyRequestLimit) * 100)),
      });
    if (quota.monthlyRequestLimit !== null)
      ratios.push({
        label: "月次数",
        pct:
          quota.monthlyRequestLimit === 0
            ? 100
            : Math.min(100, Math.round((month.requests / quota.monthlyRequestLimit) * 100)),
      });
    if (quota.dailyTokenLimit !== null)
      ratios.push({
        label: "日 Token",
        pct:
          quota.dailyTokenLimit === 0
            ? 100
            : Math.min(100, Math.round((today.tokens / quota.dailyTokenLimit) * 100)),
      });
    if (quota.monthlyTokenLimit !== null)
      ratios.push({
        label: "月 Token",
        pct:
          quota.monthlyTokenLimit === 0
            ? 100
            : Math.min(100, Math.round((month.tokens / quota.monthlyTokenLimit) * 100)),
      });
    if (quota.dailyCostCnyLimit !== null)
      ratios.push({
        label: "日费用",
        pct:
          quota.dailyCostCnyLimit === 0
            ? 100
            : Math.min(100, Math.round((today.costCny / quota.dailyCostCnyLimit) * 100)),
      });
    if (quota.monthlyCostCnyLimit !== null)
      ratios.push({
        label: "月费用",
        pct:
          quota.monthlyCostCnyLimit === 0
            ? 100
            : Math.min(100, Math.round((month.costCny / quota.monthlyCostCnyLimit) * 100)),
      });
  }
  ratios.sort((a, b) => b.pct - a.pct);
  const topRatio = ratios[0];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 3, minWidth: 165 }}>
      <div style={{ fontSize: 12, fontVariantNumeric: "tabular-nums" }}>
        <Text type="secondary">今日：</Text>
        <Text strong>{today.requests}</Text> 次 · {formatCompactTokens(today.tokens)} tok
        {today.costCny > 0 ? ` · ¥${today.costCny.toFixed(2)}` : ""}
      </div>
      <div style={{ fontSize: 12, fontVariantNumeric: "tabular-nums" }}>
        <Text type="secondary">本月：</Text>
        <Text strong>{month.requests}</Text> 次 · {formatCompactTokens(month.tokens)} tok
        {month.costCny > 0 ? ` · ¥${month.costCny.toFixed(2)}` : ""}
      </div>
      {topRatio && (
        <Tooltip title={`最接近上限项：${topRatio.label} ${topRatio.pct}%`}>
          <Progress
            percent={topRatio.pct}
            size="small"
            showInfo={false}
            status={
              topRatio.pct >= 100
                ? "exception"
                : topRatio.pct >= 80
                  ? "active"
                  : "normal"
            }
            strokeColor={
              topRatio.pct >= 100
                ? "#ff4d4f"
                : topRatio.pct >= 80
                  ? "#faad14"
                  : "#1677ff"
            }
            style={{ marginBottom: 0, maxWidth: 160 }}
          />
        </Tooltip>
      )}
    </div>
  );
}

/** 渲染用户表格中的「统计窗口调用汇总」列 */
export function UserWindowUsageCell({
  usage,
}: {
  usage?: UserAiUsageSummaryRow;
}) {
  if (!usage) return <Text type="secondary">—</Text>;
  const { window: w } = usage;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 3, minWidth: 160 }}>
      <div style={{ fontSize: 13, fontVariantNumeric: "tabular-nums" }}>
        <Text strong>{w.requests.toLocaleString("zh-CN")}</Text> 次
        <Text type="secondary" style={{ marginLeft: 6, fontSize: 12 }}>
          ({w.succeeded} 成 / {w.failed} 败)
        </Text>
      </div>
      <div style={{ fontSize: 12, fontVariantNumeric: "tabular-nums" }}>
        <Text type="secondary">
          {formatCompactTokens(w.totalTokens)} tok · {formatAmountBuckets(w.amounts, w.costCny)}
        </Text>
      </div>
      {w.lastModel && (
        <Text
          type="secondary"
          style={{
            fontSize: 11,
            maxWidth: 185,
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          最近：{w.lastModel}
        </Text>
      )}
    </div>
  );
}

/** 用户管理页顶部：全员 AI 算力监控汇总卡片栏 */
export function UserAiOverviewBanner({
  days,
  onDaysChange,
  overview,
  loading,
  error,
  onRefresh,
}: {
  days: number;
  onDaysChange: (days: number) => void;
  overview?: UserAiUsageOverviewResponse;
  loading: boolean;
  error: Error | null;
  onRefresh: () => void;
}) {
  const { token } = theme.useToken();
  const s = overview?.summary;
  const successRate =
    s && s.requests > 0 ? Math.round((s.succeeded / s.requests) * 1000) / 10 : null;

  const cardStyle: React.CSSProperties = {
    flex: "1 1 200px",
    minWidth: 190,
    padding: "14px 16px",
    borderRadius: token.borderRadiusLG,
    border: "1px solid var(--app-glass-border)",
    background: "var(--app-glass-surface)",
    backdropFilter: "var(--app-glass-blur)",
    WebkitBackdropFilter: "var(--app-glass-blur)",
    boxShadow:
      "inset 0 1px 0 var(--app-glass-highlight), var(--app-glass-shadow)",
  };

  return (
    <Card
      size="small"
      style={{ marginBottom: 16 }}
      title={
        <Space size={10} wrap>
          <span>全员账号 AI 算力监控汇总</span>
          <Text type="secondary" style={{ fontSize: 12, fontWeight: 400 }}>
            日/月配额按北京时间（UTC+8）自然日与自然月统计，超限实时拦截
          </Text>
        </Space>
      }
      extra={
        <Space size={8} wrap>
          <Segmented
            size="small"
            value={days}
            onChange={(val) => onDaysChange(Number(val))}
            options={[
              { label: "近24小时", value: 1 },
              { label: "近7天", value: 7 },
              { label: "近30天", value: 30 },
              { label: "近90天", value: 90 },
              { label: "全部", value: 0 },
            ]}
          />
          <Button size="small" loading={loading} onClick={onRefresh}>
            刷新监控
          </Button>
        </Space>
      }
    >
      {error ? (
        <QueryState error={error} reload={onRefresh} />
      ) : (
        <>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
            <div style={cardStyle}>
              <Text type="secondary" style={{ fontSize: 12 }}>
                已归属模型调用
              </Text>
              <div
                style={{
                  fontSize: 22,
                  fontWeight: 600,
                  marginTop: 4,
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {(s?.requests ?? 0).toLocaleString("zh-CN")} 次
              </div>
              <Text type="secondary" style={{ fontSize: 12 }}>
                活跃账号 {s?.activeAiUsers ?? 0} / {s?.totalUsers ?? 0}
                {successRate !== null ? ` · 成功率 ${successRate}%` : ""}
              </Text>
            </div>

            <div style={cardStyle}>
              <Text type="secondary" style={{ fontSize: 12 }}>
                Token 总消耗
              </Text>
              <div
                style={{
                  fontSize: 22,
                  fontWeight: 600,
                  marginTop: 4,
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {formatCompactTokens(s?.totalTokens ?? 0)}
              </div>
              <Text type="secondary" style={{ fontSize: 12 }}>
                输入 {formatCompactTokens(s?.inputTokens ?? 0)} · 输出{" "}
                {formatCompactTokens(s?.outputTokens ?? 0)}
              </Text>
            </div>

            <div style={cardStyle}>
              <Text type="secondary" style={{ fontSize: 12 }}>
                费用汇总（实付+估算）
              </Text>
              <div
                style={{
                  fontSize: 22,
                  fontWeight: 600,
                  marginTop: 4,
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {formatAmountBuckets(s?.amounts, s?.costCny)}
              </div>
              <Text type="secondary" style={{ fontSize: 12 }}>
                折算护栏约 ¥{(s?.costCny ?? 0).toFixed(2)}
                {(s?.estimatedCostCny ?? 0) > 0
                  ? `（含单价估算 ¥${(s?.estimatedCostCny ?? 0).toFixed(2)}）`
                  : `（1 USD ≈ ¥${overview?.usdToCnyRate ?? 7.25}）`}
              </Text>
            </div>

            <div style={cardStyle}>
              <Text type="secondary" style={{ fontSize: 12 }}>
                算力上限管控
              </Text>
              <div
                style={{
                  fontSize: 22,
                  fontWeight: 600,
                  marginTop: 4,
                  fontVariantNumeric: "tabular-nums",
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                }}
              >
                <span>{s?.limitedUsers ?? 0} 人已设限</span>
                {(s?.exceededUsers ?? 0) > 0 && (
                  <Tag color="error" style={{ marginInlineEnd: 0 }}>
                    {s?.exceededUsers} 超限
                  </Tag>
                )}
              </div>
              <Text type="secondary" style={{ fontSize: 12 }}>
                接近上限（≥80%）：{s?.warningUsers ?? 0} 人 · 已超限：
                {s?.exceededUsers ?? 0} 人
              </Text>
            </div>
          </div>

          {s && s.unattributed.requests > 0 && (
            <div style={{ marginTop: 10 }}>
              <Text type="secondary" style={{ fontSize: 12 }}>
                注：所选周期内另有 {s.unattributed.requests.toLocaleString("zh-CN")}{" "}
                次历史/系统未归属调用（{formatCompactTokens(s.unattributed.totalTokens)} tok
                {s.unattributed.amounts.length || (s.unattributed.costCny ?? 0) > 0
                  ? `，${formatAmountBuckets(s.unattributed.amounts, s.unattributed.costCny)}`
                  : ""}
                ），新发起的账号与后台进化/目标调用均已自动归属对应用户。
              </Text>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

/** 单个用户算力上限设置抽屉 */
export function UserAiQuotaDrawer({
  target,
  onClose,
}: {
  target: UserAiUsageSummaryRow | null;
  onClose: () => void;
}) {
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const [idemKey, setIdemKey] = useState(() => crypto.randomUUID());
  const { message } = App.useApp();

  useEffect(() => {
    if (!target) return;
    form.setFieldsValue({
      enabled: target.quota.enabled,
      dailyRequestLimit: target.quota.dailyRequestLimit,
      monthlyRequestLimit: target.quota.monthlyRequestLimit,
      dailyTokenLimit: target.quota.dailyTokenLimit,
      monthlyTokenLimit: target.quota.monthlyTokenLimit,
      dailyCostCnyLimit: target.quota.dailyCostCnyLimit,
      monthlyCostCnyLimit: target.quota.monthlyCostCnyLimit,
      note: target.quota.note || "",
    });
    setIdemKey(crypto.randomUUID());
  }, [target, form]);

  const applyPreset = (preset: {
    enabled: boolean;
    dailyRequestLimit: number | null;
    monthlyRequestLimit: number | null;
    dailyTokenLimit: number | null;
    monthlyTokenLimit: number | null;
    dailyCostCnyLimit: number | null;
    monthlyCostCnyLimit: number | null;
  }) => {
    form.setFieldsValue(preset);
    setIdemKey(crypto.randomUUID());
  };

  return (
    <Drawer
      width="min(560px, 96vw)"
      title={
        target
          ? `设置算力上限 · ${target.displayName}（${target.username}）`
          : "设置算力上限"
      }
      open={Boolean(target)}
      onClose={onClose}
      extra={
        <Button
          type="primary"
          loading={saving}
          onClick={async () => {
            if (!target) return;
            const values = await form.validateFields();
            setSaving(true);
            try {
              await api(
                `/users/${target.userId}/ai-quota`,
                "PATCH",
                {
                  enabled: Boolean(values.enabled),
                  dailyRequestLimit: values.dailyRequestLimit ?? null,
                  monthlyRequestLimit: values.monthlyRequestLimit ?? null,
                  dailyTokenLimit: values.dailyTokenLimit ?? null,
                  monthlyTokenLimit: values.monthlyTokenLimit ?? null,
                  dailyCostCnyLimit: values.dailyCostCnyLimit ?? null,
                  monthlyCostCnyLimit: values.monthlyCostCnyLimit ?? null,
                  note: values.note || "",
                },
                idemKey,
              );
              message.success("算力上限已保存并立即生效");
              await queryClient.invalidateQueries({ queryKey: ["/users/ai-usage"] });
              await queryClient.invalidateQueries({
                queryKey: [`/users/${target.userId}/ai-usage`],
              });
              onClose();
            } catch (err) {
              message.error((err as Error).message);
            } finally {
              setSaving(false);
            }
          }}
        >
          保存上限
        </Button>
      }
    >
      {target && (
        <>
          <Alert
            type={target.quotaStatus === "exceeded" ? "error" : "info"}
            showIcon
            style={{ marginBottom: 16 }}
            message={
              target.quotaStatus === "exceeded"
                ? `当前已触达上限：${target.exceededReasons.join("；")}`
                : "启用后，账号任意模型调用（小序对话、AI 员工、商品资料、经营分析、AIGC 等）达到任一上限即立即拦截，避免超支。"
            }
            description={`当前已用 — 今日：${target.today.requests} 次 / ${formatCompactTokens(target.today.tokens)} tok / ¥${target.today.costCny.toFixed(2)}；本月：${target.month.requests} 次 / ${formatCompactTokens(target.month.tokens)} tok / ¥${target.month.costCny.toFixed(2)}`}
          />

          <div style={{ marginBottom: 16 }}>
            <Text type="secondary" style={{ fontSize: 12, display: "block", marginBottom: 6 }}>
              快捷额度模板：
            </Text>
            <Space size={8} wrap>
              <Button
                size="small"
                onClick={() =>
                  applyPreset({
                    enabled: true,
                    dailyRequestLimit: 50,
                    monthlyRequestLimit: 500,
                    dailyTokenLimit: 200_000,
                    monthlyTokenLimit: 2_000_000,
                    dailyCostCnyLimit: 5,
                    monthlyCostCnyLimit: 50,
                  })
                }
              >
                轻度体验（日50次 / 月¥50）
              </Button>
              <Button
                size="small"
                onClick={() =>
                  applyPreset({
                    enabled: true,
                    dailyRequestLimit: 200,
                    monthlyRequestLimit: 3000,
                    dailyTokenLimit: 1_000_000,
                    monthlyTokenLimit: 15_000_000,
                    dailyCostCnyLimit: 20,
                    monthlyCostCnyLimit: 200,
                  })
                }
              >
                常规运营（日200次 / 月¥200）
              </Button>
              <Button
                size="small"
                onClick={() =>
                  applyPreset({
                    enabled: true,
                    dailyRequestLimit: 600,
                    monthlyRequestLimit: 10000,
                    dailyTokenLimit: 5_000_000,
                    monthlyTokenLimit: 60_000_000,
                    dailyCostCnyLimit: 80,
                    monthlyCostCnyLimit: 800,
                  })
                }
              >
                高频创作（日600次 / 月¥800）
              </Button>
              <Button
                size="small"
                onClick={() =>
                  applyPreset({
                    enabled: false,
                    dailyRequestLimit: null,
                    monthlyRequestLimit: null,
                    dailyTokenLimit: null,
                    monthlyTokenLimit: null,
                    dailyCostCnyLimit: null,
                    monthlyCostCnyLimit: null,
                  })
                }
              >
                取消限额（不限）
              </Button>
            </Space>
          </div>

          <Form
            form={form}
            layout="vertical"
            onValuesChange={() => setIdemKey(crypto.randomUUID())}
          >
            <Form.Item
              name="enabled"
              label="启用算力上限拦截"
              valuePropName="checked"
              extra="关闭时仍会持续统计该账号模型用量，但不拦截调用。以下数值留空表示该维度不限，填 0 表示禁止模型调用。"
            >
              <Switch checkedChildren="已启用" unCheckedChildren="不拦截" />
            </Form.Item>

            <Divider plain style={{ margin: "12px 0" }}>
              调用次数上限（次）
            </Divider>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <Form.Item name="dailyRequestLimit" label="每日调用次数上限">
                <InputNumber
                  min={0}
                  max={1_000_000}
                  precision={0}
                  placeholder="不限"
                  style={{ width: "100%" }}
                />
              </Form.Item>
              <Form.Item name="monthlyRequestLimit" label="每月调用次数上限">
                <InputNumber
                  min={0}
                  max={10_000_000}
                  precision={0}
                  placeholder="不限"
                  style={{ width: "100%" }}
                />
              </Form.Item>
            </div>

            <Divider plain style={{ margin: "12px 0" }}>
              Token 上限
            </Divider>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <Form.Item name="dailyTokenLimit" label="每日 Token 上限">
                <InputNumber
                  min={0}
                  max={10_000_000_000}
                  precision={0}
                  step={10000}
                  placeholder="不限"
                  style={{ width: "100%" }}
                />
              </Form.Item>
              <Form.Item name="monthlyTokenLimit" label="每月 Token 上限">
                <InputNumber
                  min={0}
                  max={100_000_000_000}
                  precision={0}
                  step={100000}
                  placeholder="不限"
                  style={{ width: "100%" }}
                />
              </Form.Item>
            </div>

            <Divider plain style={{ margin: "12px 0" }}>
              费用上限（人民币元 · CNY）
            </Divider>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <Form.Item name="dailyCostCnyLimit" label="每日费用上限（¥）">
                <InputNumber
                  min={0}
                  max={1_000_000}
                  precision={2}
                  step={5}
                  placeholder="不限"
                  style={{ width: "100%" }}
                />
              </Form.Item>
              <Form.Item name="monthlyCostCnyLimit" label="每月费用上限（¥）">
                <InputNumber
                  min={0}
                  max={1_000_000}
                  precision={2}
                  step={20}
                  placeholder="不限"
                  style={{ width: "100%" }}
                />
              </Form.Item>
            </div>

            <Form.Item name="note" label="配额备注">
              <Input.TextArea
                rows={2}
                maxLength={200}
                showCount
                placeholder="例如：商品运营常规月度预算 / 新人试用额度"
              />
            </Form.Item>
          </Form>
        </>
      )}
    </Drawer>
  );
}

/** 单个用户 AI 算力调用监控下钻抽屉 */
export function UserAiDetailDrawer({
  userId,
  days,
  canManage,
  onClose,
  onOpenQuota,
}: {
  userId: string | null;
  days: number;
  canManage: boolean;
  onClose: () => void;
  onOpenQuota: (row: UserAiUsageSummaryRow) => void;
}) {
  const detailQuery = useQuery({
    queryKey: [`/users/${userId}/ai-usage`, days],
    enabled: Boolean(userId),
    queryFn: () => api(`/users/${userId}/ai-usage?days=${days}`),
  });
  const detail = detailQuery.data?.data as UserAiUsageDetailResponse | undefined;
  const user = detail?.user;

  return (
    <Drawer
      width="min(880px, 96vw)"
      title={
        user
          ? `账号算力监控详情 · ${user.displayName}（${user.username}）`
          : "账号算力监控详情"
      }
      open={Boolean(userId)}
      onClose={onClose}
      extra={
        user && canManage ? (
          <Button type="primary" onClick={() => onOpenQuota(user)}>
            调整算力上限
          </Button>
        ) : null
      }
    >
      <QueryState error={detailQuery.error} reload={() => detailQuery.refetch()} />
      {detailQuery.isLoading && !detail ? (
        <Card loading bordered={false} />
      ) : !detail || !user ? (
        <Empty description="暂无该账号的监控数据" />
      ) : (
        <Space direction="vertical" size={16} style={{ width: "100%" }}>
          {user.quotaStatus === "exceeded" && (
            <Alert
              type="error"
              showIcon
              message="该账号已触达算力上限，当前模型调用处于拦截状态"
              description={user.exceededReasons.join("；")}
            />
          )}

          <Descriptions bordered size="small" column={3}>
            <Descriptions.Item label="账号 / 角色">
              {user.username}（{user.roleNames.join("、") || "未分配角色"}）
            </Descriptions.Item>
            <Descriptions.Item label="限额状态">
              <UserQuotaStatusCell usage={user} />
            </Descriptions.Item>
            <Descriptions.Item label="周期实付">
              {formatAmountBuckets(user.window.amounts, user.window.costCny)}
            </Descriptions.Item>
            <Descriptions.Item label="今日调用 / Token">
              {user.today.requests} 次 · {formatCompactTokens(user.today.tokens)} tok · ¥
              {user.today.costCny.toFixed(2)}
            </Descriptions.Item>
            <Descriptions.Item label="本月调用 / Token">
              {user.month.requests} 次 · {formatCompactTokens(user.month.tokens)} tok · ¥
              {user.month.costCny.toFixed(2)}
            </Descriptions.Item>
            <Descriptions.Item label="最近调用时间">
              {user.window.lastCalledAt ? when(user.window.lastCalledAt) : "暂无记录"}
            </Descriptions.Item>
          </Descriptions>

          <Tabs
            items={[
              {
                key: "feature",
                label: `按功能分布 (${detail.byFeature.length})`,
                children: (
                  <Table
                    rowKey="featureId"
                    size="small"
                    pagination={false}
                    dataSource={detail.byFeature}
                    columns={[
                      {
                        title: "功能模块",
                        dataIndex: "featureName",
                        render: (name: string, r: any) => (
                          <div>
                            <div>{name}</div>
                            <Text type="secondary" style={{ fontSize: 11 }}>
                              {r.group}
                            </Text>
                          </div>
                        ),
                      },
                      { title: "调用次数", dataIndex: "requests" },
                      {
                        title: "成功 / 失败",
                        render: (_: unknown, r: any) => `${r.succeeded} / ${r.failed}`,
                      },
                      {
                        title: "总 Token",
                        dataIndex: "totalTokens",
                        render: (v: number) => formatCompactTokens(v),
                      },
                      {
                        title: "费用",
                        render: (_: unknown, r: any) =>
                          formatAmountBuckets(r.amounts, r.costCny),
                      },
                      {
                        title: "最近错误",
                        dataIndex: "lastError",
                        render: (v: string | null) =>
                          v ? <Tag color="error">{v}</Tag> : <Text type="secondary">—</Text>,
                      },
                    ]}
                  />
                ),
              },
              {
                key: "model",
                label: `按模型分布 (${detail.byModel.length})`,
                children: (
                  <Table
                    rowKey={(r: any) => `${r.model}|${r.source}`}
                    size="small"
                    pagination={false}
                    dataSource={detail.byModel}
                    columns={[
                      {
                        title: "模型 / 来源",
                        dataIndex: "model",
                        render: (m: string, r: any) => (
                          <div>
                            <div>{m}</div>
                            <Text type="secondary" style={{ fontSize: 11 }}>
                              {r.source}
                            </Text>
                          </div>
                        ),
                      },
                      { title: "调用次数", dataIndex: "requests" },
                      {
                        title: "成功 / 失败",
                        render: (_: unknown, r: any) => `${r.succeeded} / ${r.failed}`,
                      },
                      {
                        title: "总 Token",
                        dataIndex: "totalTokens",
                        render: (v: number) => formatCompactTokens(v),
                      },
                      {
                        title: "费用",
                        render: (_: unknown, r: any) =>
                          formatAmountBuckets(r.amounts, r.costCny),
                      },
                    ]}
                  />
                ),
              },
              {
                key: "daily",
                label: `按日汇总 (${detail.daily.length})`,
                children: (
                  <Table
                    rowKey="day"
                    size="small"
                    pagination={false}
                    dataSource={detail.daily}
                    columns={[
                      { title: "日期（UTC+8）", dataIndex: "day" },
                      { title: "调用次数", dataIndex: "requests" },
                      {
                        title: "成功 / 失败",
                        render: (_: unknown, r: any) => `${r.succeeded} / ${r.failed}`,
                      },
                      {
                        title: "总 Token",
                        dataIndex: "totalTokens",
                        render: (v: number) => formatCompactTokens(v),
                      },
                      {
                        title: "折算费用（¥）",
                        dataIndex: "costCny",
                        render: (v: number) => `¥${v.toFixed(4)}`,
                      },
                    ]}
                  />
                ),
              },
              {
                key: "recent",
                label: `最近调用流水 (${detail.recentCalls.length})`,
                children: (
                  <Table
                    rowKey="id"
                    size="small"
                    pagination={{ pageSize: 10 }}
                    dataSource={detail.recentCalls}
                    columns={[
                      {
                        title: "时间",
                        dataIndex: "startedAt",
                        render: when,
                      },
                      { title: "功能", dataIndex: "featureName" },
                      {
                        title: "模型",
                        dataIndex: "model",
                        render: (m: string, r: any) => m || r.source,
                      },
                      {
                        title: "状态",
                        dataIndex: "status",
                        render: (st: string, r: any) => (
                          <Tag
                            color={
                              st === "failed"
                                ? "error"
                                : st === "success"
                                  ? "success"
                                  : "processing"
                            }
                          >
                            {st === "failed" ? r.errorCode || "失败" : st}
                          </Tag>
                        ),
                      },
                      {
                        title: "Token",
                        dataIndex: "totalTokens",
                        render: (v: number | null) =>
                          v === null ? "—" : formatCompactTokens(v),
                      },
                      {
                        title: "金额",
                        render: (_: unknown, r: any) =>
                          r.amount !== null && r.amountUnit
                            ? `${r.amount} ${r.amountUnit}`
                            : r.estimatedCostCny && r.estimatedCostCny > 0
                              ? `≈ ¥${Number(r.estimatedCostCny).toFixed(4)}`
                              : "—",
                      },
                    ]}
                  />
                ),
              },
            ]}
          />
        </Space>
      )}
    </Drawer>
  );
}
