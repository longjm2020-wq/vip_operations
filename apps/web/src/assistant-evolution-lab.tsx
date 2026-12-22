import { WorkspaceLearningPanel } from "./workspace-learning-panel";
import { useEffect, useState } from "react";
import {
  Alert,
  App,
  Button,
  Empty,
  Input,
  InputNumber,
  Modal,
  Progress,
  Segmented,
  Select,
  Spin,
  Tabs,
  Tag,
} from "antd";
import {
  ExperimentOutlined,
  FireOutlined,
  HistoryOutlined,
  RocketOutlined,
  RollbackOutlined,
  SyncOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { useUser } from "./shared";
import {
  ambitionAutonomyLabels,
  evolutionProposalCategoryLabels,
  type AmbitionAutonomyMode,
  type ArenaMatchResult,
  type EvolutionProposal,
  type VisionaryLabState,
} from "../../../packages/contracts/src/ambition-visionary";
import type { Employee } from "../../../packages/contracts/src/assistant-employees";

const root = "/my-workspace/assistant/employees";

export function EvolutionLabModal({
  open,
  onClose,
  employees,
  onMutated,
}: {
  open: boolean;
  onClose: () => void;
  employees: Employee[];
  onMutated: () => void;
}) {
  const user = useUser();
  const client = useQueryClient();
  const { message } = App.useApp();

  const [busyAction, setBusyAction] = useState("");
  const [arenaTargetId, setArenaTargetId] = useState<string>("");
  const [editingNorthStar, setEditingNorthStar] = useState(false);
  const [manifestoDraft, setManifestoDraft] = useState("");
  const [targetPassDraft, setTargetPassDraft] = useState(95);
  const [targetCostDraft, setTargetCostDraft] = useState(0.3);
  const [dailyBudgetDraft, setDailyBudgetDraft] = useState(3.0);

  const labQuery = useQuery({
    queryKey: ["employee-evolution-lab", user.id],
    enabled: open,
    queryFn: async () =>
      (await api(`${root}/evolution`)).data as VisionaryLabState,
    staleTime: 10000,
  });

  const lab = labQuery.data;

  useEffect(() => {
    if (!lab) return;
    setManifestoDraft(lab.northStar.manifesto);
    setTargetPassDraft(lab.northStar.targetFirstPassRate);
    setTargetCostDraft(lab.northStar.targetAvgCostRmb);
    setDailyBudgetDraft(lab.northStar.dailyBudgetRmb);
  }, [lab]);

  const syncState = (next: VisionaryLabState) => {
    client.setQueryData(["employee-evolution-lab", user.id], next);
    onMutated();
  };

  const changeAutonomy = async (mode: AmbitionAutonomyMode) => {
    setBusyAction("config");
    try {
      const res = await api(`${root}/evolution/config`, "POST", {
        autonomyMode: mode,
      });
      syncState(res.data as VisionaryLabState);
      message.success(`已切换为「${ambitionAutonomyLabels[mode]}」`);
    } catch (e) {
      message.error(e instanceof Error ? e.message : "切换自治模式失败");
    } finally {
      setBusyAction("");
    }
  };

  const saveNorthStar = async () => {
    setBusyAction("northStar");
    try {
      const res = await api(`${root}/evolution/config`, "POST", {
        northStar: {
          manifesto: manifestoDraft.trim(),
          targetFirstPassRate: targetPassDraft,
          targetAvgCostRmb: targetCostDraft,
          dailyBudgetRmb: dailyBudgetDraft,
        },
      });
      syncState(res.data as VisionaryLabState);
      setEditingNorthStar(false);
      message.success("已更新野心北极星与日预算红线");
    } catch (e) {
      message.error(e instanceof Error ? e.message : "更新北极星失败");
    } finally {
      setBusyAction("");
    }
  };

  const triggerDream = async () => {
    setBusyAction("dream");
    try {
      const res = await api(`${root}/evolution/dream`, "POST", {}, undefined, {
        readTimeoutMs: 240_000,
      });
      const data = res.data as {
        state: VisionaryLabState;
        newProposals: EvolutionProposal[];
        autoAppliedIds: string[];
      };
      syncState(data.state);
      message.success(
        `野心发散完成：孵化 ${data.newProposals.length} 条高杠杆进化提案${
          data.autoAppliedIds.length
            ? `，其中 ${data.autoAppliedIds.length} 条低风险软基因已自动安全晋级`
            : ""
        }`,
      );
    } catch (e) {
      message.error(e instanceof Error ? e.message : "野心发散失败");
    } finally {
      setBusyAction("");
    }
  };

  const triggerArena = async () => {
    setBusyAction("arena");
    try {
      const res = await api(
        `${root}/evolution/arena`,
        "POST",
        {
          ...(arenaTargetId ? { employeeId: arenaTargetId } : {}),
        },
        undefined,
        { readTimeoutMs: 240_000 },
      );
      const data = res.data as {
        state: VisionaryLabState;
        match: ArenaMatchResult;
      };
      syncState(data.state);
      if (data.match.engineMode === "heuristic_fallback") {
        message.warning(
          data.match.summaryNote ||
            "未检测到可用 AI 模型渠道，已跳过真实红蓝盲测与晋级",
        );
      } else if (data.match.promoted) {
        message.success(
          `竞技场实测决出冠军「${data.match.winnerLabel}」（+${data.match.scoreGain}分），${data.match.employeeName} 已晋级至 Gen-${data.match.toGeneration} 并觉醒 MAP-Elites 三血统！`,
        );
      } else {
        message.info(
          data.match.summaryNote ||
            `竞技场完成实测盲测：${data.match.employeeName} 现役基因保持领先`,
        );
      }
    } catch (e) {
      message.error(e instanceof Error ? e.message : "竞技场盲测失败");
    } finally {
      setBusyAction("");
    }
  };

  const triggerMetaEvolve = async () => {
    setBusyAction("meta");
    try {
      const res = await api(
        `${root}/evolution/meta-evolve`,
        "POST",
        {},
        undefined,
        { readTimeoutMs: 240_000 },
      );
      const next = res.data as VisionaryLabState;
      syncState(next);
      message.success(
        `哥德尔元递归完成：幻想家已自我进化至 Visionary Gen-${next.metaGenome.generation}`,
      );
    } catch (e) {
      message.error(e instanceof Error ? e.message : "元递归自审失败");
    } finally {
      setBusyAction("");
    }
  };

  const handleProposal = async (id: string, action: "apply" | "reject") => {
    setBusyAction(`${action}:${id}`);
    try {
      const res = await api(
        `${root}/evolution/proposals/${encodeURIComponent(id)}/${action}`,
        "POST",
        {},
      );
      syncState(res.data as VisionaryLabState);
      message.success(
        action === "apply"
          ? "进化提案已落地生效，基因快照已存入时光机"
          : "已驳回该提案，反馈已计入幻想家元记忆",
      );
    } catch (e) {
      message.error(e instanceof Error ? e.message : "处理进化提案失败");
    } finally {
      setBusyAction("");
    }
  };

  const handleRollback = async (snapshotId: string) => {
    setBusyAction(`rollback:${snapshotId}`);
    try {
      const res = await api(
        `${root}/evolution/snapshots/${encodeURIComponent(snapshotId)}/rollback`,
        "POST",
        {},
      );
      syncState(res.data as VisionaryLabState);
      message.success("已通过基因时光机回滚至上一代稳定基因");
    } catch (e) {
      message.error(e instanceof Error ? e.message : "回滚失败");
    } finally {
      setBusyAction("");
    }
  };

  const activeEmps = employees.filter((e) => !e.archived && e.kind !== "review");

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      width={860}
      title={
        <div className="evolution-modal-title">
          <RocketOutlined />
          <span>AI 野心幻想家 · 达尔文-哥德尔递归进化母巢</span>
          {lab && (
            <>
              <Tag color="purple">
                Visionary Gen-{lab.metaGenome.generation}
              </Tag>
              {lab.lastEngineMode && (
                <Tag
                  color={lab.lastEngineMode === "llm" ? "cyan" : "default"}
                >
                  {lab.lastEngineMode === "llm"
                    ? "真实 LLM 驱动"
                    : "离线规则降级"}
                </Tag>
              )}
            </>
          )}
        </div>
      }
    >
      {labQuery.isLoading || !lab ? (
        <div style={{ padding: 36, textAlign: "center" }}>
          <Spin />
        </div>
      ) : (
        <div className="evolution-lab-body">
          <div className="evolution-command-bar">
            <div className="evolution-autonomy-row">
              <span>自治等级</span>
              <Segmented
                size="small"
                disabled={Boolean(busyAction)}
                value={lab.autonomyMode}
                onChange={(v) => void changeAutonomy(v as AmbitionAutonomyMode)}
                options={[
                  { label: "参谋审批", value: "advisor" },
                  { label: "混合自治 (推荐)", value: "hybrid" },
                  { label: "夜间全自动炼蛊", value: "autonomous" },
                ]}
              />
            </div>
            <div className="evolution-action-buttons">
              <Button
                size="small"
                type="primary"
                icon={<FireOutlined />}
                loading={busyAction === "dream"}
                disabled={Boolean(busyAction) && busyAction !== "dream"}
                onClick={() => void triggerDream()}
              >
                唤醒野心发散
              </Button>
              <Button
                size="small"
                icon={<ExperimentOutlined />}
                loading={busyAction === "arena"}
                disabled={Boolean(busyAction) && busyAction !== "arena"}
                onClick={() => void triggerArena()}
              >
                开启自我对弈
              </Button>
              <Button
                size="small"
                icon={<SyncOutlined />}
                loading={busyAction === "meta"}
                disabled={Boolean(busyAction) && busyAction !== "meta"}
                onClick={() => void triggerMetaEvolve()}
              >
                哥德尔元自审
              </Button>
            </div>
          </div>

          <div className="evolution-northstar-card">
            <div className="evolution-northstar-head">
              <strong>野心北极星（10x North Star）</strong>
              <div className="evolution-northstar-meta">
                <span>
                  今日真实研发消耗 ¥{lab.spentTodayRmb.toFixed(4)} / ¥
                  {lab.northStar.dailyBudgetRmb.toFixed(2)}
                  {typeof lab.tokensToday === "number" && lab.tokensToday > 0
                    ? `（${lab.tokensToday.toLocaleString()} Tokens）`
                    : ""}
                </span>
                <Button
                  size="small"
                  type="link"
                  onClick={() => setEditingNorthStar((v) => !v)}
                >
                  {editingNorthStar ? "收起设置" : "修改北极星"}
                </Button>
              </div>
            </div>
            {editingNorthStar ? (
              <div className="evolution-northstar-editor">
                <Input.TextArea
                  rows={2}
                  maxLength={600}
                  value={manifestoDraft}
                  onChange={(e) => setManifestoDraft(e.target.value)}
                />
                <div className="evolution-northstar-inputs">
                  <label>
                    目标首过率 (%)
                    <InputNumber
                      size="small"
                      min={70}
                      max={100}
                      value={targetPassDraft}
                      onChange={(v) => v !== null && setTargetPassDraft(v)}
                    />
                  </label>
                  <label>
                    目标单任务均价 (元)
                    <InputNumber
                      size="small"
                      min={0.05}
                      max={20}
                      step={0.05}
                      value={targetCostDraft}
                      onChange={(v) => v !== null && setTargetCostDraft(v)}
                    />
                  </label>
                  <label>
                    日进化预算上限 (元)
                    <InputNumber
                      size="small"
                      min={0.2}
                      max={50}
                      step={0.5}
                      value={dailyBudgetDraft}
                      onChange={(v) => v !== null && setDailyBudgetDraft(v)}
                    />
                  </label>
                  <Button
                    size="small"
                    type="primary"
                    loading={busyAction === "northStar"}
                    onClick={() => void saveNorthStar()}
                  >
                    保存北极星
                  </Button>
                </div>
              </div>
            ) : (
              <p className="evolution-manifesto">{lab.northStar.manifesto}</p>
            )}
            <div className="employee-growth-metrics">
              {lab.gaps.map((g) => (
                <div key={g.key} className="employee-growth-metric">
                  <span>{g.label}</span>
                  <strong>{g.currentValue}</strong>
                  <small className={`evolution-gap-tag is-${g.status}`}>
                    目标 {g.targetValue}
                  </small>
                </div>
              ))}
            </div>
          </div>

          <Tabs
            size="small"
            items={[
              { key: "learning", label: "持续学习", children: <WorkspaceLearningPanel /> },
              {
                key: "proposals",
                label: `高杠杆进化提案 (${lab.proposals.length})`,
                children:
                  lab.proposals.length === 0 ? (
                    <Empty description="点击上方「唤醒野心发散」，让幻想家扫描全员数据并孵化 10x 跃迁提案" />
                  ) : (
                    <div className="evolution-list">
                      {lab.proposals.map((p) => (
                        <div key={p.id} className="evolution-proposal-card">
                          <div className="evolution-proposal-top">
                            <div className="evolution-proposal-tags">
                              <Tag color="geekblue">
                                {evolutionProposalCategoryLabels[p.category]}
                              </Tag>
                              <Tag
                                color={
                                  p.riskLevel === "low"
                                    ? "green"
                                    : p.riskLevel === "medium"
                                      ? "orange"
                                      : "red"
                                }
                              >
                                {p.riskLevel === "low"
                                  ? "低风险"
                                  : p.riskLevel === "medium"
                                    ? "中风险"
                                    : "架构级"}
                              </Tag>
                              <Tag color="purple">综合 {p.compositeScore} 分</Tag>
                              {p.estimatedMonthlySaveRmb > 0 && (
                                <Tag color="cyan">
                                  预计月省 ¥{p.estimatedMonthlySaveRmb.toFixed(1)}
                                </Tag>
                              )}
                              {p.engineMode && (
                                <Tag
                                  color={
                                    p.engineMode === "llm" ? "blue" : "default"
                                  }
                                >
                                  {p.engineMode === "llm"
                                    ? `LLM 真实评审${p.judgeModel ? ` · ${p.judgeModel}` : ""}`
                                    : "离线启发式"}
                                </Tag>
                              )}
                              {p.payload.rfcNoteId && (
                                <Tag color="green">已立项归档至知识库</Tag>
                              )}
                            </div>
                            <Tag
                              color={
                                p.status === "APPLIED" ||
                                p.status === "AUTO_APPLIED"
                                  ? "success"
                                  : p.status === "REJECTED"
                                    ? "default"
                                    : "processing"
                              }
                            >
                              {p.status === "AUTO_APPLIED"
                                ? "已自动晋级"
                                : p.status === "APPLIED"
                                  ? "已采纳落地"
                                  : p.status === "REJECTED"
                                    ? "已驳回"
                                    : "待拍板"}
                            </Tag>
                          </div>
                          <h4>{p.title}</h4>
                          <p className="evolution-hypothesis">{p.hypothesis}</p>
                          <div className="evolution-referees">
                            <span>
                              🛡 质检裁判({p.qualityScore})：{p.qualityVerdict}
                            </span>
                            <span>
                              ⚡ 精算裁判({p.roiScore})：{p.roiVerdict}
                            </span>
                          </div>
                          {p.payload.rfcSpec && (
                            <pre className="evolution-rfc-box">
                              {p.payload.rfcSpec}
                            </pre>
                          )}
                          {p.status === "PENDING" && (
                            <div className="evolution-proposal-actions">
                              <Button
                                size="small"
                                type="primary"
                                loading={busyAction === `apply:${p.id}`}
                                disabled={Boolean(busyAction)}
                                onClick={() => void handleProposal(p.id, "apply")}
                              >
                                {p.category === "system_rfc"
                                  ? "立项归档"
                                  : "一键批准进化"}
                              </Button>
                              <Button
                                size="small"
                                disabled={Boolean(busyAction)}
                                onClick={() =>
                                  void handleProposal(p.id, "reject")
                                }
                              >
                                驳回
                              </Button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  ),
              },
              {
                key: "arena",
                label: `红蓝自我对弈竞技场 (${lab.arenaHistory.length})`,
                children: (
                  <div className="evolution-arena-pane">
                    <div className="evolution-arena-controls">
                      <Select
                        size="small"
                        style={{ width: 220 }}
                        value={arenaTargetId}
                        onChange={setArenaTargetId}
                        options={[
                          { value: "", label: "自动挑选最高杠杆瓶颈岗位" },
                          ...activeEmps.map((e) => ({
                            value: e.id,
                            label: `${e.name} (Gen-${e.generation || 1})`,
                          })),
                        ]}
                      />
                      <Button
                        size="small"
                        type="primary"
                        icon={<ExperimentOutlined />}
                        loading={busyAction === "arena"}
                        disabled={Boolean(busyAction)}
                        onClick={() => void triggerArena()}
                      >
                        启动红蓝对抗盲测 + 三血统觉醒
                      </Button>
                    </div>
                    {lab.arenaHistory.length === 0 ? (
                      <Empty description="尚未进行自我对弈；点击上方按钮让现役基因与 3 大突变体及杂交冠军同台盲测" />
                    ) : (
                      <div className="evolution-list">
                        {lab.arenaHistory.map((m) => (
                          <div key={m.id} className="evolution-proposal-card">
                            <div className="evolution-proposal-top">
                              <div>
                                <strong>
                                  {m.challengeTitle}（{m.employeeName} Gen-
                                  {m.fromGeneration} → Gen-{m.toGeneration}）
                                </strong>{" "}
                                {m.engineMode && (
                                  <Tag
                                    color={
                                      m.engineMode === "llm"
                                        ? "blue"
                                        : "default"
                                    }
                                  >
                                    {m.engineMode === "llm"
                                      ? `真实盲测${m.judgeModel ? ` · 裁判 ${m.judgeModel}` : ""}`
                                      : "离线跳过"}
                                  </Tag>
                                )}
                              </div>
                              <Tag color={m.promoted ? "success" : "default"}>
                                {m.engineMode === "heuristic_fallback"
                                  ? "未接入模型 · 已跳过"
                                  : m.promoted
                                    ? `冠军晋级 +${m.scoreGain}分`
                                    : "现役守擂成功"}
                              </Tag>
                            </div>
                            <p className="evolution-hypothesis">
                              {m.challengePrompt}
                            </p>
                            {(m.summaryNote || m.costRmb > 0 || (m.totalTokens || 0) > 0) && (
                              <div className="evolution-referees">
                                {m.summaryNote && <span>{m.summaryNote}</span>}
                                {(m.costRmb > 0 || (m.totalTokens || 0) > 0) && (
                                  <span>
                                    本场实耗：¥{m.costRmb.toFixed(4)} ·{" "}
                                    {(m.totalTokens || 0).toLocaleString()} Tokens
                                  </span>
                                )}
                                {m.rubrics && m.rubrics.length > 0 && (
                                  <span>
                                    盲测细则：{m.rubrics.join(" ｜ ")}
                                  </span>
                                )}
                              </div>
                            )}
                            {m.competitors.length > 0 && (
                              <div className="actuary-table">
                                {m.competitors.map((c) => (
                                  <div key={c.id} className="actuary-table-row">
                                    <span>
                                      {c.id === m.winnerId ? "🏆 " : ""}
                                      {c.label}
                                    </span>
                                    <small>
                                      质量 {c.qualityScore} · 成本速度{" "}
                                      {c.costSpeedScore} · 硬审 {c.hardAuditScore}
                                      {c.tokensUsed
                                        ? ` · ${c.tokensUsed} Tok / ${c.latencyMs || 0}ms`
                                        : ""}
                                      {c.judgeNote ? `（${c.judgeNote}）` : ""}
                                    </small>
                                    <strong>{c.totalScore} 分</strong>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ),
              },
              {
                key: "timemachine",
                label: (
                  <span>
                    <HistoryOutlined /> 基因时光机 ({lab.snapshots.length})
                  </span>
                ),
                children:
                  lab.snapshots.length === 0 ? (
                    <Empty description="每次批准进化或竞技场晋级都会自动留存基因快照，随时可一键时光倒流" />
                  ) : (
                    <div className="evolution-list">
                      {lab.snapshots.map((s) => (
                        <div key={s.id} className="evolution-proposal-card">
                          <div className="evolution-proposal-top">
                            <div>
                              <strong>
                                {s.employeeName} · Gen-{s.fromGeneration} → Gen-
                                {s.toGeneration}
                              </strong>{" "}
                              <Tag
                                color={
                                  s.status === "ACTIVE"
                                    ? "green"
                                    : s.status === "ROLLED_BACK"
                                      ? "red"
                                      : "default"
                                }
                              >
                                {s.status === "ACTIVE"
                                  ? "当前在役"
                                  : s.status === "ROLLED_BACK"
                                    ? "已回滚"
                                    : "历史代"}
                              </Tag>
                            </div>
                            {s.status !== "ROLLED_BACK" && (
                              <Button
                                size="small"
                                danger
                                icon={<RollbackOutlined />}
                                loading={busyAction === `rollback:${s.id}`}
                                disabled={Boolean(busyAction)}
                                onClick={() => void handleRollback(s.id)}
                              >
                                一键回滚至 Gen-{s.fromGeneration}
                              </Button>
                            )}
                          </div>
                          <p className="evolution-hypothesis">{s.reason}</p>
                          <div className="evolution-referees">
                            <span>
                              灰度监控：{s.monitoredRuns} 场真实任务（退化{" "}
                              {s.degradedRuns} 场，达 2 场自动熔断回滚）
                            </span>
                            {s.rollbackReason && (
                              <span>回滚原因：{s.rollbackReason}</span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  ),
              },
              {
                key: "meta",
                label: `哥德尔元基因 (Gen-${lab.metaGenome.generation})`,
                children: (
                  <div className="evolution-meta-pane">
                    <Alert
                      type="info"
                      showIcon
                      icon={<ThunderboltOutlined />}
                      title={`幻想家元基因 Visionary Gen-${lab.metaGenome.generation} · 历史胜率 ${lab.metaGenome.winRate}% · 考题难度 Lv.${lab.metaGenome.challengeDifficulty}`}
                      description={`累计孵化 ${lab.metaGenome.totalProposals} 条提案，成功落地 ${lab.metaGenome.appliedCount} 次，驳回 ${lab.metaGenome.rejectedCount} 次，回滚 ${lab.metaGenome.rollbackCount} 次。点击上方「哥德尔元自审」将自动重算 5 维进化权重。`}
                    />
                    <div className="actuary-section">
                      <h4>当前 5 大发散维度权重</h4>
                      <div className="evolution-weight-grid">
                        {(
                          Object.entries(lab.metaGenome.categoryWeights) as Array<
                            [keyof typeof evolutionProposalCategoryLabels, number]
                          >
                        ).map(([cat, w]) => (
                          <div key={cat} className="evolution-weight-row">
                            <span>{evolutionProposalCategoryLabels[cat]}</span>
                            <Progress
                              percent={Math.min(100, Math.round((w / 1.5) * 100))}
                              size="small"
                              format={() => `${w.toFixed(2)}x`}
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                    {lab.metaGenome.metaPromptDirectives &&
                      lab.metaGenome.metaPromptDirectives.length > 0 && (
                        <div className="actuary-section">
                          <h4>当前生效的元进化策略指令（实时注入下一轮推理）</h4>
                          <div className="employee-lesson-list">
                            {lab.metaGenome.metaPromptDirectives.map((d, idx) => (
                              <div key={idx} className="employee-lesson-item">
                                <p>
                                  {idx + 1}. {d}
                                </p>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    <div className="actuary-section">
                      <h4>反模式与元认知记忆</h4>
                      <div className="employee-lesson-list">
                        {lab.metaGenome.metaLessons.map((m, idx) => (
                          <div key={idx} className="employee-lesson-item">
                            <p>{m}</p>
                          </div>
                        ))}
                      </div>
                    </div>
                    <div className="actuary-section">
                      <h4>元进化编年史</h4>
                      <div className="actuary-table">
                        {lab.metaGenome.metaHistory.map((h) => (
                          <div
                            key={`${h.generation}-${h.at}`}
                            className="actuary-table-row"
                          >
                            <span>Gen-{h.generation}</span>
                            <small>{h.summary}</small>
                            <strong>胜率 {h.winRate}%</strong>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                ),
              },
            ]}
          />
        </div>
      )}
    </Modal>
  );
}
