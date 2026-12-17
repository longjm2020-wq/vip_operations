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
  Progress,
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
import { CopyableCode } from "./copyable-code";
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
            {
              title: "网站商品编码",
              dataIndex: "targetCode",
              width: 205,
              render: (v: string) => <CopyableCode value={v} label="商品编码" />,
            },
            {
              title: "聚水潭原始编码",
              dataIndex: "sourceSku",
              width: 230,
              render: (v: string) => <CopyableCode value={v} label="商品编码" />,
            },
            {
              title: "其它属性5",
              dataIndex: "mappedCode",
              width: 205,
              render: (v: string) => <CopyableCode value={v} label="条码" />,
            },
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
  const [stagePercent, setStagePercent] = useState(0);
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
    async (reason: string, stage = "本机同步未完成", runId?: string) => {
      try {
        await api("/inventory/jushuitan/local-failure", "POST", {
          ...(runId ? { runId } : {}),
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

  /** 执行纯本机 WebView2 聚水潭后台静默切仓、精确匹配导出与实时进度同步闭环。 */
  const syncLocally = useCallback(async () => {
    if (syncingRef.current) return;
    syncingRef.current = true;
    setSyncing(true);
    setWaitingLogin(false);
    setSyncError("");
    setStageNote("正在初始化本机同步任务…");
    setStagePercent(4);
    let runId: string | undefined;
    let lastStage = "准备本机同步";
    const pushProgress = (stage: string, percent: number, exportedCount = 0) => {
      const cleanStage = stage.trim() || lastStage;
      lastStage = cleanStage;
      setStageNote(cleanStage);
      if (percent > 0) setStagePercent(Math.min(99, percent));
      if (!runId) return;
      // 乐观更新本地同步记录首行，同时回写后端保持持久化一致
      queryClient.setQueryData(["jushuitan-inventory"], (old: Row | undefined) => {
        if (!old || !Array.isArray(old.runs)) return old;
        return {
          ...old,
          runs: old.runs.map((r: Row) =>
            r.id === runId
              ? {
                  ...r,
                  stage: cleanStage,
                  exportedCount: Math.max(Number(r.exportedCount ?? 0), exportedCount),
                }
              : r,
          ),
        };
      });
      void api("/inventory/jushuitan/local-run/progress", "POST", {
        runId,
        stage: cleanStage.slice(0, 78),
        exportedCount,
      }).catch(() => {});
    };
    try {
      try {
        const started = await api("/inventory/jushuitan/local-run/start", "POST", {
          triggerType: "MANUAL",
          stage: "拉取网站商品款号分组",
        });
        runId = (started.data as { runId?: string } | undefined)?.runId;
        await q.refetch();
      } catch {
        // 启动进度记录失败不阻断实际同步
      }

      pushProgress("拉取网站商品款号分组", 8, 0);
      const targetRes = await api("/inventory/jushuitan/local-targets");
      const { company, warehouse, styleGroups } = targetRes.data as {
        company: string;
        warehouse: string;
        styleGroups: string[][];
      };
      if (!styleGroups?.length) {
        throw new Error("网站尚无可查询的商品款号");
      }

      pushProgress(`连接本机聚水潭并准备切换「${warehouse}」`, 14, 0);
      const exported = await runLocalJushuitanExport(
        {
          company,
          warehouse,
          styleGroups,
        },
        ({ stage, percent, exportedCount }) => {
          if (stage) pushProgress(stage, percent, exportedCount);
        },
      );

      if (exported.status !== "OK" || !exported.files?.length) {
        const needsLogin = exported.status === "LOGIN_REQUIRED";
        const note =
          exported.note ||
          (needsLogin
            ? "请先在弹出的本机聚水潭窗口完成登录，完成后窗口将自动隐藏并在后台静默继续同步"
            : "本机后台静默同步未完成，请稍后重试");
        setStageNote("");
        setStagePercent(0);
        setSyncError(note);
        if (needsLogin) {
          setWaitingLogin(true);
        }
        message.warning(note);
        await recordFailure(
          note,
          needsLogin ? "待完成本机登录" : lastStage || "本机导出未完成",
          runId,
        );
        return;
      }

      const totalRows = exported.files.reduce(
        (sum, f) => sum + (f.expectedCount ?? 0),
        0,
      );
      pushProgress(
        `已捕获 ${exported.files.length} 份库存表，正在校验并发布入库`,
        92,
        totalRows,
      );
      const published = await api("/inventory/jushuitan/local-publish", "POST", {
        ...(runId ? { runId } : {}),
        triggerType: "MANUAL",
        files: exported.files,
      });
      const stats = published.data as {
        matched: number;
        total: number;
        exported: number;
      };
      setStagePercent(100);
      setStageNote("");
      message.success(
        `本机聚水潭同步完成：导出 ${stats.exported} 条，匹配网站商品 ${stats.matched} / ${stats.total}`,
      );
      await refresh();
    } catch (e) {
      const msg = (e as Error).message || "本机聚水潭同步未完成";
      setStageNote("");
      setStagePercent(0);
      setSyncError(msg);
      message.error(msg);
      await recordFailure(msg, lastStage || "本机同步未完成", runId);
    } finally {
      syncingRef.current = false;
      setSyncing(false);
    }
  }, [message, q, recordFailure, refresh]);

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
                  description={
                    stagePercent > 0 ? (
                      <Progress
                        percent={stagePercent}
                        size="small"
                        status="active"
                        style={{ marginTop: 4, marginBottom: 0 }}
                      />
                    ) : undefined
                  }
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
                          {r.missingCodes.map((code: string, idx: number) => (
                            <span key={`${code}:${idx}`}>
                              {idx > 0 ? "、" : ""}
                              <CopyableCode value={code} label="商品编码" />
                            </span>
                          ))}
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
