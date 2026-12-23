import { useEffect, useRef, useState } from "react";
import {
  Alert,
  App,
  Button,
  Card,
  Checkbox,
  Collapse,
  Empty,
  Form,
  Input,
  Segmented,
  Select,
  Space,
  Tabs,
  Tag,
  Upload,
} from "antd";
import {
  SaveOutlined,
  PlayCircleOutlined,
  UploadOutlined,
} from "@ant-design/icons";
import { AssetInput, Media, TaskList } from "./components";
import { assetUrl, studioApi, stateText, type Item } from "./api";
import { CozyClayShotEditor } from "./cozyclay-shot";
import { PublicReferenceInput } from "./public-reference-input";
import { LocalReferencePicker } from "./local-media-picker";
import { DetailStudio } from "./detail-studio";
import { AigcKnowledgeBar, AigcKnowledgeHitTags } from "./knowledge-bridge";
import type { AigcKnowledgeHitSummary } from "../../../../packages/contracts/src/aigc-knowledge";

type EditorProps = {
  initial: Item;
  catalog: Item;
  status: Item;
  tasks: Item[];
  refresh: () => void;
  onDirty: (value: boolean) => void;
  onRefreshAll?: () => void;
  onOpenSettings?: () => void;
  settingsLabel?: string;
};
export function VideoEditor({
  initial,
  catalog,
  status,
  tasks,
  refresh,
  onDirty,
}: EditorProps) {
  const { message } = App.useApp();
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState("");
  const [referenceImporting, setReferenceImporting] = useState(false);
  const [referenceUploading, setReferenceUploading] = useState(false);
  const [localImporting, setLocalImporting] = useState(false);
  const referenceBusy = referenceImporting || referenceUploading || localImporting;
  const patch = (values: Item) => {
    setDraft((p: Item) => ({ ...p, ...values }));
    onDirty(true);
  };
  const patchAssets = (values: Item) => {
    setDraft((p: Item) => ({ ...p, assets: { ...p.assets, ...values } }));
    onDirty(true);
  };
  const save = async (changes = draft) => {
    const value = await studioApi("/projects", "PUT", changes);
    setDraft(value);
    onDirty(false);
    refresh();
    return value;
  };
  const saveCozyclay = async (cozyclay: Item | null, generate: boolean) => {
    try {
      await save({ ...draft, cozyclay });
      if (generate) await studioApi("/tasks/generate", "POST", { projectId: draft.id, cozyclay: true });
      void message.success(generate ? "绑定片段已加入生成队列" : "镜头绑定已保存");
      refresh();
      return true;
    } catch (error) {
      void message.error((error as Error).message);
      return false;
    }
  };
  const run = async (action: string) => {
    setBusy(action);
    try {
      await save();
      if (action !== "save") {
        await studioApi(`/tasks/${action}`, "POST", { projectId: draft.id });
        message.success("已加入生成队列");
      } else message.success("项目已保存");
      refresh();
    } catch (e: any) {
      message.error(e.message);
    } finally {
      setBusy("");
    }
  };
  const videoProviders: Item[] = catalog.video || [];
  const provider =
    videoProviders.find((x) => x.id === draft.videoSelection?.providerId) ||
    videoProviders[0];
  const unavailableVideo = Boolean(
    draft.videoSelection?.providerId &&
    !videoProviders.some(
      (p) =>
        p.id === draft.videoSelection.providerId &&
        p.models.some((m: Item) => m.id === draft.videoSelection.modelId),
    ),
  );
  const models = provider?.models.filter((m: Item) => !m.legacy) || [];
  const model =
    models.find((x: Item) => x.id === draft.videoSelection?.modelId) ||
    models[0];
  const projectTasks = tasks.filter((t) => t.projectId === draft.id);
  const active = projectTasks.some(
    (t) => !["completed", "failed", "attention", "paused"].includes(t.stage),
  );
  const assets = draft.assets;
  return (
    <div className="aigc-editor">
      <div className="aigc-editor-main">
        <Form layout="vertical">
          {unavailableVideo && (
            <Alert
              type="warning"
              title="原视频线路已移出可选列表"
              description="已提交任务仍按原任务编号查询。提交新任务前，请改用当前视频服务并保存。"
              action={
                <Button
                  onClick={() =>
                    patch({
                      videoSelection: {
                        providerId: videoProviders[0]?.id,
                        modelId: videoProviders[0]?.models[0]?.id,
                        resolution:
                          videoProviders[0]?.models[0]?.resolutions[0],
                      },
                    })
                  }
                >
                  改用当前视频服务
                </Button>
              }
            />
          )}
          <Form.Item label="项目名称" htmlFor="aigc-project-name">
            <Input
              id="aigc-project-name"
              value={draft.name}
              maxLength={100}
              onChange={(e) => patch({ name: e.target.value })}
            />
          </Form.Item>
          <div className="aigc-form-grid">
            <Form.Item label="复刻方式">
              <Select
                value={draft.replicationMode}
                onChange={(replicationMode) => patch({ replicationMode })}
                options={[
                  { value: "relative", label: "相对复刻 · 保留展示逻辑" },
                  { value: "complete", label: "完整复刻 · 保留镜头节奏" },
                ]}
              />
            </Form.Item>
            <Form.Item label="场景">
              <Select
                value={draft.sceneMode}
                onChange={(sceneMode) => patch({ sceneMode })}
                options={[
                  { value: "reference", label: "跟随参考视频" },
                  { value: "smart", label: "智能适配" },
                  { value: "custom", label: "使用场景图片" },
                ]}
              />
            </Form.Item>
          </div>
          <div className="aigc-upload-grid">
            <Space orientation="vertical" size="small">
              <AssetInput
                label="参考视频"
                kind="video"
                projectId={draft.id}
                files={assets.video ? [assets.video] : []}
                single
                maximum={status.maxUploadBytes / 1024 / 1024}
                disabled={active || Boolean(busy) || referenceImporting || localImporting}
                onUploading={setReferenceUploading}
                onChange={(files) => patchAssets({ video: files[0] })}
              />
              <PublicReferenceInput
                projectId={draft.id}
                disabled={active || Boolean(busy) || referenceUploading || localImporting}
                onBusy={setReferenceImporting}
                onImport={(asset) => patchAssets({ video: asset })}
              />
              <LocalReferencePicker
                projectId={draft.id}
                maxBytes={status.maxUploadBytes || 20 * 1024 * 1024}
                disabled={active || Boolean(busy) || referenceUploading || referenceImporting}
                onBusy={setLocalImporting}
                onImport={(asset) => patchAssets({ video: asset })}
              />
            </Space>
            {!draft.cast && <AssetInput
              label="人物原图"
              kind="model"
              projectId={draft.id}
              files={assets.modelImages}
              onChange={(modelImages) => patchAssets({ modelImages })}
            />}
            {!draft.cast && <AssetInput
              label="商品原图"
              kind="product"
              projectId={draft.id}
              files={assets.productImages}
              onChange={(productImages) => patchAssets({ productImages })}
            />}
            {draft.sceneMode === "custom" && (
              <AssetInput
                label="场景图片"
                kind="scene"
                projectId={draft.id}
                files={assets.sceneImages}
                onChange={(sceneImages) => patchAssets({ sceneImages })}
              />
            )}
          </div>
          <div className="aigc-form-grid">
            <Form.Item label="视频服务">
              <Select
                value={provider?.id}
                onChange={(providerId) => {
                  const next = videoProviders.find((p) => p.id === providerId);
                  const m = next?.models.find((m: Item) => !m.legacy);
                  patch({
                    videoSelection: {
                      providerId,
                      modelId: m?.id,
                      resolution: m?.resolutions[0],
                    },
                  });
                }}
                options={videoProviders.map((p, i) => ({
                  value: p.id,
                  label: `视频服务 ${i + 1}${p.configured ? "" : " · 未配置"}`,
                }))}
              />
            </Form.Item>
            <Form.Item label="生成模型">
              <Select
                value={model?.id}
                onChange={(modelId) => {
                  const m = models.find((m: Item) => m.id === modelId);
                  patch({
                    videoSelection: {
                      providerId: provider.id,
                      modelId,
                      resolution: m?.resolutions[0],
                    },
                  });
                }}
                options={models.map((m: Item, i: number) => ({
                  value: m.id,
                  label: `视频创作 ${i + 1}`,
                }))}
              />
            </Form.Item>
            <Form.Item label="画面比例">
              <Select
                value={draft.videoAspectRatio}
                onChange={(videoAspectRatio) => patch({ videoAspectRatio })}
                options={[
                  "9:16",
                  "16:9",
                  "1:1",
                  "4:3",
                  "3:4",
                  "21:9",
                  "2:3",
                  "3:2",
                ]
                  .filter((r) => !model || model.aspects.includes(r))
                  .map((value) => ({ value, label: value }))}
              />
            </Form.Item>
            <Form.Item label="画质">
              <Select
                value={
                  draft.videoSelection?.resolution || model?.resolutions[0]
                }
                onChange={(resolution) =>
                  patch({
                    videoSelection: {
                      providerId: provider.id,
                      modelId: model.id,
                      resolution,
                    },
                  })
                }
                options={model?.resolutions.map((value: string) => ({
                  value,
                  label: value,
                }))}
              />
            </Form.Item>
          </div>
          <CozyClayShotEditor
            key={draft.id}
            project={draft}
            model={model}
            active={active}
            compileId={projectTasks.find(t => t.type === "compile" && t.stage === "completed")?.id}
            onCast={cast => patch({ cast })}
            onPending={() => onDirty(true)}
            onSave={saveCozyclay}
          />
          <Form.Item label="创作说明">
            <Input.TextArea
              rows={4}
              value={draft.notes}
              maxLength={10000}
              onChange={(e) => patch({ notes: e.target.value })}
              placeholder="描述要保留的镜头、服装细节、动作与场景要求"
            />
          </Form.Item>
          <Collapse
            items={[
              {
                key: "advanced",
                label: "更多素材与实测资料",
                children: (
                  <>
                    <AssetInput
                      label="已有脚本模板（制作同款）"
                      kind="template"
                      projectId={draft.id}
                      single
                      files={
                        assets.reusableTemplate ? [assets.reusableTemplate] : []
                      }
                      onChange={(files) =>
                        patch({
                          assets: { ...assets, reusableTemplate: files[0] },
                        })
                      }
                    />
                    <Form.Item label="衣长（厘米，复用模板时填写）">
                      <Input
                        value={
                          draft.productMeasurements.find(
                            (x: Item) => x.label === "衣长",
                          )?.value
                        }
                        onChange={(e) =>
                          patch({
                            productMeasurements: [
                              {
                                id: "garment-length",
                                label: "衣长",
                                value: e.target.value,
                                unit: "cm",
                              },
                            ],
                          })
                        }
                      />
                    </Form.Item>
                    <AssetInput
                      label="补充实测资料"
                      kind="text"
                      projectId={draft.id}
                      single
                      files={assets.customInput ? [assets.customInput] : []}
                      onChange={(files) =>
                        patch({ assets: { ...assets, customInput: files[0] } })
                      }
                    />
                    {model?.mediaReferences?.video && (
                      <AssetInput
                        label="生成阶段参考视频"
                        kind="referenceVideo"
                        projectId={draft.id}
                        files={assets.referenceVideos || []}
                        maximum={Math.min(
                          50,
                          status.maxUploadBytes / 1024 / 1024,
                        )}
                        onChange={(referenceVideos) =>
                          patch({ assets: { ...assets, referenceVideos } })
                        }
                      />
                    )}
                    {model?.mediaReferences?.audio && (
                      <AssetInput
                        label="生成阶段参考音频"
                        kind="referenceAudio"
                        projectId={draft.id}
                        files={assets.referenceAudios || []}
                        maximum={15}
                        onChange={(referenceAudios) =>
                          patch({ assets: { ...assets, referenceAudios } })
                        }
                      />
                    )}
                    <Checkbox
                      checked={draft.saveReusableTemplate}
                      onChange={(e) =>
                        patch({ saveReusableTemplate: e.target.checked })
                      }
                    >
                      保存可复用模板
                    </Checkbox>
                  </>
                ),
              },
            ]}
          />
          <div className="aigc-editor-actions">
            <Button
              icon={<SaveOutlined />}
              loading={busy === "save"}
              disabled={active || referenceBusy}
              onClick={() => run("save")}
            >
              保存项目
            </Button>
            <Button
              type="primary"
              icon={<PlayCircleOutlined />}
              loading={busy === "compile"}
              disabled={active || referenceBusy || !status.compile}
              onClick={() => run("compile")}
            >
              拆解参考视频
            </Button>
            <Button
              loading={busy === "generate"}
              disabled={
                active ||
                referenceBusy ||
                !model?.configured ||
                (!draft.compileTaskId &&
                  !projectTasks.some(
                    (t) => t.type === "compile" && t.stage === "completed",
                  ))
              }
              onClick={() => run("generate")}
            >
              生成成片
            </Button>
          </div>
          {!status.compile && (
            <Alert
              type="info"
              title="拆解服务未就绪：请在系统设置中启用并验证智能服务。素材与草稿可以先保存。"
            />
          )}
          {!model?.configured && (
            <Alert
              style={{ marginTop: 12 }}
              type="info"
              title="当前视频模型尚未配置。请在服务设置中保存对应 Key，或选择已配置的模型。"
            />
          )}
        </Form>
      </div>
      <aside className="aigc-editor-side">
        <h3>项目进度</h3>
        <TaskList tasks={projectTasks} reload={refresh} />
      </aside>
    </div>
  );
}

export function DetailEditor(props: EditorProps) {
  return <DetailStudio {...props} />;
}

export function DigitalEditor({ initial, refresh, onDirty }: EditorProps) {
  const { message } = App.useApp();
  const [draft, setDraft] = useState(initial);
  const [catalog, setCatalog] = useState<Item>({});
  const [busy, setBusy] = useState("");
  const [audio, setAudio] = useState<File>();
  const [operations, setOperations] = useState<Item[]>(
    initial.operations || [],
  );
  const [session, setSession] = useState<Item>();
  const [kbConfig, setKbConfig] = useState<{
    knowledgeEnabled: boolean;
    knowledgeNoteIds: string[];
  }>({ knowledgeEnabled: true, knowledgeNoteIds: [] });
  const [kbPrompt, setKbPrompt] = useState("");
  const [kbBusy, setKbBusy] = useState<"" | "generate" | "polish">("");
  const [kbHits, setKbHits] = useState<AigcKnowledgeHitSummary[]>([]);

  const runDigitalKnowledgeScript = async (action: "generate" | "polish") => {
    const prompt =
      kbPrompt.trim() ||
      (action === "polish"
        ? "保留核心卖点，润色得更自然口语、去 AI 味、前 3 秒更有吸引力"
        : `围绕「${draft.name || "本款商品"}」生成一段自然有感染力的数字人口播稿`);
    setKbBusy(action);
    try {
      const selectedAvatar = (catalog.avatars || []).find(
        (a: Item) => a.id === draft.avatarId,
      );
      const res = (await studioApi("/digital-human/knowledge-assist", "POST", {
        mode: "script",
        prompt,
        ...(action === "polish" && draft.text ? { existingScript: draft.text } : {}),
        maxChars: Math.min(1500, catalog.maxTextLength || 1500),
        avatarName: selectedAvatar?.name,
        knowledgeEnabled: kbConfig.knowledgeEnabled,
        knowledgeNoteIds: kbConfig.knowledgeNoteIds,
      })) as {
        text: string;
        knowledgeHits?: AigcKnowledgeHitSummary[];
      };
      if (res.text) {
        patch({ text: res.text });
        message.success(
          action === "polish"
            ? "已结合知识库完成口播文案润色"
            : "已结合知识库生成口播文案",
        );
      }
      setKbHits(Array.isArray(res.knowledgeHits) ? res.knowledgeHits : []);
    } catch (e: any) {
      message.error(e.message || "知识库生成口播文案失败");
    } finally {
      setKbBusy("");
    }
  };
  const load = async () => {
    const [c, p] = await Promise.all([
      studioApi("/digital-human/catalog"),
      studioApi(`/digital-human/projects/${initial.id}`),
    ]);
    setCatalog(c);
    setOperations(p.operations || []);
    return p;
  };
  useEffect(() => {
    void load().catch((e: any) => message.error(e.message));
    const timer = setInterval(() => {
      if (!document.hidden) void load().catch(() => {});
    }, 6000);
    return () => clearInterval(timer);
  }, [initial.id]);
  const patch = (value: Item) => {
    setDraft((p: Item) => ({ ...p, ...value }));
    onDirty(true);
  };
  const run = async (action: string) => {
    setBusy(action);
    try {
      const p = await studioApi(
        `/digital-human/projects/${draft.id}`,
        "PUT",
        draft,
      );
      setDraft(p);
      onDirty(false);
      if (action !== "save") {
        let body: Item | FormData = {
          requestId: crypto.randomUUID(),
          text: draft.text,
          avatarId: draft.avatarId,
          voice: draft.voice,
        };
        if (action === "videos" && audio) {
          const form = new FormData();
          form.set("file", audio);
          for (const [k, v] of Object.entries(body))
            form.set(k, String(v || ""));
          body = form;
        }
        const op = await studioApi(
          `/digital-human/projects/${draft.id}/${action}`,
          "POST",
          body,
        );
        if (action === "sessions") setSession(op);
      }
      await load();
      refresh();
    } catch (e: any) {
      message.error(e.message);
    } finally {
      setBusy("");
    }
  };
  return (
    <div className="aigc-editor">
      <div className="aigc-editor-main">
        <Form layout="vertical">
          {!catalog.enabled && (
            <Alert
              type="info"
              showIcon
              title="数字人服务未启用"
              description="先在 AIGC 服务设置中配置 OpenTalking 地址，检测真实模型并选定形象模板。"
            />
          )}
          <Form.Item label="项目名称" htmlFor="aigc-project-name">
            <Input
              id="aigc-project-name"
              value={draft.name}
              onChange={(e) => patch({ name: e.target.value })}
            />
          </Form.Item>
          <Form.Item label="形象">
            <Select
              placeholder="选择数字人形象"
              value={draft.avatarId || undefined}
              onChange={(avatarId) => patch({ avatarId })}
              options={(catalog.avatars || []).map((a: Item) => ({
                value: a.id,
                label: a.name,
              }))}
            />
          </Form.Item>
          <Collapse
            items={[
              {
                key: "avatar",
                label: "创建我的形象",
                children: <AvatarCreator catalog={catalog} reload={load} />,
              },
            ]}
          />
          <Form.Item label="声音">
            <Select
              allowClear
              value={draft.voice || undefined}
              onChange={(voice) => patch({ voice: voice || "" })}
              placeholder="默认声音"
              options={(catalog.voices || []).map((v: Item) => ({
                value: v.id,
                label: v.label,
              }))}
            />
          </Form.Item>
          <AigcKnowledgeBar
            domain="digital_human"
            enabled={kbConfig.knowledgeEnabled}
            noteIds={kbConfig.knowledgeNoteIds}
            hits={kbHits}
            onChange={setKbConfig}
          />
          <Tabs
            items={[
              {
                key: "text",
                label: "口播文案",
                children: (
                  <>
                    <div className="aigc-kb-assist-panel">
                      <div className="aigc-kb-assist-row">
                        <Input
                          size="small"
                          value={kbPrompt}
                          placeholder="输入口播主题或卖点需求（如：30秒秋冬大衣显瘦种草，亲切自然语气）"
                          allowClear
                          onChange={(e) => setKbPrompt(e.target.value)}
                          onPressEnter={() => void runDigitalKnowledgeScript("generate")}
                        />
                        <Button
                          size="small"
                          type="primary"
                          loading={kbBusy === "generate"}
                          onClick={() => void runDigitalKnowledgeScript("generate")}
                        >
                          AI 写口播稿
                        </Button>
                        <Button
                          size="small"
                          loading={kbBusy === "polish"}
                          disabled={!String(draft.text || "").trim()}
                          onClick={() => void runDigitalKnowledgeScript("polish")}
                        >
                          润色当前文案
                        </Button>
                      </div>
                    </div>
                    <Input.TextArea
                      rows={7}
                      maxLength={catalog.maxTextLength || 1500}
                      showCount
                      value={draft.text}
                      onChange={(e) => patch({ text: e.target.value })}
                    />
                    {!catalog.textEnabled && (
                      <p className="aigc-muted">
                        当前服务未启用文字合成，请上传口播音频。
                      </p>
                    )}
                  </>
                ),
              },
              {
                key: "audio",
                label: "上传口播音频",
                children: (
                  <Upload
                    maxCount={1}
                    accept=".mp3,.wav,.m4a,.ogg,.webm"
                    beforeUpload={(file) => {
                      if (file.size > 10 * 1024 * 1024) {
                        message.error("音频须小于 10 MB");
                        return Upload.LIST_IGNORE;
                      }
                      setAudio(file);
                      return false;
                    }}
                    onRemove={() => setAudio(undefined)}
                  >
                    <Button icon={<UploadOutlined />}>
                      选择音频（最多 180 秒）
                    </Button>
                  </Upload>
                ),
              },
            ]}
          />
          <div className="aigc-editor-actions">
            <Button
              icon={<SaveOutlined />}
              loading={busy === "save"}
              onClick={() => run("save")}
            >
              保存项目
            </Button>
            <Button
              type="primary"
              loading={busy === "videos"}
              disabled={
                !catalog.enabled ||
                !draft.avatarId ||
                (!audio && !catalog.textEnabled)
              }
              onClick={() => run("videos")}
            >
              生成口播视频
            </Button>
            <Button
              loading={busy === "sessions"}
              disabled={
                !catalog.enabled ||
                !catalog.realtimeEnabled ||
                !draft.avatarId ||
                Boolean(session)
              }
              onClick={() => run("sessions")}
            >
              开始实时互动
            </Button>
          </div>
        </Form>
        {session && (
          <LiveSession
            operation={operations.find((op) => op.id === session.id) || session}
            avatarName={
              (catalog.avatars || []).find((a: Item) => a.id === draft.avatarId)?.name
            }
            kbConfig={kbConfig}
            onClose={() => {
              setSession(undefined);
              void load();
            }}
          />
        )}
      </div>
      <aside className="aigc-editor-side">
        <h3>数字人任务</h3>
        {!operations.length && (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="暂无生成任务"
          />
        )}
        {operations.map((op) => (
          <section className="aigc-task" key={op.id}>
            <Tag>{stateText[op.status] || op.status}</Tag>
            <span>{op.type === "video" ? "口播视频" : "实时互动"}</span>
            <p>{op.message}</p>
            {op.output && (
              <>
                <Media
                  file={{
                    path: op.output,
                    name: "口播视频.mp4",
                    mime: "video/mp4",
                  }}
                />
                <a href={assetUrl(op.output, true)}>下载视频</a>
              </>
            )}
            {["starting", "ready"].includes(op.status) &&
              op.type === "session" &&
              !session && (
                <Button onClick={() => setSession(op)}>进入会话</Button>
              )}
          </section>
        ))}
      </aside>
    </div>
  );
}
function AvatarCreator({
  catalog,
  reload,
}: {
  catalog: Item;
  reload: () => Promise<any>;
}) {
  const { message } = App.useApp();
  const [name, setName] = useState("");
  const [templateId, setTemplateId] = useState<string>();
  const [busy, setBusy] = useState(false);
  return (
    <Space orientation="vertical" style={{ width: "100%" }}>
      <Input
        placeholder="形象名称"
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Select
        style={{ width: "100%" }}
        placeholder="形象模板"
        value={templateId}
        onChange={setTemplateId}
        options={(catalog.templates || []).map((t: Item) => ({
          value: t.id,
          label: t.name,
        }))}
      />
      <Upload
        showUploadList={false}
        accept=".jpg,.jpeg,.png,.webp,.mp4,.webm"
        disabled={!catalog.enabled || !templateId || busy}
        beforeUpload={async (file) => {
          if (file.size > 10 * 1024 * 1024) {
            message.error("素材须小于 10 MB");
            return false;
          }
          setBusy(true);
          try {
            const form = new FormData();
            form.set("file", file);
            form.set("name", name);
            form.set("templateId", templateId!);
            form.set("requestId", crypto.randomUUID());
            await studioApi("/digital-human/avatars", "POST", form);
            await reload();
          } catch (e: any) {
            message.error(e.message);
          } finally {
            setBusy(false);
          }
          return false;
        }}
      >
        <Button loading={busy} disabled={!catalog.enabled || !templateId}>
          上传照片 / 视频创建形象
        </Button>
      </Upload>
    </Space>
  );
}
function LiveSession({
  operation,
  avatarName,
  kbConfig,
  onClose,
}: {
  operation: Item;
  avatarName?: string;
  kbConfig: { knowledgeEnabled: boolean; knowledgeNoteIds: string[] };
  onClose: () => void;
}) {
  const { message } = App.useApp();
  const video = useRef<HTMLVideoElement>(null);
  const peer = useRef<RTCPeerConnection | undefined>(undefined);
  const [connected, setConnected] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [liveMode, setLiveMode] = useState<"direct" | "kb_qa">("kb_qa");
  const [qaBusy, setQaBusy] = useState(false);
  const [qaHits, setQaHits] = useState<AigcKnowledgeHitSummary[]>([]);
  const [qaHistory, setQaHistory] = useState<
    Array<{ role: "user" | "assistant"; content: string }>
  >([]);
  const base = `/digital-human/sessions/${operation.id}`;
  useEffect(() => {
    let alive = true;
    const timer = setInterval(() => {
      void studioApi(`${base}/heartbeat`, "POST", {}).catch((e) => {
        if (alive) setError(e.message);
      });
    }, 20000);
    return () => {
      alive = false;
      clearInterval(timer);
      peer.current?.close();
      void studioApi(`${base}/close`, "POST", {}).catch(() => {});
    };
  }, [base]);
  const connect = async () => {
    setError("");
    try {
      const ice = await studioApi(`${base}/ice`, "POST", {});
      const pc = new RTCPeerConnection(ice);
      peer.current = pc;
      pc.addTransceiver("video", { direction: "recvonly" });
      pc.addTransceiver("audio", { direction: "recvonly" });
      pc.ontrack = (e) => {
        if (video.current)
          video.current.srcObject = e.streams[0] || new MediaStream([e.track]);
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "connected") {
          setConnected(true);
          void studioApi(`${base}/connected`, "POST", {});
        }
        if (["failed", "disconnected"].includes(pc.connectionState)) {
          setConnected(false);
          setError("音视频连接已断开，可重新连接或结束会话");
        }
      };
      await pc.setLocalDescription(await pc.createOffer());
      await new Promise<void>((resolve) => {
        if (pc.iceGatheringState === "complete") return resolve();
        const timer = setTimeout(resolve, 6000);
        pc.addEventListener("icegatheringstatechange", () => {
          if (pc.iceGatheringState === "complete") {
            clearTimeout(timer);
            resolve();
          }
        });
      });
      const answer = await studioApi(`${base}/offer`, "POST", {
        type: "offer",
        sdp: pc.localDescription?.sdp,
      });
      await pc.setRemoteDescription(answer);
    } catch (e: any) {
      setError(e.message);
      peer.current?.close();
    }
  };
  return (
    <Card
      title="实时互动"
      extra={
        <Button
          onClick={async () => {
            await studioApi(`${base}/close`, "POST", {}).catch((e) =>
              message.error(e.message),
            );
            onClose();
          }}
        >
          结束会话
        </Button>
      }
    >
      <video
        ref={video}
        autoPlay
        playsInline
        controls
        className="aigc-result-video"
      />
      {error && <Alert type="warning" title={error} />}
      <Space orientation="vertical" style={{ width: "100%" }}>
        {!connected && (
          <Button disabled={operation.status !== "ready"} onClick={connect}>
            {operation.status === "ready" ? "连接音视频" : "形象准备中…"}
          </Button>
        )}
        <Segmented
          size="small"
          value={liveMode}
          onChange={(v) => setLiveMode(v as "direct" | "kb_qa")}
          options={[
            { value: "kb_qa", label: "知识库智能问答" },
            { value: "direct", label: "直接朗读" },
          ]}
        />
        <Input.TextArea
          placeholder={
            liveMode === "kb_qa"
              ? "输入观众提问，数字人将结合知识库实时生成专业口语回答并播报"
              : "输入让数字人说的话"
          }
          maxLength={2000}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        {qaHits.length > 0 && <AigcKnowledgeHitTags hits={qaHits} />}
        <Space>
          <Button
            type="primary"
            loading={qaBusy}
            disabled={!connected || !text.trim()}
            onClick={async () => {
              const promptText = text.trim();
              if (!promptText) return;
              try {
                let speakText = promptText;
                if (liveMode === "kb_qa") {
                  setQaBusy(true);
                  const qaRes = (await studioApi(
                    "/digital-human/knowledge-assist",
                    "POST",
                    {
                      mode: "qa_reply",
                      prompt: promptText,
                      avatarName,
                      history: qaHistory.slice(-6),
                      knowledgeEnabled: kbConfig.knowledgeEnabled,
                      knowledgeNoteIds: kbConfig.knowledgeNoteIds,
                    },
                  )) as {
                    reply: string;
                    knowledgeHits?: AigcKnowledgeHitSummary[];
                  };
                  speakText = qaRes.reply;
                  setQaHits(Array.isArray(qaRes.knowledgeHits) ? qaRes.knowledgeHits : []);
                  setQaHistory((prev) =>
                    [
                      ...prev,
                      { role: "user" as const, content: promptText.slice(0, 780) },
                      { role: "assistant" as const, content: speakText.slice(0, 780) },
                    ].slice(-8),
                  );
                }
                await studioApi(`${base}/speak`, "POST", {
                  text: speakText,
                  requestId: crypto.randomUUID(),
                });
                setText("");
              } catch (e: any) {
                message.error(e.message);
              } finally {
                setQaBusy(false);
              }
            }}
          >
            {liveMode === "kb_qa" ? "智能作答并播报" : "发送"}
          </Button>
          <Button
            disabled={!connected}
            onClick={() =>
              studioApi(`${base}/interrupt`, "POST", {}).catch((e) =>
                message.error(e.message),
              )
            }
          >
            打断
          </Button>
        </Space>
      </Space>
    </Card>
  );
}
