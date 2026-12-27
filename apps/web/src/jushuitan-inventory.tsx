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
  type LocalJstBatchMeta,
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
            {
              title: "虚拟库存数",
              render: (_: unknown, r: Row) =>
                r.quantities.virtualQty ?? "暂无数据",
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
  const [lastSyncResult, setLastSyncResult] = useState<{
    runId: string;
    matched: number;
    total: number;
    exported: number;
    unmatchedSiteCount: number;
    unmatchedSourceCount: number;
    countMismatchNote?: string;
    batchMeta?: LocalJstBatchMeta;
  } | null>(null);
  const [downloadingRunId, setDownloadingRunId] = useState<string | null>(null);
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

  /** 下载指定（或当前最新生效）聚水潭同步批次的完整未匹配明细 Excel 表格。 */
  const downloadUnmatchedWorkbook = useCallback(
    async (targetRunId?: string) => {
      const key = targetRunId || "__active__";
      if (downloadingRunId) return;
      setDownloadingRunId(key);
      try {
        const url = targetRunId
          ? `/api/v1/inventory/jushuitan/unmatched-export?runId=${encodeURIComponent(targetRunId)}`
          : "/api/v1/inventory/jushuitan/unmatched-export";
        const response = await fetch(url, {
          method: "GET",
          credentials: "include",
        });
        const contentType = response.headers.get("content-type") || "";
        if (
          !response.ok ||
          !contentType.includes(
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          )
        ) {
          const errBody = await response.json().catch(() => null);
          throw new Error(
            errBody?.error?.message || "生成未匹配明细表格失败，请稍后重试",
          );
        }
        const blob = await response.blob();
        const disposition = response.headers.get("content-disposition") || "";
        const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
        const fileName = utf8Match
          ? decodeURIComponent(utf8Match[1])
          : `聚水潭未匹配库存明细_${new Date().toISOString().slice(0, 10)}.xlsx`;
        const blobUrl = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = blobUrl;
        link.download = fileName;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
        const siteCount = Number(
          response.headers.get("x-site-unmatched-count") ?? 0,
        );
        const sourceCount = Number(
          response.headers.get("x-source-unmatched-count") ?? 0,
        );
        message.success(
          `已下载未匹配表格（网站未匹配 ${siteCount} 个，聚水潭未匹配 ${sourceCount} 条）`,
        );
      } catch (err) {
        message.error((err as Error).message || "下载未匹配表格失败");
      } finally {
        setDownloadingRunId(null);
      }
    },
    [downloadingRunId, message],
  );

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
    setLastSyncResult(null);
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
        ...(exported.batchMeta ? { batchMeta: exported.batchMeta } : {}),
      });
      const stats = published.data as {
        runId: string;
        matched: number;
        total: number;
        exported: number;
        unmatchedSiteCount?: number;
        unmatchedSourceCount?: number;
        countMismatchNote?: string;
        batchMeta?: LocalJstBatchMeta | null;
      };
      const unmatchedSiteCount =
        stats.unmatchedSiteCount ?? Math.max(0, stats.total - stats.matched);
      const unmatchedSourceCount = stats.unmatchedSourceCount ?? 0;
      const resolvedBatchMeta =
        stats.batchMeta ?? exported.batchMeta ?? undefined;
      setStagePercent(100);
      setStageNote("");
      setLastSyncResult({
        runId: stats.runId,
        matched: stats.matched,
        total: stats.total,
        exported: stats.exported,
        unmatchedSiteCount,
        unmatchedSourceCount,
        countMismatchNote: stats.countMismatchNote || undefined,
        batchMeta: resolvedBatchMeta,
      });
      const splitNote =
        resolvedBatchMeta?.splitCount && resolvedBatchMeta.splitCount > 0
          ? `，已分 ${resolvedBatchMeta.exportedBatches ?? exported.files.length} 批完成导出，含 ${resolvedBatchMeta.splitCount} 次自动拆批保护`
          : "";
      message.success(
        `本机同步已完成并发布：已匹配 ${stats.matched} / ${stats.total} 个网站商品` +
          (unmatchedSiteCount > 0 || unmatchedSourceCount > 0
            ? `（网站未匹配 ${unmatchedSiteCount}，聚水潭未匹配 ${unmatchedSourceCount}，可下载明细表${splitNote}）`
            : splitNote),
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
              {lastSyncResult && (
                <Alert
                  type="success"
                  showIcon
                  title={`同步完成并已发布库存：已匹配 ${lastSyncResult.matched} / ${lastSyncResult.total} 个网站商品`}
                  description={
                    <Space orientation="vertical" size={4} style={{ width: "100%" }}>
                      <span>
                        聚水潭导出 {lastSyncResult.exported} 条 · 网站未匹配{" "}
                        {lastSyncResult.unmatchedSiteCount} 个 · 聚水潭未匹配{" "}
                        {lastSyncResult.unmatchedSourceCount} 条
                        {lastSyncResult.batchMeta?.splitCount &&
                        lastSyncResult.batchMeta.splitCount > 0
                          ? ` · 已分 ${lastSyncResult.batchMeta.exportedBatches ?? 0} 批完成导出（含 ${lastSyncResult.batchMeta.splitCount} 次自动拆批保护）`
                          : ""}
                      </span>
                      {lastSyncResult.countMismatchNote && (
                        <Typography.Text type="secondary">
                          {lastSyncResult.countMismatchNote}
                        </Typography.Text>
                      )}
                    </Space>
                  }
                  action={
                    <Button
                      size="small"
                      type="primary"
                      icon={<DownloadOutlined />}
                      loading={downloadingRunId === lastSyncResult.runId}
                      onClick={() =>
                        void downloadUnmatchedWorkbook(lastSyncResult.runId)
                      }
                    >
                      下载未匹配表格
                    </Button>
                  }
                />
              )}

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
                        href="/downloads/xuti-setup.exe"
                        download="xuti-setup.exe"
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

              {(() => {
                const activeRun = Array.isArray(s.runs)
                  ? s.runs.find((r: Row) => r.id === s.activeRunId)
                  : undefined;
                const activeUnmatchedSite = activeRun
                  ? Math.max(
                      0,
                      Number(activeRun.requestedCount ?? 0) -
                        Number(activeRun.receivedCount ?? 0),
                    )
                  : 0;
                const activeUnmatchedSource = activeRun
                  ? Number(activeRun.unmatchedSourceCount ?? 0)
                  : 0;
                const activeUnmatchedTotal =
                  activeUnmatchedSite + activeUnmatchedSource;
                return (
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
                    <Button
                      icon={<DownloadOutlined />}
                      disabled={!s.activeRunId}
                      loading={downloadingRunId === "__active__"}
                      onClick={() => void downloadUnmatchedWorkbook()}
                    >
                      {activeUnmatchedTotal > 0
                        ? `下载未匹配表格（${activeUnmatchedTotal}）`
                        : "下载未匹配表格"}
                    </Button>
                    <Typography.Link href="/help?chapter=38-jushuitan-inventory.md">
                      同步说明
                    </Typography.Link>
                  </Space>
                );
              })()}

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
                  expandedRowRender: (r: Row) => {
                    const siteUnmatched = Math.max(
                      0,
                      Number(r.requestedCount ?? 0) -
                        Number(r.receivedCount ?? 0),
                    );
                    const sourceUnmatched = Number(
                      r.unmatchedSourceCount ?? 0,
                    );
                    return (
                      <Space orientation="vertical" style={{ width: "100%" }}>
                        {r.errorNote && (
                          <Alert type="error" title={r.errorNote} />
                        )}
                        {r.countMismatchNote && (
                          <Alert
                            type="info"
                            showIcon
                            title={r.countMismatchNote}
                          />
                        )}
                        <span>
                          仓库：{r.warehouseName} ·{" "}
                          {r.triggerType === "SCHEDULED" ? "定时" : "手动"} ·{" "}
                          {r.finishedAt ? when(r.finishedAt) : "尚未完成"}
                        </span>
                        {r.sourceFileName && (
                          <span>原始文件：{r.sourceFileName}</span>
                        )}
                        {r.status === "COMPLETE" && (
                          <Space wrap align="center">
                            <Typography.Text type="secondary">
                              网站未匹配 {siteUnmatched} 个 · 聚水潭未匹配{" "}
                              {sourceUnmatched} 条
                            </Typography.Text>
                            <Button
                              size="small"
                              icon={<DownloadOutlined />}
                              loading={downloadingRunId === r.id}
                              onClick={() =>
                                void downloadUnmatchedWorkbook(String(r.id))
                              }
                            >
                              下载本次未匹配表格
                            </Button>
                          </Space>
                        )}
                        {!!r.missingCodes?.length && (
                          <span style={{ overflowWrap: "anywhere" }}>
                            网站未匹配编码预览（最多50个，完整清单请下载表格）：
                            {r.missingCodes.map((code: string, idx: number) => (
                              <span key={`${code}:${idx}`}>
                                {idx > 0 ? "、" : ""}
                                <CopyableCode value={code} label="商品编码" />
                              </span>
                            ))}
                          </span>
                        )}
                      </Space>
                    );
                  },
                }}
              />
              <Typography.Text type="secondary">
                同步实际库存、订单占有、销退仓、进货仓、采购在途和调拨在途六项数量。能匹配上的商品优先发布库存，未匹配或原表整行空白显示暂无数据（不按
                0 处理），并支持一键下载完整未匹配 Excel 核对表。
              </Typography.Text>
            </>
          )}
        </Space>
      </Drawer>
      {matches && <JushuitanMatches onClose={() => setMatches(false)} />}
    </>
  );
}
