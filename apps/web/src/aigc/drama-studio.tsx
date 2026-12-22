/**
 * 短剧工坊（Phase 3-C）：
 * - 剧集圣经：跨集共享锁定主演（带头像/音色）、固定场景与视觉守则
 * - 剧本与一键拆镜：内置示例剧本，一键拆出带钩子与卡点的分镜表，继承跨集衔接备忘
 * - 分镜审片看板：网格批量锁定、尾帧接力到下镜、导出剪映草稿 ZIP、送入 AI 智能成片渲染
 */
import { useCallback, useEffect, useState } from "react";
import {
  App,
  Button,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Segmented,
  Select,
  Space,
} from "antd";
import {
  ArrowLeftOutlined,
  CheckOutlined,
  DownloadOutlined,
  LinkOutlined,
  PlusOutlined,
  ScissorOutlined,
  SendOutlined,
} from "@ant-design/icons";
import { useNavigate, useSearchParams } from "react-router-dom";
import { assetUrl, studioApi, type Item } from "./api";
import { AigcKnowledgeBar, AigcKnowledgeHitTags } from "./knowledge-bridge";
import type { AigcKnowledgeHitSummary } from "../../../../packages/contracts/src/aigc-knowledge";
import type {
  DramaBible,
  DramaEpisodeView,
  DramaSeriesView,
  DramaShot,
} from "../../../../packages/contracts/src/drama-studio";
import "./drama-studio.css";

const SAMPLE_SCRIPT = `【总裁办公室 · 日】
林晚：（推门而入，神色冷静）这份并购合同第三页，是谁改了签名？
顾沉：（抬眸微笑，合上钢笔）林总终于发现破绽了？
【落地窗前 · 日】
林晚：（逼近一步，拿出旧照片）五年前那场失火案，你也在现场。
顾沉：（眼神一沉，转身看向窗外）如果我说，那晚是我救的你呢？`;

type DramaTab = "bible" | "script" | "board";

export function DramaStudio() {
  const { message } = App.useApp();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const paramSeriesId = searchParams.get("series") || "";
  const paramTab = searchParams.get("tab") || "";
  const [seriesList, setSeriesList] = useState<DramaSeriesView[]>([]);
  const [activeSeries, setActiveSeries] = useState<DramaSeriesView>();
  const [activeEpisodeId, setActiveEpisodeId] = useState("");
  const [tab, setTab] = useState<DramaTab>("script");
  const [catalog, setCatalog] = useState<{ characters: Item[]; scenes: Item[]; props: Item[] }>({
    characters: [],
    scenes: [],
    props: [],
  });
  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newGenre, setNewGenre] = useState("都市情感");
  const [newRatio, setNewRatio] = useState<"9:16" | "16:9">("9:16");
  const [busy, setBusy] = useState("");
  const [scriptDraft, setScriptDraft] = useState("");
  const [continuityDraft, setContinuityDraft] = useState("");
  const [editingShot, setEditingShot] = useState<DramaShot>();
  const [kbPrompt, setKbPrompt] = useState("");
  const [kbHits, setKbHits] = useState<AigcKnowledgeHitSummary[]>([]);
  const [doctorNotes, setDoctorNotes] = useState<string[]>([]);

  const runDramaKnowledgeAssist = async (
    action: "write_script" | "polish_script" | "smart_split" | "enrich_bible",
  ) => {
    if (!activeSeries || !activeEpisode) return;
    setBusy(`kb-${action}`);
    try {
      const res = (await studioApi(
        `/drama/series/${activeSeries.id}/episodes/${activeEpisode.id}/knowledge-assist`,
        "POST",
        {
          action,
          prompt: kbPrompt.trim(),
          targetShotCount: 8,
          targetDurationSec: 60,
          knowledgeEnabled: activeSeries.bible.knowledgeEnabled !== false,
          knowledgeNoteIds: activeSeries.bible.knowledgeNoteIds || [],
        },
      )) as {
        series?: DramaSeriesView;
        episode: DramaEpisodeView;
        knowledgeHits?: AigcKnowledgeHitSummary[];
        doctorNotes?: string[];
        summary?: string;
      };
      if (res.series) {
        setActiveSeries(res.series);
      } else if (res.episode) {
        setActiveSeries((prev) =>
          prev
            ? {
                ...prev,
                episodes: (prev.episodes || []).map((ep) =>
                  ep.id === res.episode.id ? res.episode : ep,
                ),
              }
            : prev,
        );
      }
      if (res.episode) {
        setScriptDraft(res.episode.scriptText || "");
        setContinuityDraft(res.episode.continuityNotes || "");
      }
      setKbHits(Array.isArray(res.knowledgeHits) ? res.knowledgeHits : []);
      setDoctorNotes(Array.isArray(res.doctorNotes) ? res.doctorNotes : []);
      if (action === "smart_split") setTab("board");
      message.success(res.summary || "已完成知识库 AI 创作增强");
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "知识库 AI 增强失败");
    } finally {
      setBusy("");
    }
  };

  const loadList = useCallback(async () => {
    const list = (await studioApi("/drama/series")) as DramaSeriesView[];
    setSeriesList(list);
    return list;
  }, []);

  const loadSeries = useCallback(async (id: string, preferEpId?: string) => {
    const detail = (await studioApi(`/drama/series/${id}`)) as DramaSeriesView;
    setActiveSeries(detail);
    const eps = detail.episodes || [];
    const targetEp =
      eps.find((e) => e.id === preferEpId) || eps[0];
    if (targetEp) {
      setActiveEpisodeId(targetEp.id);
      setScriptDraft(targetEp.scriptText || "");
      setContinuityDraft(targetEp.continuityNotes || "");
    }
    return detail;
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const [list, assets] = await Promise.all([
          loadList(),
          studioApi("/drama/assets-catalog").catch(() => ({
            characters: [],
            scenes: [],
            props: [],
          })),
        ]);
        setCatalog(assets);
        const preferredSeriesId =
          paramSeriesId && list.some((item) => item.id === paramSeriesId)
            ? paramSeriesId
            : list[0]?.id;
        if (preferredSeriesId) {
          const detail = await loadSeries(preferredSeriesId);
          if (paramTab === "bible" || paramTab === "script" || paramTab === "board") {
            setTab(paramTab);
          } else if (
            paramSeriesId &&
            detail.episodes?.[0]?.shots?.length
          ) {
            setTab("board");
          }
        }
      } catch (e: unknown) {
        message.error(e instanceof Error ? e.message : "加载短剧工坊失败");
      }
    })();
  }, [loadList, loadSeries, message, paramSeriesId, paramTab]);

  const activeEpisode: DramaEpisodeView | undefined = activeSeries?.episodes?.find(
    (e) => e.id === activeEpisodeId,
  );

  const selectEpisode = (ep: DramaEpisodeView) => {
    setActiveEpisodeId(ep.id);
    setScriptDraft(ep.scriptText || "");
    setContinuityDraft(ep.continuityNotes || "");
  };

  const createSeries = async () => {
    if (!newTitle.trim()) {
      message.warning("请填写短剧名称");
      return;
    }
    setBusy("create");
    try {
      const created = (await studioApi("/drama/series", "POST", {
        title: newTitle.trim(),
        genre: newGenre,
        aspectRatio: newRatio,
        visualStyle: "电影写实",
      })) as DramaSeriesView;
      setCreateOpen(false);
      setNewTitle("");
      await loadList();
      setActiveSeries(created);
      if (created.episodes?.[0]) {
        selectEpisode(created.episodes[0]);
      }
      setTab("script");
      message.success("已创建新短剧与第 1 集");
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "创建失败");
    } finally {
      setBusy("");
    }
  };

  const addEpisode = async () => {
    if (!activeSeries) return;
    setBusy("add-ep");
    try {
      const ep = (await studioApi(
        `/drama/series/${activeSeries.id}/episodes`,
        "POST",
        {},
      )) as DramaEpisodeView;
      await loadSeries(activeSeries.id, ep.id);
      setTab("script");
      message.success(`已新增「${ep.title}」并继承衔接备忘`);
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "新增分集失败");
    } finally {
      setBusy("");
    }
  };

  const saveBible = async (bible: DramaBible) => {
    if (!activeSeries) return;
    setBusy("bible");
    try {
      const updated = (await studioApi(
        `/drama/series/${activeSeries.id}`,
        "PATCH",
        { bible },
      )) as DramaSeriesView;
      setActiveSeries(updated);
      message.success("已更新剧集圣经");
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "保存剧集圣经失败");
    } finally {
      setBusy("");
    }
  };

  const splitShots = async () => {
    if (!activeSeries || !activeEpisode) return;
    if (!scriptDraft.trim()) {
      message.warning("请先输入剧本或点击「填入示例剧本」");
      return;
    }
    setBusy("split");
    try {
      await studioApi(
        `/drama/series/${activeSeries.id}/episodes/${activeEpisode.id}`,
        "PATCH",
        { scriptText: scriptDraft, continuityNotes: continuityDraft },
      );
      await studioApi(
        `/drama/series/${activeSeries.id}/episodes/${activeEpisode.id}/split-shots`,
        "POST",
        { scriptText: scriptDraft, targetShotCount: 10 },
      );
      await loadSeries(activeSeries.id, activeEpisode.id);
      setTab("board");
      message.success("已拆分为分镜并进入审片看板");
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "拆镜失败");
    } finally {
      setBusy("");
    }
  };

  const toggleApprove = async (shotIds: string[] | undefined, approved: boolean) => {
    if (!activeSeries || !activeEpisode) return;
    setBusy("approve");
    try {
      await studioApi(
        `/drama/series/${activeSeries.id}/episodes/${activeEpisode.id}/batch-approve`,
        "POST",
        { ...(shotIds ? { shotIds } : {}), approved },
      );
      await loadSeries(activeSeries.id, activeEpisode.id);
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "更新锁定状态失败");
    } finally {
      setBusy("");
    }
  };

  const carryTail = async (fromShotId: string, toShotId: string) => {
    if (!activeSeries || !activeEpisode) return;
    setBusy(`carry-${fromShotId}`);
    try {
      const res = await studioApi(
        `/drama/series/${activeSeries.id}/episodes/${activeEpisode.id}/carry-tail`,
        "POST",
        { fromShotId, toShotId },
      );
      await loadSeries(activeSeries.id, activeEpisode.id);
      message.success(res.message || "已建立尾帧接力");
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "尾帧接力失败");
    } finally {
      setBusy("");
    }
  };

  const saveEditedShot = async () => {
    if (!activeSeries || !activeEpisode || !editingShot) return;
    setBusy("save-shot");
    try {
      const nextShots = activeEpisode.shots.map((s) =>
        s.id === editingShot.id ? editingShot : s,
      );
      await studioApi(
        `/drama/series/${activeSeries.id}/episodes/${activeEpisode.id}`,
        "PATCH",
        { shots: nextShots },
      );
      setEditingShot(undefined);
      await loadSeries(activeSeries.id, activeEpisode.id);
      message.success("分镜已更新");
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "保存分镜失败");
    } finally {
      setBusy("");
    }
  };

  const sendToWorkflow = async () => {
    if (!activeSeries || !activeEpisode) return;
    setBusy("workflow");
    try {
      const res = await studioApi(
        `/drama/series/${activeSeries.id}/episodes/${activeEpisode.id}/to-workflow`,
        "POST",
        {},
      );
      message.success("已送入 AI 智能成片工作流");
      navigate(res.href);
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "送入渲染失败");
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="drm-page">
      <header className="drm-topbar">
        <div className="drm-topbar-left">
          <Button
            type="text"
            icon={<ArrowLeftOutlined />}
            onClick={() => navigate("/aigc")}
          >
            返回
          </Button>
          <h1>短剧工坊</h1>
          {seriesList.length > 0 && (
            <Select
              size="small"
              style={{ minWidth: 180 }}
              value={activeSeries?.id}
              options={seriesList.map((s) => ({
                value: s.id,
                label: `${s.title}（${s.episodeCount} 集）`,
              }))}
              onChange={(id) => void loadSeries(id)}
            />
          )}
        </div>
        <div className="drm-topbar-right">
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => setCreateOpen(true)}
          >
            新建短剧
          </Button>
        </div>
      </header>

      {!activeSeries ? (
        <div className="drm-main" style={{ alignItems: "center", padding: 48 }}>
          <Empty description="尚未创建短剧项目，点击右上角「新建短剧」开启分集制作">
            <Button type="primary" onClick={() => setCreateOpen(true)}>
              新建第一部短剧
            </Button>
          </Empty>
        </div>
      ) : (
        <div className="drm-layout">
          <aside className="drm-sidebar" aria-label="分集列表">
            <div className="drm-sidebar-head">
              <span>全部分集（{activeSeries.episodes?.length || 0}）</span>
              <Button
                type="text"
                size="small"
                icon={<PlusOutlined />}
                loading={busy === "add-ep"}
                onClick={() => void addEpisode()}
              >
                加一集
              </Button>
            </div>
            <div className="drm-ep-list">
              {(activeSeries.episodes || []).map((ep) => (
                <button
                  key={ep.id}
                  type="button"
                  className={`drm-ep-item${ep.id === activeEpisodeId ? " is-active" : ""}`}
                  onClick={() => selectEpisode(ep)}
                >
                  <span className="drm-ep-title">
                    <span className={`drm-dot is-${ep.status}`} />
                    {ep.title}
                  </span>
                  <span className="drm-ep-meta">
                    已锁 {ep.metrics.approvedCount}/{ep.metrics.shotCount} · ¥{ep.metrics.estimatedCostCny}
                  </span>
                </button>
              ))}
            </div>
          </aside>

          <main className="drm-main">
            <div className="drm-toolbar">
              <Segmented
                value={tab}
                onChange={(v) => setTab(v as DramaTab)}
                options={[
                  { value: "bible", label: "剧集圣经" },
                  { value: "script", label: "剧本与拆镜" },
                  { value: "board", label: `分镜审片看板（${activeEpisode?.shots.length || 0}）` },
                ]}
              />
              {activeEpisode && tab === "board" && (
                <div className="drm-metrics">
                  <strong>
                    已锁 {activeEpisode.metrics.approvedCount}/{activeEpisode.metrics.shotCount} 镜
                  </strong>
                  <span>{activeEpisode.metrics.totalDurationSec}s</span>
                  <span>参考估价 ¥{activeEpisode.metrics.estimatedCostCny}</span>
                </div>
              )}
            </div>

            <AigcKnowledgeBar
              domain="drama"
              compact
              enabled={activeSeries.bible.knowledgeEnabled !== false}
              noteIds={activeSeries.bible.knowledgeNoteIds || []}
              hits={kbHits}
              onChange={(next) =>
                void saveBible({
                  ...activeSeries.bible,
                  knowledgeEnabled: next.knowledgeEnabled,
                  knowledgeNoteIds: next.knowledgeNoteIds,
                })
              }
            />

            {tab === "bible" && (
              <>
                <Form layout="vertical">
                  <Form.Item
                    label={
                      <Space>
                        <span>全剧视觉与一致守则</span>
                        <Button
                          size="small"
                          type="link"
                          loading={busy === "kb-enrich_bible"}
                          onClick={() => void runDramaKnowledgeAssist("enrich_bible")}
                        >
                          AI 结合知识库补全守则
                        </Button>
                      </Space>
                    }
                  >
                    <Input.TextArea
                      key={`rules-${activeSeries.id}-${activeSeries.bible.styleRules.length}`}
                      rows={2}
                      defaultValue={activeSeries.bible.styleRules}
                      placeholder="如：冷调都市电影感，全剧保持林晚米白西装与齐肩短发一致"
                      onBlur={(e) =>
                        void saveBible({
                          ...activeSeries.bible,
                          styleRules: e.target.value,
                        })
                      }
                    />
                  </Form.Item>
                </Form>

                <div>
                  <div className="drm-sidebar-head" style={{ marginBottom: 8 }}>
                    <span>跨集锁定主演（{activeSeries.bible.characters.length}）</span>
                    {catalog.characters.length > 0 && (
                      <Select<string>
                        size="small"
                        placeholder="从角色库导入"
                        style={{ width: 168 }}
                        value={undefined}
                        options={catalog.characters.map((c) => ({
                          value: String(c.id),
                          label: c.name,
                        }))}
                        onChange={(id) => {
                          if (!id) return;
                          const found = catalog.characters.find((c) => c.id === id);
                          if (!found) return;
                          if (activeSeries.bible.characters.some((x) => x.characterId === id)) return;
                          void saveBible({
                            ...activeSeries.bible,
                            characters: [
                              ...activeSeries.bible.characters,
                              {
                                id: `ch-${id.slice(0, 8)}`,
                                characterId: id,
                                name: found.name,
                                role: "主演",
                                costumeState: "",
                                voiceName: found.voiceName || "",
                                avatarUrl: found.faceUrl || found.frontUrl,
                              },
                            ],
                          });
                        }}
                      />
                    )}
                  </div>
                  <div className="drm-bible-grid">
                    {activeSeries.bible.characters.map((ch) => (
                      <div key={ch.id} className="drm-asset-card">
                        {ch.avatarUrl && <img src={ch.avatarUrl} alt={ch.name} />}
                        <div className="drm-asset-meta">
                          <strong>{ch.name}</strong>
                          <span>{ch.voiceName ? `音色：${ch.voiceName}` : ch.role}</span>
                        </div>
                      </div>
                    ))}
                    {!activeSeries.bible.characters.length && (
                      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="尚未绑定角色" />
                    )}
                  </div>
                </div>

                <div>
                  <div className="drm-sidebar-head" style={{ marginBottom: 8 }}>
                    <span>固定场景库（{activeSeries.bible.scenes.length}）</span>
                    {catalog.scenes.length > 0 && (
                      <Select<string>
                        size="small"
                        placeholder="从场景库导入"
                        style={{ width: 168 }}
                        value={undefined}
                        options={catalog.scenes.map((s) => ({
                          value: String(s.id),
                          label: s.name,
                        }))}
                        onChange={(id) => {
                          if (!id) return;
                          const found = catalog.scenes.find((s) => s.id === id);
                          if (!found) return;
                          if (activeSeries.bible.scenes.some((x) => x.assetId === id)) return;
                          void saveBible({
                            ...activeSeries.bible,
                            scenes: [
                              ...activeSeries.bible.scenes,
                              {
                                id: `sc-${id.slice(0, 8)}`,
                                assetId: id,
                                name: found.name,
                                lighting: "",
                                imageUrl: found.imageUrl,
                              },
                            ],
                          });
                        }}
                      />
                    )}
                  </div>
                  <div className="drm-bible-grid">
                    {activeSeries.bible.scenes.map((sc) => (
                      <div key={sc.id} className="drm-asset-card">
                        {sc.imageUrl && <img src={sc.imageUrl} alt={sc.name} />}
                        <div className="drm-asset-meta">
                          <strong>{sc.name}</strong>
                          <span>{sc.lighting || "全剧通用场景"}</span>
                        </div>
                      </div>
                    ))}
                    {!activeSeries.bible.scenes.length && (
                      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="尚未绑定固定场景" />
                    )}
                  </div>
                </div>
              </>
            )}

            {tab === "script" && activeEpisode && (
              <Form layout="vertical">
                <div className="aigc-kb-assist-panel">
                  <div className="aigc-kb-assist-row">
                    <Input
                      size="small"
                      value={kbPrompt}
                      placeholder="输入剧情指令或医生精修方向（如：开场3秒撞破合同调包，结尾留身世反转卡点）"
                      allowClear
                      onChange={(e) => setKbPrompt(e.target.value)}
                    />
                    <Button
                      size="small"
                      type="primary"
                      loading={busy === "kb-write_script"}
                      onClick={() => void runDramaKnowledgeAssist("write_script")}
                    >
                      AI 写本集剧本
                    </Button>
                    <Button
                      size="small"
                      loading={busy === "kb-polish_script"}
                      disabled={!scriptDraft.trim()}
                      onClick={() => void runDramaKnowledgeAssist("polish_script")}
                    >
                      剧本医生精修
                    </Button>
                    <Button
                      size="small"
                      loading={busy === "kb-smart_split"}
                      disabled={!scriptDraft.trim()}
                      onClick={() => void runDramaKnowledgeAssist("smart_split")}
                    >
                      AI 知识库拆镜
                    </Button>
                  </div>
                  {doctorNotes.length > 0 && (
                    <div className="aigc-kb-empty-hint">
                      诊断要点：{doctorNotes.join("；")}
                    </div>
                  )}
                  {kbHits.length > 0 && <AigcKnowledgeHitTags hits={kbHits} />}
                </div>
                <Form.Item
                  label={
                    <Space>
                      <span>{activeEpisode.title} 剧本</span>
                      <Button
                        size="small"
                        type="link"
                        onClick={() => setScriptDraft(SAMPLE_SCRIPT)}
                      >
                        填入示例剧本
                      </Button>
                    </Space>
                  }
                >
                  <Input.TextArea
                    rows={10}
                    value={scriptDraft}
                    placeholder="支持按【场景名】与「角色：台词」分行填写"
                    onChange={(e) => setScriptDraft(e.target.value)}
                  />
                </Form.Item>
                <Form.Item label="跨集衔接备忘（新增下一集自动继承）">
                  <Input
                    value={continuityDraft}
                    placeholder="如：林晚仍着米白西装，左手持有旧照片道具"
                    onChange={(e) => setContinuityDraft(e.target.value)}
                  />
                </Form.Item>
                <Space>
                  <Button
                    type="primary"
                    icon={<ScissorOutlined />}
                    loading={busy === "split"}
                    onClick={() => void splitShots()}
                  >
                    一键拆分为分镜
                  </Button>
                </Space>
              </Form>
            )}

            {tab === "board" && activeEpisode && (
              <>
                <div className="drm-toolbar">
                  <Space wrap>
                    <Button
                      icon={<CheckOutlined />}
                      loading={busy === "approve"}
                      disabled={!activeEpisode.shots.length}
                      onClick={() => void toggleApprove(undefined, true)}
                    >
                      全部锁定
                    </Button>
                    <Button
                      icon={<DownloadOutlined />}
                      disabled={!activeEpisode.shots.length}
                      href={`/api/v1/aigc/drama/series/${activeSeries.id}/episodes/${activeEpisode.id}/jianying-draft?download=1`}
                    >
                      导出剪映草稿
                    </Button>
                  </Space>
                  <Button
                    type="primary"
                    icon={<SendOutlined />}
                    loading={busy === "workflow"}
                    disabled={!activeEpisode.shots.length}
                    onClick={() => void sendToWorkflow()}
                  >
                    送入智能成片渲染
                  </Button>
                </div>

                {!activeEpisode.shots.length ? (
                  <Empty description="暂无分镜，请切至「剧本与拆镜」一键拆镜" />
                ) : (
                  <div className="drm-shot-grid">
                    {activeEpisode.shots.map((shot, idx) => {
                      const nextShot = activeEpisode.shots[idx + 1];
                      const carriedFrom = shot.tailCarryFromShotId
                        ? activeEpisode.shots.find((s) => s.id === shot.tailCarryFromShotId)
                        : undefined;
                      return (
                        <article
                          key={shot.id}
                          className={`drm-shot-card${shot.approved ? " is-approved" : ""}`}
                        >
                          <div className="drm-shot-head">
                            <strong>#{shot.order} {shot.title}</strong>
                            <span>{shot.durationSec}s</span>
                          </div>
                          <div
                            className="drm-shot-frame"
                            onClick={() => setEditingShot(shot)}
                            role="button"
                            tabIndex={0}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") setEditingShot(shot);
                            }}
                          >
                            {shot.firstFrameAssetId ? (
                              <img src={assetUrl(shot.firstFrameAssetId)} alt={shot.title} />
                            ) : (
                              <span>{shot.camera || "点击编辑镜头"}</span>
                            )}
                          </div>
                          {carriedFrom && (
                            <span className="drm-carry-tag">
                              已接力自第 {carriedFrom.order} 镜尾帧
                            </span>
                          )}
                          <div className="drm-shot-copy">
                            {shot.speaker ? <strong>{shot.speaker}：</strong> : null}
                            {shot.dialogue || shot.action}
                          </div>
                          <div className="drm-shot-sub">{shot.scene}</div>
                          <div className="drm-shot-actions">
                            <Button
                              size="small"
                              type={shot.approved ? "default" : "primary"}
                              onClick={() =>
                                void toggleApprove([shot.id], !shot.approved)
                              }
                            >
                              {shot.approved ? "已锁定" : "审片通过"}
                            </Button>
                            {nextShot && (
                              <Button
                                size="small"
                                icon={<LinkOutlined />}
                                loading={busy === `carry-${shot.id}`}
                                onClick={() => void carryTail(shot.id, nextShot.id)}
                              >
                                接力下镜
                              </Button>
                            )}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </main>
        </div>
      )}

      <Modal
        open={createOpen}
        title="新建短剧项目"
        okText="创建并开写"
        confirmLoading={busy === "create"}
        onCancel={() => setCreateOpen(false)}
        onOk={() => void createSeries()}
      >
        <Form layout="vertical">
          <Form.Item label="剧集名称">
            <Input
              value={newTitle}
              placeholder="如：重逢在零点"
              onChange={(e) => setNewTitle(e.target.value)}
            />
          </Form.Item>
          <Form.Item label="题材">
            <Select
              value={newGenre}
              onChange={setNewGenre}
              options={[
                { value: "都市情感", label: "都市情感" },
                { value: "悬疑反转", label: "悬疑反转" },
                { value: "古风权谋", label: "古风权谋" },
                { value: "品牌定制剧", label: "品牌定制剧" },
              ]}
            />
          </Form.Item>
          <Form.Item label="画面比例">
            <Segmented
              value={newRatio}
              onChange={(v) => setNewRatio(v as "9:16" | "16:9")}
              options={[
                { value: "9:16", label: "9:16 竖屏短剧" },
                { value: "16:9", label: "16:9 横屏漫剧" },
              ]}
            />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        open={Boolean(editingShot)}
        title={editingShot ? `编辑第 ${editingShot.order} 镜` : "编辑分镜"}
        okText="保存"
        confirmLoading={busy === "save-shot"}
        onCancel={() => setEditingShot(undefined)}
        onOk={() => void saveEditedShot()}
      >
        {editingShot && (
          <Form layout="vertical">
            <Form.Item label="台词">
              <Input.TextArea
                rows={3}
                value={editingShot.dialogue}
                onChange={(e) =>
                  setEditingShot({ ...editingShot, dialogue: e.target.value })
                }
              />
            </Form.Item>
            <Form.Item label="景别 / 运镜">
              <Input
                value={editingShot.camera}
                onChange={(e) =>
                  setEditingShot({ ...editingShot, camera: e.target.value })
                }
              />
            </Form.Item>
            <Form.Item label="画面动作">
              <Input.TextArea
                rows={2}
                value={editingShot.action}
                onChange={(e) =>
                  setEditingShot({ ...editingShot, action: e.target.value })
                }
              />
            </Form.Item>
            <Form.Item label="时长（秒）">
              <InputNumber
                min={2}
                max={20}
                value={editingShot.durationSec}
                onChange={(v) =>
                  setEditingShot({ ...editingShot, durationSec: Number(v) || 4 })
                }
              />
            </Form.Item>
          </Form>
        )}
      </Modal>
    </div>
  );
}
