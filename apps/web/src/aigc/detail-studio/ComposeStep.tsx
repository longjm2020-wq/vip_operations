/**
 * 电商详情页高定工作室 · 第 3 步：沉浸预演、杂志排版与一键导出
 * - 支持切换「详情页长图 / 主图网格 / 产品解析图」三种预演视图
 * - 5 套商业杂志主题（默认首选「新中式莫兰迪」），0 元秒改文案与多列尺码矩阵
 * - 一键导出全平台切片 ZIP（随包附带 editorial-prompts.md 工作包）
 */
import { useMemo, useState } from "react";
import {
  Button,
  Checkbox,
  Form,
  Input,
  Segmented,
  Space,
  Upload,
} from "antd";
import {
  DeleteOutlined,
  DownloadOutlined,
  PlusOutlined,
  UploadOutlined,
} from "@ant-design/icons";
import { assetPreviewUrl, assetUrl, type Item } from "../api";
import {
  PURE_DATA_TYPES,
  THEME_OPTIONS,
  activeRawAssetForModule,
  type QaSummaryPayload,
} from "./types";

export interface ComposeStepProps {
  enabledModules: Item[];
  outputs: Item[];
  selectedModule?: Item;
  setSelectedModuleId: (id: string) => void;
  patchModule: (id: string, updater: (m: Item) => Item) => void;
  previewMode: "composed" | "raw";
  setPreviewMode: (m: "composed" | "raw") => void;
  globalTheme: string;
  setGlobalTheme: (t: string) => void;
  isModelRetouch: boolean;
  autoRetouch: boolean;
  setAutoRetouch: (v: boolean) => void;
  imageModelConfigured: boolean;
  busy: string;
  qaResult?: QaSummaryPayload;
  qaOnlyIssues: boolean;
  localFolderConnected: boolean;
  localComposedPreviews: Record<string, string>;
  replaceModuleImage: (moduleId: string, file: File) => Promise<void>;
  runAction: (action: string, input?: Item, successText?: string) => Promise<unknown>;
}

export function ComposeStep(props: ComposeStepProps) {
  const {
    enabledModules,
    outputs,
    selectedModule,
    setSelectedModuleId,
    patchModule,
    previewMode,
    setPreviewMode,
    globalTheme,
    setGlobalTheme,
    isModelRetouch,
    autoRetouch,
    setAutoRetouch,
    imageModelConfigured,
    busy,
    qaResult,
    qaOnlyIssues,
    localFolderConnected,
    localComposedPreviews,
    replaceModuleImage,
    runAction,
  } = props;

  const [viewScope, setViewScope] = useState<"detail" | "main" | "parse">("detail");

  const scopedModules = useMemo(() => {
    const filtered = enabledModules.filter((mod) => {
      if (viewScope === "parse") return mod.type === "parse_sheet";
      if (viewScope === "main")
        return mod.type !== "parse_sheet" && (mod.id.startsWith("MAIN-") || mod.type === "main");
      return mod.type !== "parse_sheet" && !(mod.id.startsWith("MAIN-") || mod.type === "main");
    });
    if (!qaOnlyIssues || !qaResult) return filtered;
    return filtered.filter((mod) => {
      const report = qaResult.items[mod.id];
      return report ? report.grade !== "pass" : true;
    });
  }, [enabledModules, qaOnlyIssues, qaResult, viewScope]);

  const hasParse = enabledModules.some((m) => m.type === "parse_sheet");
  const hasMain = enabledModules.some(
    (m) => m.id.startsWith("MAIN-") || m.type === "main",
  );

  const selectedRawAsset = activeRawAssetForModule(selectedModule, outputs);
  const selectedPreviewAsset =
    previewMode === "composed"
      ? selectedModule?.composedAssetId || selectedRawAsset
      : selectedRawAsset || selectedModule?.composedAssetId;

  return (
    <div className="dst-compose-grid">
      <section className="dst-phone-stage">
        <div className="dst-phone-toolbar">
          <Segmented
            size="small"
            value={viewScope}
            onChange={(v) => setViewScope(v as "detail" | "main" | "parse")}
            options={[
              { value: "detail", label: "详情长图" },
              ...(hasMain ? [{ value: "main", label: "商品主图" }] : []),
              ...(hasParse ? [{ value: "parse", label: "解析图" }] : []),
            ]}
          />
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

        <div className={viewScope === "main" ? "dst-main-grid-stage" : "dst-phone-frame"}>
          {scopedModules.map((mod) => {
            const rawId = activeRawAssetForModule(mod, outputs);
            const localPreviewUrl =
              previewMode === "composed" ? localComposedPreviews[mod.id] : undefined;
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
                {localPreviewUrl ? (
                  <img src={localPreviewUrl} alt={mod.name} decoding="async" />
                ) : displayId ? (
                  <img
                    src={assetPreviewUrl(displayId)}
                    alt={mod.name}
                    loading="lazy"
                    decoding="async"
                  />
                ) : (
                  <div className="dst-phone-placeholder">
                    {mod.name} ·{" "}
                    {localFolderConnected
                      ? "点击顶部「本机刷新排版导出」生成"
                      : "点击「刷新排版（免费）」生成"}
                  </div>
                )}
              </button>
            );
          })}
        </div>
      </section>

      <section className="dst-card">
        <div className="dst-card-head">
          <h3>{selectedModule?.name || "杂志排版检查器"}</h3>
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
                    disabled={!imageModelConfigured}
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

        {isModelRetouch && (
          <div style={{ marginBottom: 12 }}>
            <Checkbox
              checked={autoRetouch}
              onChange={(e) => setAutoRetouch(e.target.checked)}
            >
              开启实拍商业棚拍精修（曝光 / 白平衡 / 织物微锐化）
            </Checkbox>
          </div>
        )}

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
                  placeholder="如 非遗香云纱"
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
                  placeholder="如 ¥1,280"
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
                {Array.isArray(selectedModule.overlay?.tableColumns) &&
                  selectedModule.overlay.tableColumns.length >= 3 &&
                  Array.isArray(selectedModule.overlay?.tableMatrix) && (
                    <div className="dst-size-preview-wrap" style={{ marginBottom: 10 }}>
                      <table className="dst-size-table">
                        <thead>
                          <tr>
                            {selectedModule.overlay.tableColumns.map((col: string) => (
                              <th key={col}>{col}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {selectedModule.overlay.tableMatrix.map((row: string[], ri: number) => (
                            <tr key={ri}>
                              {row.map((cell, ci) => (
                                <td key={ci}>{cell}</td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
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
                disabled={selectedModule.type === "parse_sheet"}
                onClick={() =>
                  void runAction(
                    "compose",
                    {
                      moduleId: selectedModule.id,
                      theme: globalTheme,
                      autoRetouch: isModelRetouch ? autoRetouch : false,
                    },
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
              <Upload
                accept=".jpg,.jpeg,.png,.webp"
                showUploadList={false}
                beforeUpload={(file) => {
                  void replaceModuleImage(selectedModule.id, file);
                  return false;
                }}
              >
                <Button icon={<UploadOutlined />} loading={busy === "replace-img"}>
                  替换本屏图片
                </Button>
              </Upload>
            </Space>
          </Form>
        )}
      </section>
    </div>
  );
}
