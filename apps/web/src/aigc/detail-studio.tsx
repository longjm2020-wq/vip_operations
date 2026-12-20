/**
 * 极简三步「电商详情页工作室」：
 * 1. 选款填料（直连商品档案一键导入 + 平台预设 + 图文分层开关）
 * 2. 编排与底图（并发底图生成进度 + 单模块状态点与独立重绘）
 * 3. 排版与导出（手机长图沉浸预演 + 0 元秒改商业样式与文字 + 平台切片 ZIP 下载）
 */
import { useEffect, useMemo, useState } from "react";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Collapse,
  Dropdown,
  Empty,
  Form,
  Input,
  Progress,
  Segmented,
  Select,
  Space,
  Tooltip,
} from "antd";
import {
  ArrowRightOutlined,
  DeleteOutlined,
  DownloadOutlined,
  PlusOutlined,
  ReloadOutlined,
  SaveOutlined,
  SearchOutlined,
} from "@ant-design/icons";
import { AssetInput } from "./components";
import { assetUrl, studioApi, stateText, type Item } from "./api";
import "./detail-studio.css";

export interface DetailStudioProps {
  initial: Item;
  catalog: Item;
  status: Item;
  tasks: Item[];
  refresh: () => void;
  onDirty: (value: boolean) => void;
}

type StudioStep = "setup" | "generate" | "compose";

const PLATFORM_OPTIONS = [
  {
    value: "taobao",
    label: "淘宝 / 天猫",
    desc: "详情 750px 自动切片 · 主图 800",
    ratios: { detail_page: "3:4", main_image: "1:1" },
  },
  {
    value: "vipshop",
    label: "唯品会",
    desc: "详情 790px · 主图 3:4",
    ratios: { detail_page: "3:4", main_image: "3:4" },
  },
  {
    value: "douyin",
    label: "抖音电商",
    desc: "详情 1080px · 主图 1080",
    ratios: { detail_page: "9:16", main_image: "1:1" },
  },
  {
    value: "xiaohongshu",
    label: "小红书",
    desc: "3:4 高清图文组 1242px",
    ratios: { detail_page: "3:4", main_image: "3:4" },
  },
] as const;

const THEME_OPTIONS = [
  { value: "editorial_light", label: "杂志轻奢白", bg: "#F7F5F2", fg: "#18181B" },
  { value: "editorial_dark", label: "秀场深空暗", bg: "#111216", fg: "#F4F4F5" },
  { value: "minimal_luxury", label: "极简画册", bg: "#FBF9F6", fg: "#7C5F42" },
  { value: "promo_bold", label: "转化大促", bg: "#FFFFFF", fg: "#B45309" },
] as const;

const PURE_DATA_TYPES = new Set(["material", "size", "fitting"]);
const RUNNING_STATUSES = new Set(["pending", "inflight", "submitted"]);

function latestJobForModule(jobs: Item[], moduleId: string): Item | undefined {
  return jobs
    .filter((j) => j.moduleId === moduleId)
    .sort((a, b) =>
      String(b.completedAt || b.createdAt || "").localeCompare(
        String(a.completedAt || a.createdAt || ""),
      ),
    )[0];
}

export function DetailStudio({
  initial,
  catalog,
  status,
  refresh,
  onDirty,
}: DetailStudioProps) {
  const { message } = App.useApp();
  const [draft, setDraft] = useState<Item>(() => ({
    ...initial,
    renderMode: initial.renderMode || "layered",
    platformPreset: initial.platformPreset || "taobao",
  }));
  const [step, setStep] = useState<StudioStep>(() =>
    initial.modules?.some((m: Item) => m.composedAssetId)
      ? "compose"
      : initial.modules?.length
        ? "generate"
        : "setup",
  );
  const [outputs, setOutputs] = useState<Item[]>(initial.jobs || []);
  const [selectedModuleId, setSelectedModuleId] = useState<string>(
    initial.modules?.[0]?.id || "",
  );
  const [previewMode, setPreviewMode] = useState<"composed" | "raw">("composed");
  const [globalTheme, setGlobalTheme] = useState<string>("editorial_light");
  const [busy, setBusy] = useState("");
  const [compiled, setCompiled] = useState<Item>();
  const [archiveQuery, setArchiveQuery] = useState("");
  const [archiveResults, setArchiveResults] = useState<Item[]>([]);
  const [archiveLoading, setArchiveLoading] = useState(false);
  const [qaResult, setQaResult] = useState<{
    summary: { total: number; pass: number; warn: number; fail: number; avgScore: number };
    items: Record<string, { score: number; grade: "pass" | "warn" | "fail"; summary: string; checks: Array<{ key: string; label: string; status: "pass" | "warn" | "fail"; detail: string; metric?: string }> }>;
  }>();
  const [qaOnlyIssues, setQaOnlyIssues] = useState(false);

  const patch = (values: Item) => {
    setDraft((prev: Item) => ({ ...prev, ...values }));
    onDirty(true);
  };

  useEffect(() => {
    let alive = true;
    const timer = setInterval(() => {
      if (document.hidden) return;
      void studioApi(`/detail-projects/${initial.id}`)
        .then((p) => {
          if (alive) setOutputs(p.jobs || []);
        })
        .catch(() => {});
    }, 5000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [initial.id]);

  const modules: Item[] = useMemo(() => draft.modules || [], [draft.modules]);
  const enabledModules = useMemo(
    () => modules.filter((m) => m.enabled !== false),
    [modules],
  );
  const selectedModule =
    modules.find((m) => m.id === selectedModuleId) ||
    enabledModules[0] ||
    modules[0];

  useEffect(() => {
    if (!selectedModuleId && modules[0]?.id) {
      setSelectedModuleId(modules[0].id);
    }
  }, [modules, selectedModuleId]);

  const imageModels: Item[] = catalog.image?.models || catalog.image || [];
  const imageModel = Array.isArray(imageModels)
    ? imageModels.find((m) => m.id === draft.imageModelId)
    : undefined;

  const stats = useMemo(() => {
    let done = 0;
    let running = 0;
    let failed = 0;
    let dataCards = 0;
    for (const mod of enabledModules) {
      const job = latestJobForModule(outputs, mod.id);
      if (draft.renderMode === "layered" && PURE_DATA_TYPES.has(mod.type) && !job) {
        dataCards++;
        done++;
      } else if (job?.status === "done" && job.outputAssetId) {
        done++;
      } else if (job && RUNNING_STATUSES.has(job.status)) {
        running++;
      } else if (job && ["failed", "uncertain"].includes(job.status)) {
        failed++;
      }
    }
    const total = enabledModules.length;
    const pct = total ? Math.round((done / total) * 100) : 0;
    return { done, running, failed, dataCards, total, pct };
  }, [draft.renderMode, enabledModules, outputs]);

  const save = async (nextDraft = draft) => {
    const value = await studioApi(
      `/detail-projects/${nextDraft.id}`,
      "PATCH",
      nextDraft,
    );
    setDraft(value);
    setOutputs(value.jobs || []);
    onDirty(false);
    refresh();
    return value;
  };

  const runAction = async (
    action: string,
    input: Item = {},
    successText?: string,
  ) => {
    setBusy(action);
    try {
      await save();
      const result = await studioApi(
        `/detail-projects/${draft.id}/${action}`,
        "POST",
        input,
      );
      if (action === "compile") {
        setCompiled(result);
      } else if (action === "compose") {
        setDraft(result.project);
        setOutputs(result.project.jobs || []);
        setPreviewMode("composed");
      } else if (
        ["plan", "restore", "analyze-template", "versions"].includes(action)
      ) {
        const updated = await studioApi(`/detail-projects/${draft.id}`);
        setDraft(updated);
      } else if (action === "generate") {
        const updated = await studioApi(`/detail-projects/${draft.id}`);
        setOutputs(updated.jobs || []);
      }
      if (successText) message.success(successText);
      refresh();
      return result;
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "操作未完成");
      return undefined;
    } finally {
      setBusy("");
    }
  };

  const searchArchive = async () => {
    setArchiveLoading(true);
    try {
      const list = await studioApi(
        `/detail-projects/archive-products?q=${encodeURIComponent(archiveQuery.trim())}`,
      );
      setArchiveResults(Array.isArray(list) ? list : []);
      if (!list?.length) message.info("未找到匹配的档案款号");
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "查询商品档案失败");
    } finally {
      setArchiveLoading(false);
    }
  };

  const importProduct = async (productId: string) => {
    setBusy(`import-${productId}`);
    try {
      await save();
      const updated = await studioApi(
        `/detail-projects/${draft.id}/import-product`,
        "POST",
        { productId },
      );
      setDraft(updated);
      setOutputs(updated.jobs || []);
      setArchiveResults([]);
      onDirty(false);
      message.success("已导入商品资料、实拍图与自动模块规划");
      refresh();
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "导入款号失败");
    } finally {
      setBusy("");
    }
  };

  const patchModule = (moduleId: string, updater: (m: Item) => Item) => {
    patch({
      modules: modules.map((m) => (m.id === moduleId ? updater(m) : m)),
    });
  };

  const goPlanAndGenerate = async () => {
    setBusy("plan-go");
    try {
      await save();
      const planned = await studioApi(`/detail-projects/${draft.id}/plan`, "POST", {});
      setDraft(planned);
      if (planned.modules?.[0]?.id && !selectedModuleId) {
        setSelectedModuleId(planned.modules[0].id);
      }
      setStep("generate");
      message.success("已完成模块策划，可一键并发生成底图");
      refresh();
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "策划失败");
    } finally {
      setBusy("");
    }
  };

  const runQa = async () => {
    setBusy("qa");
    try {
      await save();
      const res = await studioApi(`/detail-projects/${draft.id}/qa`, "POST", {});
      setQaResult(res);
      if (res?.summary?.fail > 0 || res?.summary?.warn > 0) {
        message.warning(
          `质检完成：均分 ${res.summary.avgScore}，发现 ${(res.summary.warn || 0) + (res.summary.fail || 0)} 屏待处理`,
        );
      } else {
        message.success(`质检完成：全部 ${res.summary.total} 屏通过（均分 ${res.summary.avgScore}）`);
      }
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "自动质检失败");
    } finally {
      setBusy("");
    }
  };

  const exportZip = (platform: string) => {
    window.open(
      `/api/v1/aigc/detail-projects/${encodeURIComponent(draft.id)}/export-zip?platform=${encodeURIComponent(platform)}`,
      "_blank",
      "noopener,noreferrer",
    );
  };

  const selectedJob = selectedModule
    ? latestJobForModule(outputs, selectedModule.id)
    : undefined;
  const selectedRawAsset =
    selectedJob?.status === "done" ? selectedJob.outputAssetId : undefined;
  const selectedPreviewAsset =
    previewMode === "composed"
      ? selectedModule?.composedAssetId || selectedRawAsset
      : selectedRawAsset || selectedModule?.composedAssetId;

  const primaryAction =
    step === "setup" ? (
      <Button
        type="primary"
        icon={<ArrowRightOutlined />}
        loading={busy === "plan-go"}
        onClick={() => void goPlanAndGenerate()}
      >
        策划并进入下一步
      </Button>
    ) : step === "generate" ? (
      <Space size={8}>
        <Button
          size="small"
          loading={busy === "qa"}
          disabled={!enabledModules.length}
          onClick={() => void runQa()}
        >
          自动质检
        </Button>
        <Button
          type="primary"
          loading={busy === "generate"}
          disabled={!imageModel?.configured || !enabledModules.length}
          onClick={() =>
            void runAction("generate", {}, "已并发提交底图生成队列（最多 4 路并行）")
          }
        >
          一键生成底图
        </Button>
        <Button
          icon={<ArrowRightOutlined />}
          onClick={() => setStep("compose")}
        >
          去排版导出
        </Button>
      </Space>
    ) : (
      <Space size={8}>
        <Button
          loading={busy === "qa"}
          disabled={!enabledModules.length}
          onClick={() => void runQa()}
        >
          自动质检
        </Button>
        <Button
          loading={busy === "compose"}
          onClick={() =>
            void runAction(
              "compose",
              { theme: globalTheme },
              "已免费刷新全部模块排版",
            )
          }
        >
          刷新排版（免费）
        </Button>
        <Dropdown
          menu={{
            items: [
              { key: "taobao", label: "淘宝 / 天猫（750px 自动切片）" },
              { key: "vipshop", label: "唯品会（790px + 主图 3:4）" },
              { key: "douyin", label: "抖音电商（1080px 高清）" },
              { key: "xiaohongshu", label: "小红书（3:4 图组）" },
              { key: "original", label: "原图 + 可编辑图层包" },
            ],
            onClick: ({ key }) => exportZip(key),
          }}
        >
          <Button type="primary" icon={<DownloadOutlined />}>
            导出平台切片包
          </Button>
        </Dropdown>
      </Space>
    );

  return (
    <div className="dst-root">
      <div className="dst-topbar">
        <div className="dst-steps" role="tablist" aria-label="详情页制作步骤">
          {(
            [
              ["setup", "1", "选款填料"],
              ["generate", "2", "编排与底图"],
              ["compose", "3", "排版与导出"],
            ] as const
          ).map(([key, idx, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={step === key}
              className={`dst-step-btn${step === key ? " is-active" : ""}`}
              onClick={() => setStep(key)}
            >
              <span className="dst-step-index">{idx}</span>
              <span>{label}</span>
            </button>
          ))}
        </div>

        <div className="dst-topbar-actions">
          <Select
            size="small"
            placeholder="历史版本"
            style={{ width: 148 }}
            value={null}
            options={(draft.versions || []).map((v: Item) => ({
              value: v.version,
              label: `版本 ${v.version} · ${v.reason || "快照"}`,
            }))}
            onChange={(version) => void runAction("restore", { version }, "已恢复历史版本")}
          />
          <Button
            size="small"
            icon={<SaveOutlined />}
            loading={busy === "save"}
            onClick={async () => {
              setBusy("save");
              try {
                await save();
                message.success("项目已保存");
              } catch (e: unknown) {
                message.error(e instanceof Error ? e.message : "保存失败");
              } finally {
                setBusy("");
              }
            }}
          >
            保存
          </Button>
          {primaryAction}
        </div>
      </div>

      {!status.image && (
        <Alert
          type="info"
          showIcon
          title="图像模型尚未配置，仍可先导入商品档案、编排模块并免费预览矢量数据卡排版。"
        />
      )}

      {step === "setup" && (
        <div className="dst-setup-grid">
          <section className="dst-card">
            <div className="dst-card-head">
              <h3>商品档案直连与基础资料</h3>
              <span>{draft.productArchive?.styleNo ? `已关联款号 ${draft.productArchive.styleNo}` : "支持搜索款号一键回填"}</span>
            </div>

            <div className="dst-archive-bar">
              <Input
                value={archiveQuery}
                prefix={<SearchOutlined />}
                placeholder="输入款号或品名从商品档案导入"
                allowClear
                onChange={(e) => setArchiveQuery(e.target.value)}
                onPressEnter={() => void searchArchive()}
              />
              <Button loading={archiveLoading} onClick={() => void searchArchive()}>
                搜索款号
              </Button>
            </div>

            {archiveResults.length > 0 && (
              <div className="dst-archive-list">
                {archiveResults.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="dst-archive-item"
                    disabled={Boolean(busy)}
                    onClick={() => void importProduct(item.id)}
                  >
                    {item.images?.[0]?.url && (
                      <img src={item.images[0].url} alt={item.styleNo} />
                    )}
                    <div className="dst-archive-meta">
                      <strong>{item.styleNo}</strong>
                      <small>{item.name || item.material || "点击一键导入"}</small>
                    </div>
                  </button>
                ))}
              </div>
            )}

            <Form layout="vertical">
              <Form.Item label="项目名称" htmlFor="aigc-project-name">
                <Input
                  id="aigc-project-name"
                  value={draft.name}
                  maxLength={100}
                  onChange={(e) => patch({ name: e.target.value })}
                />
              </Form.Item>
              <div className="dst-form-row">
                <Form.Item label="商品名称">
                  <Input
                    value={draft.product?.name}
                    onChange={(e) =>
                      patch({ product: { ...draft.product, name: e.target.value } })
                    }
                  />
                </Form.Item>
                <Form.Item label="品类">
                  <Input
                    value={draft.product?.category}
                    onChange={(e) =>
                      patch({
                        product: { ...draft.product, category: e.target.value },
                      })
                    }
                  />
                </Form.Item>
                <Form.Item label="主色">
                  <Input
                    value={draft.product?.primaryColor}
                    onChange={(e) =>
                      patch({
                        product: { ...draft.product, primaryColor: e.target.value },
                      })
                    }
                  />
                </Form.Item>
                <Form.Item label="面料成分">
                  <Input
                    value={draft.product?.material}
                    onChange={(e) =>
                      patch({
                        product: { ...draft.product, material: e.target.value },
                      })
                    }
                  />
                </Form.Item>
              </div>
              <Form.Item label="已确认卖点（每行一条）">
                <Input.TextArea
                  rows={3}
                  value={(draft.product?.sellingPoints || []).join("\n")}
                  onChange={(e) =>
                    patch({
                      product: {
                        ...draft.product,
                        sellingPoints: e.target.value.split("\n"),
                      },
                    })
                  }
                />
              </Form.Item>
            </Form>

            <div className="aigc-upload-grid">
              {(
                [
                  ["product", "商品原图", "product"],
                  ["person", "人物原图", "model"],
                  ["brand", "品牌素材", "product"],
                  ["scene", "场景素材", "scene"],
                ] as const
              ).map(([key, label, kind]) => (
                <AssetInput
                  key={key}
                  label={label}
                  kind={kind}
                  files={(draft.assets?.[key] || []).map((id: string) => ({
                    path: id,
                    name: label,
                    mime: "image/jpeg",
                  }))}
                  onChange={(files) =>
                    patch({
                      assets: {
                        ...draft.assets,
                        [key]: files.map((f) => f.path),
                      },
                    })
                  }
                />
              ))}
            </div>
          </section>

          <section className="dst-card">
            <div className="dst-card-head">
              <h3>目标平台与出图模式</h3>
              <span>自动匹配规范画幅</span>
            </div>

            <div className="dst-preset-grid">
              {PLATFORM_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={`dst-choice-card${draft.platformPreset === opt.value ? " is-selected" : ""}`}
                  onClick={() =>
                    patch({
                      platformPreset: opt.value,
                      outputRatios: { ...draft.outputRatios, ...opt.ratios },
                    })
                  }
                >
                  <strong>{opt.label}</strong>
                  <span>{opt.desc}</span>
                </button>
              ))}
            </div>

            <div className="dst-card-head" style={{ marginTop: 8 }}>
              <h3>图文渲染方式</h3>
            </div>
            <div className="dst-preset-grid">
              <button
                type="button"
                className={`dst-choice-card${draft.renderMode === "layered" ? " is-selected" : ""}`}
                onClick={() => patch({ renderMode: "layered" })}
              >
                <strong>智能图文分层（推荐）</strong>
                <span>AI 只画干净底图，文字与尺码表代码叠加，零错字可秒改</span>
              </button>
              <button
                type="button"
                className={`dst-choice-card${draft.renderMode === "direct" ? " is-selected" : ""}`}
                onClick={() => patch({ renderMode: "direct" })}
              >
                <strong>AI 一体直出</strong>
                <span>由图像模型直接绘制图文，适合概念海报试稿</span>
              </button>
            </div>

            <Form layout="vertical">
              <Form.Item label="制作类型">
                <Checkbox.Group
                  value={draft.outputTypes}
                  onChange={(outputTypes) => {
                    if (outputTypes.length) patch({ outputTypes });
                  }}
                  options={[
                    { value: "detail_page", label: "详情页" },
                    { value: "main_image", label: "商品主图" },
                  ]}
                />
              </Form.Item>
            </Form>

            <Collapse
              ghost
              items={[
                {
                  key: "advanced",
                  label: "高级选项（模型 / 框架 / 克隆参考结构 / 品牌资料）",
                  children: (
                    <Form layout="vertical">
                      <Form.Item label="制作方式">
                        <Select
                          value={draft.mode}
                          onChange={(mode) => patch({ mode })}
                          options={[
                            { value: "autonomous", label: "自动策划" },
                            { value: "template_clone", label: "参考图片结构" },
                          ]}
                        />
                      </Form.Item>
                      <Form.Item label="内容框架">
                        <Select
                          value={draft.frameworkId}
                          onChange={(frameworkId) => patch({ frameworkId })}
                          options={(catalog.frameworks || []).map((f: Item) => ({
                            value: f.id,
                            label: f.name,
                          }))}
                        />
                      </Form.Item>
                      <Form.Item label="图像模型">
                        <Select
                          value={draft.imageModelId}
                          onChange={(imageModelId) => patch({ imageModelId })}
                          options={
                            Array.isArray(imageModels)
                              ? imageModels.map((m: Item, i: number) => ({
                                  value: m.id,
                                  label: `图像创作 ${i + 1}${m.configured ? "" : " · 未配置"}`,
                                }))
                              : []
                          }
                        />
                      </Form.Item>
                      <Form.Item label="品牌名称">
                        <Input
                          value={draft.brand?.name}
                          onChange={(e) =>
                            patch({ brand: { ...draft.brand, name: e.target.value } })
                          }
                        />
                      </Form.Item>
                      <Form.Item label="品牌调性">
                        <Input
                          value={draft.brand?.tone}
                          onChange={(e) =>
                            patch({ brand: { ...draft.brand, tone: e.target.value } })
                          }
                        />
                      </Form.Item>
                      {draft.mode === "template_clone" && (
                        <>
                          <AssetInput
                            label="参考详情页长图"
                            kind="product"
                            single
                            files={(draft.assets?.templates || []).map((id: string) => ({
                              path: id,
                              name: "结构参考",
                              mime: "image/jpeg",
                            }))}
                            onChange={(files) =>
                              patch({
                                assets: {
                                  ...draft.assets,
                                  templates: files.map((f) => f.path),
                                },
                              })
                            }
                          />
                          <Button
                            style={{ marginTop: 8 }}
                            disabled={!draft.assets?.templates?.length}
                            loading={busy === "analyze-template"}
                            onClick={() =>
                              void runAction(
                                "analyze-template",
                                { assetId: draft.assets.templates[0] },
                                "参考结构分析完成",
                              )
                            }
                          >
                            分析参考结构
                          </Button>
                        </>
                      )}
                      <Form.Item label="实测数据（每行：名称=数值）" style={{ marginTop: 12 }}>
                        <Input.TextArea
                          rows={3}
                          value={(draft.product?.truthFields || [])
                            .map((f: Item) => `${f.name}=${f.value}`)
                            .join("\n")}
                          onChange={(e) =>
                            patch({
                              product: {
                                ...draft.product,
                                truthFields: e.target.value
                                  .split("\n")
                                  .filter(Boolean)
                                  .map((line) => {
                                    const [name, ...value] = line.split("=");
                                    return { name, value: value.join("=") };
                                  }),
                              },
                            })
                          }
                        />
                      </Form.Item>
                    </Form>
                  ),
                },
              ]}
            />
          </section>
        </div>
      )}

      {step !== "setup" && qaResult && (
        <div className="dst-qa-bar" role="status" aria-label="自动质检结果">
          <div className="dst-qa-metrics">
            <strong>质检均分 {qaResult.summary.avgScore}</strong>
            <span>通过 {qaResult.summary.pass}</span>
            <span>待关注 {qaResult.summary.warn}</span>
            <span>未达标 {qaResult.summary.fail}</span>
          </div>
          <Space size={8}>
            <Checkbox
              checked={qaOnlyIssues}
              onChange={(e) => setQaOnlyIssues(e.target.checked)}
            >
              仅看异常屏
            </Checkbox>
          </Space>
        </div>
      )}

      {step === "generate" && (
        <>
          <div className="dst-generate-summary">
            <div className="dst-generate-meta">
              <strong>{stats.done} / {stats.total} 屏就绪</strong>
              <span>生成中 {stats.running}</span>
              {stats.failed > 0 && <span style={{ color: "#ef4444" }}>失败 {stats.failed}</span>}
              {stats.dataCards > 0 && <span>含 {stats.dataCards} 屏免 AI 矢量数据卡</span>}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 240 }}>
              <Progress percent={stats.pct} size="small" style={{ flex: 1, margin: 0 }} />
              <Button
                size="small"
                loading={busy === "compile"}
                onClick={() => void runAction("compile")}
              >
                资料检查
              </Button>
            </div>
          </div>

          {compiled && (
            <Alert
              type={compiled.valid ? "success" : "warning"}
              showIcon
              closable
              onClose={() => setCompiled(undefined)}
              title={
                compiled.valid
                  ? `检查通过，共 ${compiled.units.length} 个模块就绪`
                  : "以下资料需补充"
              }
              description={compiled.issues.map((i: Item) => (
                <div key={`${i.field}-${i.message}`}>{i.message}</div>
              ))}
            />
          )}

          {!modules.length ? (
            <div className="dst-canvas-stage">
              <Empty description="尚未策划模块，请返回第一步点击「策划并进入下一步」" />
            </div>
          ) : (
            <div className="dst-workspace-grid">
              <div className="dst-card" style={{ padding: 12 }}>
                <div className="dst-module-list">
                  {modules.map((mod) => {
                    const job = latestJobForModule(outputs, mod.id);
                    const isPureData =
                      draft.renderMode === "layered" && PURE_DATA_TYPES.has(mod.type);
                    const dotClass =
                      job?.status === "done"
                        ? "is-done"
                        : job && RUNNING_STATUSES.has(job.status)
                          ? "is-running"
                          : job && ["failed", "uncertain"].includes(job.status)
                            ? "is-failed"
                            : isPureData
                              ? "is-data"
                              : "";
                    return (
                      <div
                        key={mod.id}
                        className={`dst-module-row${selectedModule?.id === mod.id ? " is-selected" : ""}`}
                        onClick={() => setSelectedModuleId(mod.id)}
                      >
                        <Checkbox
                          checked={mod.enabled !== false}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) =>
                            patchModule(mod.id, (m) => ({
                              ...m,
                              enabled: e.target.checked,
                            }))
                          }
                        />
                        <span className={`dst-dot ${dotClass}`} />
                        <span className="dst-module-name">{mod.name}</span>
                        <Tooltip title={isPureData ? "矢量数据卡免费渲染" : "单独重绘此屏"}>
                          <Button
                            type="text"
                            size="small"
                            icon={<ReloadOutlined />}
                            disabled={!imageModel?.configured || isPureData}
                            onClick={(e) => {
                              e.stopPropagation();
                              void runAction(
                                "generate",
                                { moduleId: mod.id },
                                `已重新提交 ${mod.name}`,
                              );
                            }}
                          />
                        </Tooltip>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="dst-canvas-stage">
                {selectedRawAsset ? (
                  <img
                    src={assetUrl(selectedRawAsset)}
                    alt={selectedModule?.name || "底图预览"}
                  />
                ) : (
                  <Empty
                    description={
                      selectedJob?.error
                        ? `未完成：${selectedJob.error}`
                        : draft.renderMode === "layered" &&
                            selectedModule &&
                            PURE_DATA_TYPES.has(selectedModule.type)
                          ? "此模块为数据表格卡，将在「排版与导出」中由代码免费精确渲染"
                          : selectedJob
                            ? `当前状态：${stateText[selectedJob.status] || selectedJob.status}`
                            : "点击顶部「一键生成底图」并发生成全套无字商业底图"
                    }
                  />
                )}
                {selectedModule && (
                  <Space wrap>
                    <Button
                      onClick={() =>
                        void runAction("compose", { moduleId: selectedModule.id, theme: globalTheme }, "已生成当前屏排版预览")
                      }
                    >
                      快速排版预览（免费）
                    </Button>
                    <Button
                      disabled={!imageModel?.configured}
                      onClick={() =>
                        void runAction(
                          "generate",
                          { moduleId: selectedModule.id },
                          `已提交重绘 ${selectedModule.name}`,
                        )
                      }
                    >
                      重绘当前底图
                    </Button>
                  </Space>
                )}
              </div>
            </div>
          )}
        </>
      )}

      {step === "compose" && (
        <div className="dst-compose-grid">
          <section className="dst-phone-stage">
            <div className="dst-phone-toolbar">
              <span style={{ fontSize: 13, fontWeight: 500 }}>
                手机端长图预演（{enabledModules.length} 屏）
              </span>
              <Segmented
                size="small"
                value={previewMode}
                onChange={(v) => setPreviewMode(v as "composed" | "raw")}
                options={[
                  { value: "composed", label: "合成成品" },
                  { value: "raw", label: "原始底图" },
                ]}
              />
            </div>
            <div className="dst-phone-frame">
              {enabledModules
                .filter((mod) => {
                  if (!qaOnlyIssues || !qaResult) return true;
                  const report = qaResult.items[mod.id];
                  return report ? report.grade !== "pass" : true;
                })
                .map((mod) => {
                const job = latestJobForModule(outputs, mod.id);
                const rawId = job?.status === "done" ? job.outputAssetId : undefined;
                const displayId =
                  previewMode === "composed"
                    ? mod.composedAssetId || rawId
                    : rawId || mod.composedAssetId;
                return (
                  <button
                    key={mod.id}
                    type="button"
                    className={`dst-phone-slice${selectedModule?.id === mod.id ? " is-selected" : ""}`}
                    onClick={() => setSelectedModuleId(mod.id)}
                  >
                    {displayId ? (
                      <img src={assetUrl(displayId)} alt={mod.name} />
                    ) : (
                      <div className="dst-phone-placeholder">
                        {mod.name} · 点击右侧「刷新排版（免费）」生成
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </section>

          <section className="dst-card">
            <div className="dst-card-head">
              <h3>{selectedModule?.name || "模块排版台"}</h3>
              <span>改字与换肤零费用秒级出图</span>
            </div>

            {selectedModule && qaResult?.items[selectedModule.id] && (() => {
              const report = qaResult.items[selectedModule.id];
              return (
                <div className="dst-qa-panel">
                  <div className="dst-qa-item">
                    <strong>本屏质检：{report.score} 分</strong>
                    <span className={`dst-qa-badge is-${report.grade}`}>
                      {report.grade === "pass" ? "通过" : report.grade === "warn" ? "待关注" : "未达标"}
                    </span>
                  </div>
                  {report.checks
                    .filter((c) => c.status !== "pass")
                    .map((c) => (
                      <div key={c.key} className="dst-qa-item">
                        <span>{c.label}：{c.detail}</span>
                        {c.metric && <span>{c.metric}</span>}
                      </div>
                    ))}
                  {report.grade !== "pass" && (
                    <Space size={8} style={{ marginTop: 8 }}>
                      <Button
                        size="small"
                        disabled={!imageModel?.configured}
                        onClick={() =>
                          void runAction(
                            "generate",
                            { moduleId: selectedModule.id },
                            `已提交重绘 ${selectedModule.name}`,
                          )
                        }
                      >
                        重绘此屏底图
                      </Button>
                    </Space>
                  )}
                </div>
              );
            })()}

            <div className="dst-theme-grid">
              {THEME_OPTIONS.map((t) => (
                <button
                  key={t.value}
                  type="button"
                  className={`dst-theme-swatch${globalTheme === t.value ? " is-selected" : ""}`}
                  onClick={() => {
                    setGlobalTheme(t.value);
                    if (selectedModule) {
                      patchModule(selectedModule.id, (m) => ({
                        ...m,
                        overlay: { ...m.overlay, enabled: true, theme: t.value },
                      }));
                    }
                  }}
                >
                  <span
                    className="dst-swatch-dot"
                    style={{
                      background: `linear-gradient(135deg, ${t.bg} 55%, ${t.fg} 55%)`,
                    }}
                  />
                  <span>{t.label}</span>
                </button>
              ))}
            </div>

            {selectedModule && (
              <Form layout="vertical">
                <Form.Item label="标题">
                  <Input
                    value={selectedModule.content?.headline || ""}
                    onChange={(e) =>
                      patchModule(selectedModule.id, (m) => ({
                        ...m,
                        content: { ...m.content, headline: e.target.value },
                      }))
                    }
                  />
                </Form.Item>
                <Form.Item label="副标题">
                  <Input
                    value={selectedModule.content?.subheadline || ""}
                    onChange={(e) =>
                      patchModule(selectedModule.id, (m) => ({
                        ...m,
                        content: { ...m.content, subheadline: e.target.value },
                      }))
                    }
                  />
                </Form.Item>
                <div className="dst-form-row">
                  <Form.Item label="角标短语（可选）">
                    <Input
                      value={selectedModule.overlay?.badgeText || ""}
                      placeholder="如 新品首发"
                      onChange={(e) =>
                        patchModule(selectedModule.id, (m) => ({
                          ...m,
                          overlay: { ...m.overlay, badgeText: e.target.value },
                        }))
                      }
                    />
                  </Form.Item>
                  <Form.Item label="价格文字（可选）">
                    <Input
                      value={selectedModule.overlay?.priceText || ""}
                      placeholder="如 ¥399"
                      onChange={(e) =>
                        patchModule(selectedModule.id, (m) => ({
                          ...m,
                          overlay: { ...m.overlay, priceText: e.target.value },
                        }))
                      }
                    />
                  </Form.Item>
                </div>
                <Form.Item label="正文补充">
                  <Input.TextArea
                    rows={2}
                    value={selectedModule.content?.body || ""}
                    onChange={(e) =>
                      patchModule(selectedModule.id, (m) => ({
                        ...m,
                        content: { ...m.content, body: e.target.value },
                      }))
                    }
                  />
                </Form.Item>

                {PURE_DATA_TYPES.has(selectedModule.type) && (
                  <Form.Item label="结构化参数表格（零错字矢量排版）">
                    {(selectedModule.overlay?.tableRows || []).map(
                      (row: { label: string; value: string }, idx: number) => (
                        <div key={idx} className="dst-table-row">
                          <Input
                            value={row.label}
                            placeholder="参数名"
                            onChange={(e) =>
                              patchModule(selectedModule.id, (m) => {
                                const rows = [...(m.overlay?.tableRows || [])];
                                rows[idx] = { ...rows[idx], label: e.target.value };
                                return { ...m, overlay: { ...m.overlay, tableRows: rows } };
                              })
                            }
                          />
                          <Input
                            value={row.value}
                            placeholder="参数值"
                            onChange={(e) =>
                              patchModule(selectedModule.id, (m) => {
                                const rows = [...(m.overlay?.tableRows || [])];
                                rows[idx] = { ...rows[idx], value: e.target.value };
                                return { ...m, overlay: { ...m.overlay, tableRows: rows } };
                              })
                            }
                          />
                          <Button
                            type="text"
                            size="small"
                            icon={<DeleteOutlined />}
                            onClick={() =>
                              patchModule(selectedModule.id, (m) => ({
                                ...m,
                                overlay: {
                                  ...m.overlay,
                                  tableRows: (m.overlay?.tableRows || []).filter(
                                    (_: unknown, i: number) => i !== idx,
                                  ),
                                },
                              }))
                            }
                          />
                        </div>
                      ),
                    )}
                    <Button
                      size="small"
                      icon={<PlusOutlined />}
                      onClick={() =>
                        patchModule(selectedModule.id, (m) => ({
                          ...m,
                          overlay: {
                            ...m.overlay,
                            tableRows: [
                              ...(m.overlay?.tableRows || []),
                              { label: "", value: "" },
                            ],
                          },
                        }))
                      }
                    >
                      添加一行
                    </Button>
                  </Form.Item>
                )}

                <Space wrap style={{ marginTop: 8 }}>
                  <Button
                    type="primary"
                    loading={busy === "compose"}
                    onClick={() =>
                      void runAction(
                        "compose",
                        { moduleId: selectedModule.id, theme: globalTheme },
                        "当前屏已刷新",
                      )
                    }
                  >
                    仅刷新此屏（免费）
                  </Button>
                  <Button
                    onClick={() =>
                      void runAction("versions", { reason: "排版快照" }, "已保存版本快照")
                    }
                  >
                    存为版本
                  </Button>
                  {selectedPreviewAsset && (
                    <Button
                      icon={<DownloadOutlined />}
                      href={assetUrl(selectedPreviewAsset, true)}
                    >
                      下载单屏
                    </Button>
                  )}
                </Space>
              </Form>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
