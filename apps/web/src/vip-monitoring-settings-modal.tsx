import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Alert,
  App,
  Button,
  Divider,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Spin,
  Switch,
  Tag,
} from "antd";
import {
  DeleteOutlined,
  PlusOutlined,
  SendOutlined,
} from "@ant-design/icons";
import { api, queryClient } from "./api";
import {
  defaultMonitoringConfig,
  webhookProviderLabels,
  type MonitoringConfig,
  type WebhookProvider,
} from "../../../packages/contracts/src/vip-operations-hub";
import "./vip-operations-hub.css";

interface ChannelDraft {
  id: string;
  name: string;
  provider: WebhookProvider;
  url: string;
  urlConfigured?: boolean;
  urlMasked?: string;
  enabled: boolean;
  pushP0Instant: boolean;
  pushDailyDigest: boolean;
  lastPushAt?: string | null;
  lastError?: string | null;
}

/** 每日销量与库存监控阈值、企微/钉钉/飞书 Webhook 强提醒配置弹窗。 */
export function VipMonitoringSettingsModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const [channels, setChannels] = useState<ChannelDraft[]>([]);
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [sendingDigest, setSendingDigest] = useState(false);

  const query = useQuery({
    queryKey: ["vip-hub-monitoring-settings"],
    queryFn: async () => (await api("/vip-hub/monitoring/settings")).data,
    enabled: open,
  });

  useEffect(() => {
    if (!open || !query.data) return;
    form.setFieldsValue({
      enabled: query.data.enabled,
      ...defaultMonitoringConfig,
      ...(query.data.config || {}),
    });
    setChannels(
      (query.data.webhookChannels || []).map((ch: ChannelDraft) => ({
        ...ch,
        url: "",
      })),
    );
  }, [open, query.data, form]);

  const canEdit = Boolean(query.data?.canEdit);

  const addChannel = () => {
    setChannels((prev) => [
      ...prev,
      {
        id: `wh_${Date.now().toString(36)}`,
        name: "运营群机器人",
        provider: "wecom",
        url: "",
        urlConfigured: false,
        enabled: true,
        pushP0Instant: true,
        pushDailyDigest: true,
      },
    ]);
  };

  const updateChannel = (id: string, patch: Partial<ChannelDraft>) => {
    setChannels((prev) =>
      prev.map((ch) => (ch.id === id ? { ...ch, ...patch } : ch)),
    );
  };

  const removeChannel = (id: string) => {
    setChannels((prev) => prev.filter((ch) => ch.id !== id));
  };

  const handleTest = async (ch: ChannelDraft) => {
    setTestingId(ch.id);
    try {
      await api("/vip-hub/monitoring/test-webhook", "POST", {
        ...(ch.url.trim()
          ? { url: ch.url.trim(), provider: ch.provider }
          : { channelId: ch.id }),
      });
      message.success(`测试消息已发送至「${ch.name}」`);
    } catch (error) {
      message.error((error as Error).message);
    } finally {
      setTestingId(null);
    }
  };

  const handleSendDigest = async () => {
    setSendingDigest(true);
    try {
      const res = (await api("/vip-hub/monitoring/send-digest", "POST", {})).data;
      if (res.sent > 0) {
        message.success(`已向 ${res.sent} 个推送通道发送今日早报`);
      } else {
        message.warning("当前未启用开启早报的 Webhook 通道");
      }
      await query.refetch();
    } catch (error) {
      message.error((error as Error).message);
    } finally {
      setSendingDigest(false);
    }
  };

  const handleSave = async () => {
    if (!query.data || !canEdit) return;
    const values = await form.validateFields();
    const config: MonitoringConfig = {
      spikeMultiplier: Number(values.spikeMultiplier),
      spikeMinSales: Number(values.spikeMinSales),
      spikeMaxCoverageDays: Number(values.spikeMaxCoverageDays),
      urgentCoverageDays: Number(values.urgentCoverageDays),
      dropRatio: Number(values.dropRatio),
      dropMinBaseline: Number(values.dropMinBaseline),
      zeroSalesDays: Number(values.zeroSalesDays),
      returnRateThreshold: Number(values.returnRateThreshold) / 100,
      overstockDays: Number(values.overstockDays),
      dailyDigestHour: Number(values.dailyDigestHour),
      dailyDigestMinute: Number(values.dailyDigestMinute),
      p0CooldownHours: Number(values.p0CooldownHours),
    };
    setSaving(true);
    try {
      await api("/vip-hub/monitoring/settings", "POST", {
        version: query.data.version,
        enabled: Boolean(values.enabled),
        config,
        webhookChannels: channels.map((ch) => ({
          id: ch.id,
          name: ch.name.trim() || "未命名通道",
          provider: ch.provider,
          url: ch.url.trim(),
          enabled: ch.enabled,
          pushP0Instant: ch.pushP0Instant,
          pushDailyDigest: ch.pushDailyDigest,
        })),
      });
      message.success("监控规则与强提醒配置已保存");
      await query.refetch();
      void queryClient.invalidateQueries({ queryKey: ["vip-hub-monitoring"] });
      onClose();
    } catch (error) {
      message.error((error as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title="每日销量与库存监控 · 规则与强提醒设置"
      width={760}
      destroyOnHidden
      onCancel={() => !saving && onClose()}
      footer={
        <Space>
          {canEdit && (
            <Button
              icon={<SendOutlined />}
              loading={sendingDigest}
              disabled={saving || !channels.some((c) => c.enabled && c.pushDailyDigest)}
              onClick={() => void handleSendDigest()}
            >
              立即发送今日早报
            </Button>
          )}
          <Button disabled={saving} onClick={onClose}>
            取消
          </Button>
          {canEdit && (
            <Button type="primary" loading={saving} onClick={() => void handleSave()}>
              保存配置
            </Button>
          )}
        </Space>
      }
    >
      {query.isLoading ? (
        <Spin />
      ) : query.error ? (
        <Alert type="error" title={(query.error as Error).message} />
      ) : (
        <>
          {!canEdit && (
            <Alert
              type="info"
              style={{ marginBottom: 12 }}
              title="当前为只读查看；修改监控阈值与 Webhook 需唯品会接入或库存/分析管理权限。"
            />
          )}
          <Form
            form={form}
            layout="vertical"
            disabled={!canEdit}
            initialValues={{
              enabled: true,
              ...defaultMonitoringConfig,
              returnRateThreshold: Math.round(
                (query.data?.config?.returnRateThreshold ?? 0.8) * 100,
              ),
            }}
          >
            <Form.Item
              name="enabled"
              label="启用定时监控与强提醒"
              valuePropName="checked"
            >
              <Switch checkedChildren="已开启" unCheckedChildren="已暂停" />
            </Form.Item>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
                gap: "0 12px",
              }}
            >
              <Form.Item
                name="urgentCoverageDays"
                label="P0 紧急断货天数阈值（天）"
              >
                <InputNumber min={1} max={180} style={{ width: "100%" }} />
              </Form.Item>
              <Form.Item name="spikeMultiplier" label="P0 爆量倍数（vs 7日均）">
                <InputNumber
                  min={1.2}
                  max={20}
                  step={0.1}
                  style={{ width: "100%" }}
                />
              </Form.Item>
              <Form.Item name="spikeMinSales" label="P0 爆量最低昨日销量（件）">
                <InputNumber min={1} max={10000} style={{ width: "100%" }} />
              </Form.Item>
              <Form.Item
                name="spikeMaxCoverageDays"
                label="爆量库存紧张上限（天）"
              >
                <InputNumber min={1} max={180} style={{ width: "100%" }} />
              </Form.Item>
              <Form.Item name="dropRatio" label="P1 骤降比例（近3天/前7天）">
                <InputNumber
                  min={0.05}
                  max={0.95}
                  step={0.05}
                  style={{ width: "100%" }}
                />
              </Form.Item>
              <Form.Item name="zeroSalesDays" label="P1 有库存连续零销天数">
                <InputNumber min={2} max={30} style={{ width: "100%" }} />
              </Form.Item>
              <Form.Item
                name="returnRateThreshold"
                label="P2 退货率越线阈值（%）"
                getValueProps={(value) => ({
                  value:
                    typeof value === "number" && value <= 1
                      ? Math.round(value * 100)
                      : value,
                })}
              >
                <InputNumber min={10} max={100} style={{ width: "100%" }} />
              </Form.Item>
              <Form.Item name="overstockDays" label="P2 滞销积压天数（天）">
                <InputNumber min={15} max={730} style={{ width: "100%" }} />
              </Form.Item>
              <Form.Item name="p0CooldownHours" label="P0 重复推送冷却（小时）">
                <InputNumber min={1} max={168} style={{ width: "100%" }} />
              </Form.Item>
              <Form.Item
                name="dailyDigestHour"
                label="每日早报时间 · 时（北京时间）"
              >
                <InputNumber min={0} max={23} style={{ width: "100%" }} />
              </Form.Item>
              <Form.Item name="dailyDigestMinute" label="每日早报时间 · 分">
                <InputNumber min={0} max={59} style={{ width: "100%" }} />
              </Form.Item>
              <Form.Item name="dropMinBaseline" label="骤降监控日均门槛（件）">
                <InputNumber
                  min={0.5}
                  max={1000}
                  step={0.5}
                  style={{ width: "100%" }}
                />
              </Form.Item>
            </div>
          </Form>

          <Divider style={{ margin: "10px 0 12px" }} />
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              marginBottom: 8,
            }}
          >
            <strong>外部群机器人强提醒（企微 / 钉钉 / 飞书 / 自定义）</strong>
            {canEdit && (
              <Button
                size="small"
                icon={<PlusOutlined />}
                disabled={channels.length >= 10}
                onClick={addChannel}
              >
                新增推送通道
              </Button>
            )}
          </div>
          {!channels.length ? (
            <p className="secondary">
              暂未配置外部群机器人。配置后，发现 P0 紧急断货/爆量可即时推送，每天定时发送早报摘要。
            </p>
          ) : (
            channels.map((ch) => (
              <div key={ch.id} className="vip-webhook-channel-card">
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "150px 160px 1fr auto",
                    gap: 8,
                    alignItems: "center",
                  }}
                >
                  <Input
                    size="small"
                    disabled={!canEdit}
                    placeholder="通道名称"
                    value={ch.name}
                    onChange={(e) =>
                      updateChannel(ch.id, { name: e.target.value })
                    }
                  />
                  <Select<WebhookProvider>
                    size="small"
                    disabled={!canEdit}
                    value={ch.provider}
                    options={Object.entries(webhookProviderLabels).map(
                      ([value, label]) => ({ value: value as WebhookProvider, label }),
                    )}
                    onChange={(provider) => updateChannel(ch.id, { provider })}
                  />
                  <Input
                    size="small"
                    disabled={!canEdit}
                    placeholder={
                      ch.urlConfigured
                        ? `已保存（${ch.urlMasked}），留空保留原地址`
                        : "粘贴 https:// 机器人 Webhook 地址"
                    }
                    value={ch.url}
                    onChange={(e) =>
                      updateChannel(ch.id, { url: e.target.value })
                    }
                  />
                  <Space size={4}>
                    {canEdit && (
                      <Button
                        size="small"
                        loading={testingId === ch.id}
                        disabled={!ch.url.trim() && !ch.urlConfigured}
                        onClick={() => void handleTest(ch)}
                      >
                        测试
                      </Button>
                    )}
                    {canEdit && (
                      <Button
                        size="small"
                        danger
                        icon={<DeleteOutlined />}
                        aria-label={`删除通道 ${ch.name}`}
                        onClick={() => removeChannel(ch.id)}
                      />
                    )}
                  </Space>
                </div>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: 12,
                    marginTop: 8,
                    fontSize: 12,
                  }}
                >
                  <Space size={4}>
                    <span>启用</span>
                    <Switch
                      size="small"
                      disabled={!canEdit}
                      checked={ch.enabled}
                      onChange={(enabled) => updateChannel(ch.id, { enabled })}
                    />
                  </Space>
                  <Space size={4}>
                    <span>P0 紧急即时推</span>
                    <Switch
                      size="small"
                      disabled={!canEdit}
                      checked={ch.pushP0Instant}
                      onChange={(pushP0Instant) =>
                        updateChannel(ch.id, { pushP0Instant })
                      }
                    />
                  </Space>
                  <Space size={4}>
                    <span>每日早报</span>
                    <Switch
                      size="small"
                      disabled={!canEdit}
                      checked={ch.pushDailyDigest}
                      onChange={(pushDailyDigest) =>
                        updateChannel(ch.id, { pushDailyDigest })
                      }
                    />
                  </Space>
                  {ch.lastError && <Tag color="red">上次失败：{ch.lastError}</Tag>}
                </div>
              </div>
            ))
          )}
        </>
      )}
    </Modal>
  );
}
