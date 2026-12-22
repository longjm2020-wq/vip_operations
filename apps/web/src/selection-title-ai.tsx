import { CopyableCode } from "./copyable-code";
import { assistantPublicText } from "../../../packages/contracts/src/ai-presentation";
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, App, Button, Checkbox, Collapse, Empty, Input, Modal, Pagination, Progress, Select, Space, Tag, Typography } from "antd";
import { BulbOutlined } from "@ant-design/icons";
import type { api } from "./api";
import { useSelectionWorkspace } from "./selection-workspace";
import type { SelectionField } from "../../../packages/contracts/src/selection-layout.js";
import type { SelectionTitleAICandidate, SelectionTitleAIStatus, SelectionTitleAIRow, SelectionTitleAIPreview, SelectionTitleAIMode, SelectionTitleAIStrictness } from "../../../packages/contracts/src/selection-title-ai.js";
import { SELECTION_AI_FLEXIBLE_LONG_TITLE_MIN_CHARACTERS, SELECTION_AI_LONG_TITLE_MIN_CHARACTERS, SELECTION_AI_TITLE_COMPLETION_CHARACTERS, SELECTION_AI_TITLE_MAX_BATCH_SIZE, selectionTitleMinimumCharacters, selectionTitleTargetEligible, selectionTitleWordingIssue } from "../../../packages/contracts/src/selection-title-ai.js";
import { countTextCharacters } from "../../../packages/contracts/src/selection-field-validation.js";
import { inferTitleName, normalizeTitleName, replaceTitleName, titleNameConflict, titleNameIssue, titleStartsWithName } from "../../../packages/contracts/src/selection-title-names.js";
import { SUBSCRIPTION_ONLINE_EVENT, wakeSubscriptionInference } from "./subscription-stream";
import "./selection-title-ai.css";

export type SelectionTitleAiRow = { id: string; rowKey: string; xutiStyleNo: string; values: Record<string, string> };
export type SelectionTitleAiField = Pick<SelectionField, "key" | "label" | "textConfig">;
type CandidateTitle = SelectionTitleAICandidate & { checked: boolean };
type CandidateRow = Omit<SelectionTitleAIRow, "titles"> & { titles: CandidateTitle[] };
type CandidateBatch = { planToken: string; expiresAt: string; rows: CandidateRow[]; warnings: string[]; model: string };
type SkippedRow = { id: string; xutiStyleNo: string; reason: string };
export type SelectionTitleAiProps = {
  open: boolean;
  onClose: () => void;
  rows: SelectionTitleAiRow[];
  fields: SelectionTitleAiField[];
  initialFieldKeys: string[];
  initialMode?: SelectionTitleAIMode;
  scopeLabel?: string;
  apiRequest?: typeof api;
  onApplied: () => Promise<void>;
  canConfigureAi?: boolean;
  onConfigureAi?: () => void;
};

const pageSize = 4;
const batchSizeOptions = [
  { value: 6, label: "6 款/批（推荐，2 路 Codex 全看图最快）" },
  { value: 10, label: "10 款/批" },
  { value: 15, label: "15 款/批" },
  { value: SELECTION_AI_TITLE_MAX_BATCH_SIZE, label: `${SELECTION_AI_TITLE_MAX_BATCH_SIZE} 款/批` },
];
const concurrencyOptions = [
  { value: 1, label: "逐批串行（推荐，后端自动 2 路看图并行且跨批避重）" },
  { value: 2, label: "2 路并批（多组同时排队）" },
];
const errorText = (error: unknown) => error instanceof Error ? error.message : "请求失败，请重试";
const errorLead = (error: unknown) => errorText(error).replace(/[。！!]+$/u, "");
const cellIssue = (title: CandidateTitle, strictness: SelectionTitleAIStrictness) => {
  const value = title.value.trim();
  if (!value) return "标题不能为空";
  if (countTextCharacters(value, "characters") < title.minCharacters) return `长标题至少${title.minCharacters}个字符`;
  if (title.maxCharacters && countTextCharacters(value, "characters") > title.maxCharacters) return `补全后的长标题须为${title.maxCharacters}个字符`;
  const limitIssue = countTextCharacters(value, title.countMode) > title.maxLength ? `超过${title.maxLength}${title.countMode === "han" ? "个汉字" : "个字符"}` : "";
  if (limitIssue) return limitIssue;
  return strictness === "strict" ? (selectionTitleWordingIssue(value) || "") : "";
};
const fieldIssue = (field: SelectionTitleAiField, mode: SelectionTitleAIMode, strictness: SelectionTitleAIStrictness) => {
  const minimum = selectionTitleMinimumCharacters("long", mode, strictness);
  if (strictness === "flexible" && mode !== "complete") return "";
  return field.label === "长标题" && field.textConfig?.countMode === "characters" && field.textConfig.maxLength < minimum
    ? `长标题字段最多 ${field.textConfig.maxLength} 字符，小于 AI 长标题至少 ${minimum} 字符的要求。请在字段管理中将上限调整至 ${minimum} 或以上。` : "";
};
const modeOptions: { value: SelectionTitleAIMode; label: string }[] = [
  { value: "blank", label: "仅填补空白标题" },
  { value: "complete", label: "补全不足 30 字符的长标题" },
  { value: "improve", label: "基于现有描述完善标题" },
];
const strictnessOptions: { value: SelectionTitleAIStrictness; label: string }[] = [
  { value: "flexible", label: "智能灵活（推荐，少卡点、保留草稿可微调）" },
  { value: "strict", label: "严格合规（逐条硬拦截部位、颜色与 29–30 字）" },
];
const stringList = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === "string");
function validPreview(value: unknown, rowIds: ReadonlySet<string>, targetKeys: ReadonlySet<string>, mode: SelectionTitleAIMode, strictness: SelectionTitleAIStrictness): value is SelectionTitleAIPreview {
  if (!value || typeof value !== "object") return false;
  const plan = value as Partial<SelectionTitleAIPreview>;
  return typeof plan.planToken === "string" && plan.planToken.length >= 20 && typeof plan.expiresAt === "string" && Number.isFinite(Date.parse(plan.expiresAt)) && typeof plan.model === "string" && stringList(plan.warnings) &&
    Array.isArray(plan.rows) && plan.rows.every(row => row && rowIds.has(row.id) && typeof row.xutiStyleNo === "string" && typeof row.expectedUpdatedAt === "string" && stringList(row.evidence) && stringList(row.warnings) &&
      (row.poeticName === undefined || typeof row.poeticName === "string" && !titleNameIssue(row.poeticName)) && (row.series === undefined || typeof row.series === "string") &&
      Array.isArray(row.titles) && (row.titles.length > 0 || plan.skippedRows === undefined) && row.titles.length <= 2 && row.titles.every(title => {
        if (!title || !targetKeys.has(title.key) || typeof title.label !== "string" || !["long", "short"].includes(title.kind) || typeof title.value !== "string" || !Number.isInteger(title.maxLength) || title.maxLength <= 0 || !["characters", "han"].includes(title.countMode)) return false;
        const rawMin = selectionTitleMinimumCharacters(title.kind, mode, strictness);
        const expectedMin = strictness === "flexible" && mode !== "complete" && title.countMode === "characters" ? Math.min(rawMin, title.maxLength) : rawMin;
        return (title.minCharacters === expectedMin || (mode === "blank" && title.minCharacters === undefined)) &&
          (mode === "complete" ? title.kind === "long" && title.maxCharacters === SELECTION_AI_TITLE_COMPLETION_CHARACTERS : title.maxCharacters === undefined) &&
          (mode === "blank" ? title.previousValue === undefined || typeof title.previousValue === "string" : typeof title.previousValue === "string");
      }) && new Set(row.titles.map(title => title.key)).size === row.titles.length) &&
    new Set(plan.rows.map(row => row.id)).size === plan.rows.length &&
    (plan.skippedRows === undefined || Array.isArray(plan.skippedRows) &&
      plan.skippedRows.every(row => row && rowIds.has(row.id) && typeof row.reason === "string" && !!row.reason.trim()) &&
      new Set([...plan.rows, ...plan.skippedRows].map(row => row.id)).size === rowIds.size &&
      plan.rows.length + plan.skippedRows.length === rowIds.size);
}

/** Candidates are never sent through grid autosave. The signed apply endpoint
 * rechecks permissions, field limits, unchanged source rows and the signed mode. */
export function SelectionTitleAi({ open, onClose, rows, fields, initialFieldKeys, initialMode = "blank", scopeLabel, apiRequest, onApplied, canConfigureAi = false, onConfigureAi }: SelectionTitleAiProps) {
  const workspace = useSelectionWorkspace();
  const request = apiRequest || workspace.api;
  const { message } = App.useApp();
  const [status, setStatus] = useState<SelectionTitleAIStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [fieldKeys, setFieldKeys] = useState<string[]>([]);
  const [mode, setMode] = useState<SelectionTitleAIMode>(initialMode);
  const [strictness, setStrictness] = useState<SelectionTitleAIStrictness>("flexible");
  const [batchLimit, setBatchLimit] = useState<number>(6);
  const [concurrency, setConcurrency] = useState<number>(1);
  const [usePoeticName, setUsePoeticName] = useState(true);
  const [instruction, setInstruction] = useState("");
  const [batches, setBatches] = useState<CandidateBatch[]>([]);
  const [completedIds, setCompletedIds] = useState<string[]>([]);
  const [skippedRows, setSkippedRows] = useState<SkippedRow[]>([]);
  const [busy, setBusy] = useState<"generate" | "apply" | null>(null);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const [resultPage, setResultPage] = useState(1);
  const [now, setNow] = useState(Date.now());
  const [applyProgress, setApplyProgress] = useState({ done: 0, total: 0 });
  const [generateProgress, setGenerateProgress] = useState({ done: 0, total: 0 });
  const stopAfterBatch = useRef(false);
  const runId = useRef(0);
  const running = useRef(false);
  const applyKeys = useRef(new Map<string, { payload: string; key: string }>());
  const savedRows = useMemo(() => [...new Map(rows.filter(row => row.id).map(row => [row.id, row])).values()], [rows]);
  const candidates = batches.flatMap(batch => batch.rows.map(row => ({ batch, row })));
  const expired = (batch: CandidateBatch) => Date.parse(batch.expiresAt) <= now;
  const expiredBatches = batches.filter(batch => batch.rows.length && expired(batch));
  const expiringSoon = batches.some(batch => batch.rows.length && !expired(batch) && Date.parse(batch.expiresAt) - now <= 3 * 60 * 1000);
  const checkedTitles = candidates.filter(({ batch }) => !expired(batch)).flatMap(({ row }) => row.titles.filter(title => title.checked));
  const nameOwners = candidates.filter(({ batch, row }) => !expired(batch) && row.titles.some(title => title.checked)).map(({ row }) => ({
    id: row.id, style: normalizeTitleName(row.xutiStyleNo).toUpperCase(), series: row.series || "",
    names: row.poeticName ? [normalizeTitleName(row.poeticName)] : [], titles: row.titles.filter(title => title.checked).map(title => title.value),
  }));
  const nameIssue = (row: CandidateRow) => {
    if (row.poeticName === undefined) return "";
    const name = normalizeTitleName(row.poeticName), owner = nameOwners.find(owner => owner.id === row.id);
    return (!name ? "款名/别名须为 2–4 个汉字" : titleNameIssue(name)) ||
      (strictness === "strict" && row.titles.some(title => title.checked && !titleStartsWithName(title.value, name)) ? "长短标题须使用相同款名，请通过款名输入框统一修改" : "") ||
      (owner ? titleNameConflict(name, owner, nameOwners) : "");
  };
  const invalidRowIssues = candidates.flatMap(({ batch, row }, index) => {
    if (expired(batch)) return [];
    const checkedInRow = row.titles.filter(title => title.checked);
    if (!checkedInRow.length) return [];
    const rowNameIssue = nameIssue(row);
    const invalidCells = checkedInRow.flatMap(title => {
      const issue = cellIssue(title, strictness);
      return issue ? [{ key: title.key, label: title.label, issue }] : [];
    });
    if (!rowNameIssue && !invalidCells.length) return [];
    return [{
      planToken: batch.planToken,
      id: row.id,
      xutiStyleNo: row.xutiStyleNo,
      page: Math.floor(index / pageSize) + 1,
      rowNameIssue,
      invalidCells,
      reasons: [rowNameIssue, ...invalidCells.map(cell => `${cell.label}：${cell.issue}`)].filter(Boolean),
    }];
  });
  const invalidChecked = invalidRowIssues.length > 0;
  const incompatibleFields = fields.filter(field => !!fieldIssue(field, mode, strictness));
  const invalidSelectedFields = incompatibleFields.some(field => fieldKeys.includes(field.key));
  const generated = new Set(completedIds);
  const eligibleRows = savedRows.filter(row => fields.some(field => fieldKeys.includes(field.key) && Object.hasOwn(row.values, field.key) &&
    selectionTitleTargetEligible(mode, field.label === "长标题" ? "long" : "short", row.values[field.key])));
  const remaining = eligibleRows.filter(row => !generated.has(row.id));
  const skippedIds = new Set(skippedRows.map(row => row.id));
  const retryRows = eligibleRows.filter(row => skippedIds.has(row.id));
  const generationReady = !statusLoading && status?.ready && !!fieldKeys.length && !invalidSelectedFields;
  const warnings = [...new Set(batches.flatMap(batch => batch.warnings))];
  useEffect(() => { setResultPage(current => Math.min(current, Math.max(1, Math.ceil(candidates.length / pageSize)))); }, [candidates.length]);
  useEffect(() => {
    if (!open || !batches.some(batch => batch.rows.length)) return;
    const timer = window.setInterval(() => setNow(Date.now()), 15000);
    return () => window.clearInterval(timer);
  }, [open, batches]);

  const checkStatus = async (currentRun = runId.current) => {
    setStatusLoading(true);
    try {
      const response = await request("/style-selections/ai-titles/status");
      if (currentRun !== runId.current) return;
      if (!response.data || typeof response.data.ready !== "boolean" || typeof response.data.message !== "string") throw Error("AI 服务返回格式已变化，请刷新页面后重试");
      setStatus(response.data); setError("");
    } catch (error) {
      if (currentRun === runId.current) { setStatus(null); setError(errorText(error)); }
    } finally { if (currentRun === runId.current) setStatusLoading(false); }
  };
  useEffect(() => {
    runId.current++;
    if (!open) { stopAfterBatch.current = true; return; }
    stopAfterBatch.current = false;
    setMode(initialMode);
    setStrictness("flexible");
    setFieldKeys(initialFieldKeys.filter(key => fields.some(field => field.key === key && (initialMode !== "complete" || field.label === "长标题"))));
    setBatches([]); setCompletedIds([]); setSkippedRows([]); setError(""); setResult(""); setResultPage(1);
    setBusy(null); setStopping(false); running.current = false; applyKeys.current.clear();
    setStatus(null);
    setNow(Date.now());
    void checkStatus(runId.current);
  }, [open]);
  useEffect(() => () => { runId.current++; stopAfterBatch.current = true; }, []);
  useEffect(() => {
    if (!open || status?.ready) return;
    const onOnline = () => {
      if (!running.current) void checkStatus(runId.current);
    };
    window.addEventListener(SUBSCRIPTION_ONLINE_EVENT, onOnline);
    return () => window.removeEventListener(SUBSCRIPTION_ONLINE_EVENT, onOnline);
  }, [open, status?.ready]);

  const clear = () => {
    if (running.current) return;
    setBatches([]); setCompletedIds([]); setSkippedRows([]); setError(""); setResult(""); setResultPage(1); applyKeys.current.clear();
  };
  const stop = () => { stopAfterBatch.current = true; setStopping(true); };
  const removeExpired = () => {
    if (running.current) return;
    const tokens = new Set(expiredBatches.map(batch => batch.planToken));
    const ids = new Set(expiredBatches.flatMap(batch => batch.rows.map(row => row.id)));
    setBatches(current => current.filter(batch => !tokens.has(batch.planToken)));
    setCompletedIds(current => current.filter(id => !ids.has(id)));
    for (const token of tokens) applyKeys.current.delete(token);
    setError(""); setResult("过期候选已移除，可继续生成这些款式。");
  };
  const generate = async (retrySkipped = false) => {
    const queue = retrySkipped ? retryRows : remaining;
    if (running.current || !generationReady || !queue.length) return;
    running.current = true; stopAfterBatch.current = false;
    setBusy("generate"); setStopping(false); setError(""); setResult("");
    const currentRun = runId.current;
    const total = retrySkipped ? queue.length : eligibleRows.length;
    const completedBefore = total - queue.length;
    let doneCount = completedBefore;
    setGenerateProgress({ done: doneCount, total });
    const activePlans = [...batches];
    const chunks: SelectionTitleAiRow[][] = [];
    for (let offset = 0; offset < queue.length; offset += batchLimit) {
      chunks.push(queue.slice(offset, offset + batchLimit));
    }
    let cursor = 0;
    let firstError: unknown = null;
    const runWorker = async () => {
      while (!stopAfterBatch.current && !firstError) {
        if (activePlans.some(batch => batch.rows.length && Date.parse(batch.expiresAt) - Date.now() <= 3 * 60 * 1000)) {
          setNow(Date.now());
          setError("候选即将过期，请先确认已生成内容，再继续剩余款式；已过期的候选请移除后重新生成。");
          stopAfterBatch.current = true;
          break;
        }
        const index = cursor++;
        if (index >= chunks.length) break;
        const group = chunks[index];
        wakeSubscriptionInference();
        const response = await request("/style-selections/ai-titles/generate", "POST", {
          rowIds: group.map(row => row.id), targetKeys: fieldKeys, mode, strictness,
          pendingNames: activePlans.flatMap(batch => batch.rows.flatMap(row => {
            const name = normalizeTitleName(row.poeticName || row.titles.map(title => inferTitleName(title.value)).find(Boolean));
            return name && !titleNameIssue(name) ? [{ rowId: row.id, name }] : [];
          })),
          preferences: { usePoeticName, ...(instruction.trim() ? { instruction: instruction.trim() } : {}) },
        });
        if (currentRun !== runId.current) return;
        const plan: unknown = response.data;
        if (!validPreview(plan, new Set(group.map(row => row.id)), new Set(fieldKeys), mode, strictness)) throw Error("标题服务返回格式已变化，请刷新页面后重试");
        const { skippedRows: skipped, ...preview } = plan;
        const next = { ...preview, rows: preview.rows.filter(row => row.titles.length > 0).map(row => ({ ...row, titles: row.titles.map(title => {
          const rawMin = selectionTitleMinimumCharacters(title.kind, mode, strictness);
          const minCharacters = strictness === "flexible" && mode !== "complete" && title.countMode === "characters" ? Math.min(rawMin, title.maxLength) : rawMin;
          return { ...title, minCharacters, checked: true };
        }) })) };
        const completed = new Set(group.map(row => row.id));
        const accepted = new Set(next.rows.map(row => row.id));
        const reasons = new Map(skipped?.map(row => [row.id, row.reason]) ??
          preview.rows.filter(row => !row.titles.length).map(row => [row.id, row.warnings.filter(warning => warning.trim()).join("；")]));
        const skippedGroup = group.filter(row => !accepted.has(row.id)).map(({ id, xutiStyleNo }) => ({
          id, xutiStyleNo, reason: reasons.get(id) || "本次未返回可用候选",
        }));
        activePlans.push(next);
        doneCount += group.length;
        setBatches(current => [...current, next]);
        setCompletedIds(current => [...new Set([...current, ...completed])]);
        setSkippedRows(current => [...current.filter(row => !completed.has(row.id)), ...skippedGroup]);
        setGenerateProgress({ done: Math.min(total, doneCount), total });
        setNow(Date.now());
      }
    };
    try {
      const workerCount = Math.max(1, Math.min(concurrency, chunks.length));
      const outcomes = await Promise.allSettled(
        Array.from({ length: workerCount }, () => runWorker()),
      );
      const rejected = outcomes.find(item => item.status === "rejected") as PromiseRejectedResult | undefined;
      if (rejected) {
        firstError = rejected.reason;
        throw rejected.reason;
      }
    } catch (error) { if (currentRun === runId.current) setError(`${errorLead(error)}。已生成的候选已保留。${retrySkipped ? "可重试跳过款式。" : "可继续生成剩余款式。"}`); }
    finally {
      if (currentRun === runId.current) { running.current = false; setBusy(null); setStopping(false); }
    }
  };
  const changeTitle = (planToken: string, id: string, key: string, patch: Partial<Pick<CandidateTitle, "value" | "checked">>) => {
    if (running.current) return;
    setBatches(current => current.map(batch => batch.planToken !== planToken ? batch : {
      ...batch, rows: batch.rows.map(row => row.id !== id ? row : { ...row, titles: row.titles.map(title => title.key !== key ? title : { ...title, ...patch }) }),
    }));
  };
  const changeName = (planToken: string, id: string, value: string) => {
    if (running.current) return;
    setBatches(current => current.map(batch => batch.planToken !== planToken ? batch : { ...batch,
      rows: batch.rows.map(row => row.id !== id ? row : { ...row, poeticName: value,
        titles: row.titles.map(title => ({ ...title, value: replaceTitleName(title.value, row.poeticName || "", value) })) }),
    }));
  };
  const uncheckInvalidRows = () => {
    if (running.current || !invalidRowIssues.length) return;
    const issueMap = new Map(invalidRowIssues.map(item => [`${item.planToken}:${item.id}`, item]));
    setBatches(current => current.map(batch => ({
      ...batch,
      rows: batch.rows.map(row => {
        const hit = issueMap.get(`${batch.planToken}:${row.id}`);
        if (!hit) return row;
        if (hit.rowNameIssue) {
          return { ...row, titles: row.titles.map(title => ({ ...title, checked: false })) };
        }
        const badKeys = new Set(hit.invalidCells.map(cell => cell.key));
        return { ...row, titles: row.titles.map(title => badKeys.has(title.key) ? { ...title, checked: false } : title) };
      }),
    })));
    message.success(`已取消勾选 ${invalidRowIssues.length} 款问题项，可直接确认填补其余有效单元格`);
  };
  const apply = async () => {
    if (running.current || !checkedTitles.length || invalidChecked) return;
    const selected = batches.filter(batch => !expired(batch)).map(batch => ({
      batch,
      rows: batch.rows.map(row => ({ id: row.id, ...(row.poeticName !== undefined ? { poeticName: normalizeTitleName(row.poeticName) } : {}), titles: row.titles.filter(title => title.checked).map(({ key, value }) => ({ key, value })) })).filter(row => row.titles.length),
    })).filter(item => item.rows.length);
    if (selected.some(item => Date.parse(item.batch.expiresAt) <= Date.now())) { setError("候选标题已过期，请清空候选后重新生成。"); return; }
    running.current = true; stopAfterBatch.current = false;
    setBusy("apply"); setStopping(false); setError(""); setResult(""); setApplyProgress({ done: 0, total: selected.length });
    let savedCount = 0;
    try {
      for (const [index, item] of selected.entries()) {
        if (stopAfterBatch.current) break;
        const body = { planToken: item.batch.planToken, rows: item.rows };
        const payload = JSON.stringify(body), existing = applyKeys.current.get(item.batch.planToken);
        const key = existing?.payload === payload ? existing.key : crypto.randomUUID();
        applyKeys.current.set(item.batch.planToken, { payload, key });
        const response = await request("/style-selections/ai-titles/apply", "POST", body, key);
        if (!Number.isInteger(response.data?.updatedCount) || response.data.updatedCount < 0) throw Error("保存结果暂时无法确认，请刷新表格核对；重试会复用本次保存请求。");
        savedCount += response.data.updatedCount;
        setBatches(current => current.filter(batch => batch.planToken !== item.batch.planToken));
        setApplyProgress({ done: index + 1, total: selected.length });
        setResult(mode === "blank" ? `已填补 ${savedCount} 款的空白标题。` : `已更新 ${savedCount} 款的标题。`);
      }
    } catch (error) { setError(`${errorLead(error)}。未保存批次的候选已保留；如资料或权限已变化，请清空候选后重新生成。`); }
    finally {
      if (savedCount > 0) {
        try { await onApplied(); }
        catch { message.warning("标题已保存，表格刷新失败，请刷新页面查看最新内容"); }
      }
      running.current = false; setBusy(null); setStopping(false);
    }
  };
  const settingsLocked = !!busy || completedIds.length > 0;
  const progress = busy === "apply" ? applyProgress : generateProgress;
  return <Modal className="selection-title-ai-modal" title={<Space><BulbOutlined aria-hidden />AI 商品标题生成</Space>} open={open} width={760}
    onCancel={() => { if (!running.current) onClose(); }} closable={!busy} maskClosable={!busy} keyboard={!busy}
    footer={<Space wrap>
      {busy ? <Button onClick={stop} disabled={stopping}>{stopping ? "正在完成当前批次…" : busy === "apply" ? "停止后续保存" : "停止后续生成"}</Button> : <>
        <Button onClick={onClose}>关闭</Button>
        {!!expiredBatches.length && <Button onClick={removeExpired}>移除过期候选</Button>}
        {!!completedIds.length && <Button onClick={clear}>清空候选</Button>}
        <Button disabled={!generationReady || !remaining.length} onClick={() => void generate()}>{completedIds.length ? "继续生成剩余款式" : "生成候选标题"}</Button>
        <Button type="primary" disabled={!checkedTitles.length || invalidChecked} title={invalidRowIssues.length ? `有 ${invalidRowIssues.length} 款候选存在待核对问题，请点击上方「定位」修改或一键取消勾选问题项` : undefined} onClick={() => void apply()}>{mode === "blank" ? `确认填补 ${checkedTitles.length} 个空白单元格` : `确认更新 ${checkedTitles.length} 个标题单元格`}</Button>
      </>}
    </Space>}>
    <div className="selection-title-ai-scope">范围：{scopeLabel || "当前筛选结果"} · {eligibleRows.length} 款{mode === "blank" ? "有空白标题" : "符合处理条件"} · 每批最多 {batchLimit} 款{concurrency > 1 ? `（${concurrency} 路并行）` : "，自动分批处理"}</div>
    <Alert type="info" showIcon title="先生成候选，核对后保存" description={`生成会将有权查看的商品成分、类目、现有描述、图片、所属系列、已有款名及少量标题示例发送至 已配置的智能服务，并产生 API 费用。${mode === "blank" ? "已有标题保留" : "确认后替换勾选单元格的原文"}；季节、材质、工艺等必须有资料依据。`} />
    {status && !status.ready && <Alert className="selection-title-ai-alert" type="warning" showIcon title={assistantPublicText(status.message || "AI 服务尚未配置")} action={<Space size={6}><Button size="small" loading={statusLoading} onClick={() => void checkStatus()}>重新检查</Button>{canConfigureAi && onConfigureAi ? <Button size="small" onClick={onConfigureAi}>配置 AI 服务</Button> : null}</Space>} description={status.message?.includes("个人订阅主通道") ? "若已配置「个人订阅主通道」，请保持小序桌面端登录在线后点击「重新检查」；若需改用云端模型，请在「AI 模型管理」手动指定。" : "请联系有系统设置权限的管理员配置 AI 服务后重试。"} />}
    {!status && !statusLoading && <Button size="small" onClick={() => void checkStatus()}>重新检查 AI 服务</Button>}
    <div className="selection-title-ai-options">
      <Space wrap className="selection-title-ai-mode"><strong>处理方式</strong><Select aria-label="标题处理方式" value={mode} disabled={settingsLocked} options={modeOptions} onChange={next => { setMode(next); if (next === "complete") setFieldKeys(fields.filter(field => field.label === "长标题").map(field => field.key)); }} /><strong>生成规则</strong><Select aria-label="标题生成规则" value={strictness} disabled={settingsLocked} options={strictnessOptions} onChange={setStrictness} /></Space>
      <Space wrap className="selection-title-ai-mode"><strong>每批数量</strong><Select aria-label="每批处理数量" value={batchLimit} disabled={settingsLocked} options={batchSizeOptions} onChange={setBatchLimit} /><strong>生成速度</strong><Select aria-label="标题生成并发" value={concurrency} disabled={settingsLocked} options={concurrencyOptions} onChange={setConcurrency} /></Space>
      <p className="selection-title-ai-mode-help">{mode === "blank" ? "只填补空白标题，保留已有内容。" : mode === "complete" ? "仅处理空白或不足 30 字符的长标题，基于原文补到恰好 30 字符；汉字、数字、标点均计入，已有 30 字符及以上的标题跳过。" : "仅处理已有内容的标题，保留有依据的原意并完善表达；空白单元格跳过。"}</p>
      <Space wrap><strong>处理字段</strong>{fields.map(field => <Checkbox key={field.key} checked={fieldKeys.includes(field.key)} disabled={settingsLocked || (mode === "complete" && field.label !== "长标题") || (!!fieldIssue(field, mode, strictness) && !fieldKeys.includes(field.key))} onChange={event => setFieldKeys(current => event.target.checked ? [...current, field.key] : current.filter(key => key !== field.key))}>{field.label}{field.label === "长标题" ? mode === "complete" ? `（补全至 ${SELECTION_AI_TITLE_COMPLETION_CHARACTERS} 字符；` : strictness === "flexible" ? `（至少 ${SELECTION_AI_FLEXIBLE_LONG_TITLE_MIN_CHARACTERS} 字符；` : `（至少 ${SELECTION_AI_LONG_TITLE_MIN_CHARACTERS} 字符；` : "（"}{field.textConfig ? `最多 ${field.textConfig.maxLength}${field.textConfig.countMode === "han" ? "汉字" : "字符"}）` : `默认最多 ${field.label === "短标题" ? 30 : 60} 字符）`}</Checkbox>)}</Space>
      {!!incompatibleFields.length && <Alert className="selection-title-ai-alert" type="warning" showIcon title={incompatibleFields.map(field => fieldIssue(field, mode, strictness)).join("；")} description={mode === "complete" ? "请先调整字段字符上限，或切换其他处理方式。" : invalidSelectedFields ? "当前不能生成长标题；也可取消勾选长标题，仅生成短标题。" : "长标题暂不可勾选；短标题可按原有上限独立生成。"} />}
      <Collapse ghost size="small" items={[{ key: "preferences", label: "标题偏好与规则", children: <>
        <Checkbox checked={usePoeticName} disabled={settingsLocked} onChange={event => setUsePoeticName(event.target.checked)}>结合款式尝试原创诗意款名（2–4 字）</Checkbox>
        <p>不同款避免重名及雷同词组。同面料、同纹样设计的配套上装、下装、裙装，请在表格的「所属系列」文本或单选字段填写相同值；该字段非空且一致时允许共用款名，未填写则每款独立命名。</p>
        <Input.TextArea aria-label="标题偏好" value={instruction} disabled={settingsLocked} onChange={event => setInstruction(event.target.value)} maxLength={400} rows={2} placeholder="可填写语气、用词偏好；不会将偏好当作产品事实。" />
        <p>序缇风格结构：长标题采用「【已核实卖点】款名 + 季节/风格/领型工艺版型 + 品类(女)」，至少 {SELECTION_AI_LONG_TITLE_MIN_CHARACTERS} 字符（灵活模式至少 {SELECTION_AI_FLEXIBLE_LONG_TITLE_MIN_CHARACTERS} 字符），优先基于商品图片写出领型、门襟、提花刺绣、版型等真实特征，不堆砌“经典简约百搭气质时尚优雅”等套话；短标题采用「款名 + 核心视觉设计/工艺 + 具体品类」，突出款式辨识度。个人订阅主通道会自动按每 3 款拆分视觉子批并行看图，且带图标题强制走支持识图的订阅账号（严禁静默剥图降级为纯文本盲写），保证每款均基于实物图片生成。款名避开已知 IP、影视名，候选仍需人工核对，禁止杜撰非遗、材质比例、功效或夸大词。</p>
      </> }]} />
    </div>
    {busy && <div role="status" className="selection-title-ai-progress"><span>{busy === "generate" ? "正在生成候选" : "正在保存标题"} · {progress.done} / {progress.total}{busy === "generate" ? " 款" : " 批"}</span><Progress percent={progress.total ? Math.round(progress.done / progress.total * 100) : 0} size="small" />{stopping && <span>当前请求完成后停止，已完成内容会保留。</span>}</div>}
    {error && <Alert className="selection-title-ai-alert" type="error" showIcon title={error} />}
    {result && <Alert className="selection-title-ai-alert" type="success" showIcon title={result} />}
    {!!skippedRows.length && <Alert className="selection-title-ai-alert" type="warning" showIcon title={`已跳过 ${skippedRows.length} 款`}
      description={<>
        <ul className="selection-title-ai-skipped-list">{skippedRows.map(row => <li key={row.id}><strong>{row.xutiStyleNo}</strong> · {assistantPublicText(row.reason)}</li>)}</ul>
        <Space wrap size={8}>
          <Button size="small" disabled={!!busy || !generationReady || !retryRows.length} onClick={() => void generate(true)}>重试跳过款式</Button>
          <Typography.Text type="secondary">已跳过的款式不影响下方已生成候选的确认保存；可先保存已生成候选，再补充资料或重试跳过款式。</Typography.Text>
        </Space>
      </>} />}
    {!!warnings.length && <Alert className="selection-title-ai-alert" type="warning" showIcon title={warnings.map(item => item.replace(/。+$/u, "")).filter(Boolean).join("；")} />}
    {!!expiredBatches.length && <Alert className="selection-title-ai-alert" type="warning" showIcon title="部分候选已过期，不能保存" description="移除过期候选后，点击“继续生成剩余款式”重新生成；已保存的款式和其他有效候选保留。" />}
    {!expiredBatches.length && expiringSoon && <Alert className="selection-title-ai-alert" type="warning" showIcon title="候选即将过期，请先确认已生成内容，再继续剩余款式" />}
    {!!invalidRowIssues.length && <Alert className="selection-title-ai-alert" type="error" showIcon
      title={`有 ${invalidRowIssues.length} 款候选存在待核对问题，暂无法确认填补`}
      description={<>
        <ul className="selection-title-ai-invalid-list">{invalidRowIssues.map(item => <li key={`${item.planToken}:${item.id}`}>
          <span><strong>{item.xutiStyleNo}</strong>（第 {item.page} 页）· {item.reasons.join("；")}</span>
          <Button size="small" type="link" onClick={() => setResultPage(item.page)}>定位</Button>
        </li>)}</ul>
        <Button size="small" danger disabled={!!busy} onClick={uncheckInvalidRows}>取消勾选这 {invalidRowIssues.length} 款问题项，先签收其余有效标题</Button>
      </>} />}
    {!!candidates.length && <>
      <div className="selection-title-ai-review-heading"><strong>候选标题 · {candidates.length} 款</strong><span>可修改标题、取消勾选。确认后按批保存；原内容及权限发生变化时须重新生成。</span></div>
      <div className="selection-title-ai-candidates">{candidates.slice((resultPage - 1) * pageSize, resultPage * pageSize).map(({ batch, row }) => <section className="selection-title-ai-candidate" key={`${batch.planToken}:${row.id}`}>
        <div className="selection-title-ai-candidate-heading"><strong><CopyableCode value={row.xutiStyleNo} label="款号" /></strong>{expired(batch) ? <Tag color="red">候选已过期</Tag> : <Tag>智能生成</Tag>}</div>
        {row.poeticName !== undefined && <div className="selection-title-ai-name">
          <label htmlFor={`title-name-${row.id}`}>款名 / 别名（2–4 字）</label>
          <Input id={`title-name-${row.id}`} aria-label={`${row.xutiStyleNo} 款名/别名`} value={row.poeticName} maxLength={4} disabled={!!busy || expired(batch)} status={nameIssue(row) ? "error" : undefined} onChange={event => changeName(batch.planToken, row.id, event.target.value)} />
          <Typography.Text type="secondary">{row.series ? `所属系列：${row.series}` : "未填写所属系列，本款独立命名"}</Typography.Text>
          {!!nameIssue(row) && <div className="selection-title-ai-row-warning" role="alert">{nameIssue(row)}</div>}
        </div>}
        {row.titles.map(title => <div className="selection-title-ai-title" key={title.key}>
          <Checkbox checked={title.checked} disabled={!!busy || expired(batch)} onChange={event => changeTitle(batch.planToken, row.id, title.key, { checked: event.target.checked })}>{title.label}</Checkbox>
          {mode !== "blank" && <div className="selection-title-ai-original" aria-label={`${row.xutiStyleNo} ${title.label}原文`}><strong>原文</strong><span>{title.previousValue?.trim() ? title.previousValue : "（空白）"}</span></div>}
          <Input.TextArea aria-label={`${row.xutiStyleNo} ${title.label}候选`} autoSize={{ minRows: 1, maxRows: 3 }} disabled={!!busy || expired(batch)} status={cellIssue(title, strictness) ? "error" : undefined} value={title.value} onChange={event => changeTitle(batch.planToken, row.id, title.key, { value: event.target.value })} />
          <span className={`selection-title-ai-count${cellIssue(title, strictness) ? " is-error" : ""}`}>{title.maxCharacters ? `${countTextCharacters(title.value.trim(), "characters")} / ${title.maxCharacters} 字符（补全目标） · ` : title.kind === "long" && title.countMode === "han" ? `${countTextCharacters(title.value.trim(), "characters")} 字符（至少 ${title.minCharacters}） · ` : ""}{countTextCharacters(title.value.trim(), title.countMode)} / {title.maxLength} {title.countMode === "han" ? "汉字" : "字符"}{title.kind === "long" && title.countMode === "characters" && !title.maxCharacters ? `（至少 ${title.minCharacters}）` : ""}{cellIssue(title, strictness) ? ` · ${cellIssue(title, strictness)}` : ""}</span>
        </div>)}
        {!!row.warnings.length && <div className="selection-title-ai-row-warning" role="status">核对提示：{row.warnings.join("；")}</div>}
        {!!row.evidence.length && <Collapse ghost size="small" items={[{ key: "evidence", label: "查看生成依据", children: <ul>{row.evidence.map((item, index) => <li key={index}>{item}</li>)}</ul> }]} />}
      </section>)}</div>
      {candidates.length > pageSize && <Pagination size="small" current={Math.min(resultPage, Math.ceil(candidates.length / pageSize))} pageSize={pageSize} total={candidates.length} showSizeChanger={false} onChange={setResultPage} />}
      <Typography.Text type="secondary" className="selection-title-ai-footnote">AI 候选可能有误，请核对图片、成分与命名；保存时会再次检查资料、权限和长度。已保存批次不会因后续冲突撤销。</Typography.Text>
    </>}
    {!busy && !eligibleRows.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="此范围没有符合当前处理方式的标题，可切换处理方式或调整字段和选区。" />}
  </Modal>;
}
