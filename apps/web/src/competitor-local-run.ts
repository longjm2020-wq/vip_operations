import type {
  CompetitorBrand,
  CompetitorProduct,
} from "../../../packages/contracts/src/competitor-analysis.js";
import {
  localCollectorVersion,
  localDetailImport,
  localListImport,
  type LocalCaptureReply,
} from "../../../packages/contracts/src/competitor-local.js";
import {
  canCollectCompetitorLocally,
  desktopCompetitorCollectorRequest,
  isDesktopClient,
} from "./desktop-client.js";
import {
  extensionCompetitorCollectorRequest,
  isBrowserExtensionDetected,
  pingBrowserExtension,
} from "./browser-extension-client.js";

export type LocalCommand = "PING" | "NAVIGATE" | "READ" | "FOCUS" | "RELEASE";
export type LocalCollectorChannel =
  | "desktop"
  | "xuti-extension"
  | "legacy-extension";
export type LocalCollectorConnection = {
  channel: LocalCollectorChannel;
  label: string;
  version?: string;
};

export function createLocalCollectorRequester(channel: LocalCollectorChannel) {
  if (channel === "desktop") return desktopCompetitorCollectorRequest;
  if (channel === "xuti-extension") return extensionCompetitorCollectorRequest;
  return localCollectorRequest;
}

/**
 * 按优先级自动检测本机竞品采集通道：
 * 1. 小序桌面端内置本地浏览器（WebView2）；
 * 2. Chrome/Edge 统一「XUTI 小序浏览器助手」扩展（v1.0.2+）；
 * 3. 原独立「衣序 · 唯品会本机采集助手」扩展（向后兼容）。
 */
export async function detectLocalCollector(): Promise<LocalCollectorConnection> {
  if (isDesktopClient()) {
    if (!canCollectCompetitorLocally()) {
      throw Error(
        "当前小序桌面端版本较旧，请下载并更新最新版桌面端以使用内置本地浏览器采集",
      );
    }
    const result = await desktopCompetitorCollectorRequest(
      "PING",
      crypto.randomUUID(),
    );
    return {
      channel: "desktop",
      label: "内置本地浏览器已就绪",
      version: typeof result?.version === "string" ? result.version : undefined,
    };
  }

  if (isBrowserExtensionDetected()) {
    try {
      const info = await pingBrowserExtension();
      if (info.capabilities?.includes("competitor-collector-v1")) {
        const result = await extensionCompetitorCollectorRequest(
          "PING",
          crypto.randomUUID(),
        );
        return {
          channel: "xuti-extension",
          label: "小序浏览器助手已连接",
          version:
            typeof result?.version === "string"
              ? result.version
              : info.version,
        };
      }
    } catch {
      // 若统一扩展握手失败，继续检测旧版独立采集助手
    }
    try {
      const legacy = await localCollectorRequest("PING", crypto.randomUUID());
      if (legacy.version !== localCollectorVersion) {
        throw Error("采集助手版本已更新，请重新下载并在扩展管理页重新加载");
      }
      return {
        channel: "legacy-extension",
        label: "本机采集助手已连接",
        version: legacy.version,
      };
    } catch {
      throw Error(
        "当前「XUTI 小序浏览器助手」版本较旧，请更新扩展至 1.0.2 及以上版本并刷新本页，或使用小序桌面端内置本地浏览器",
      );
    }
  }

  const result = await localCollectorRequest("PING", crypto.randomUUID());
  if (result.version !== localCollectorVersion) {
    throw Error("采集助手版本已更新，请重新下载并在扩展管理页重新加载");
  }
  return {
    channel: "legacy-extension",
    label: "本机采集助手已连接",
    version: result.version,
  };
}
export function localCollectorRequest(
  cmd: LocalCommand,
  runId: string,
  url?: string,
): Promise<any> {
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      window.removeEventListener("message", receive);
    };
    const receive = (event: MessageEvent) => {
      if (
        event.source !== window ||
        event.origin !== location.origin ||
        event.data?.channel !== "XUTI_LOCAL_RESPONSE" ||
        event.data.v !== 1 ||
        event.data.id !== id
      )
        return;
      cleanup();
      if (event.data.reply?.ok === true) resolve(event.data.reply.data);
      else reject(Error(event.data.reply?.error || "采集助手响应无效"));
    };
    const timer = window.setTimeout(() => {
      cleanup();
      reject(Error("未连接本机采集助手，请安装后刷新经营系统页面再检测"));
    }, 6000);
    window.addEventListener("message", receive);
    window.postMessage(
      { channel: "XUTI_LOCAL_REQUEST", v: 1, id, cmd, runId, url },
      location.origin,
    );
  });
}

export type LocalBrandProgress = {
  brand: CompetitorBrand;
  status: "待采集" | "采集中" | "已暂停" | "已停止" | "已完成";
  captured: number;
  details: number;
  note: string;
};
type Dependencies = {
  request: (cmd: LocalCommand, runId: string, url?: string) => Promise<any>;
  save: (path: string, body: unknown, key: string) => Promise<any>;
  changed: () => void;
  saved: () => void;
  delay?: (ms: number) => Promise<void>;
};

export class LocalCompetitorRun {
  readonly id = crypto.randomUUID();
  readonly rows: LocalBrandProgress[];
  running = false;
  stopped = false;
  done = false;
  error = "";
  private index = 0;
  private productIndex = 0;
  private products: CompetitorProduct[] = [];
  private snapshotId = "";
  private pending: { path: string; body: unknown; key: string } | null = null;
  private pauseRequested = false;
  constructor(
    brands: CompetitorBrand[],
    private deps: Dependencies,
  ) {
    this.rows = brands.map((brand) => ({
      brand,
      status: "待采集",
      captured: 0,
      details: 0,
      note: "",
    }));
  }
  private async delay(ms: number) {
    await (this.deps.delay || ((n) => new Promise((r) => setTimeout(r, n))))(
      ms,
    );
    this.check();
  }
  private check() {
    if (this.stopped) throw Error("本机更新已停止，已保存的数据保留");
    if (this.pauseRequested) throw Error("本机更新已暂停，已保存的数据保留");
  }
  pause() {
    this.pauseRequested = true;
  }
  stop() {
    this.stopped = true;
    void this.deps.request("RELEASE", this.id).catch(() => {});
    if (!this.running) {
      this.rows
        .filter((r) => r.status !== "已完成")
        .forEach((r) => {
          r.status = "已停止";
        });
      this.deps.changed();
    }
  }
  focus() {
    return this.deps.request("FOCUS", this.id);
  }
  private async collect(url: string) {
    this.check();
    await this.deps.request("NAVIGATE", this.id, url);
    await this.delay(2200);
    let lastNote = "页面尚未取得有效商品，请在采集页检查登录、验证或网络状态";
    let shorterList: unknown;
    let stableCount = 0,
      priorLength = 0;
    for (let attempt = 0; attempt < 20; attempt++) {
      this.check();
      const result: LocalCaptureReply = await this.deps.request(
        "READ",
        this.id,
      );
      this.check();
      if (["LOGIN", "VERIFY", "ERROR"].includes(result.status))
        throw Error(result.note || "唯品会要求处理后继续");
      if (result.status === "READY") {
        const value = result.data as { kind: string; products: unknown[] };
        if (
          value?.kind === "DETAILS" ||
          (value?.kind === "LIST" && value.products?.length >= 50)
        )
          return value;
        if (value?.kind === "LIST" && value.products?.length > 0) {
          stableCount =
            value.products.length === priorLength ? stableCount + 1 : 0;
          priorLength = value.products.length;
          shorterList = value;
          // Allow normal lazy loading to settle before accepting fewer than fifty.
          if (stableCount >= 5) return shorterList;
        }
      }
      if (result.note) lastNote = result.note;
      await this.delay(1000);
    }
    throw Error(lastNote + "；未用空数据覆盖样本");
  }
  private async write(path: string, body: unknown) {
    this.check();
    this.pending ||= { path, body, key: crypto.randomUUID() };
    const p = this.pending;
    const result = await this.deps.save(p.path, p.body, p.key);
    this.pending = null;
    this.deps.saved();
    return result.data;
  }
  async start() {
    if (this.running || this.stopped || this.done) return;
    this.running = true;
    this.pauseRequested = false;
    this.error = "";
    this.deps.changed();
    try {
      await this.deps.request("PING", this.id);
      for (; this.index < this.rows.length; this.index++) {
        const row = this.rows[this.index];
        this.check();
        row.status = "采集中";
        if (!this.snapshotId) {
          row.note = "读取并保存公开销量榜";
          this.deps.changed();
          const body =
            this.pending?.body ||
            localListImport(await this.collect(row.brand.searchUrl), row.brand);
          const saved = await this.write(
            "/analytics/competitors/imports",
            body,
          );
          this.snapshotId = String(saved.id);
          this.products = (body as ReturnType<typeof localListImport>).products;
          row.captured = saved.count;
          this.deps.changed();
        }
        for (; this.productIndex < this.products.length; this.productIndex++) {
          this.check();
          const product = this.products[this.productIndex];
          row.note = `核对第 ${this.productIndex + 1} / ${this.products.length} 款规格参数`;
          this.deps.changed();
          const body =
            this.pending?.body ||
            localDetailImport(
              await this.collect(product.productUrl),
              row.brand,
              this.snapshotId,
              product.productUrl,
            );
          const saved = await this.write(
            "/analytics/competitors/details",
            body,
          );
          if (saved.count !== 1 || saved.unmatched)
            throw Error("商品未匹配本次榜单，请停止后重新更新");
          row.details++;
          this.deps.changed();
        }
        row.status = "已完成";
        row.note = "榜单和本次详情已保存，公开页面未提供的材质保留为空";
        this.products = [];
        this.productIndex = 0;
        this.snapshotId = "";
        this.deps.changed();
      }
      this.done = true;
      await this.deps.request("RELEASE", this.id).catch(() => {});
    } catch (error) {
      this.error = error instanceof Error ? error.message : "本机更新未完成";
      const row = this.rows[this.index];
      if (row) {
        row.status = this.stopped ? "已停止" : "已暂停";
        row.note = this.error;
      }
      if (this.stopped)
        this.rows
          .filter((r) => r.status === "待采集")
          .forEach((r) => {
            r.status = "已停止";
          });
    } finally {
      this.running = false;
      this.deps.changed();
    }
  }
}
