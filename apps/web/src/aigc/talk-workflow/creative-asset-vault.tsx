import { useEffect, useState, type ReactNode } from "react";
import {
  Alert,
  App,
  Button,
  Input,
  Modal,
  Select,
  Space,
  Tag,
  Tooltip,
} from "antd";
import {
  DeleteOutlined,
  EditOutlined,
  EnvironmentOutlined,
  LinkOutlined,
  PlusOutlined,
  SkinOutlined,
  TeamOutlined,
  ToolOutlined,
  UploadOutlined,
} from "@ant-design/icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  CreativeAsset,
  CreativeAssetKind,
} from "../../../../../packages/contracts/src/commerce-talk-workflow";
import {
  employeeKindLabels,
  type Employee,
} from "../../../../../packages/contracts/src/assistant-employees";
import { useEmployeeDirectory } from "../../assistant-employees";
import { studioApi } from "../api";

const creativeAssetsPath = "/commerce-video/creative-assets";

type KindMeta = {
  title: string;
  singular: string;
  icon: ReactNode;
  namePlaceholder: string;
  descPlaceholder: string;
  tagPlaceholder: string;
};

const kindMetaMap: Record<CreativeAssetKind, KindMeta> = {
  garment: {
    title: "持久化服饰库（可授权 AI 员工）",
    singular: "服饰",
    icon: <SkinOutlined />,
    namePlaceholder: "例如：序缇黑金提花立领外套、复古羊毛半身裙",
    descPlaceholder:
      "填写面料纹理、版型剪裁、配色与上身穿搭要点，供 AI 生图/生视频保持服饰一致",
    tagPlaceholder: "如：秋冬外套、新中式、提花（回车添加）",
  },
  prop: {
    title: "持久化道具库（可授权 AI 员工）",
    singular: "道具",
    icon: <ToolOutlined />,
    namePlaceholder: "例如：米白色真皮手提包、复古铜框眼镜、品牌礼盒",
    descPlaceholder:
      "填写道具材质、尺寸比例与常见持握/摆放方式，供 AI 员工精准还原道具细节",
    tagPlaceholder: "如：手提包、配饰、包装盒（回车添加）",
  },
  scene: {
    title: "持久化场景库（可授权 AI 员工）",
    singular: "场景",
    icon: <EnvironmentOutlined />,
    namePlaceholder: "例如：法式灰泥影棚背景、胡同青砖暖阳街景",
    descPlaceholder:
      "填写布光风格、空间陈设、景深与色温氛围，供 AI 生图/生视频统一背景视觉",
    tagPlaceholder: "如：棚拍纯色、自然光、法式极简（回车添加）",
  },
};

/**
 * 账号级持久化创作素材库（服饰 / 道具 / 场景）：
 * - 支持沉淀带参考图、描述与标签的可复用素材
 * - 与知识库同款 AI 员工授权机制：勾选 AI 员工后，生图/生视频/脚本任务可自动按授权引用
 * - 若当前打开了口播/分镜工作流，支持一键将素材引用为工作流关键词
 */
export function CreativeAssetVaultPanel({
  account,
  enabled,
  kind,
  disabled,
  onQuickBindKeyword,
  variant = "sidebar",
  createSignal = 0,
  searchQuery = "",
  grantFilter = "all",
}: {
  account: string;
  enabled: boolean;
  kind: CreativeAssetKind;
  disabled?: boolean;
  onQuickBindKeyword?: (keyword: string) => void;
  variant?: "sidebar" | "stage";
  createSignal?: number;
  searchQuery?: string;
  grantFilter?: "all" | "granted" | "ungranted";
}) {
  const { message, modal } = App.useApp();
  const client = useQueryClient();
  const meta = kindMetaMap[kind];
  const [editing, setEditing] = useState<CreativeAsset | "new" | null>(null);

  useEffect(() => {
    if (createSignal > 0 && enabled && !disabled) {
      setEditing("new");
    }
  }, [createSignal, enabled, disabled]);

  const listQuery = useQuery<{ assets: CreativeAsset[] }>({
    queryKey: ["creative-assets", account, kind],
    enabled,
    queryFn: ({ signal }) =>
      studioApi(`${creativeAssetsPath}?kind=${kind}`, "GET", undefined, {
        signal,
      }),
  });

  const employeeDir = useEmployeeDirectory(enabled, false);
  const activeEmployees = (employeeDir.data?.employees || []).filter(
    (emp) => !emp.archived,
  );
  const employeeNameMap = new Map(
    activeEmployees.map((emp) => [emp.id, emp.name]),
  );

  const allAssets = listQuery.data?.assets || [];
  const queryLower = searchQuery.trim().toLowerCase();
  const assets = allAssets.filter((asset) => {
    const grantedCount = (asset.employeeIds || []).filter((id) =>
      employeeNameMap.has(id),
    ).length;
    if (grantFilter === "granted" && grantedCount === 0) return false;
    if (grantFilter === "ungranted" && grantedCount > 0) return false;
    if (!queryLower) return true;
    return `${asset.name} ${asset.description || ""} ${(asset.tags || []).join(" ")}`
      .toLowerCase()
      .includes(queryLower);
  });

  const removeAsset = (asset: CreativeAsset) => {
    modal.confirm({
      title: `删除${meta.singular}「${asset.name}」？`,
      content: "删除后 AI 员工及后续新任务将无法再引用该素材，已生成的成品不受影响。",
      okText: `删除${meta.singular}`,
      okButtonProps: { danger: true },
      async onOk() {
        await studioApi(
          `${creativeAssetsPath}/${encodeURIComponent(asset.id)}`,
          "DELETE",
        );
        void client.invalidateQueries({
          queryKey: ["creative-assets", account, kind],
        });
        message.success(`已删除${meta.singular}`);
      },
    });
  };

  const isStage = variant === "stage";
  const content = (
    <>
      {!isStage && (
        <div className="wf-section-card-head">
          <span>
            {meta.icon} {meta.title}
          </span>
          <Button
            size="small"
            type="primary"
            icon={<PlusOutlined />}
            disabled={!enabled || disabled}
            onClick={() => setEditing("new")}
          >
            新建{meta.singular}
          </Button>
        </div>
      )}

      {assets.length ? (
        <div className={isStage ? "workspace-asset-grid" : "wf-vault-list"}>
          {assets.map((asset) => {
            const grantedIds = (asset.employeeIds || []).filter((id) =>
              employeeNameMap.has(id),
            );
            const grantedNames = grantedIds
              .map((id) => employeeNameMap.get(id))
              .filter(Boolean)
              .join("、");
            const bindText = asset.description
              ? `${asset.name}：${asset.description.slice(0, 60)}`
              : asset.name;
            return (
              <div key={asset.id} className="wf-vault-card">
                <div className="wf-vault-thumb">
                  {asset.imageUrl ? (
                    <img src={asset.imageUrl} alt={asset.name} />
                  ) : (
                    meta.icon
                  )}
                </div>
                <div className="wf-vault-body">
                  <div className="wf-vault-top">
                    <strong className="wf-vault-name">{asset.name}</strong>
                    <Space size={2} style={{ flex: "none" }}>
                      {onQuickBindKeyword && (
                        <Tooltip title="添加到当前工作流">
                          <Button
                            size="small"
                            type="text"
                            aria-label={`引用${meta.singular} ${asset.name}`}
                            icon={<LinkOutlined />}
                            disabled={disabled}
                            onClick={() => {
                              onQuickBindKeyword(bindText);
                              message.success(`已将「${asset.name}」加入当前工作流`);
                            }}
                          />
                        </Tooltip>
                      )}
                      <Button
                        size="small"
                        type="text"
                        aria-label={`编辑${meta.singular} ${asset.name}`}
                        icon={<EditOutlined />}
                        disabled={disabled}
                        onClick={() => setEditing(asset)}
                      />
                      <Button
                        size="small"
                        type="text"
                        danger
                        aria-label={`删除${meta.singular} ${asset.name}`}
                        icon={<DeleteOutlined />}
                        disabled={disabled}
                        onClick={() => removeAsset(asset)}
                      />
                    </Space>
                  </div>
                  {asset.description && (
                    <p className="wf-vault-desc">{asset.description}</p>
                  )}
                  <div className="wf-vault-footer">
                    <Tooltip
                      title={
                        grantedIds.length
                          ? `已授权 AI 员工（生图/生视频可引用）：${grantedNames}`
                          : "暂未授权任何 AI 员工，点击配置"
                      }
                    >
                      <button
                        type="button"
                        className={`wf-grant-pill${grantedIds.length ? " is-granted" : ""}`}
                        disabled={disabled}
                        onClick={() => setEditing(asset)}
                      >
                        <TeamOutlined />
                        <span>
                          {grantedIds.length
                            ? `${grantedIds.length} 位 AI 员工可引用`
                            : "授权 AI 员工引用"}
                        </span>
                      </button>
                    </Tooltip>
                    {asset.tags.slice(0, 3).map((tag) => (
                      <Tag key={tag} style={{ margin: 0, fontSize: 10 }}>
                        {tag}
                      </Tag>
                    ))}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className={isStage ? "workspace-asset-empty" : undefined}>
          <p className="wf-muted">
            {queryLower || grantFilter !== "all"
              ? `没有匹配的${meta.singular}`
              : `暂无持久化${meta.singular}。点击右上角「新建${meta.singular}」上传参考图并授权给 AI 员工，生图与生视频任务即可自动引用。`}
          </p>
        </div>
      )}

      {editing !== null && (
        <CreativeAssetModal
          kind={kind}
          initial={editing === "new" ? null : editing}
          employees={activeEmployees}
          onClose={() => setEditing(null)}
          onSaved={() => {
            void client.invalidateQueries({
              queryKey: ["creative-assets", account, kind],
            });
            setEditing(null);
          }}
        />
      )}
    </>
  );

  if (isStage) return content;
  return (
    <div className="wf-section-card" aria-label={meta.title}>
      {content}
    </div>
  );
}

function CreativeAssetModal({
  kind,
  initial,
  employees,
  onClose,
  onSaved,
}: {
  kind: CreativeAssetKind;
  initial: CreativeAsset | null;
  employees: readonly Employee[];
  onClose: () => void;
  onSaved: (asset: CreativeAsset) => void;
}) {
  const { message } = App.useApp();
  const meta = kindMetaMap[kind];
  const [name, setName] = useState(initial?.name || "");
  const [description, setDescription] = useState(initial?.description || "");
  const [tags, setTags] = useState<string[]>(initial?.tags || []);
  const [employeeIds, setEmployeeIds] = useState<string[]>(
    initial?.employeeIds || [],
  );
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | undefined>(
    initial?.imageUrl,
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const handleFilePick = (file?: File) => {
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) {
      setError("素材参考图须小于 20 MB");
      return;
    }
    setError("");
    setPendingFile(file);
    setPreviewUrl(URL.createObjectURL(file));
  };

  const handleSave = async () => {
    if (!name.trim()) {
      setError(`请填写${meta.singular}名称`);
      return;
    }
    setSaving(true);
    setError("");
    try {
      const payload = {
        name: name.trim(),
        description: description.trim(),
        tags,
        employeeIds,
      };
      const res: { asset: CreativeAsset } = initial
        ? await studioApi(
            `${creativeAssetsPath}/${encodeURIComponent(initial.id)}`,
            "PATCH",
            payload,
          )
        : await studioApi(creativeAssetsPath, "POST", { kind, ...payload });

      let latest = res.asset;
      if (pendingFile) {
        const form = new FormData();
        form.set("file", pendingFile);
        const uploaded: { asset: CreativeAsset } = await studioApi(
          `${creativeAssetsPath}/${encodeURIComponent(latest.id)}/image`,
          "POST",
          form,
          { readTimeoutMs: 60_000 },
        );
        latest = uploaded.asset;
      }

      message.success(
        initial
          ? `已更新${meta.singular}并同步 AI 员工权限`
          : `已创建${meta.singular}并加入素材库`,
      );
      onSaved(latest);
    } catch (err) {
      setError((err as Error).message || `保存${meta.singular}失败`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      width={560}
      title={
        initial
          ? `编辑${meta.singular} · ${initial.name}`
          : `新建${meta.singular}（参考图 + AI 员工授权）`
      }
      onCancel={onClose}
      onOk={() => void handleSave()}
      okText={`保存至${meta.singular}库`}
      confirmLoading={saving}
      okButtonProps={{ disabled: saving || !name.trim() }}
      cancelButtonProps={{ disabled: saving }}
      mask={{ closable: !saving }}
    >
      <div className="wf-char-modal-body">
        <div className="wf-vault-modal-top">
          <label className="wf-vault-upload-box">
            <div className="wf-vault-upload-preview">
              {previewUrl ? (
                <img src={previewUrl} alt={`${meta.singular}参考图`} />
              ) : (
                <UploadOutlined />
              )}
            </div>
            <small>{previewUrl ? "更换参考图" : "上传参考图"}</small>
            <input
              type="file"
              aria-label={`上传${meta.singular}参考图`}
              accept="image/jpeg,image/png,image/webp"
              disabled={saving}
              onChange={(e) => {
                handleFilePick(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </label>
          <div className="wf-vault-modal-fields">
            <Input
              aria-label={`${meta.singular}名称`}
              placeholder={meta.namePlaceholder}
              maxLength={80}
              value={name}
              disabled={saving}
              onChange={(e) => setName(e.target.value)}
            />
            <Input.TextArea
              rows={3}
              aria-label={`${meta.singular}视觉描述`}
              placeholder={meta.descPlaceholder}
              maxLength={600}
              value={description}
              disabled={saving}
              onChange={(e) => setDescription(e.target.value)}
            />
            <Select
              mode="tags"
              style={{ width: "100%" }}
              aria-label={`${meta.singular}标签`}
              placeholder={meta.tagPlaceholder}
              value={tags}
              disabled={saving}
              maxTagCount={8}
              onChange={(vals) =>
                setTags(
                  vals
                    .map((v) => v.trim())
                    .filter(Boolean)
                    .slice(0, 12),
                )
              }
            />
          </div>
        </div>

        <div className="wf-grant-box">
          <div className="wf-grant-box-head">
            <span className="wf-char-modal-subtitle" style={{ marginBottom: 0 }}>
              <TeamOutlined /> 可引用此{meta.singular}的 AI 员工
            </span>
            {employees.length > 0 && (
              <Space size={4}>
                <Button
                  size="small"
                  type="link"
                  style={{ padding: "0 4px", height: "auto", fontSize: 11 }}
                  disabled={saving}
                  onClick={() => {
                    const mediaIds = employees
                      .filter((emp) =>
                        ["image", "video", "writing", "review"].includes(emp.kind),
                      )
                      .map((emp) => emp.id);
                    setEmployeeIds(
                      mediaIds.length ? mediaIds : employees.map((emp) => emp.id),
                    );
                  }}
                >
                  生图/视频常用
                </Button>
                <Button
                  size="small"
                  type="link"
                  style={{ padding: "0 4px", height: "auto", fontSize: 11 }}
                  disabled={saving}
                  onClick={() =>
                    setEmployeeIds(
                      employeeIds.length === employees.length
                        ? []
                        : employees.map((emp) => emp.id),
                    )
                  }
                >
                  {employeeIds.length === employees.length ? "清空" : "全选"}
                </Button>
              </Space>
            )}
          </div>
          <Select
            mode="multiple"
            allowClear
            style={{ width: "100%" }}
            aria-label={`可引用此${meta.singular}的 AI 员工`}
            placeholder={`选择可引用此${meta.singular}参考图与描述的 AI 员工`}
            value={employeeIds}
            disabled={saving}
            optionFilterProp="label"
            options={employees.map((emp) => ({
              value: emp.id,
              label: `${emp.name} · ${employeeKindLabels[emp.kind] || emp.kind}`,
            }))}
            onChange={(vals) => setEmployeeIds(vals)}
          />
          <div className="wf-grant-hint">
            授权后，对应 AI 员工在生图、生视频或脚本协作任务中会自动检索并附带此参考图与说明。
          </div>
        </div>

        {error && <Alert type="error" showIcon title={error} />}
      </div>
    </Modal>
  );
}
