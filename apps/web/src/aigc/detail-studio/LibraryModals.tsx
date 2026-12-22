/**
 * 电商详情页高定工作室 · 资产库导入与反向沉淀弹窗组件
 */
import {
  Alert,
  Button,
  Checkbox,
  Empty,
  Form,
  Input,
  Modal,
  Segmented,
  Select,
  Space,
  Spin,
  Tag,
  Tooltip,
} from "antd";
import {
  BookOutlined,
  EnvironmentOutlined,
  FolderOpenOutlined,
  ReloadOutlined,
  SearchOutlined,
  SkinOutlined,
  ToolOutlined,
  UserOutlined,
} from "@ant-design/icons";
import type { Item } from "../api";
import {
  FLATLAY_SLOT_CONFIG,
  GROUP_KIND_LABELS,
  type DetailLibrariesPayload,
  type FlatlaySlot,
  type LibraryTab,
} from "./types";

export interface LibraryModalsProps {
  libraryOpen: boolean;
  setLibraryOpen: (open: boolean) => void;
  libraryTab: LibraryTab;
  setLibraryTab: (tab: LibraryTab) => void;
  libraryQuery: string;
  setLibraryQuery: (q: string) => void;
  libraryLoading: boolean;
  libraryImportingId: string;
  libraries: DetailLibrariesPayload;
  loadLibraries: (q?: string) => Promise<void>;
  characterImportMode: "replace" | "append";
  setCharacterImportMode: (m: "replace" | "append") => void;
  knowledgeTargetKind: "brand" | "product" | "scene" | "person";
  setKnowledgeTargetKind: (k: "brand" | "product" | "scene" | "person") => void;
  knowledgeApplyExtracted: boolean;
  setKnowledgeApplyExtracted: (v: boolean) => void;
  creativeTargetKind: "product" | "brand" | "scene";
  setCreativeTargetKind: (k: "product" | "brand" | "scene") => void;
  creativeFlatlaySlot: FlatlaySlot | undefined;
  setCreativeFlatlaySlot: (s: FlatlaySlot | undefined) => void;
  isModelRetouch: boolean;
  importFromLibrary: (
    payload: Item,
    importingKey: string,
    buildSuccess: (summary: Item) => string,
  ) => Promise<void>;
  syncVaultOpen: boolean;
  setSyncVaultOpen: (open: boolean) => void;
  syncVaultKind: "garment" | "prop" | "scene";
  setSyncVaultKind: (k: "garment" | "prop" | "scene") => void;
  syncVaultName: string;
  setSyncVaultName: (v: string) => void;
  syncVaultDesc: string;
  setSyncVaultDesc: (v: string) => void;
  syncVaultTags: string;
  setSyncVaultTags: (v: string) => void;
  syncVaultBusy: boolean;
  submitSyncToVault: () => Promise<void>;
}

export function LibraryModals(props: LibraryModalsProps) {
  const {
    libraryOpen,
    setLibraryOpen,
    libraryTab,
    setLibraryTab,
    libraryQuery,
    setLibraryQuery,
    libraryLoading,
    libraryImportingId,
    libraries,
    loadLibraries,
    characterImportMode,
    setCharacterImportMode,
    knowledgeTargetKind,
    setKnowledgeTargetKind,
    knowledgeApplyExtracted,
    setKnowledgeApplyExtracted,
    creativeTargetKind,
    setCreativeTargetKind,
    creativeFlatlaySlot,
    setCreativeFlatlaySlot,
    isModelRetouch,
    importFromLibrary,
    syncVaultOpen,
    setSyncVaultOpen,
    syncVaultKind,
    setSyncVaultKind,
    syncVaultName,
    setSyncVaultName,
    syncVaultDesc,
    setSyncVaultDesc,
    syncVaultTags,
    setSyncVaultTags,
    syncVaultBusy,
    submitSyncToVault,
  } = props;

  return (
    <>
      <Modal
        open={libraryOpen}
        width={760}
        title="从工作台创作资产库与知识库导入"
        onCancel={() => setLibraryOpen(false)}
        footer={
          <Space wrap style={{ width: "100%", justifyContent: "space-between" }}>
            <Space size={12}>
              <a
                href="/my-workspace?assistant=assets"
                target="_blank"
                rel="noreferrer"
                style={{ fontSize: 12 }}
              >
                管理创作资产库 ↗
              </a>
              <a
                href="/my-workspace?assistant=knowledge"
                target="_blank"
                rel="noreferrer"
                style={{ fontSize: 12 }}
              >
                管理知识库 ↗
              </a>
            </Space>
            <Button onClick={() => setLibraryOpen(false)}>关闭</Button>
          </Space>
        }
      >
        <Segmented
          block
          value={libraryTab}
          onChange={(val) => setLibraryTab(val as LibraryTab)}
          options={[
            {
              value: "characters",
              label: `形象库 (${libraries.characters.length})`,
              icon: <UserOutlined />,
            },
            {
              value: "scenes",
              label: `场景库 (${libraries.scenes.length})`,
              icon: <EnvironmentOutlined />,
            },
            {
              value: "knowledge",
              label: `知识库 (${libraries.knowledgeNotes.length})`,
              icon: <BookOutlined />,
            },
            {
              value: "creative",
              label: `服饰与道具 (${libraries.garments.length + libraries.props.length})`,
              icon: <ToolOutlined />,
            },
            {
              value: "groups",
              label: `资产组 (${libraries.assetGroups.length})`,
              icon: <FolderOpenOutlined />,
            },
          ]}
        />

        <div className="dst-lib-toolbar">
          <Input
            allowClear
            prefix={<SearchOutlined />}
            placeholder="搜索角色、场景、服饰道具、知识库标题或正文"
            value={libraryQuery}
            onChange={(e) => setLibraryQuery(e.target.value)}
          />
          <Button
            icon={<ReloadOutlined />}
            loading={libraryLoading}
            onClick={() => void loadLibraries(libraryQuery)}
          >
            刷新
          </Button>
        </div>

        {libraryTab === "characters" && (
          <div className="dst-lib-options">
            <span>导入方式：</span>
            <Segmented
              size="small"
              value={characterImportMode}
              onChange={(val) => setCharacterImportMode(val as "replace" | "append")}
              options={[
                { value: "replace", label: "替换人物原图" },
                { value: "append", label: "追加到现有图" },
              ]}
            />
          </div>
        )}

        {libraryTab === "knowledge" && (
          <div className="dst-lib-options">
            <Space size={8} wrap>
              <span>导入用途：</span>
              <Select<string>
                size="small"
                style={{ width: 148 }}
                value={knowledgeTargetKind}
                onChange={(v) =>
                  setKnowledgeTargetKind(v as "brand" | "product" | "scene" | "person")
                }
                options={[
                  { value: "brand", label: "品牌资料与卖点" },
                  { value: "product", label: "商品资料与卖点" },
                  { value: "scene", label: "场景氛围说明" },
                  { value: "person", label: "人物设定补充" },
                ]}
              />
            </Space>
            <Checkbox
              checked={knowledgeApplyExtracted}
              onChange={(e) => setKnowledgeApplyExtracted(e.target.checked)}
            >
              自动提取并回填表单字段
            </Checkbox>
          </div>
        )}

        {libraryTab === "creative" && (
          <div className="dst-lib-options">
            <Space size={8} wrap>
              <span>导入位置：</span>
              <Segmented
                size="small"
                value={creativeTargetKind}
                onChange={(val) => {
                  const next = val as "product" | "brand" | "scene";
                  setCreativeTargetKind(next);
                  if (next !== "product") setCreativeFlatlaySlot(undefined);
                }}
                options={[
                  { value: "product", label: "商品原图" },
                  { value: "brand", label: "品牌素材" },
                  { value: "scene", label: "场景素材" },
                ]}
              />
            </Space>
            {creativeTargetKind === "product" && !isModelRetouch && (
              <Space size={6} wrap>
                <span>平铺视角：</span>
                <Select<string>
                  size="small"
                  allowClear
                  placeholder="通用商品图"
                  style={{ width: 132 }}
                  value={creativeFlatlaySlot}
                  onChange={(val) => setCreativeFlatlaySlot(val as FlatlaySlot | undefined)}
                  options={FLATLAY_SLOT_CONFIG.map((slot) => ({
                    value: slot.key,
                    label: slot.shortLabel,
                  }))}
                />
              </Space>
            )}
          </div>
        )}

        <Spin spinning={libraryLoading}>
          {libraryTab === "characters" && (
            <div className="dst-lib-grid">
              {libraries.characters.length ? (
                libraries.characters.map((ch) => (
                  <div key={ch.id} className="dst-lib-card">
                    <div className="dst-lib-card-main">
                      {ch.views[0]?.url ? (
                        <img src={ch.views[0].url} alt={ch.name} className="dst-lib-thumb" />
                      ) : (
                        <div className="dst-lib-thumb-placeholder">
                          <UserOutlined />
                        </div>
                      )}
                      <div className="dst-lib-card-info">
                        <strong>{ch.name}</strong>
                        <small>
                          {ch.views.length}/4 视角
                          {ch.voiceName ? ` · 音色 ${ch.voiceName}` : ""}
                        </small>
                        <p>{ch.persona || "暂无人设描述"}</p>
                      </div>
                    </div>
                    {ch.views.length > 0 && (
                      <div className="dst-lib-views">
                        {ch.views.map((v) => (
                          <Tooltip key={v.assetId} title={v.label}>
                            <img src={v.url} alt={v.label} />
                          </Tooltip>
                        ))}
                      </div>
                    )}
                    <div className="dst-lib-card-foot">
                      <span className="dst-lib-tags">
                        {ch.authorized ? <Tag>已授权出镜</Tag> : null}
                      </span>
                      <Button
                        size="small"
                        type="primary"
                        loading={libraryImportingId === `char:${ch.id}`}
                        disabled={Boolean(libraryImportingId)}
                        onClick={() =>
                          void importFromLibrary(
                            {
                              source: "character",
                              characterId: ch.id,
                              mode: characterImportMode,
                            },
                            `char:${ch.id}`,
                            (s) =>
                              s.notice
                                ? String(s.notice)
                                : `已导入角色「${ch.name}」（${s.importedImages || 0} 张视图${s.unlockedModules ? `，已解锁 ${s.unlockedModules} 个模特模块` : ""}）`,
                          )
                        }
                      >
                        一键导入
                      </Button>
                    </div>
                  </div>
                ))
              ) : (
                <div className="dst-lib-empty">
                  <Empty description="形象库暂无角色，可前往工作台「创作资产库」新建" />
                </div>
              )}
            </div>
          )}

          {libraryTab === "scenes" && (
            <div className="dst-lib-grid">
              {libraries.scenes.length ? (
                libraries.scenes.map((scene) => (
                  <div key={scene.id} className="dst-lib-card">
                    <div className="dst-lib-card-main">
                      {scene.previewUrl ? (
                        <img
                          src={scene.previewUrl}
                          alt={scene.name}
                          className="dst-lib-thumb"
                        />
                      ) : (
                        <div className="dst-lib-thumb-placeholder">
                          <EnvironmentOutlined />
                        </div>
                      )}
                      <div className="dst-lib-card-info">
                        <strong>{scene.name}</strong>
                        <p>{scene.description || "无场景描述"}</p>
                      </div>
                    </div>
                    <div className="dst-lib-card-foot">
                      <div className="dst-lib-tags">
                        {scene.tags.slice(0, 3).map((tag) => (
                          <Tag key={tag}>{tag}</Tag>
                        ))}
                      </div>
                      <Button
                        size="small"
                        type="primary"
                        loading={libraryImportingId === `scene:${scene.id}`}
                        disabled={Boolean(libraryImportingId)}
                        onClick={() =>
                          void importFromLibrary(
                            {
                              source: "creative_asset",
                              assetId: scene.id,
                              targetKind: "scene",
                              mode: "replace",
                            },
                            `scene:${scene.id}`,
                            (s) =>
                              `已导入场景「${scene.name}」${s.importedImages ? "及参考图" : "说明"}`,
                          )
                        }
                      >
                        选为场景
                      </Button>
                    </div>
                  </div>
                ))
              ) : (
                <div className="dst-lib-empty">
                  <Empty description="场景库暂无素材，可先在工作台「创作资产库 → 场景库」添加" />
                </div>
              )}
            </div>
          )}

          {libraryTab === "knowledge" && (
            <div className="dst-lib-list">
              {!libraries.knowledgeAvailable ? (
                <Alert
                  type="info"
                  showIcon
                  title="当前账号尚未开通工作台知识库权限，仍可正常使用形象库、场景库与资产组。"
                />
              ) : libraries.knowledgeNotes.length ? (
                libraries.knowledgeNotes.map((note) => (
                  <div key={note.id} className="dst-lib-note-row">
                    <div className="dst-lib-note-copy">
                      <div className="dst-lib-note-head">
                        <strong>{note.title}</strong>
                        <Tag>{note.category}</Tag>
                        {note.tags.slice(0, 2).map((tag) => (
                          <Tag key={tag}>{tag}</Tag>
                        ))}
                      </div>
                      <p>{note.excerpt || "（无正文摘要）"}</p>
                    </div>
                    <Button
                      size="small"
                      type="primary"
                      loading={libraryImportingId === `note:${note.id}`}
                      disabled={Boolean(libraryImportingId)}
                      onClick={() =>
                        void importFromLibrary(
                          {
                            source: "knowledge",
                            noteId: note.id,
                            targetKind: knowledgeTargetKind,
                            applyExtracted: knowledgeApplyExtracted,
                          },
                          `note:${note.id}`,
                          (s) => {
                            const parts: string[] = [];
                            if (Array.isArray(s.appliedFields) && s.appliedFields.length) {
                              parts.push(`已回填${s.appliedFields.join("、")}`);
                            }
                            if (s.addedSellingPoints) {
                              parts.push(`新增 ${s.addedSellingPoints} 条卖点`);
                            }
                            if (s.addedTruthFields) {
                              parts.push(`新增 ${s.addedTruthFields} 项参数`);
                            }
                            return parts.length
                              ? `已引入《${note.title}》（${parts.join("，")}）`
                              : `已将《${note.title}》挂载为参考文档`;
                          },
                        )
                      }
                    >
                      引入
                    </Button>
                  </div>
                ))
              ) : (
                <div className="dst-lib-empty">
                  <Empty description="未找到本人可导入的知识库笔记（保密授权笔记受隔离保护不可导入）" />
                </div>
              )}
            </div>
          )}

          {libraryTab === "creative" && (
            <div className="dst-lib-grid">
              {[...libraries.garments, ...libraries.props].length ? (
                [...libraries.garments, ...libraries.props].map((item) => (
                  <div key={item.id} className="dst-lib-card">
                    <div className="dst-lib-card-main">
                      {item.previewUrl ? (
                        <img
                          src={item.previewUrl}
                          alt={item.name}
                          className="dst-lib-thumb"
                        />
                      ) : (
                        <div className="dst-lib-thumb-placeholder">
                          {item.kind === "garment" ? <SkinOutlined /> : <ToolOutlined />}
                        </div>
                      )}
                      <div className="dst-lib-card-info">
                        <strong>{item.name}</strong>
                        <small>{item.kind === "garment" ? "服饰库" : "道具库"}</small>
                        <p>{item.description || "无描述"}</p>
                      </div>
                    </div>
                    <div className="dst-lib-card-foot">
                      <div className="dst-lib-tags">
                        {item.tags.slice(0, 3).map((tag) => (
                          <Tag key={tag}>{tag}</Tag>
                        ))}
                      </div>
                      <Button
                        size="small"
                        type="primary"
                        loading={libraryImportingId === `creative:${item.id}`}
                        disabled={Boolean(libraryImportingId)}
                        onClick={() =>
                          void importFromLibrary(
                            {
                              source: "creative_asset",
                              assetId: item.id,
                              targetKind: creativeTargetKind,
                              mode: "append",
                              ...(creativeTargetKind === "product" && creativeFlatlaySlot
                                ? { flatlaySlot: creativeFlatlaySlot }
                                : {}),
                            },
                            `creative:${item.id}`,
                            () =>
                              `已将「${item.name}」导入${creativeTargetKind === "brand" ? "品牌素材" : creativeTargetKind === "scene" ? "场景素材" : "商品原图"}`,
                          )
                        }
                      >
                        导入
                      </Button>
                    </div>
                  </div>
                ))
              ) : (
                <div className="dst-lib-empty">
                  <Empty description="服饰库与道具库暂无素材" />
                </div>
              )}
            </div>
          )}

          {libraryTab === "groups" && (
            <div className="dst-lib-grid">
              {libraries.assetGroups.length ? (
                libraries.assetGroups.map((group) => (
                  <div key={group.id} className="dst-lib-card">
                    <div className="dst-lib-card-main">
                      {group.coverUrl ? (
                        <img
                          src={group.coverUrl}
                          alt={group.name}
                          className="dst-lib-thumb"
                        />
                      ) : (
                        <div className="dst-lib-thumb-placeholder">
                          <FolderOpenOutlined />
                        </div>
                      )}
                      <div className="dst-lib-card-info">
                        <strong>{group.name}</strong>
                        <small>
                          {GROUP_KIND_LABELS[group.kind] || group.kind}资产组 · {group.imageCount} 图
                          {group.documentCount ? ` · ${group.documentCount} 文档` : ""}
                        </small>
                        <p>{group.summary || "长期复用的详情页资产组"}</p>
                      </div>
                    </div>
                    <div className="dst-lib-card-foot">
                      <Tag>{group.origin === "personal" ? "个人库" : "详情页组"}</Tag>
                      <Button
                        size="small"
                        type="primary"
                        loading={libraryImportingId === `group:${group.id}`}
                        disabled={Boolean(libraryImportingId)}
                        onClick={() =>
                          void importFromLibrary(
                            { source: "detail_group", groupId: group.id },
                            `group:${group.id}`,
                            () => `已套用资产组「${group.name}」`,
                          )
                        }
                      >
                        一键套用
                      </Button>
                    </div>
                  </div>
                ))
              ) : (
                <div className="dst-lib-empty">
                  <Empty description="暂无长期资产组，可在品牌素材区点击「存为品牌组」沉淀" />
                </div>
              )}
            </div>
          )}
        </Spin>
      </Modal>

      <Modal
        open={syncVaultOpen}
        title="沉淀到工作台创作资产库"
        onCancel={() => setSyncVaultOpen(false)}
        confirmLoading={syncVaultBusy}
        okText="保存至工作台"
        onOk={() => void submitSyncToVault()}
      >
        <Form layout="vertical">
          <Form.Item label="目标分类">
            <Select<string>
              value={syncVaultKind}
              onChange={(v) => setSyncVaultKind(v as "garment" | "prop" | "scene")}
              options={[
                { value: "scene", label: "品牌场景库" },
                { value: "garment", label: "品牌服饰库" },
                { value: "prop", label: "品牌道具库" },
              ]}
            />
          </Form.Item>
          <Form.Item label="资产名称" required>
            <Input
              maxLength={60}
              value={syncVaultName}
              onChange={(e) => setSyncVaultName(e.target.value)}
            />
          </Form.Item>
          <Form.Item label="资产描述">
            <Input.TextArea
              rows={3}
              maxLength={800}
              value={syncVaultDesc}
              onChange={(e) => setSyncVaultDesc(e.target.value)}
            />
          </Form.Item>
          <Form.Item label="标签（逗号或空格分隔）">
            <Input
              placeholder="例如：极简棚拍, 暖光, 羊绒"
              value={syncVaultTags}
              onChange={(e) => setSyncVaultTags(e.target.value)}
            />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}
