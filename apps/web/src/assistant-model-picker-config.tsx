import { useEffect, useMemo, useState } from "react";
import {
  App,
  Button,
  Checkbox,
  Empty,
  Input,
  Space,
  Spin,
  Tag,
  Tooltip,
} from "antd";
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  DeleteOutlined,
  ReloadOutlined,
  SearchOutlined,
  UnorderedListOutlined,
} from "@ant-design/icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AssistantPickerConfig,
  AssistantPickerModelOption,
} from "../../../packages/contracts/src/ai-management";
import { api } from "./api";
import "./assistant-model-picker-config.css";

/**
 * 超级管理员配置「工作台对话模型下拉列表」的通用面板组件。
 * 可内嵌在「AI 模型管理」页，也可在工作台底部模型下拉菜单弹窗中使用。
 */
export function AssistantModelPickerConfigPanel({
  modal = false,
  onSaved,
}: {
  modal?: boolean;
  onSaved?: () => void;
}) {
  const { message } = App.useApp();
  const client = useQueryClient();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [channelFilter, setChannelFilter] = useState<string>("all");
  const [keyword, setKeyword] = useState("");

  const query = useQuery({
    queryKey: ["assistant-picker-config"],
    queryFn: async () =>
      (await api("/ai-model-management/assistant-picker"))
        .data as AssistantPickerConfig,
    staleTime: 15000,
  });

  useEffect(() => {
    if (query.data && !dirty) {
      setSelectedIds(query.data.allowedModels);
    }
  }, [query.data, dirty]);

  const options = useMemo(
    () =>
      (query.data?.options || []).filter(
        (opt) =>
          opt.provider !== "runware" &&
          !opt.id.startsWith("runware/") &&
          !/\bRunware\b/i.test(opt.channelLabel || ""),
      ),
    [query.data?.options],
  );
  const optionById = useMemo(() => {
    const map = new Map<string, AssistantPickerModelOption>();
    for (const opt of options) map.set(opt.id, opt);
    return map;
  }, [options]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  /** 汇总各渠道已选/总数，支持一键按渠道全选或清空 */
  const channels = useMemo(() => {
    const grouped = new Map<
      string,
      {
        label: string;
        total: number;
        availableIds: string[];
        allIds: string[];
        selectedCount: number;
      }
    >();
    for (const opt of options) {
      const entry = grouped.get(opt.channelLabel) || {
        label: opt.channelLabel,
        total: 0,
        availableIds: [],
        allIds: [],
        selectedCount: 0,
      };
      entry.total += 1;
      entry.allIds.push(opt.id);
      if (opt.available) entry.availableIds.push(opt.id);
      if (selectedSet.has(opt.id)) entry.selectedCount += 1;
      grouped.set(opt.channelLabel, entry);
    }
    return [...grouped.values()];
  }, [options, selectedSet]);

  const filteredOptions = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return options.filter((opt) => {
      if (channelFilter !== "all" && opt.channelLabel !== channelFilter) {
        return false;
      }
      if (!q) return true;
      return (
        opt.label.toLowerCase().includes(q) ||
        opt.channelLabel.toLowerCase().includes(q) ||
        opt.id.toLowerCase().includes(q)
      );
    });
  }, [options, channelFilter, keyword]);

  const toggleModel = (id: string, checked: boolean) => {
    setDirty(true);
    setSelectedIds((prev) => {
      if (checked) {
        return prev.includes(id) ? prev : [...prev, id];
      }
      return prev.filter((item) => item !== id);
    });
  };

  const toggleChannelAll = (channelLabel: string) => {
    const ch = channels.find((c) => c.label === channelLabel);
    if (!ch) return;
    setDirty(true);
    setSelectedIds((prev) => {
      if (ch.selectedCount > 0) {
        const removeSet = new Set(ch.allIds);
        return prev.filter((id) => !removeSet.has(id));
      }
      const toAdd = ch.availableIds.length ? ch.availableIds : ch.allIds;
      const next = [...prev];
      for (const id of toAdd) {
        if (!next.includes(id)) next.push(id);
      }
      return next;
    });
  };

  const moveSelected = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= selectedIds.length) return;
    setDirty(true);
    setSelectedIds((prev) => {
      const next = [...prev];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return next;
    });
  };

  const saveConfig = async (configured: boolean) => {
    if (configured && !selectedIds.length) {
      message.warning("请至少勾选 1 个展示模型，或点击「恢复默认」");
      return;
    }
    setSaving(true);
    try {
      const res = (
        await api("/ai-model-management/assistant-picker", "POST", {
          configured,
          allowedModels: configured ? selectedIds : [],
          revision: query.data?.revision,
        })
      ).data as AssistantPickerConfig;
      setSelectedIds(res.allowedModels);
      setDirty(false);
      await Promise.all([
        client.invalidateQueries({ queryKey: ["assistant-picker-config"] }),
        client.invalidateQueries({ queryKey: ["assistant-capabilities"] }),
      ]);
      message.success(
        configured
          ? `已保存工作台模型列表（共 ${res.allowedModels.length} 个模型）`
          : "已恢复默认工作台模型列表",
      );
      onSaved?.();
    } catch (error) {
      message.error(
        error instanceof Error ? error.message : "保存模型列表配置失败",
      );
    } finally {
      setSaving(false);
    }
  };

  const configured = Boolean(query.data?.configured);

  return (
    <div className={`picker-cfg-card${modal ? " is-modal" : ""}`}>
      {!modal && (
        <div className="picker-cfg-head">
          <div className="picker-cfg-title-group">
            <div className="picker-cfg-title">
              <UnorderedListOutlined />
              <span>工作台对话可选模型列表</span>
              <Tag color={configured ? "blue" : "default"}>
                {configured ? "超管自定义" : "系统默认"}
              </Tag>
            </div>
            <span className="picker-cfg-subtitle">
              由超级管理员配置工作台底部「选择对话模型」下拉菜单中向全员展示的模型及排序；仅已接通模型会实际显示。
            </span>
          </div>
          <Tooltip title="刷新模型列表">
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={query.isFetching}
              onClick={() => {
                setDirty(false);
                void query.refetch();
              }}
            />
          </Tooltip>
        </div>
      )}

      {query.isLoading ? (
        <div style={{ padding: "32px 0", textAlign: "center" }}>
          <Spin />
        </div>
      ) : (
        <>
          {channels.length > 0 && (
            <div className="picker-cfg-channels">
              <button
                type="button"
                className={`picker-cfg-channel-btn${channelFilter === "all" ? " is-active" : ""}`}
                onClick={() => setChannelFilter("all")}
              >
                <span>全部渠道</span>
                <span className="picker-cfg-channel-count">
                  {selectedIds.length}/{options.length}
                </span>
              </button>
              {channels.map((ch) => (
                <Space key={ch.label} size={4}>
                  <button
                    type="button"
                    className={`picker-cfg-channel-btn${channelFilter === ch.label ? " is-active" : ""}`}
                    onClick={() =>
                      setChannelFilter((cur) =>
                        cur === ch.label ? "all" : ch.label,
                      )
                    }
                  >
                    <span>{ch.label}</span>
                    <span className="picker-cfg-channel-count">
                      {ch.selectedCount}/{ch.total}
                    </span>
                  </button>
                  <Button
                    type="link"
                    size="small"
                    style={{ padding: "0 4px", fontSize: 12 }}
                    onClick={() => toggleChannelAll(ch.label)}
                  >
                    {ch.selectedCount > 0 ? "清空" : "全选已通"}
                  </Button>
                </Space>
              ))}
            </div>
          )}

          <div className="picker-cfg-grid">
            <div className="picker-cfg-pane">
              <div className="picker-cfg-pane-head">
                <span>候选模型（勾选加入列表）</span>
                <Input
                  allowClear
                  size="small"
                  prefix={<SearchOutlined />}
                  placeholder="搜索模型或渠道"
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  style={{ width: 168 }}
                />
              </div>
              <div className="picker-cfg-list">
                {filteredOptions.length === 0 ? (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description="暂无匹配模型"
                  />
                ) : (
                  filteredOptions.map((opt) => {
                    const checked = selectedSet.has(opt.id);
                    return (
                      <label
                        key={opt.id}
                        className={`picker-cfg-item${checked ? " is-selected" : ""}`}
                        style={{ cursor: "pointer" }}
                      >
                        <div className="picker-cfg-item-main">
                          <Checkbox
                            checked={checked}
                            onChange={(e) =>
                              toggleModel(opt.id, e.target.checked)
                            }
                          />
                          <div className="picker-cfg-item-info">
                            <span
                              className="picker-cfg-item-name"
                              title={opt.label}
                            >
                              {opt.label}
                            </span>
                            <div className="picker-cfg-item-tags">
                              <Tag style={{ marginInlineEnd: 0 }}>
                                {opt.channelLabel}
                              </Tag>
                              <Tag
                                color={opt.vision ? "geekblue" : "default"}
                                style={{ marginInlineEnd: 0 }}
                              >
                                {opt.vision ? "多模态" : "仅文字"}
                              </Tag>
                              <Tag
                                color={opt.available ? "green" : "default"}
                                style={{ marginInlineEnd: 0 }}
                              >
                                {opt.available ? "已接通" : "未接通"}
                              </Tag>
                            </div>
                          </div>
                        </div>
                      </label>
                    );
                  })
                )}
              </div>
            </div>

            <div className="picker-cfg-pane">
              <div className="picker-cfg-pane-head">
                <span>已选展示顺序（共 {selectedIds.length} 个）</span>
                {selectedIds.length > 0 && (
                  <Button
                    type="link"
                    size="small"
                    danger
                    style={{ padding: 0, fontSize: 12 }}
                    onClick={() => {
                      setDirty(true);
                      setSelectedIds([]);
                    }}
                  >
                    全部取消
                  </Button>
                )}
              </div>
              <div className="picker-cfg-list">
                {selectedIds.length === 0 ? (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description="请从左侧勾选要展示的模型"
                  />
                ) : (
                  selectedIds.map((id, idx) => {
                    const opt = optionById.get(id);
                    return (
                      <div key={id} className="picker-cfg-item is-selected">
                        <div className="picker-cfg-item-main">
                          <span className="picker-cfg-order-index">
                            {idx + 1}
                          </span>
                          <div className="picker-cfg-item-info">
                            <span
                              className="picker-cfg-item-name"
                              title={opt?.label || id}
                            >
                              {opt?.label || id}
                            </span>
                            <div className="picker-cfg-item-tags">
                              {opt ? (
                                <>
                                  <Tag style={{ marginInlineEnd: 0 }}>
                                    {opt.channelLabel}
                                  </Tag>
                                  {!opt.available && (
                                    <Tag
                                      color="gold"
                                      style={{ marginInlineEnd: 0 }}
                                    >
                                      未接通（接通后自动显示）
                                    </Tag>
                                  )}
                                </>
                              ) : (
                                <Tag color="red" style={{ marginInlineEnd: 0 }}>
                                  当前目录中不存在
                                </Tag>
                              )}
                            </div>
                          </div>
                        </div>
                        <div className="picker-cfg-item-actions">
                          <Button
                            type="text"
                            size="small"
                            aria-label="上移"
                            icon={<ArrowUpOutlined />}
                            disabled={idx === 0}
                            onClick={() => moveSelected(idx, -1)}
                          />
                          <Button
                            type="text"
                            size="small"
                            aria-label="下移"
                            icon={<ArrowDownOutlined />}
                            disabled={idx === selectedIds.length - 1}
                            onClick={() => moveSelected(idx, 1)}
                          />
                          <Button
                            type="text"
                            size="small"
                            danger
                            aria-label="移除"
                            icon={<DeleteOutlined />}
                            onClick={() => toggleModel(id, false)}
                          />
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>

          <div className="picker-cfg-footer">
            <span className="picker-cfg-footer-meta">
              {configured
                ? `当前生效：超级管理员自定义（${query.data?.allowedModels.length || 0} 个）`
                : "当前生效：系统默认（展示全部已接通多模态模型）"}
            </span>
            <Space size={8}>
              {configured && (
                <Button
                  size="small"
                  disabled={saving}
                  onClick={() => void saveConfig(false)}
                >
                  恢复默认
                </Button>
              )}
              <Button
                type="primary"
                size="small"
                loading={saving}
                disabled={!selectedIds.length || (!dirty && configured)}
                onClick={() => void saveConfig(true)}
              >
                保存列表配置
              </Button>
            </Space>
          </div>
        </>
      )}
    </div>
  );
}
