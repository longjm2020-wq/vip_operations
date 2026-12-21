import { useEffect, useRef, useState } from "react";
import { Alert, Button, Modal, Progress, Space, Tag } from "antd";
import type { CompetitorBrand } from "../../../packages/contracts/src/competitor-analysis";
import { localCollectorUrl } from "../../../packages/contracts/src/competitor-local";
import {
  LocalCompetitorRun,
  createLocalCollectorRequester,
  detectLocalCollector,
  type LocalCollectorConnection,
} from "./competitor-local-run";
import { getExtensionInstallOption } from "./browser-extension-client";
import { isDesktopClient } from "./desktop-client";
import { api } from "./api";
import { CompetitorBrandPicker } from "./competitor-brand-picker";
import { CompetitorBrandBinding } from "./competitor-brand-binding";

export function CompetitorLocalUpdate({
  open,
  brands,
  selectedBrandIds,
  onBrandChange,
  onClose,
  onSaved,
}: {
  open: boolean;
  brands: CompetitorBrand[];
  selectedBrandIds: string[];
  onBrandChange: (ids: string[]) => void;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [, render] = useState(0);
  const [connection, setConnection] = useState<LocalCollectorConnection | null>(
    null,
  ),
    [checking, setChecking] = useState(false),
    [error, setError] = useState("");
  const runRef = useRef<LocalCompetitorRun | null>(null);
  const alive = useRef(true),
    savedRef = useRef(onSaved);
  savedRef.current = onSaved;
  const run = runRef.current;
  const connected = !!connection;
  const inDesktop = isDesktopClient();
  const installOption = getExtensionInstallOption();
  const selectionLocked = !!run && !run.done && !run.stopped;
  const selectedBrands = brands.filter((b) => selectedBrandIds.includes(b.id));
  async function detect() {
    setChecking(true);
    setError("");
    try {
      const nextConnection = await detectLocalCollector();
      setConnection(nextConnection);
    } catch (e) {
      setConnection(null);
      setError((e as Error).message);
    } finally {
      setChecking(false);
    }
  }
  useEffect(() => {
    if (open) void detect();
  }, [open]);
  useEffect(() => {
    alive.current = true;
    const warn = (e: BeforeUnloadEvent) => {
      if (runRef.current?.running) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      alive.current = false;
      runRef.current?.stop();
      window.removeEventListener("beforeunload", warn);
    };
  }, []);
  async function start() {
    if (selectionLocked || !selectedBrands.length || invalid.length || !connection)
      return;
    setError("");
    const next = new LocalCompetitorRun(selectedBrands, {
      request: createLocalCollectorRequester(connection.channel),
      save: (path, body, key) => api(path, "POST", body, key),
      changed: () => {
        if (alive.current) render((n) => n + 1);
      },
      saved: () => savedRef.current(),
    });
    runRef.current = next;
    await next.start();
  }
  const invalid = selectedBrands.filter(
    (b) => !b.brandSn || !localCollectorUrl(b.searchUrl),
  );
  return (
    <Modal
      title="本机更新竞品数据"
      open={open}
      width={720}
      onCancel={() => {
        if (!run?.running) onClose();
      }}
      maskClosable={false}
      styles={{
        body: { maxHeight: "calc(100dvh - 260px)", overflowY: "auto" },
      }}
      footer={
        <Space wrap>
          <Button disabled={run?.running} onClick={onClose}>
            关闭
          </Button>
          {run && !run.done && !run.stopped && (
            <Button
              onClick={() => void run.focus().catch((e) => setError(e.message))}
            >
              查看采集页面
            </Button>
          )}
          {run?.running ? (
            <Button onClick={() => run.pause()}>暂停更新</Button>
          ) : run && !run.done && !run.stopped ? (
            <>
              <Button onClick={() => run.stop()}>停止本次更新</Button>
              <Button
                type="primary"
                disabled={!connected}
                onClick={() => void run.start()}
              >
                继续更新
              </Button>
            </>
          ) : (
            <Button
              type="primary"
              disabled={
                !connected || !!invalid.length || !selectedBrands.length
              }
              onClick={() => void start()}
            >
              {run?.done ? "重新更新" : "开始本机更新"}
            </Button>
          )}
        </Space>
      }
    >
      <Alert
        type="info"
        showIcon
        title="更新期间保持浏览器和本页打开"
        description={
          inDesktop
            ? "小序桌面端内置本地浏览器可直接执行本机采集，无需安装扩展。每个品牌采集公开销量榜前50款，再逐款核对规格参数并自动保存；登录和验证在弹出的本地采集窗口完成，切走或刷新本页会中断任务，已保存的数据保留。"
            : "每个品牌采集公开销量榜前50款，再逐款核对规格参数并自动保存。登录和验证在本机唯品会页面完成；切走或刷新本页会中断任务，已保存的数据保留。"
        }
      />
      <CompetitorBrandPicker
        brands={brands}
        value={
          selectionLocked ? run.rows.map((r) => r.brand.id) : selectedBrandIds
        }
        onChange={onBrandChange}
        disabled={selectionLocked}
      />
      <p className="competitor-muted">
        {selectionLocked
          ? "本次采集品牌已锁定；如需更换，请先停止本次更新。"
          : "仅更新勾选品牌，可单选或多选。"}
      </p>
      <div style={{ margin: "14px 0" }}>
        <Space wrap>
          <Tag color={connection ? "success" : "warning"}>
            {connection ? connection.label : "本机采集助手未连接"}
          </Tag>
          <Button
            loading={checking}
            disabled={run?.running}
            onClick={() => void detect()}
          >
            检测连接
          </Button>
          {inDesktop ? (
            <Button href="/downloads/xuti-setup.exe" download="xuti-setup.exe">
              更新小序桌面端
            </Button>
          ) : (
            <>
              <Button href="/downloads/xuti-setup.exe" download="xuti-setup.exe">
                下载小序桌面端（内置浏览器）
              </Button>
              <Button
                href="/downloads/xuti-browser-extension.zip"
                download="xuti-browser-extension.zip"
              >
                下载小序浏览器助手
              </Button>
              {installOption.isStore && (
                <Button
                  href={installOption.href}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {installOption.label}
                </Button>
              )}
              <Button
                href="/api/v1/analytics/competitors/local-extension"
                download="xuti-vip-local-collector.zip"
              >
                下载采集助手
              </Button>
            </>
          )}
        </Space>
      </div>
      {!connected && (
        <div>
          {inDesktop ? (
            <p>
              当前小序桌面端版本暂不支持内置本地浏览器竞品采集，请下载并更新至最新版小序桌面端后重新打开本页，即可免安装扩展直接采集。
            </p>
          ) : (
            <>
              <p>
                方式一（免扩展推荐）：下载并打开「小序桌面端」，在桌面端内置本地浏览器中打开竞品分析即可直接采集，并自动复用本机桌面端唯品会登录状态。
              </p>
              <p>
                方式二（Chrome / Edge 浏览器）：安装「XUTI 小序浏览器助手」（1.0.2+），或下载「采集助手」解压并在浏览器「扩展程序 → 管理扩展」打开开发者模式加载含 manifest.json 的文件夹，随后刷新本页。
              </p>
              <p>
                上述通道均只在本经营系统及唯品会公开商品、登录页面运行，唯品会登录状态留在本机；回传内容仅限公开商品榜单、价格、图片链接和规格参数。
              </p>
            </>
          )}
        </div>
      )}
      {open && !selectionLocked && !!invalid.length && (
        <CompetitorBrandBinding brands={invalid} onSaved={onSaved} />
      )}
      <p>
        本次品牌：
        {(run && !run.done && !run.stopped
          ? run.rows.map((r) => r.brand)
          : selectedBrands
        )
          .map((b) => b.name)
          .join("、")}
      </p>
      {(run?.error || error) && (
        <Alert
          type="warning"
          showIcon
          title={run?.error || error}
          description="在采集页按唯品会提示处理后返回继续；无法访问时停止本次更新。已成功回传的数据不会丢失。"
        />
      )}
      {run?.rows.map((row) => (
        <div
          key={row.brand.id}
          style={{ padding: "12px 0", borderBottom: "1px solid var(--app-border)" }}
        >
          <Space>
            <strong>{row.brand.name}</strong>
            <Tag
              color={
                row.status === "已完成"
                  ? "success"
                  : row.status === "已暂停"
                    ? "warning"
                    : "default"
              }
            >
              {row.status}
            </Tag>
          </Space>
          <Progress
            aria-label={`${row.brand.name}本机采集进度`}
            percent={
              row.captured
                ? Math.floor(50 + (50 * row.details) / row.captured)
                : 0
            }
            size="small"
          />
          <div>
            已保存榜单 {row.captured} 款 · 本次详情 {row.details} /{" "}
            {row.captured || 50} 款
          </div>
          <small>{row.note}</small>
        </div>
      ))}
      {run?.done && (
        <Alert type="success" showIcon title="本次所有品牌已更新并保存" />
      )}
    </Modal>
  );
}
