/**
 * 工作台跨库流转统一组件：
 * - WorkspaceLibraryPickerModal：在对话 / 目标 / AI 员工交办时统一从「历史文件 / 团队交付成果 / 创作资产库」勾选参考资料；
 * - SaveToKnowledgeModal / SaveToCreativeAssetModal：一键沉淀文本或图片产物到知识库 / 创作资产库；
 * - AgentFileBridgeButtons：紧贴文件行的紧凑流转操作条（存知识库 / 存资产库 / 以此新建目标）。
 */

import { useContext, useMemo, useState } from "react";
import {
  AimOutlined,
  BookOutlined,
  CheckOutlined,
  FileOutlined,
  PictureOutlined,
  SearchOutlined,
} from "@ant-design/icons";
import {
  Alert,
  App,
  Button,
  Empty,
  Input,
  Modal,
  Select,
  Spin,
  Tabs,
  Tag,
} from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { AgentFile } from "../../../packages/contracts/src/assistant-agent";
import type { TeamArtifact } from "../../../packages/contracts/src/assistant-team";
import {
  defaultKnowledgeCategory,
  knowledgeCategoryNames,
  type KnowledgeNote,
} from "../../../packages/contracts/src/assistant-knowledge";
import type {
  CreativeAsset,
  CreativeAssetKind,
  DigitalHumanCharacter,
} from "../../../packages/contracts/src/commerce-talk-workflow";
import { api } from "./api";
import { studioApi } from "./aigc/api";
import { AssistantHubContext } from "./assistant-hub-context";
import { useUser } from "./shared";
import "./workspace-file-bridge.css";

const KNOWLEDGE_EXT_RE =
  /\.(html?|md|txt|csv|json|srt|docx|xlsx|pptx|pdf|tsv|xml|ya?ml)$/i;
const BINARY_REJECT_EXT_RE = /\.(zip|rar|7z|tar|gz|exe|msi|dmg|bin)$/i;
const CREATIVE_IMAGE_EXT_RE = /\.(png|jpe?g|webp)$/i;
const CREATIVE_IMAGE_MIME_RE = /^image\/(png|jpeg|webp)$/i;

const kindLabels: Record<CreativeAssetKind, string> = {
  garment: "服饰库",
  prop: "道具库",
  scene: "场景库",
};

const kindSectionMap: Record<CreativeAssetKind, "garments" | "props" | "scenes"> = {
  garment: "garments",
  prop: "props",
  scene: "scenes",
};

function formatFileSize(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.ceil(size / 1024)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function stripExt(name: string): string {
  return name.replace(/\.[^.]+$/, "").trim() || name;
}

/** 判断该工作台文件是否支持一键沉淀为公司知识库笔记。 */
export function canSaveFileToKnowledge(file: AgentFile): boolean {
  const mime = String(file.mime || "").toLowerCase();
  if (
    mime.startsWith("image/") ||
    mime.startsWith("video/") ||
    mime.startsWith("audio/")
  ) {
    return false;
  }
  if (BINARY_REJECT_EXT_RE.test(file.name)) return false;
  return KNOWLEDGE_EXT_RE.test(file.name) || mime.startsWith("text/");
}

/** 判断该工作台文件是否支持一键存入创作资产库（JPG/PNG/WebP）。 */
export function canSaveFileToCreativeAsset(file: AgentFile): boolean {
  return (
    CREATIVE_IMAGE_MIME_RE.test(file.mime || "") ||
    CREATIVE_IMAGE_EXT_RE.test(file.name || "")
  );
}

type CreativePickerItem = {
  key: string;
  sourceType: "creative_asset" | "character";
  sourceId: string;
  slot?: "face" | "front" | "back" | "side";
  name: string;
  kindLabel: string;
  imageUrl?: string;
  description?: string;
};

/** 跨库参考资料选用弹窗：历史文件 / 团队交付成果 / 创作资产库。 */
export function WorkspaceLibraryPickerModal({
  open,
  maxCount = 6,
  existingIds = [],
  onClose,
  onSelect,
}: {
  open: boolean;
  maxCount?: number;
  existingIds?: string[];
  onClose: () => void;
  onSelect: (files: AgentFile[]) => void;
}) {
  const { message } = App.useApp();
  const user = useUser();
  const [tab, setTab] = useState("files");
  const [keyword, setKeyword] = useState("");
  const [selectedFiles, setSelectedFiles] = useState<Map<string, AgentFile>>(
    () => new Map(),
  );
  const [selectedAssets, setSelectedAssets] = useState<
    Map<string, CreativePickerItem>
  >(() => new Map());
  const [importing, setImporting] = useState(false);

  const existingSet = useMemo(() => new Set(existingIds), [existingIds]);

  const filesQuery = useQuery({
    queryKey: ["assistant-files", user.id],
    enabled: open && tab === "files",
    queryFn: async () =>
      (await api("/my-workspace/assistant/files")).data as AgentFile[],
    staleTime: 10_000,
  });

  const libraryQuery = useQuery({
    queryKey: ["team-library", user.id, "picker"],
    enabled: open && tab === "library",
    queryFn: async () =>
      (await api("/my-workspace/assistant/team/library")).data as TeamArtifact[],
    staleTime: 15_000,
  });

  const creativeQuery = useQuery({
    queryKey: ["workspace-creative-picker", user.id],
    enabled: open && tab === "creative",
    queryFn: async () => {
      const [assetsRes, charsRes] = await Promise.all([
        studioApi("/commerce-video/creative-assets").catch(() => ({
          assets: [] as CreativeAsset[],
        })),
        studioApi("/commerce-video/characters").catch(() => ({
          characters: [] as DigitalHumanCharacter[],
        })),
      ]);
      const items: CreativePickerItem[] = [];
      for (const a of (assetsRes?.assets || []) as CreativeAsset[]) {
        if (!a.imageUrl) continue;
        items.push({
          key: `asset:${a.id}`,
          sourceType: "creative_asset",
          sourceId: a.id,
          name: a.name,
          kindLabel: kindLabels[a.kind] || a.kind,
          imageUrl: a.imageUrl,
          description: a.description,
        });
      }
      for (const ch of (charsRes?.characters || []) as DigitalHumanCharacter[]) {
        const viewUrl = ch.faceUrl || ch.frontUrl || ch.sideUrl || ch.backUrl;
        const slot = ch.faceUrl
          ? "face"
          : ch.frontUrl
            ? "front"
            : ch.sideUrl
              ? "side"
              : ch.backUrl
                ? "back"
                : undefined;
        if (!viewUrl || !slot) continue;
        items.push({
          key: `char:${ch.id}`,
          sourceType: "character",
          sourceId: ch.id,
          slot,
          name: ch.name,
          kindLabel: "数字人形象",
          imageUrl: viewUrl,
          description: ch.persona,
        });
      }
      return items;
    },
    staleTime: 15_000,
  });

  const totalSelected = selectedFiles.size + selectedAssets.size;
  const kw = keyword.trim().toLowerCase();

  const toggleFile = (file: AgentFile) => {
    setSelectedFiles((prev) => {
      const next = new Map(prev);
      if (next.has(file.id)) {
        next.delete(file.id);
        return next;
      }
      if (existingSet.has(file.id)) {
        message.info("该文件已在当前附件列表中");
        return prev;
      }
      if (next.size + selectedAssets.size >= maxCount) {
        message.warning(`当前最多还可添加 ${maxCount} 个文件`);
        return prev;
      }
      next.set(file.id, file);
      return next;
    });
  };

  const toggleCreative = (item: CreativePickerItem) => {
    setSelectedAssets((prev) => {
      const next = new Map(prev);
      if (next.has(item.key)) {
        next.delete(item.key);
        return next;
      }
      if (next.size + selectedFiles.size >= maxCount) {
        message.warning(`当前最多还可添加 ${maxCount} 个文件`);
        return prev;
      }
      next.set(item.key, item);
      return next;
    });
  };

  const filteredFiles = (filesQuery.data || []).filter(
    (f) => !kw || f.name.toLowerCase().includes(kw),
  );

  const flatLibraryFiles = useMemo(() => {
    const out: Array<{ file: AgentFile; artifactTitle: string; createdAt: string }> =
      [];
    const seen = new Set<string>();
    for (const art of libraryQuery.data || []) {
      for (const f of art.files || []) {
        if (seen.has(f.id)) continue;
        if (
          kw &&
          !f.name.toLowerCase().includes(kw) &&
          !art.title.toLowerCase().includes(kw)
        ) {
          continue;
        }
        seen.add(f.id);
        out.push({
          file: f,
          artifactTitle: art.title,
          createdAt: art.createdAt,
        });
      }
    }
    return out;
  }, [libraryQuery.data, kw]);

  const filteredCreative = (creativeQuery.data || []).filter(
    (item) =>
      !kw ||
      item.name.toLowerCase().includes(kw) ||
      item.kindLabel.toLowerCase().includes(kw) ||
      (item.description || "").toLowerCase().includes(kw),
  );

  const resetAndClose = () => {
    setSelectedFiles(new Map());
    setSelectedAssets(new Map());
    setKeyword("");
    onClose();
  };

  const confirm = async () => {
    if (totalSelected === 0) {
      resetAndClose();
      return;
    }
    setImporting(true);
    try {
      const result: AgentFile[] = [...selectedFiles.values()];
      for (const item of selectedAssets.values()) {
        const res = await api(
          "/my-workspace/assistant/files/import-creative-asset",
          "POST",
          {
            sourceType: item.sourceType,
            sourceId: item.sourceId,
            ...(item.slot ? { slot: item.slot } : {}),
          },
        );
        const imported = res?.data as AgentFile | undefined;
        if (imported) result.push(imported);
      }
      onSelect(result);
      resetAndClose();
    } catch (e) {
      message.error((e as Error).message || "引入素材失败，请重试");
    } finally {
      setImporting(false);
    }
  };

  return (
    <Modal
      open={open}
      width={680}
      title="从资料库选用参考资料"
      onCancel={resetAndClose}
      footer={
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span className="wfb-footer-info">
            已选 {totalSelected} / {maxCount} 个
          </span>
          <Button onClick={resetAndClose} disabled={importing}>
            取消
          </Button>
          <Button
            type="primary"
            loading={importing}
            disabled={totalSelected === 0}
            onClick={() => void confirm()}
          >
            加入附件
          </Button>
        </div>
      }
    >
      <div className="wfb-toolbar">
        <Input
          allowClear
          prefix={<SearchOutlined />}
          placeholder="搜索文件名、成果标题或素材名称…"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
        />
      </div>
      <Tabs
        className="wfb-tabs"
        activeKey={tab}
        onChange={setTab}
        items={[
          {
            key: "files",
            label: "历史文件",
            children: filesQuery.isLoading ? (
              <div style={{ padding: 28, textAlign: "center" }}>
                <Spin />
              </div>
            ) : filesQuery.error ? (
              <Alert type="error" title={filesQuery.error.message} />
            ) : !filteredFiles.length ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="暂无匹配的历史文件"
              />
            ) : (
              <div className="wfb-list">
                {filteredFiles.map((file) => {
                  const selected = selectedFiles.has(file.id);
                  const already = existingSet.has(file.id);
                  return (
                    <button
                      type="button"
                      key={file.id}
                      className={`wfb-row${selected ? " is-selected" : ""}`}
                      onClick={() => toggleFile(file)}
                    >
                      <FileOutlined />
                      <div className="wfb-row-main">
                        <span className="wfb-row-title">{file.name}</span>
                        <span className="wfb-row-meta">
                          {formatFileSize(file.size)} ·{" "}
                          {file.source === "generated" ? "AI 生成" : "已上传"}
                        </span>
                      </div>
                      {already ? (
                        <Tag>已添加</Tag>
                      ) : selected ? (
                        <Tag color="processing">
                          <CheckOutlined /> 已选
                        </Tag>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ),
          },
          {
            key: "library",
            label: "团队交付成果",
            children: libraryQuery.isLoading ? (
              <div style={{ padding: 28, textAlign: "center" }}>
                <Spin />
              </div>
            ) : libraryQuery.error ? (
              <Alert type="error" title={libraryQuery.error.message} />
            ) : !flatLibraryFiles.length ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="暂无可复用的已验收成果文件"
              />
            ) : (
              <div className="wfb-list">
                {flatLibraryFiles.map(({ file, artifactTitle, createdAt }) => {
                  const selected = selectedFiles.has(file.id);
                  const already = existingSet.has(file.id);
                  return (
                    <button
                      type="button"
                      key={file.id}
                      className={`wfb-row${selected ? " is-selected" : ""}`}
                      onClick={() => toggleFile(file)}
                    >
                      <FileOutlined />
                      <div className="wfb-row-main">
                        <span className="wfb-row-title">{file.name}</span>
                        <span className="wfb-row-meta">
                          来自「{artifactTitle}」·{" "}
                          {formatFileSize(file.size)} ·{" "}
                          {new Date(createdAt).toLocaleDateString("zh-CN")}
                        </span>
                      </div>
                      {already ? (
                        <Tag>已添加</Tag>
                      ) : selected ? (
                        <Tag color="processing">
                          <CheckOutlined /> 已选
                        </Tag>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ),
          },
          {
            key: "creative",
            label: "创作资产库",
            children: creativeQuery.isLoading ? (
              <div style={{ padding: 28, textAlign: "center" }}>
                <Spin />
              </div>
            ) : !filteredCreative.length ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="创作资产库暂无带图素材，可前往顶栏「创作资产库」新建"
              />
            ) : (
              <div className="wfb-grid">
                {filteredCreative.map((item) => {
                  const selected = selectedAssets.has(item.key);
                  return (
                    <button
                      type="button"
                      key={item.key}
                      className={`wfb-card${selected ? " is-selected" : ""}`}
                      onClick={() => toggleCreative(item)}
                    >
                      {item.imageUrl ? (
                        <img
                          className="wfb-card-thumb"
                          src={item.imageUrl}
                          alt={item.name}
                          loading="lazy"
                        />
                      ) : (
                        <div className="wfb-card-placeholder">
                          <PictureOutlined />
                        </div>
                      )}
                      {selected && (
                        <span className="wfb-card-check" aria-hidden="true">
                          <CheckOutlined />
                        </span>
                      )}
                      <span className="wfb-card-name" title={item.name}>
                        {item.name}
                      </span>
                      <span className="wfb-card-kind">{item.kindLabel}</span>
                    </button>
                  );
                })}
              </div>
            ),
          },
        ]}
      />
    </Modal>
  );
}

/** 一键存入知识库弹窗。 */
export function SaveToKnowledgeModal({
  file,
  open,
  onClose,
}: {
  file: AgentFile;
  open: boolean;
  onClose: () => void;
}) {
  const { message } = App.useApp();
  const user = useUser();
  const hub = useContext(AssistantHubContext);
  const queryClient = useQueryClient();
  const [title, setTitle] = useState(() => stripExt(file.name));
  const [category, setCategory] = useState<string>(defaultKnowledgeCategory);
  const [tagsText, setTagsText] = useState("");
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      message.warning("请填写笔记标题");
      return;
    }
    const tags = tagsText
      .split(/[,，、\s]+/)
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 12);
    setSaving(true);
    try {
      const res = await api(
        `/my-workspace/assistant/files/${encodeURIComponent(file.id)}/save-to-knowledge`,
        "POST",
        {
          title: trimmedTitle,
          category,
          ...(tags.length ? { tags } : {}),
        },
      );
      const note = (res?.data as { note?: KnowledgeNote } | undefined)?.note;
      void queryClient.invalidateQueries({
        queryKey: ["assistant-knowledge", user.id],
      });
      onClose();
      message.success(
        <span>
          已存入知识库「{note?.title || trimmedTitle}」{" "}
          {note?.id && hub?.workbench?.openKnowledge && (
            <Button
              type="link"
              size="small"
              style={{ paddingInline: 4, height: "auto" }}
              onClick={() => hub.workbench?.openKnowledge({ id: note.id })}
            >
              去查看
            </Button>
          )}
        </span>,
      );
    } catch (e) {
      message.error((e as Error).message || "存入知识库失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      width={460}
      title="存入知识库"
      okText="保存入库"
      cancelText="取消"
      confirmLoading={saving}
      onCancel={onClose}
      onOk={() => void submit()}
    >
      <div className="wfb-field">
        <label>来源文件</label>
        <div style={{ fontSize: 12, opacity: 0.85 }}>{file.name}</div>
      </div>
      <div className="wfb-field">
        <label>笔记标题</label>
        <Input
          maxLength={160}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="输入便于检索的标题"
        />
      </div>
      <div className="wfb-field">
        <label>知识分类</label>
        <Select
          value={category}
          onChange={setCategory}
          options={knowledgeCategoryNames.map((name) => ({
            value: name,
            label: name,
          }))}
        />
      </div>
      <div className="wfb-field">
        <label>标签（可选，空格或逗号分隔）</label>
        <Input
          value={tagsText}
          onChange={(e) => setTagsText(e.target.value)}
          placeholder="如：复盘、周计划、运营规范"
        />
      </div>
    </Modal>
  );
}

/** 一键存入创作资产库弹窗。 */
export function SaveToCreativeAssetModal({
  file,
  open,
  onClose,
}: {
  file: AgentFile;
  open: boolean;
  onClose: () => void;
}) {
  const { message } = App.useApp();
  const hub = useContext(AssistantHubContext);
  const queryClient = useQueryClient();
  const [name, setName] = useState(() => stripExt(file.name).slice(0, 80));
  const [kind, setKind] = useState<CreativeAssetKind>("scene");
  const [description, setDescription] = useState("");
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      message.warning("请填写素材名称");
      return;
    }
    setSaving(true);
    try {
      const res = await api(
        `/my-workspace/assistant/files/${encodeURIComponent(file.id)}/save-to-creative-asset`,
        "POST",
        {
          kind,
          name: trimmedName,
          ...(description.trim() ? { description: description.trim() } : {}),
        },
      );
      const asset = (res?.data as { asset?: CreativeAsset } | undefined)?.asset;
      void queryClient.invalidateQueries({ queryKey: ["commerce-video"] });
      void queryClient.invalidateQueries({
        queryKey: ["workspace-creative-picker"],
      });
      onClose();
      message.success(
        <span>
          已存入{kindLabels[kind]}「{asset?.name || trimmedName}」{" "}
          {hub?.workbench?.openCreativeAssets && (
            <Button
              type="link"
              size="small"
              style={{ paddingInline: 4, height: "auto" }}
              onClick={() =>
                hub.workbench?.openCreativeAssets(kindSectionMap[kind])
              }
            >
              去查看
            </Button>
          )}
        </span>,
      );
    } catch (e) {
      message.error((e as Error).message || "存入创作资产库失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      width={460}
      title="存入创作资产库"
      okText="保存素材"
      cancelText="取消"
      confirmLoading={saving}
      onCancel={onClose}
      onOk={() => void submit()}
    >
      <div className="wfb-field">
        <label>素材名称</label>
        <Input
          maxLength={80}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="输入素材名称"
        />
      </div>
      <div className="wfb-field">
        <label>目标库分类</label>
        <Select<CreativeAssetKind>
          value={kind}
          onChange={setKind}
          options={[
            { value: "garment", label: "服饰库" },
            { value: "prop", label: "道具库" },
            { value: "scene", label: "场景库" },
          ]}
        />
      </div>
      <div className="wfb-field">
        <label>描述备注（可选）</label>
        <Input.TextArea
          rows={3}
          maxLength={600}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="补充材质、光线或适用场景，方便 AI 员工匹配选用"
        />
      </div>
    </Modal>
  );
}

/** 紧贴文件行的跨库流转紧凑按钮组（存知识库 / 存资产库 / 以此新建目标）。 */
export function AgentFileBridgeButtons({
  file,
  goalFiles,
  goalHint,
  compact = true,
  showStartGoal = true,
}: {
  file: AgentFile;
  goalFiles?: AgentFile[];
  goalHint?: string;
  compact?: boolean;
  showStartGoal?: boolean;
}) {
  const hub = useContext(AssistantHubContext);
  const [knowledgeOpen, setKnowledgeOpen] = useState(false);
  const [assetOpen, setAssetOpen] = useState(false);

  const allowKnowledge = canSaveFileToKnowledge(file);
  const allowAsset = canSaveFileToCreativeAsset(file);
  const canStartGoal =
    showStartGoal && Boolean(hub?.workbench?.startGoalWithFiles);

  if (!allowKnowledge && !allowAsset && !canStartGoal) return null;

  return (
    <>
      <span className="wfb-bridge-actions">
        {allowKnowledge && (
          <Button
            size="small"
            type={compact ? "text" : "default"}
            icon={<BookOutlined />}
            title="将该文件内容沉淀为公司知识库笔记"
            onClick={() => setKnowledgeOpen(true)}
          >
            存知识库
          </Button>
        )}
        {allowAsset && (
          <Button
            size="small"
            type={compact ? "text" : "default"}
            icon={<PictureOutlined />}
            title="将该图片存入创作资产库"
            onClick={() => setAssetOpen(true)}
          >
            存资产库
          </Button>
        )}
        {canStartGoal && (
          <Button
            size="small"
            type={compact ? "text" : "default"}
            icon={<AimOutlined />}
            title="带着此成果新建并持续推进目标"
            onClick={() =>
              hub?.workbench?.startGoalWithFiles?.({
                goal: goalHint,
                attachments: goalFiles?.length ? goalFiles : [file],
              })
            }
          >
            新建目标
          </Button>
        )}
      </span>
      {knowledgeOpen && (
        <SaveToKnowledgeModal
          file={file}
          open={knowledgeOpen}
          onClose={() => setKnowledgeOpen(false)}
        />
      )}
      {assetOpen && (
        <SaveToCreativeAssetModal
          file={file}
          open={assetOpen}
          onClose={() => setAssetOpen(false)}
        />
      )}
    </>
  );
}
