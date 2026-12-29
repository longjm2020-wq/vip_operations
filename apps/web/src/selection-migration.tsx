import { Table } from "./code-table";
import { useEffect, useRef, useState } from "react";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Empty,
  Modal,
  Select,
  Space,
  Tag,
  Tooltip,
} from "antd";
import { RollbackOutlined, SendOutlined } from "@ant-design/icons";
import type { SelectionLayoutController } from "./selection-layout-preferences";
import type { SelectionField } from "../../../packages/contracts/src/selection-layout";
import type { Row } from "./shared";
import { systemField } from "./selection-field-types";
import { useSelectionWorkspace } from "./selection-workspace";

type Target = {
  key: string;
  name: string;
  archive: boolean;
  fields: SelectionField[];
};
type Preview = {
  token: string;
  created: number;
  updated: number;
  addedFields: number;
  optionChanges?: {
    key: string;
    label: string;
    addedOptions: string[];
    shared?: boolean;
  }[];
  privateToPublicChanges?: {
    sourceKey: string;
    sourceLabel: string;
    targetKey: string;
    targetLabel: string;
  }[];
  targetName: string;
  rows: Row[];
};
export function SelectionMigration({
  rows,
  fields,
  blocked,
  layout,
  onComplete,
  onRefresh,
  onBusy,
}: {
  rows: Row[];
  fields: SelectionField[];
  blocked: boolean;
  layout: SelectionLayoutController;
  onComplete: () => void;
  onRefresh?: () => void;
  onBusy: (busy: boolean) => void;
}) {
  const { api } = useSelectionWorkspace(),
    { message } = App.useApp();
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [uncertain, setUncertain] = useState(false);
  // 批量撤回传送弹窗及幂等重试状态
  const [releaseOpen, setReleaseOpen] = useState(false),
    [releaseRows, setReleaseRows] = useState<Row[]>([]),
    [releaseError, setReleaseError] = useState(""),
    [releaseUncertain, setReleaseUncertain] = useState(false);
  const [targets, setTargets] = useState<Target[]>([]),
    [targetKey, setTargetKey] = useState(""),
    [mapping, setMapping] = useState<Record<string, string>>({}),
    [copyMissing, setCopyMissing] = useState(true),
    [preview, setPreview] = useState<Preview | null>(null);
  const pending = useRef<{ key: string; body: Row } | null>(null);
  const releasePending = useRef<{ key: string; body: Row } | null>(null);
  const candidates = fields.filter(
    (field) =>
      !field.deleted &&
      !systemField(field) &&
      !["sellingPoints", "reorderDays", "collectionInventory"].includes(
        field.key,
      ),
  );
  const target = targets.find((item) => item.key === targetKey),
    hasLocked = rows.some((row) => !!row.migrationLocked),
    hasUnlocked = rows.some((row) => !row.migrationLocked),
    hasUnsaved = rows.some((row) => !row.id),
    canBatchRelease = rows.length > 0 && hasLocked && !hasUnlocked && !hasUnsaved,
    mixedTransferSelection = hasLocked && hasUnlocked,
    unusable = hasUnsaved || hasLocked;
  const activity = (value: boolean) => {
    setBusy(value);
    onBusy(value);
  };
  const choose = (item: Target, remember = false) => {
    const saved = remember ? layout.preferences?.migrationConfig : null,
      next: Record<string, string> = {};
    const used = new Set<string>();
    for (const field of candidates) {
      if (saved?.target === item.key) {
        const selected = saved.mappings.find(
          (mapping) => mapping.source === field.key,
        )?.target;
        if (
          selected &&
          item.fields.some((field) => field.key === selected) &&
          !used.has(selected)
        ) {
          next[field.key] = selected;
          used.add(selected);
          continue;
        }
        if (saved.ignoredSources.includes(field.key)) {
          next[field.key] = "__ignore__";
          continue;
        }
      }
      const availableTargets = item.fields.filter(
        (candidate) => !systemField(candidate) && !used.has(candidate.key),
      );
      const isPrivate = (candidate: SelectionField) =>
        candidate.visibility === "PRIVATE";
      // 优先匹配可见性一致的同标识/同名字段，无对应时再回退匹配可见性不同的字段
      const match =
        availableTargets.find(
          (candidate) =>
            isPrivate(candidate) === isPrivate(field) &&
            candidate.key === field.key,
        ) ||
        availableTargets.find(
          (candidate) =>
            isPrivate(candidate) === isPrivate(field) &&
            candidate.label === field.label,
        ) ||
        availableTargets.find((candidate) => candidate.key === field.key) ||
        availableTargets.find((candidate) => candidate.label === field.label);
      if (match) {
        next[field.key] = match.key;
        used.add(match.key);
      }
    }
    setTargetKey(item.key);
    setMapping(next);
    setCopyMissing(saved?.target === item.key ? saved.copyMissingFields : true);
    setPreview(null);
    setError("");
  };
  const start = async () => {
    setOpen(true);
    activity(true);
    setError("");
    setPreview(null);
    pending.current = null;
    setUncertain(false);
    try {
      const data = (await api("/style-selections/migration/targets"))
        .data as Target[];
      setTargets(data);
      const preferred =
        data.find(
          (item) => item.key === layout.preferences?.migrationConfig?.target,
        ) ||
        data.find((item) => item.archive) ||
        data[0];
      if (preferred) choose(preferred, true);
      else setTargetKey("");
    } catch (error) {
      setError((error as Error).message);
    } finally {
      activity(false);
    }
  };
  const config = () => ({
    target: targetKey,
    mappings: Object.entries(mapping)
      .filter(([, value]) => value && value !== "__ignore__")
      .map(([source, target]) => ({ source, target })),
    ignoredSources: Object.entries(mapping)
      .filter(([, value]) => value === "__ignore__")
      .map(([source]) => source),
    copyMissingFields: copyMissing,
  });
  useEffect(() => {
    if (open && targetKey && !busy && !preview)
      layout.update("migrationConfig", config());
  }, [open, targetKey, mapping, copyMissing, busy, preview]);
  const inspect = async () => {
    activity(true);
    setError("");
    try {
      const configuration = config();
      const data = (
        await api("/style-selections/migration/preview", "POST", {
          ...configuration,
          fields: candidates,
          rowIds: rows.map((row) => String(row.id)),
        })
      ).data as Preview;
      layout.update("migrationConfig", configuration);
      setPreview(data);
    } catch (error) {
      setError((error as Error).message);
    } finally {
      activity(false);
    }
  };
  const send = async () => {
    if (!preview) return;
    activity(true);
    setError("");
    pending.current ||= {
      key: crypto.randomUUID(),
      body: {
        ...config(),
        fields: candidates,
        rowIds: rows.map((row) => String(row.id)),
        token: preview.token,
      },
    };
    try {
      const result = (
        await api(
          "/style-selections/migration",
          "POST",
          pending.current.body,
          pending.current.key,
        )
      ).data;
      message.success(
        `已向「${result.targetName}」传送 ${result.count} 行，原行已锁定`,
      );
      pending.current = null;
      setUncertain(false);
      setOpen(false);
      onComplete();
    } catch (error) {
      const failure = error as Error & { status?: number };
      setError(failure.message);
      if (!failure.status || failure.status >= 500) setUncertain(true);
      else {
        pending.current = null;
        setUncertain(false);
        setPreview(null);
      }
    } finally {
      activity(false);
    }
  };
  const openRelease = () => {
    setReleaseRows(rows);
    setReleaseError("");
    setReleaseUncertain(false);
    releasePending.current = null;
    setReleaseOpen(true);
  };
  const closeRelease = () => {
    setReleaseOpen(false);
    setReleaseRows([]);
    setReleaseError("");
    setReleaseUncertain(false);
    releasePending.current = null;
  };
  // 计算当前配置中映射到目标公开字段的私有源字段，用于在配置页提前提示
  const privateToPublicMappings = target
    ? candidates.flatMap((field) => {
        if (field.visibility !== "PRIVATE") return [];
        const selectedTargetKey = mapping[field.key];
        if (!selectedTargetKey || selectedTargetKey === "__ignore__") return [];
        const targetField = target.fields.find(
          (candidate) => candidate.key === selectedTargetKey,
        );
        if (!targetField || targetField.visibility === "PRIVATE") return [];
        return [{ source: field, target: targetField }];
      })
    : [];
  /** 批量撤回所选已传送行的锁定状态（复用幂等键支持断网/5xx重试） */
  const confirmRelease = async () => {
    if (!releaseRows.length) return;
    activity(true);
    setReleaseError("");
    releasePending.current ||= {
      key: crypto.randomUUID(),
      body: {
        rows: releaseRows.map((row) => ({
          id: String(row.id),
          expectedUpdatedAt: String(row.updatedAt),
        })),
      },
    };
    try {
      const result = (
        await api(
          "/style-selections/migration/release",
          "POST",
          releasePending.current.body,
          releasePending.current.key,
        )
      ).data;
      message.success(
        `已撤回 ${result.count} 行的跨表传送锁定，原行已恢复编辑，目标表记录仍保留`,
      );
      closeRelease();
      onComplete();
    } catch (error) {
      const failure = error as Error & { status?: number };
      setReleaseError(failure.message);
      if (!failure.status || failure.status >= 500) setReleaseUncertain(true);
      else {
        releasePending.current = null;
        setReleaseUncertain(false);
        if (failure.status === 409 || failure.status === 404) onRefresh?.();
      }
    } finally {
      activity(false);
    }
  };
  const disabled = canBatchRelease
    ? blocked || rows.length > 5000
    : blocked || !rows.length || rows.length > 100 || unusable;
  const tooltipTitle = canBatchRelease
    ? blocked
      ? "请等待当前修改保存完成"
      : rows.length > 5000
        ? "每次最多撤回5000行"
        : "批量撤回已跨表传送行的锁定状态，恢复原行编辑，目标表记录仍保留"
    : blocked
      ? "请等待当前修改保存完成"
      : mixedTransferSelection
        ? "不能同时勾选已传送和未传送的行，请分开勾选后执行「跨表传送」或「撤回传送」"
        : hasUnsaved
          ? "请等待新增行保存完成后再跨表传送"
          : rows.length > 100
            ? "每次最多传送100行"
            : "选中行后选择目标表及字段对应关系";
  return (
    <>
      <Tooltip title={tooltipTitle}>
        <Button
          aria-label={canBatchRelease ? "撤回传送" : "跨表传送"}
          icon={canBatchRelease ? <RollbackOutlined /> : <SendOutlined />}
          disabled={disabled}
          onClick={() => (canBatchRelease ? openRelease() : void start())}
        >
          {canBatchRelease ? "撤回传送" : "跨表传送"}
        </Button>
      </Tooltip>
      <Modal
        title="撤回传送"
        open={releaseOpen}
        width={640}
        maskClosable={!busy && !releaseUncertain}
        closable={!busy && !releaseUncertain}
        onCancel={closeRelease}
        footer={
          <Space>
            <Button
              aria-label="取消"
              disabled={busy || releaseUncertain}
              onClick={closeRelease}
            >
              取消
            </Button>
            <Button
              type="primary"
              aria-label={releaseUncertain ? "核对并重试" : "确认撤回"}
              loading={busy}
              disabled={!releaseRows.length}
              onClick={() => void confirmRelease()}
            >
              {releaseUncertain ? "核对并重试" : "确认撤回"}
            </Button>
          </Space>
        }
      >
        {!!releaseError && (
          <Alert
            type="error"
            showIcon
            title={releaseError}
            style={{ marginBottom: 16 }}
          />
        )}
        {releaseUncertain && (
          <Alert
            type="warning"
            title="结果尚未确认，请核对并重试；系统会复用本次请求，避免重复提交。"
            style={{ marginBottom: 16 }}
          />
        )}
        <Alert
          type="info"
          showIcon
          title={`已选择 ${releaseRows.length} 行已跨表传送记录`}
          description="确认后将批量解除所选原行的跨表传送锁定并恢复编辑，目标表中已传送的记录仍保留；任一行权限不足或已变更时整批不修改。"
        />
        <Table
          style={{ marginTop: 16 }}
          size="small"
          rowKey={(row) => String(row.id)}
          dataSource={releaseRows}
          pagination={
            releaseRows.length > 50
              ? { pageSize: 50, showSizeChanger: false }
              : false
          }
          scroll={{ y: 300 }}
          columns={[
            {
              title: "款号",
              render: (_, row: Row) => row.xutiStyleNo || "未填款号",
            },
            {
              title: "处理说明",
              render: () => "解除原行锁定，保留目标表记录",
            },
          ]}
        />
      </Modal>
      <Modal
        title="跨表传送"
        open={open}
        width={800}
        maskClosable={!busy && !uncertain}
        closable={!busy && !uncertain}
        onCancel={() => setOpen(false)}
        footer={
          <Space>
            <Button
              aria-label={preview ? "返回配置" : "取消"}
              disabled={busy || uncertain}
              onClick={() => (preview ? setPreview(null) : setOpen(false))}
            >
              {preview ? "返回配置" : "取消"}
            </Button>
            <Button
              type="primary"
              aria-label={
                preview ? (uncertain ? "核对并重试" : "确认传送") : "预览传送"
              }
              loading={busy}
              disabled={!target || !candidates.length}
              onClick={() => void (preview ? send() : inspect())}
            >
              {preview ? (uncertain ? "核对并重试" : "确认传送") : "预览传送"}
            </Button>
          </Space>
        }
      >
        {!!error && (
          <Alert
            type="error"
            showIcon
            title={error}
            style={{ marginBottom: 16 }}
          />
        )}
        {uncertain && (
          <Alert
            type="warning"
            title="结果尚未确认，请核对并重试；系统会复用本次请求，避免重复传送。"
            style={{ marginBottom: 16 }}
          />
        )}
        {!preview ? (
          <>
            <p>
              已选择 {rows.length} 行。传送后保留原行并锁定，可通过 #
              列的小铅笔或勾选后点击「撤回传送」恢复编辑。
            </p>
            <Select
              aria-label="目标表格"
              style={{ width: "100%", marginBottom: 16 }}
              loading={busy}
              disabled={busy}
              value={targetKey || undefined}
              placeholder="选择目标表格"
              options={targets.map((item) => ({
                value: item.key,
                label: item.name,
              }))}
              onChange={(key) =>
                choose(targets.find((item) => item.key === key)!)
              }
            />
            {target ? (
              <>
                {privateToPublicMappings.length > 0 && (
                  <Alert
                    type="warning"
                    showIcon
                    style={{ marginBottom: 12 }}
                    title={`以下私有字段将写入目标公开字段：${privateToPublicMappings.map((item) => item.source.label).join("、")}`}
                    description="传送后，这些字段在所选行中的内容将写入目标表公开字段并按目标表权限可见；原表字段仍保持私有。如不想公开内容，可改为「不传送」或选择目标表私有字段。"
                  />
                )}
                <Table
                  size="small"
                  rowKey="key"
                  dataSource={candidates}
                  pagination={false}
                  scroll={{ y: 340 }}
                  columns={[
                    {
                      title: "当前表字段",
                      dataIndex: "label",
                      render: (label: string, field: SelectionField) => (
                        <>
                          {label}
                          {field.visibility === "PRIVATE" && (
                            <Tooltip title="私有字段，原表仅创建者及超级管理员可见；传送到公开目标时仅写入本次数据，原表字段仍保持私有">
                              <Tag
                                style={{
                                  marginInlineStart: 6,
                                  marginInlineEnd: 0,
                                }}
                              >
                                私有
                              </Tag>
                            </Tooltip>
                          )}
                        </>
                      ),
                    },
                    {
                      title: "目标表字段",
                      render: (_, field: SelectionField) => (
                        <Select
                          aria-label={`对应${field.label}`}
                          style={{ width: "100%" }}
                          disabled={busy}
                          value={mapping[field.key] || "__new__"}
                          options={[
                            {
                              value: "__new__",
                              label: copyMissing ? "新增同名字段" : "不传送",
                            },
                            { value: "__ignore__", label: "不传送" },
                            ...target.fields
                              .filter((candidate) => !systemField(candidate))
                              .map((candidate) => ({
                                value: candidate.key,
                                label:
                                  candidate.visibility === "PRIVATE"
                                    ? `${candidate.label}（私有）`
                                    : candidate.label,
                                disabled: Object.entries(mapping).some(
                                  ([key, value]) =>
                                    key !== field.key &&
                                    value === candidate.key,
                                ),
                              })),
                          ]}
                          onChange={(value) =>
                            setMapping((current) => ({
                              ...current,
                              [field.key]: value === "__new__" ? "" : value,
                            }))
                          }
                        />
                      ),
                    },
                  ]}
                />
                <Checkbox
                  checked={copyMissing}
                  disabled={busy}
                  style={{ marginTop: 16 }}
                  onChange={(event) => setCopyMissing(event.target.checked)}
                >
                  未对应字段在目标表新增
                </Checkbox>
              </>
            ) : (
              !busy && (
                <Empty description="没有可传送的目标表，请先创建表格或联系管理员开通权限" />
              )
            )}
          </>
        ) : (
          <>
            <Alert
              type={preview.updated ? "warning" : "info"}
              showIcon
              title={`目标：${preview.targetName} · 新增 ${preview.created} 行 · 更新 ${preview.updated} 行 · 新增 ${preview.addedFields} 个字段`}
              description={
                preview.updated
                  ? "目标表已有同款号的行，对应字段将以本次传送内容更新；其他字段保留。确认后整批执行。"
                  : "确认后整批执行，任何一行失败时整批不写入。"
              }
            />
            {!!preview.privateToPublicChanges?.length && (
              <Alert
                type="warning"
                showIcon
                style={{ marginTop: 12 }}
                title={`私有字段内容将写入公开目标字段 · ${preview.privateToPublicChanges.length} 个`}
                description={
                  <>
                    确认传送后，以下原表私有字段在本次所选行中的内容将写入目标表公开字段（按目标表权限对其他成员可见）；原表中的字段仍保持私有不变。
                    <ul
                      style={{
                        margin: "8px 0 0",
                        paddingLeft: 20,
                        maxHeight: 130,
                        overflowY: "auto",
                      }}
                    >
                      {preview.privateToPublicChanges.map((change) => (
                        <li key={`${change.sourceKey}->${change.targetKey}`}>
                          {change.sourceLabel}（私有） → {change.targetLabel}
                          （公开）
                        </li>
                      ))}
                    </ul>
                  </>
                }
              />
            )}
            {!!preview.optionChanges?.length && (
              <Alert
                type="info"
                showIcon
                style={{ marginTop: 12 }}
                title={`补齐目标字段选项 · ${preview.optionChanges.reduce((count, change) => count + change.addedOptions.length, 0)} 个`}
                description={
                  <>
                    确认后添加以下选项，保留目标已有选项及配色。
                    {preview.optionChanges.some((change) => change.shared) && (
                      <p style={{ margin: "8px 0 0" }}>
                        商品共享字段的新增选项将对所有用户生效；类型及已有选项不变。
                      </p>
                    )}
                    <ul
                      style={{
                        margin: "8px 0 0",
                        paddingLeft: 20,
                        maxHeight: 130,
                        overflowY: "auto",
                      }}
                    >
                      {preview.optionChanges.map((change) => (
                        <li key={change.key}>
                          {change.label}
                          {change.shared ? "（商品共享）" : ""}：
                          {change.addedOptions.join("、")}
                        </li>
                      ))}
                    </ul>
                  </>
                }
              />
            )}
            <Table
              style={{ marginTop: 16 }}
              size="small"
              rowKey="sourceId"
              dataSource={preview.rows}
              pagination={false}
              scroll={{ y: 340 }}
              columns={[
                { title: "款号", dataIndex: "style" },
                { title: "目标处理", dataIndex: "action" },
              ]}
            />
          </>
        )}
      </Modal>
    </>
  );
}
