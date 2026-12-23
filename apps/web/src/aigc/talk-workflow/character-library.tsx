import { useEffect, useState } from "react";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Input,
  Modal,
  Select,
  Space,
  Tag,
  Tooltip,
} from "antd";
import {
  AudioOutlined,
  DeleteOutlined,
  EditOutlined,
  PlusOutlined,
  TeamOutlined,
  UploadOutlined,
  UserOutlined,
} from "@ant-design/icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { BailianCommerceVoiceCatalog } from "../../../../../packages/contracts/src/bailian-commerce-voice";
import type { DigitalHumanCharacter } from "../../../../../packages/contracts/src/commerce-talk-workflow";
import {
  employeeKindLabels,
  type Employee,
} from "../../../../../packages/contracts/src/assistant-employees";
import { useEmployeeDirectory } from "../../assistant-employees";
import { studioApi } from "../api";
import { useClipboardPasteUpload } from "../clipboard-upload";
import {
  CommerceBailianVoice,
  bailianVoiceModelLabel,
} from "../commerce-bailian-voice";

const charactersPath = "/commerce-video/characters";
const optionsPath = "/commerce-video/options";

type VoiceOption = {
  id: string;
  name: string;
  kind: "default" | "cloned";
  provider?: "agentai" | "bailian";
  model?: string;
};

type ViewSlot = "face" | "front" | "back" | "side";
const viewSlots: Array<{ slot: ViewSlot; label: string; hint: string }> = [
  { slot: "face", label: "面部特写", hint: "正面清晰五官" },
  { slot: "front", label: "正面视图", hint: "全身/半身正面" },
  { slot: "back", label: "背面视图", hint: "背部剪裁与发型" },
  { slot: "side", label: "侧面视图", hint: "45°~90° 侧身轮廓" },
];

/**
 * 数字人角色库管理面板：
 * - 通过形象（面部特写 + 人物三视图正面/背面/侧面）+ 音频克隆创建可复用数字人角色
 * - 支持将角色库中的角色一键绑定至当前工作流参与多角度脚本出镜
 */
export function CharacterLibraryPanel({
  account,
  enabled,
  boundIds,
  disabled,
  onToggleBind,
  variant = "sidebar",
  createSignal = 0,
  searchQuery = "",
  grantFilter = "all",
}: {
  account: string;
  enabled: boolean;
  boundIds: readonly string[];
  disabled?: boolean;
  onToggleBind?: (characterId: string, checked: boolean) => void;
  variant?: "sidebar" | "stage";
  createSignal?: number;
  searchQuery?: string;
  grantFilter?: "all" | "granted" | "ungranted";
}) {
  const { message, modal } = App.useApp();
  const client = useQueryClient();
  const [editing, setEditing] = useState<DigitalHumanCharacter | "new" | null>(
    null,
  );

  useEffect(() => {
    if (createSignal > 0 && enabled && !disabled) {
      setEditing("new");
    }
  }, [createSignal, enabled, disabled]);

  const listQuery = useQuery<{ characters: DigitalHumanCharacter[] }>({
    queryKey: ["digital-human-characters", account],
    enabled,
    queryFn: ({ signal }) =>
      studioApi(charactersPath, "GET", undefined, { signal }),
  });

  const optionsQuery = useQuery<{
    voices?: VoiceOption[];
    bailian?: BailianCommerceVoiceCatalog;
  }>({
    queryKey: ["commerce-video", account, "options"],
    enabled: enabled && editing !== null,
    queryFn: ({ signal }) =>
      studioApi(optionsPath, "GET", undefined, { signal }),
  });

  const employeeDir = useEmployeeDirectory(enabled, false);
  const activeEmployees = (employeeDir.data?.employees || []).filter(
    (emp) => !emp.archived,
  );
  const employeeNameMap = new Map(
    activeEmployees.map((emp) => [emp.id, emp.name]),
  );

  const allCharacters = listQuery.data?.characters || [];
  const queryLower = searchQuery.trim().toLowerCase();
  const characters = allCharacters.filter((ch) => {
    const grantedCount = (ch.employeeIds || []).filter((id) =>
      employeeNameMap.has(id),
    ).length;
    if (grantFilter === "granted" && grantedCount === 0) return false;
    if (grantFilter === "ungranted" && grantedCount > 0) return false;
    if (!queryLower) return true;
    return `${ch.name} ${ch.persona || ""} ${ch.voiceName || ""}`
      .toLowerCase()
      .includes(queryLower);
  });

  const removeCharacter = (character: DigitalHumanCharacter) => {
    modal.confirm({
      title: `删除数字人角色「${character.name}」？`,
      content: "删除后不会影响已生成的历史成片，但新脚本无法再引用此角色。",
      okText: "删除角色",
      okButtonProps: { danger: true },
      async onOk() {
        await studioApi(
          `${charactersPath}/${encodeURIComponent(character.id)}`,
          "DELETE",
        );
        if (boundIds.includes(character.id)) {
          onToggleBind?.(character.id, false);
        }
        void client.invalidateQueries({
          queryKey: ["digital-human-characters", account],
        });
        void client.invalidateQueries({
          queryKey: ["commerce-workflow", account, "catalog"],
        });
        message.success("已删除数字人角色");
      },
    });
  };

  const isStage = variant === "stage";
  const content = (
    <>
      {!isStage && (
        <div className="wf-section-card-head">
          <span>
            <UserOutlined /> 数字人角色库
          </span>
          <Button
            size="small"
            type="primary"
            icon={<PlusOutlined />}
            disabled={!enabled || disabled}
            onClick={() => setEditing("new")}
          >
            新建角色
          </Button>
        </div>
      )}

      {characters.length ? (
        <div className={isStage ? "workspace-asset-grid" : "wf-char-list"}>
          {characters.map((ch) => {
            const bound = boundIds.includes(ch.id);
            const viewsCount = [
              ch.faceUrl,
              ch.frontUrl,
              ch.backUrl,
              ch.sideUrl,
            ].filter(Boolean).length;
            return (
              <div
                key={ch.id}
                className={`wf-char-card${bound ? " is-bound" : ""}`}
              >
                <div className="wf-char-card-top">
                  <div className="wf-char-card-title">
                    {onToggleBind && (
                      <Checkbox
                        aria-label={`绑定角色 ${ch.name} 参与脚本出镜`}
                        checked={bound}
                        disabled={disabled}
                        onChange={(e) => onToggleBind(ch.id, e.target.checked)}
                      />
                    )}
                    <strong>{ch.name}</strong>
                    <Tag style={{ margin: 0 }}>{viewsCount}/4 视图</Tag>
                  </div>
                  <Space size={2}>
                    <Button
                      size="small"
                      type="text"
                      aria-label={`编辑角色 ${ch.name}`}
                      icon={<EditOutlined />}
                      disabled={disabled}
                      onClick={() => setEditing(ch)}
                    />
                    <Button
                      size="small"
                      type="text"
                      danger
                      aria-label={`删除角色 ${ch.name}`}
                      icon={<DeleteOutlined />}
                      disabled={disabled}
                      onClick={() => removeCharacter(ch)}
                    />
                  </Space>
                </div>

                <div className="wf-char-views-mini">
                  {viewSlots.map(({ slot, label }) => {
                    const url =
                      slot === "face"
                        ? ch.faceUrl
                        : slot === "front"
                          ? ch.frontUrl
                          : slot === "back"
                            ? ch.backUrl
                            : ch.sideUrl;
                    return (
                      <div key={slot} className="wf-char-view-mini" title={label}>
                        {url ? (
                          <img src={url} alt={`${ch.name}-${label}`} />
                        ) : (
                          <span>{label.slice(0, 2)}</span>
                        )}
                      </div>
                    );
                  })}
                </div>

                <div className="wf-char-card-meta">
                  <span>
                    <AudioOutlined /> {ch.voiceName || "未绑定音色"}
                  </span>
                  {ch.persona && <span className="wf-char-persona">{ch.persona}</span>}
                  {(() => {
                    const grantedIds = (ch.employeeIds || []).filter((id) =>
                      employeeNameMap.has(id),
                    );
                    const grantedNames = grantedIds
                      .map((id) => employeeNameMap.get(id))
                      .filter(Boolean)
                      .join("、");
                    return (
                      <div className="wf-grant-row">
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
                            onClick={() => setEditing(ch)}
                          >
                            <TeamOutlined />
                            <span>
                              {grantedIds.length
                                ? `${grantedIds.length} 位 AI 员工可引用`
                                : "授权 AI 员工引用"}
                            </span>
                          </button>
                        </Tooltip>
                      </div>
                    );
                  })()}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className={isStage ? "workspace-asset-empty" : undefined}>
          <p className="wf-muted">
            {queryLower || grantFilter !== "all"
              ? "没有匹配的数字人形象"
              : "暂无数字人形象，点击右上角「新建角色」上传形象与多角度视图。"}
          </p>
        </div>
      )}

      {editing !== null && (
        <CharacterEditorModal
          account={account}
          initial={editing === "new" ? null : editing}
          voices={optionsQuery.data?.voices || []}
          bailian={optionsQuery.data?.bailian}
          employees={activeEmployees}
          onClose={() => setEditing(null)}
          onSaved={(saved) => {
            void client.invalidateQueries({
              queryKey: ["digital-human-characters", account],
            });
            void client.invalidateQueries({
              queryKey: ["commerce-workflow", account, "catalog"],
            });
            if (editing === "new" && onToggleBind) {
              onToggleBind(saved.id, true);
            }
            setEditing(null);
          }}
        />
      )}
    </>
  );

  if (isStage) return content;
  return (
    <div className="wf-section-card" aria-label="数字人角色库">
      {content}
    </div>
  );
}

function CharacterEditorModal({
  account,
  initial,
  voices,
  bailian,
  employees,
  onClose,
  onSaved,
}: {
  account: string;
  initial: DigitalHumanCharacter | null;
  voices: VoiceOption[];
  bailian?: BailianCommerceVoiceCatalog;
  employees: readonly Employee[];
  onClose: () => void;
  onSaved: (character: DigitalHumanCharacter) => void;
}) {
  const { message } = App.useApp();
  const client = useQueryClient();
  const [name, setName] = useState(initial?.name || "");
  const [persona, setPersona] = useState(initial?.persona || "");
  const [voiceId, setVoiceId] = useState(initial?.voiceId || "");
  const [voiceName, setVoiceName] = useState(initial?.voiceName || "");
  const [voiceProvider, setVoiceProvider] = useState(initial?.voiceProvider || "");
  const [voiceModel, setVoiceModel] = useState(initial?.voiceModel || "");
  const [authorized, setAuthorized] = useState(initial?.authorized ?? true);
  const [employeeIds, setEmployeeIds] = useState<string[]>(
    initial?.employeeIds || [],
  );
  const [pendingFiles, setPendingFiles] = useState<Partial<Record<ViewSlot, File>>>({});
  const [previewUrls, setPreviewUrls] = useState<Partial<Record<ViewSlot, string>>>({
    face: initial?.faceUrl,
    front: initial?.frontUrl,
    back: initial?.backUrl,
    side: initial?.sideUrl,
  });
  const [showBailian, setShowBailian] = useState(false);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [hoveredSlot, setHoveredSlot] = useState<ViewSlot | null>(null);
  const [focusedSlot, setFocusedSlot] = useState<ViewSlot | null>(null);

  const handleFilePick = (slot: ViewSlot, file?: File, fromPaste = false) => {
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) {
      setError("单张角色视图须小于 20 MB");
      return;
    }
    setError("");
    setPendingFiles((prev) => ({ ...prev, [slot]: file }));
    setPreviewUrls((prev) => ({ ...prev, [slot]: URL.createObjectURL(file) }));
    if (fromPaste) {
      const slotLabel = viewSlots.find((item) => item.slot === slot)?.label || slot;
      message.success(`已粘贴到「${slotLabel}」`);
    }
  };

  useClipboardPasteUpload({
    accept: ".jpg,.jpeg,.png,.webp",
    disabled: saving || (!hoveredSlot && !focusedSlot),
    isHovered: Boolean(hoveredSlot),
    isFocused: Boolean(focusedSlot),
    priority: "normal",
    onFiles: (files) => {
      const targetSlot = focusedSlot || hoveredSlot;
      if (targetSlot && files[0]) {
        handleFilePick(targetSlot, files[0], true);
      }
    },
  });

  const handleSave = async () => {
    if (!name.trim()) {
      setError("请填写角色名称");
      return;
    }
    if (!authorized) {
      setError("请确认已取得该角色肖像和声音的使用授权");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const payload = {
        name: name.trim(),
        persona: persona.trim(),
        voiceId,
        voiceName,
        voiceProvider,
        voiceModel,
        authorized,
        employeeIds,
      };
      const res: { character: DigitalHumanCharacter } = initial
        ? await studioApi(
            `${charactersPath}/${encodeURIComponent(initial.id)}`,
            "PATCH",
            payload,
          )
        : await studioApi(charactersPath, "POST", payload);

      let latest = res.character;
      for (const slot of ["face", "front", "back", "side"] as const) {
        const file = pendingFiles[slot];
        if (!file) continue;
        const form = new FormData();
        form.set("slot", slot);
        form.set("file", file);
        const uploaded: { character: DigitalHumanCharacter } = await studioApi(
          `${charactersPath}/${encodeURIComponent(latest.id)}/views`,
          "POST",
          form,
          { readTimeoutMs: 60_000 },
        );
        latest = uploaded.character;
      }

      message.success(initial ? "已更新数字人角色" : "已创建数字人角色并加入角色库");
      onSaved(latest);
    } catch (err) {
      setError((err as Error).message || "保存数字人角色失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      width={620}
      title={initial ? `编辑数字人角色 · ${initial.name}` : "新建数字人角色（面部 + 三视图 + 音色克隆）"}
      onCancel={onClose}
      onOk={() => void handleSave()}
      okText="保存至角色库"
      confirmLoading={saving}
      okButtonProps={{ disabled: saving || voiceBusy || !name.trim() || !authorized }}
      cancelButtonProps={{ disabled: saving || voiceBusy }}
      mask={{ closable: !saving && !voiceBusy }}
    >
      <div className="wf-char-modal-body">
        <Input
          aria-label="数字人角色名称"
          placeholder="角色名称（例如：主理人小雅、通勤模特阿琳）"
          maxLength={60}
          value={name}
          disabled={saving}
          onChange={(e) => setName(e.target.value)}
        />
        <Input.TextArea
          rows={2}
          aria-label="角色人设与身形描述"
          placeholder="角色人设、身形与风格描述（例如：165cm 梨形身材，日常通勤温柔御姐风，自然松弛感）"
          maxLength={400}
          value={persona}
          disabled={saving}
          onChange={(e) => setPersona(e.target.value)}
        />

        <div>
          <div className="wf-char-modal-subtitle">
            角色形象视图（上传面部特写 + 正面 / 背面 / 侧面三视图，悬停或聚焦槽位可 Ctrl+V 粘贴）
          </div>
          <div className="wf-char-upload-grid">
            {viewSlots.map(({ slot, label, hint }) => (
              <label
                key={slot}
                className={`wf-char-upload-slot${hoveredSlot === slot || focusedSlot === slot ? " is-paste-ready" : ""}`}
                tabIndex={0}
                onMouseEnter={() => setHoveredSlot(slot)}
                onMouseLeave={() => setHoveredSlot((prev) => (prev === slot ? null : prev))}
                onFocus={() => setFocusedSlot(slot)}
                onBlur={() => setFocusedSlot((prev) => (prev === slot ? null : prev))}
              >
                <div className="wf-char-upload-preview">
                  {previewUrls[slot] ? (
                    <img src={previewUrls[slot]} alt={label} />
                  ) : (
                    <UploadOutlined />
                  )}
                </div>
                <strong>{label}</strong>
                <small>{hint}</small>
                <input
                  type="file"
                  aria-label={`上传${label}`}
                  accept="image/jpeg,image/png,image/webp"
                  disabled={saving}
                  onChange={(e) => {
                    handleFilePick(slot, e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
              </label>
            ))}
          </div>
        </div>

        <div className="wf-char-voice-box">
          <div className="wf-char-modal-subtitle">绑定克隆音色（支持直接复刻百炼专属音色）</div>
          <Space wrap style={{ width: "100%" }}>
            <Select
              style={{ minWidth: 260, flex: 1 }}
              allowClear
              aria-label="选择角色克隆音色"
              placeholder="选择已克隆音色或系统音色"
              value={voiceId || undefined}
              disabled={saving || voiceBusy}
              options={voices.map((v) => ({
                value: v.id,
                label:
                  v.provider === "bailian"
                    ? `${v.name}（百炼 · ${bailianVoiceModelLabel(v.model as any) || "克隆音色"}）`
                    : v.kind === "cloned"
                      ? `${v.name}（克隆音色）`
                      : v.name,
              }))}
              onChange={(val) => {
                if (!val) {
                  setVoiceId("");
                  setVoiceName("");
                  setVoiceProvider("");
                  setVoiceModel("");
                  return;
                }
                const picked = voices.find((v) => v.id === val);
                setVoiceId(val);
                setVoiceName(picked?.name || val);
                setVoiceProvider(picked?.provider || "default");
                setVoiceModel(picked?.model || "");
              }}
            />
            {bailian && (
              <Button
                size="small"
                disabled={saving || voiceBusy}
                onClick={() => setShowBailian(!showBailian)}
              >
                {showBailian ? "收起音频克隆" : "百炼音频克隆"}
              </Button>
            )}
          </Space>

          {showBailian && bailian && (
            <div style={{ marginTop: 8 }}>
              <CommerceBailianVoice
                account={account}
                catalog={bailian}
                disabled={saving}
                onBusy={setVoiceBusy}
                onRecheck={() =>
                  void client.invalidateQueries({
                    queryKey: ["commerce-video", account, "options"],
                  })
                }
                onSelect={(voice) => {
                  const id = `bailian:${voice.id}`;
                  setVoiceId(id);
                  setVoiceName(voice.name);
                  setVoiceProvider("bailian");
                  setVoiceModel(voice.model);
                  setShowBailian(false);
                  void client.invalidateQueries({
                    queryKey: ["commerce-video", account, "options"],
                  });
                }}
                onRemoved={(id) => {
                  if (voiceId === `bailian:${id}`) {
                    setVoiceId("");
                    setVoiceName("");
                    setVoiceProvider("");
                    setVoiceModel("");
                  }
                }}
              />
            </div>
          )}
        </div>

        <div className="wf-grant-box">
          <div className="wf-grant-box-head">
            <span className="wf-char-modal-subtitle" style={{ marginBottom: 0 }}>
              <TeamOutlined /> 可引用此角色的 AI 员工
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
            aria-label="可引用此角色的 AI 员工"
            placeholder="选择可引用此角色视图、人设与音色的 AI 员工（同知识库授权）"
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
            授权后，对应 AI 员工在生图、生视频或写脚本时会自动调用此角色的面部/三视图参考图与人设信息。
          </div>
        </div>

        <Checkbox
          checked={authorized}
          disabled={saving}
          onChange={(e) => setAuthorized(e.target.checked)}
        >
          我已取得该角色肖像（面部及三视图）和声音克隆的使用授权，可用于脚本多角度出镜生成。
        </Checkbox>

        {error && <Alert type="error" showIcon title={error} />}
      </div>
    </Modal>
  );
}
