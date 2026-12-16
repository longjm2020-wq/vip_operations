import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Alert,
  App,
  Button,
  Descriptions,
  Divider,
  Drawer,
  Input,
  Modal,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
} from "antd";
import {
  DesktopOutlined,
  DownloadOutlined,
  SyncOutlined,
} from "@ant-design/icons";
import { api, queryClient } from "./api";
import {
  canUseLocalSessionHub,
  isDesktopClient,
  runLocalJushuitanExport,
} from "./desktop-client";
import { LocalSessionBadge } from "./local-session-badge";
import { useUser, when, type Row } from "./shared";
import { jushuitanScope } from "../../../packages/contracts/src/jushuitan-inventory";

const names: Record<string, string> = {
  QUEUED: "等待同步",
  RUNNING: "同步中",
  COMPLETE: "已完成",
  FAILED: "未完成",
};

function JushuitanMatches({ onClose }: { onClose: () => void }) {
  const [code, setCode] = useState(""),
    [page, setPage] = useState(1);
  const q = useQuery({
    queryKey: ["jushuitan-matches", code, page],
    queryFn: () =>
      api(
        `/inventory/jushuitan/matches?skuCode=${encodeURIComponent(code)}&page=${page}`,
      ),
  });
  return (
    <Modal
      open
      title="聚水潭库存合并明细"
      width={1050}
      onCancel={onClose}
      footer={<Button onClick={onClose}>关闭</Button>}
    >
      <Space orientation="vertical" style={{ width: "100%" }} size={16}>
        <Alert
          type="info"
          title="按明确条码映射汇总，不按款号格式猜测"
          description="商品编码或其它属性5精确对应网站条码后汇总，颜色尺码名称不参与匹配校验。每个聚水潭原始商品只计一次。以下数量为各原始商品的贡献值。"
        />
        <Input.Search
          aria-label="查询合并条码"
          placeholder="输入完整网站编码或聚水潭商品编码"
          allowClear
          onSearch={(value) => {
            setCode(value.trim());
            setPage(1);
          }}
        />
        {q.error && <Alert type="error" title={(q.error as Error).message} />}
        <Table
          size="small"
          rowKey="sourceSku"
          loading={q.isFetching}
          dataSource={q.data?.data ?? []}
          scroll={{ x: 900 }}
          pagination={{
            current: page,
            pageSize: 50,
            total: q.data?.total ?? 0,
            onChange: setPage,
            showSizeChanger: false,
          }}
          columns={[
            { title: "网站商品编码", dataIndex: "targetCode", width: 190 },
            { title: "聚水潭原始编码", dataIndex: "sourceSku", width: 220 },
            { title: "其它属性5", dataIndex: "mappedCode", width: 190 },
            { title: "颜色及尺码", dataIndex: "colorSize" },
            {
              title: "实际库存",
              render: (_: unknown, r: Row) =>
                r.quantities.physicalQty ?? "暂无数据",
            },
          ]}
        />
      </Space>
    </Modal>
  );
}

/**
 * 聚水潭库存同步面板（纯桌面端本机 WebView2 + 后台低频保活模式，无云端会话依赖）。
 */
export function JushuitanInventory({ onView }: { onView: () => void }) {
  const [open, setOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [waitingLogin, setWaitingLogin] = useState(false);
  const [stageNote, setStageNote] = useState("");
  const [syncError, setSyncError] = useState("");
  const [matches, setMatches] = useState(false);
  const syncingRef = useRef(false);
  const { message } = App.useApp();
  const user = useUser();
  const manager =
    user.permissions.includes("inventory.adjust") &&
    user.roleCodes?.includes("SUPER_ADMIN");
  const inDesktop = isDesktopClient();
  const hubReady = canUseLocalSessionHub();

  const q = useQuery({
    queryKey: ["jushuitan-inventory"],
    queryFn: async () => (await api("/inventory/jushuitan")).data,
    enabled: open,
    refetchInterval: open && syncing ? 3000 : false,
  });
  const s = q.data;

  const refresh = useCallback(async () => {
    await q.refetch();
    await queryClient.invalidateQueries({ queryKey: ["/inventory/summary"] });
    await queryClient.invalidateQueries({
      queryKey: ["local-session-hub-status"],
    });
  }, [q]);

  const recordFailure = useCallback(
    async (reason: string, stage = "本机同步未完成") => {
      try {
        await api("/inventory/jushuitan/local-failure", "POST", {
          triggerType: "MANUAL",
          stage,
          reason: reason.slice(0, 480),
        });
      } catch {
        // 忽略上报异常，避免覆盖原始同步报错提示
      }
      await refresh();
    },
    [refresh],
  );

  /** 执行纯本机 WebView2 聚水潭后台静默切仓、导出与直传发布闭环。 */
  const syncLocally = useCallback(async () => {
    if (syncingRef.current) return;
    syncingRef.current = true;
    setSyncing(true);
    setWaitingLogin(false);
    setSyncError("");
    setStageNote("正在拉取网站商品款号分组…");
    try {
      const targetRes = await api("/inventory/jushuitan/local-targets");
      const { company, warehouse, styleGroups } = targetRes.data as {
        company: string;
        warehouse: string;
        styleGroups: string[][];
      };
      if (!styleGroups?.length) {
        throw new Error("网站尚无可查询的商品款号");
      }

      setStageNote(
        `正在后台极速切换「${warehouse}」并导出库存表…`,
      );
      const exported = await runLocalJushuitanExport({
        company,
        warehouse,
        styleGroups,
      });

      if (exported.status !== "OK" || !exported.files?.length) {
        const needsLogin = exported.status === "LOGIN_REQUIRED";
        const note =
          exported.note ||
          (needsLogin
            ? "请先在弹出的本机聚水潭窗口完成登录，完成后窗口将自动隐藏并在后台静默继续同步"
            : "本机后台静默同步未完成，请稍后重试");
        setStageNote("");
        setSyncError(note);
        if (needsLogin) {
          setWaitingLogin(true);
        }
        message.warning(note);
        await recordFailure(
          note,
          needsLogin ? "待完成本机登录" : "本机导出未完成",
        );
        return;
      }

      setStageNote(
        `已捕获 ${exported.files.length} 份库存表，正在校验并发布入库…`,
      );
      const published = await api("/inventory/jushuitan/local-publish", "POST", {
        triggerType: "MANUAL",
        files: exported.files,
      });
      const stats = published.data as {
        matched: number;
        total: number;
        exported: number;
      };
      setStageNote("");
      message.success(
        `本机聚水潭同步完成：导出 ${stats.exported} 条，匹配网站商品 ${stats.matched} / ${stats.total}`,
      );
      await refresh();
    } catch (e) {
      const msg = (e as Error).message || "本机聚水潭同步未完成";
      setStageNote("");
      setSyncError(msg);
      message.error(msg);
      await recordFailure(msg, "本机同步未完成");
    } finally {
      syncingRef.current = false;
      setSyncing(false);
    }
  }, [message, recordFailure, refresh]);

  const handleSessionStatusChange = useCallback(
    (status?: "READY" | "LOGIN_REQUIRED" | "UNCHECKED") => {
      if (status === "READY" && waitingLogin && !syncingRef.current && open) {
        setWaitingLogin(false);
        setSyncError("");
        void syncLocally();
      }
    },
    [waitingLogin, open, syncLocally],
  );

  useEffect(() => {
    if (!open) setWaitingLogin(false);
  }, [open]);

  return (
    <>
      <Button
        aria-label="聚水潭同步"
        icon={<SyncOutlined />}
        onClick={() => setOpen(true)}
      >
        聚水潭同步
      </Button>
      <Drawer
        title="聚水潭库存同步"
        size={640}
        open={open}
        onClose={() => !syncing && setOpen(false)}
        destroyOnHidden
      >
        <Space orientation="vertical" size={14} style={{ width: "100%" }}>
          {q.error && <Alert type="error" title={(q.error as Error).message} />}
          {!s ? (
            <Spin />
          ) : (
            <>
              <Descriptions
                column={1}
                size="small"
                items={[
                  {
                    key: "company",
                    label: "公司",
                    children: s.companyName || jushuitanScope.company,
                  },
                  {
                    key: "warehouse",
                    label: "同步仓库",
                    children: s.warehouseName || jushuitanScope.warehouse,
                  },
                  {
                    key: "session",
                    label: "本机会话",
                    children: (
                      <LocalSessionBadge
                        platform="jushuitan"
                        onUpdated={() => void refresh()}
                        onStatusChange={handleSessionStatusChange}
                      />
                    ),
                  },
                ]}
              />

              {stageNote && (
                <Alert
                  type="info"
                  showIcon
                  icon={<SyncOutlined spin />}
                  title={stageNote}
                />
              )}
              {syncError && <Alert type="warning" showIcon title={syncError} />}

              {manager ? (
                hubReady ? (
                  <Space wrap>
                    <Button
                      type="primary"
                      icon={<SyncOutlined spin={syncing} />}
                      aria-label="立即同步"
                      loading={syncing}
                      onClick={() => void syncLocally()}
                    >
                      {syncing ? "本机同步中…" : "立即同步（本机）"}
                    </Button>
                    <Button disabled={syncing} onClick={() => void refresh()}>
                      刷新记录
                    </Button>
                  </Space>
                ) : (
                  <Alert
                    type="warning"
                    showIcon
                    icon={<DesktopOutlined />}
                    title={
                      inDesktop
                        ? "请升级至 XUTI 桌面端 v1.10.0+ 以启用本机聚水潭同步"
                        : "请使用 XUTI 桌面端执行聚水潭本机同步"
                    }
                    description="本系统已全面升级为桌面端本机持久化会话模式（已移除云端同步）。"
                    action={
                      <Button
                        size="small"
                        type="primary"
                        icon={<DownloadOutlined />}
                        href="/downloads/xuti-desktop.zip"
                        download
                      >
                        下载桌面端
                      </Button>
                    }
                  />
                )
              ) : (
                <Alert type="info" title="请由超级管理员在桌面端发起同步。" />
              )}

              <Divider style={{ margin: "4px 0" }} />

              <Space wrap>
                <Button
                  disabled={!s.activeRunId}
                  onClick={() => {
                    onView();
                    setOpen(false);
                  }}
                >
                  查看聚水潭库存
                </Button>
                <Button
                  disabled={!s.activeRunId}
                  onClick={() => setMatches(true)}
                >
                  查看合并明细
                </Button>
                <Typography.Link href="/help?chapter=38-jushuitan-inventory.md">
                  同步说明
                </Typography.Link>
              </Space>

              <Typography.Title level={5} style={{ margin: 0 }}>
                同步记录
              </Typography.Title>
              <Table
                size="small"
                rowKey="id"
                pagination={false}
                dataSource={s.runs}
                scroll={{ x: 560 }}
                columns={[
                  {
                    title: "发起时间",
                    dataIndex: "createdAt",
                    render: when,
                    width: 155,
                  },
                  {
                    title: "进度",
                    dataIndex: "status",
                    render: (v: string, r: Row) => (
                      <Space orientation="vertical" size={2}>
                        <Tag
                          color={
                            v === "COMPLETE"
                              ? "success"
                              : v === "FAILED"
                                ? "error"
                                : "processing"
                          }
                        >
                          {names[v] || v}
                        </Tag>
                        <Typography.Text type="secondary">
                          {r.stage}
                        </Typography.Text>
                      </Space>
                    ),
                  },
                  {
                    title: "导出 / 匹配 / 网站商品",
                    render: (_: unknown, r: Row) =>
                      `${r.exportedCount} / ${r.receivedCount} / ${r.requestedCount}`,
                  },
                ]}
                expandable={{
                  expandedRowRender: (r: Row) => (
                    <Space orientation="vertical" style={{ width: "100%" }}>
                      {r.errorNote && (
                        <Alert type="error" title={r.errorNote} />
                      )}
                      <span>
                        仓库：{r.warehouseName} ·{" "}
                        {r.triggerType === "SCHEDULED" ? "定时" : "手动"} ·{" "}
                        {r.finishedAt ? when(r.finishedAt) : "尚未完成"}
                      </span>
                      {r.sourceFileName && (
                        <span>原始文件：{r.sourceFileName}</span>
                      )}
                      {!!r.missingCodes?.length && (
                        <span style={{ overflowWrap: "anywhere" }}>
                          网站未匹配编码（最多50个）：
                          {r.missingCodes.join("、")}
                        </span>
                      )}
                    </Space>
                  ),
                }}
              />
              <Typography.Text type="secondary">
                同步实际库存、订单占有、销退仓、进货仓、采购在途和调拨在途六项数量。未匹配或原表库存整行空白显示暂无数据，不按
                0 处理。校验失败保留上次完整结果。
              </Typography.Text>
            </>
          )}
        </Space>
      </Drawer>
      {matches && <JushuitanMatches onClose={() => setMatches(false)} />}
    </>
  );
}
