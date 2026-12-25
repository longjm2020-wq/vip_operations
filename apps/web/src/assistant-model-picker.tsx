import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import { Button, Dropdown, Popover } from "antd";
import {
  ApiOutlined,
  ArrowLeftOutlined,
  CheckOutlined,
  DownOutlined,
  ReloadOutlined,
  RightOutlined,
  SettingOutlined,
  ThunderboltFilled,
  ThunderboltOutlined,
} from "@ant-design/icons";
import type { AgentCatalog } from "../../../packages/contracts/src/assistant-agent";
import {
  AUTO_CHAT_MODEL_ID,
  resolveAssistantModelPickerState,
  stripModelChannelLabel,
} from "../../../packages/contracts/src/assistant-model-picker";
import {
  classifyModelCostBucket,
  MODEL_COST_BUCKET_LABELS,
} from "../../../packages/contracts/src/task-model-routing";
import {
  EFFORT_SHORT_LABELS,
  availableEffortsForModel,
  resolveEffortSliderState,
  sanitizeEffortForModel,
  type SubscriptionAccountPref,
  type SubscriptionEffortChoice,
  type SubscriptionModelOption,
} from "./subscription-preferences";

export {
  AUTO_CHAT_MODEL_ID,
  visibleAssistantModels,
  resolveAssistantModelPickerState,
} from "../../../packages/contracts/src/assistant-model-picker";

export type DelegatedSubscriptionEntry = {
  grantedCount: number;
  onlineCount: number;
  online: boolean;
  engines: ("codex" | "antigravity")[];
  capabilities?: {
    antigravityVision?: boolean;
    antigravitySearch?: boolean;
  };
};

export type AssistantEnginesEntry = {
  available: boolean;
  mode?: "auto" | "pinned" | "off";
  readyCount?: number;
  delegated?: DelegatedSubscriptionEntry;
  accounts?: {
    profile: string;
    engine: "codex" | "antigravity";
    label: string;
  }[];
  lastRouted?: {
    accountLabel: string;
    engine: "codex" | "antigravity";
    modelLabel: string;
    tier?: "simple" | "standard" | "complex";
  };
  activeAccount?: {
    profile: string;
    engine: "codex" | "antigravity";
    label: string;
  };
  state?: string;
  prefSummary?: string;
  pref?: SubscriptionAccountPref;
  models?: SubscriptionModelOption[];
  modelsLoading?: boolean;
  modelsError?: string;
  modelsSupported?: boolean;
  ensureModels?: (force?: boolean) => void;
  updatePref?: (next: SubscriptionAccountPref) => void;
  onEnableAuto?: () => void;
  onPinAccount?: (profile: string) => void;
  onOpen: () => void;
};

/** 最高档轨道内纯 CSS 星尘粒子布局（固定坐标错峰闪烁漂移，零定时器开销）。 */
const PEAK_STARS = [
  { left: "8%", top: "62%", size: 2.2, delay: "0s", dur: "2.4s" },
  { left: "16%", top: "28%", size: 1.8, delay: "0.7s", dur: "3.1s" },
  { left: "24%", top: "68%", size: 2.8, delay: "1.2s", dur: "2.7s" },
  { left: "34%", top: "34%", size: 2, delay: "0.3s", dur: "2.2s" },
  { left: "44%", top: "60%", size: 2.5, delay: "1.6s", dur: "2.9s" },
  { left: "53%", top: "24%", size: 3, delay: "0.9s", dur: "2.5s" },
  { left: "61%", top: "66%", size: 1.8, delay: "1.9s", dur: "3.2s" },
  { left: "70%", top: "40%", size: 2.4, delay: "0.5s", dur: "2.6s" },
  { left: "79%", top: "70%", size: 2.2, delay: "1.4s", dur: "2.8s" },
  { left: "86%", top: "32%", size: 2, delay: "0.2s", dur: "2.3s" },
];

/** 胶囊分段推理强度滑块：支持点击瞬移、Pointer 拖拽吸附、键盘操作与最高档星尘流光动效。 */
function EffortPillSlider({
  stops,
  index,
  isPeak = false,
  onPreview,
  onChange,
}: {
  stops: SubscriptionEffortChoice[];
  index: number;
  isPeak?: boolean;
  onPreview: (preview: number | null) => void;
  onChange: (value: SubscriptionEffortChoice) => void;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const lastCommittedRef = useRef(index);
  const maxIndex = Math.max(1, stops.length - 1);
  const safeIndex = Math.max(0, Math.min(index, stops.length - 1));
  const ratio = stops.length > 1 ? safeIndex / maxIndex : 0;

  useEffect(() => {
    lastCommittedRef.current = safeIndex;
  }, [safeIndex]);

  const indexFromClientX = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || stops.length <= 1) return 0;
    const usable = Math.max(1, rect.width - 32);
    const t = Math.max(0, Math.min(1, (clientX - (rect.left + 16)) / usable));
    return Math.round(t * maxIndex);
  };

  const applyClientX = (clientX: number) => {
    const nextIdx = indexFromClientX(clientX);
    onPreview(nextIdx);
    if (nextIdx !== lastCommittedRef.current) {
      lastCommittedRef.current = nextIdx;
      onChange(stops[nextIdx]);
    }
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || stops.length <= 1) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
    applyClientX(event.clientX);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    applyClientX(event.clientX);
  };

  const finishDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setDragging(false);
    onPreview(null);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (stops.length <= 1) return;
    let nextIdx: number | null = null;
    if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
      nextIdx = Math.max(0, safeIndex - 1);
    } else if (event.key === "ArrowRight" || event.key === "ArrowUp") {
      nextIdx = Math.min(maxIndex, safeIndex + 1);
    } else if (event.key === "Home") {
      nextIdx = 0;
    } else if (event.key === "End") {
      nextIdx = maxIndex;
    }
    if (nextIdx === null) return;
    event.preventDefault();
    onChange(stops[nextIdx]);
  };

  const currentChoice = stops[safeIndex];
  const currentLabel = EFFORT_SHORT_LABELS[currentChoice] ?? "自动";

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={0}
      aria-label="推理强度"
      aria-valuemin={0}
      aria-valuemax={maxIndex}
      aria-valuenow={safeIndex}
      aria-valuetext={currentLabel}
      className={
        "amp-effort-slider" +
        (dragging ? " is-dragging" : "") +
        (isPeak ? " is-peak" : "")
      }
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onKeyDown={handleKeyDown}
    >
      <span
        className="amp-effort-fill"
        style={{ width: `calc(32px + (100% - 32px) * ${ratio})` }}
      >
        {isPeak && (
          <span className="amp-effort-stars" aria-hidden="true">
            {PEAK_STARS.map((star, starIndex) => (
              <span
                key={starIndex}
                className="amp-star"
                style={{
                  left: star.left,
                  top: star.top,
                  width: star.size,
                  height: star.size,
                  animationDelay: star.delay,
                  animationDuration: star.dur,
                }}
              />
            ))}
          </span>
        )}
      </span>
      <span className="amp-effort-dots" aria-hidden="true">
        {stops.map((stop, dotIndex) => {
          const dotRatio = stops.length > 1 ? dotIndex / maxIndex : 0;
          const activeClass =
            dotIndex < safeIndex
              ? " is-filled"
              : dotIndex === safeIndex
                ? " is-current"
                : "";
          return (
            <span
              key={stop}
              className={"amp-effort-dot" + activeClass}
              style={{ left: `calc(16px + (100% - 32px) * ${dotRatio})` }}
            />
          );
        })}
      </span>
      <span
        className="amp-effort-thumb"
        style={{ left: `calc(2px + (100% - 32px) * ${ratio})` }}
      />
    </div>
  );
}

/** 合并后的对话模型与桌面多引擎选择器；订阅优先态采用图一同款胶囊与快捷强度滑块浮层。 */
export function AssistantModelPicker({
  catalog,
  value,
  onChange,
  disabled,
  loading,
  failed,
  refresh,
  canConfigure,
  onConfigure,
  engines,
  showModels = true,
  showChannel = false,
}: {
  catalog?: AgentCatalog;
  value?: string;
  onChange: (value: string) => void;
  disabled: boolean;
  loading: boolean;
  failed: boolean;
  refresh: () => void;
  /** 仅超级管理员可见：打开对话可选模型列表配置弹窗 */
  canConfigure?: boolean;
  onConfigure?: () => void;
  /** 可选：合并展示的桌面多引擎订阅优先入口 */
  engines?: AssistantEnginesEntry;
  /** 是否包含云端模型下拉；为 false 时仅保留多引擎直达按钮 */
  showModels?: boolean;
  /** 仅超级管理员展示渠道名（如 AiHubMix），普通用户仅见模型本体名 */
  showChannel?: boolean;
}) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [quickView, setQuickView] = useState<"slider" | "models">("slider");
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);

  const { models, selectedId, title, isAutoRouting } =
    resolveAssistantModelPickerState({
      catalog,
      value,
      showChannel,
    });
  const formatCloudModelLabel = (model: {
    displayName?: string;
    name: string;
  }) => {
    const raw = model.displayName || model.name;
    return showChannel ? raw : stripModelChannelLabel(raw);
  };
  const activeAccount = engines?.activeAccount;
  const isAutoSubscriptionMode =
    engines?.mode === "auto" && (engines.readyCount ?? 0) > 0;
  const hasDelegatedSubscription =
    !activeAccount &&
    !isAutoSubscriptionMode &&
    Boolean(engines?.delegated && engines.delegated.grantedCount > 0);
  const delegatedOnline = Boolean(engines?.delegated?.online);
  const engineName = activeAccount
    ? activeAccount.engine === "codex"
      ? "Codex"
      : "Antigravity"
    : "";
  const engineStatus =
    activeAccount || isAutoSubscriptionMode
      ? engines?.state === "已连接"
        ? "智能路由"
        : engines?.state || "智能路由"
      : "";
  const usingSubscriptionPriority =
    (Boolean(activeAccount) || isAutoSubscriptionMode || hasDelegatedSubscription) &&
    isAutoRouting &&
    showModels;
  const isSubscriptionPill =
    (Boolean(activeAccount) || isAutoSubscriptionMode || hasDelegatedSubscription) &&
    (usingSubscriptionPriority || !showModels);

  const pref: SubscriptionAccountPref = engines?.pref ?? {
    model: "",
    effort: "auto",
  };
  const subModels = engines?.models;
  const defaultSubModel = subModels?.find((m) => m.isDefault);
  const selectedSubModel = pref.model
    ? subModels?.find((m) => m.id === pref.model)
    : undefined;
  const pillModelName = activeAccount
    ? pref.model
      ? pref.modelLabel || selectedSubModel?.label || pref.model
      : defaultSubModel?.label || engineName
    : "";
  const allowedEfforts = activeAccount
    ? availableEffortsForModel(
        activeAccount.engine,
        pref.model,
        subModels,
        Boolean(engines?.modelsSupported),
      )
    : [];
  const sliderState = resolveEffortSliderState({
    effort: sanitizeEffortForModel(pref.effort, allowedEfforts),
    allowedEfforts,
    defaultEffort: selectedSubModel?.defaultEffort ?? pref.defaultEffort,
  });
  const displayIndex =
    previewIndex !== null && previewIndex < sliderState.stops.length
      ? previewIndex
      : sliderState.index;
  const displayEffortLabel =
    previewIndex !== null && sliderState.stops[previewIndex]
      ? EFFORT_SHORT_LABELS[sliderState.stops[previewIndex]]
      : sliderState.label;
  const isPeak =
    !sliderState.disabled &&
    sliderState.stops.length > 1 &&
    displayIndex === sliderState.stops.length - 1;
  const triggerIsPeak = sliderState.isPeak;

  const isBusyState = engines?.state === "推理中";
  const isWarnState =
    Boolean(engines?.state) &&
    engines?.state !== "已连接" &&
    !isBusyState;

  const activePrefText = activeAccount
    ? engines?.prefSummary
      ? `${activeAccount.label} · ${engines.prefSummary}`
      : activeAccount.label
    : "";
  const triggerLabel = isSubscriptionPill
    ? isAutoSubscriptionMode
      ? "订阅路由 · 智能"
      : hasDelegatedSubscription
        ? delegatedOnline
          ? "授权订阅 · 在线"
          : "授权订阅 · 离线"
        : `${pillModelName} ${sliderState.label}`
    : !showModels
      ? "多引擎"
      : title;
  const triggerTitle = hasDelegatedSubscription
    ? delegatedOnline
      ? "当前由管理员授权订阅通道提供服务，无需本机登录"
      : "管理员授权的订阅通道当前离线，请等待管理员桌面端上线或联系管理员"
    : !showModels
    ? isAutoSubscriptionMode
      ? `智能自由路由已开启 · ${engines?.readyCount ?? 0} 个就绪账号按难度与额度自动切换`
      : activeAccount
        ? `${activePrefText} · ${engines?.state || "已连接"}，点击调节模型与推理强度`
        : "选择或管理订阅账号"
    : isAutoSubscriptionMode
      ? `智能自由路由已开启 · ${engines?.readyCount ?? 0} 个账号按任务难度与官方剩余额度自由切换` +
        (engines?.lastRouted
          ? `（最近：${engines.lastRouted.accountLabel} · ${engines.lastRouted.modelLabel}）`
          : "")
      : usingSubscriptionPriority && activeAccount
        ? `${activePrefText} · ${engines?.state || "已连接"}（已锁定此账号，不自动路由 AiHubMix）`
        : isAutoRouting
          ? "默认个人订阅主通道 · Codex / Antigravity（不自动路由 AiHubMix）"
          : title;

  useEffect(() => {
    if (!isSubscriptionPill && popoverOpen) {
      setPopoverOpen(false);
    }
  }, [isSubscriptionPill, popoverOpen]);

  const handlePopoverOpenChange = (nextOpen: boolean) => {
    if (disabled && nextOpen) return;
    setPopoverOpen(nextOpen);
    if (nextOpen) {
      setQuickView("slider");
      setPreviewIndex(null);
      if (
        engines?.modelsSupported &&
        !engines.models &&
        !engines.modelsLoading
      ) {
        engines.ensureModels?.(false);
      }
    } else {
      setPreviewIndex(null);
    }
  };

  const commitEffort = (nextEffort: SubscriptionEffortChoice) => {
    engines?.updatePref?.({
      ...pref,
      effort: nextEffort,
    });
  };

  const commitSubscriptionModel = (nextModelId: string) => {
    if (!activeAccount || !engines?.updatePref) return;
    const picked = subModels?.find((item) => item.id === nextModelId);
    const nextAllowed = availableEffortsForModel(
      activeAccount.engine,
      nextModelId,
      subModels,
      Boolean(engines.modelsSupported),
    );
    engines.updatePref({
      model: nextModelId,
      modelLabel: picked?.label,
      defaultEffort: picked?.defaultEffort,
      variants: picked?.variants,
      effort: sanitizeEffortForModel(pref.effort, nextAllowed),
    });
    setPreviewIndex(null);
    setQuickView("slider");
  };

  if (!showModels && !engines?.available) return null;

  // 被授权订阅通道态：普通用户脱敏显示在线/离线，绝不暴露超管账号信息
  if (isSubscriptionPill && hasDelegatedSubscription && engines) {
    const delegatedContent = (
      <div className="amp-quick-card">
        <div className="amp-models-view">
          <div className="amp-models-head">
            <ThunderboltOutlined />
            <b>授权订阅通道</b>
          </div>
          <div className="amp-models-note">
            当前由管理员授权订阅通道提供服务，无需本机登录。
            {delegatedOnline
              ? "（状态：在线可用）"
              : "（状态：当前离线，请等待管理员桌面端上线或联系管理员）"}
          </div>
          {engines.available && (
            <>
              <div className="amp-models-divider" />
              <div className="amp-models-actions">
                <button
                  type="button"
                  className="amp-foot-link"
                  onClick={() => {
                    setPopoverOpen(false);
                    engines.onOpen();
                  }}
                >
                  <ApiOutlined />
                  <span>管理本机订阅账号</span>
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    );
    return (
      <Popover
        trigger="click"
        placement="topRight"
        arrow={false}
        open={popoverOpen}
        onOpenChange={handlePopoverOpenChange}
        classNames={{ root: "assistant-model-dropdown amp-quick-popover" }}
        content={delegatedContent}
      >
        <Button
          type="text"
          size="small"
          className="assistant-model-picker is-subscription-pill"
          aria-label={triggerLabel}
          title={triggerTitle}
          disabled={disabled}
          onMouseDown={(event) => event.preventDefault()}
        >
          <span
            className={"amp-status-dot" + (delegatedOnline ? "" : " is-warn")}
            style={delegatedOnline ? { background: "#52c41a" } : undefined}
            aria-hidden="true"
          />
          <span className="amp-trigger-model">授权订阅</span>
          <span className="amp-trigger-effort">
            {delegatedOnline ? "在线" : "离线"}
          </span>
        </Button>
      </Popover>
    );
  }

  // 智能自由路由激活态：显示「订阅路由 · 智能」胶囊与多账号快捷浮层
  if (isSubscriptionPill && isAutoSubscriptionMode && engines) {
    const autoContent = (
      <div className="amp-quick-card">
        <div className="amp-models-view">
          <div className="amp-models-head">
            <ThunderboltOutlined />
            <b>个人订阅智能路由</b>
            <button
              type="button"
              className="amp-icon-btn"
              aria-label="管理订阅账号"
              title="管理订阅账号与额度"
              onClick={() => {
                setPopoverOpen(false);
                engines.onOpen();
              }}
            >
              <SettingOutlined />
            </button>
          </div>
          <div className="amp-models-note">
            已接入 {engines.readyCount ?? 0} 个就绪账号 · 按任务难度与官方剩余额度在 Codex / Antigravity 间自由切换
            {engines.lastRouted
              ? `（最近：${engines.lastRouted.accountLabel} · ${engines.lastRouted.modelLabel}）`
              : ""}
          </div>
          {engines.accounts && engines.accounts.length > 0 && (
            <>
              <div className="amp-models-divider" />
              <div className="amp-models-group-title">
                切换为锁定单一账号（可调滑块）
              </div>
              <div className="amp-models-list is-compact">
                {engines.accounts.map((item) => (
                  <button
                    type="button"
                    key={item.profile}
                    className="amp-models-item"
                    onClick={() => {
                      setPopoverOpen(false);
                      engines.onPinAccount?.(item.profile);
                    }}
                  >
                    <span className="amp-models-item-copy">
                      <span>{item.label}</span>
                      <small>
                        {item.engine === "codex" ? "Codex" : "Antigravity"}
                      </small>
                    </span>
                  </button>
                ))}
              </div>
            </>
          )}
          {showChannel && showModels && models.length > 0 && (
            <>
              <div className="amp-models-divider" />
              <div className="amp-models-group-title">
                手动指定模型（仅超级管理员 · 不参与路由）
              </div>
              <div className="amp-models-list is-compact">
                {models.map((model) => {
                  const bucketLabel =
                    MODEL_COST_BUCKET_LABELS[
                      classifyModelCostBucket(model.id)
                    ];
                  return (
                    <button
                      type="button"
                      key={model.id}
                      className="amp-models-item"
                      onClick={() => {
                        setPopoverOpen(false);
                        onChange(model.id);
                      }}
                    >
                      <span className="amp-models-item-copy">
                        <span>{formatCloudModelLabel(model)}</span>
                        <small>
                          {bucketLabel}
                          {model.vision ? " · 多模态" : " · 仅文字"}
                        </small>
                      </span>
                    </button>
                  );
                })}
              </div>
            </>
          )}
          <div className="amp-models-divider" />
          <div className="amp-models-actions">
            <button
              type="button"
              className="amp-foot-link"
              onClick={() => {
                setPopoverOpen(false);
                engines.onOpen();
              }}
            >
              <ApiOutlined />
              <span>多引擎 · 订阅账号</span>
            </button>
            {canConfigure && onConfigure && (
              <button
                type="button"
                className="amp-foot-link"
                onClick={() => {
                  setPopoverOpen(false);
                  onConfigure();
                }}
              >
                <SettingOutlined />
                <span>配置模型列表</span>
              </button>
            )}
          </div>
        </div>
      </div>
    );

    return (
      <Popover
        trigger="click"
        placement="topRight"
        arrow={false}
        open={popoverOpen}
        onOpenChange={handlePopoverOpenChange}
        classNames={{ root: "assistant-model-dropdown amp-quick-popover" }}
        content={autoContent}
      >
        <Button
          type="text"
          size="small"
          className="assistant-model-picker is-subscription-pill"
          aria-label={`订阅路由 智能（${engines.readyCount ?? 0} 个账号）`}
          title={triggerTitle}
          disabled={disabled}
          onMouseDown={(event) => event.preventDefault()}
        >
          {(isBusyState || isWarnState) && (
            <span
              className={
                "amp-status-dot" + (isBusyState ? " is-busy" : " is-warn")
              }
              aria-hidden="true"
            />
          )}
          <span className="amp-trigger-model">订阅路由</span>
          <span className="amp-trigger-effort">智能</span>
        </Button>
      </Popover>
    );
  }

  // 订阅单账号锁定态：渲染参考图一的极简胶囊与滑动条快捷浮层
  if (isSubscriptionPill && activeAccount && engines) {
    const quickContent = (
      <div className={"amp-quick-card" + (isPeak && quickView === "slider" ? " is-peak" : "")}>
        {quickView === "slider" ? (
          <>
            <div className="amp-quick-head">
              <button
                type="button"
                className={
                  "amp-icon-btn" +
                  (isPeak
                    ? " is-peak-bolt"
                    : pref.effort === "auto" && !sliderState.disabled
                      ? " is-active"
                      : "")
                }
                aria-label="跟随任务自动"
                title="跟随任务自动调节推理强度"
                disabled={sliderState.disabled}
                onClick={() => {
                  setPreviewIndex(null);
                  commitEffort("auto");
                }}
              >
                {isPeak ? <ThunderboltFilled /> : <ThunderboltOutlined />}
              </button>
              <button
                type="button"
                className="amp-model-pill"
                aria-label={`切换模型，当前 ${pillModelName}，推理强度 ${displayEffortLabel}`}
                onClick={() => {
                  setPreviewIndex(null);
                  setQuickView("models");
                }}
              >
                <span className="amp-pill-effort">{displayEffortLabel}</span>
                <span className="amp-pill-model">
                  <span>{pillModelName}</span>
                  <RightOutlined />
                </span>
              </button>
              <button
                type="button"
                className="amp-icon-btn"
                aria-label="刷新模型列表"
                title="刷新可用模型列表"
                onClick={() => {
                  engines.ensureModels?.(true);
                  refresh();
                }}
              >
                <ReloadOutlined
                  spin={Boolean(engines.modelsLoading || loading)}
                />
              </button>
            </div>
            {isPeak && (
              <div className="amp-peak-notice" role="status">
                使用额度消耗更快
              </div>
            )}
            {sliderState.disabled ? (
              <div className="amp-effort-slider-fixed">
                该模型使用内置推理强度
              </div>
            ) : (
              <EffortPillSlider
                stops={sliderState.stops}
                index={displayIndex}
                isPeak={isPeak}
                onPreview={setPreviewIndex}
                onChange={commitEffort}
              />
            )}
            <div className="amp-quick-foot">
              <span className="amp-quick-account" title={activePrefText}>
                {activeAccount.label} · {engineName}
              </span>
              <button
                type="button"
                className="amp-foot-link"
                onClick={() => {
                  setPopoverOpen(false);
                  engines.onOpen();
                }}
              >
                多引擎 · 订阅账号
              </button>
            </div>
          </>
        ) : (
          <div className="amp-models-view">
            <div className="amp-models-head">
              <button
                type="button"
                className="amp-icon-btn"
                aria-label="返回强度滑块"
                title="返回"
                onClick={() => setQuickView("slider")}
              >
                <ArrowLeftOutlined />
              </button>
              <b>切换模型</b>
              <button
                type="button"
                className="amp-icon-btn"
                aria-label="刷新模型列表"
                title="刷新可用模型列表"
                onClick={() => {
                  engines.ensureModels?.(true);
                  refresh();
                }}
              >
                <ReloadOutlined
                  spin={Boolean(engines.modelsLoading || loading)}
                />
              </button>
            </div>
            <div className="amp-models-group-title">
              {engineName} · {activeAccount.label}
            </div>
            {engines.modelsSupported ? (
              <div className="amp-models-list">
                <button
                  type="button"
                  className={
                    "amp-models-item" + (!pref.model ? " is-selected" : "")
                  }
                  onClick={() => commitSubscriptionModel("")}
                >
                  <span>
                    {defaultSubModel
                      ? `官方默认（${defaultSubModel.label}）`
                      : "官方默认"}
                  </span>
                  {!pref.model && <CheckOutlined />}
                </button>
                {(subModels ?? []).map((item) => {
                  const selected = pref.model === item.id;
                  return (
                    <button
                      type="button"
                      key={item.id}
                      className={
                        "amp-models-item" + (selected ? " is-selected" : "")
                      }
                      onClick={() => commitSubscriptionModel(item.id)}
                    >
                      <span>{item.label}</span>
                      {selected && <CheckOutlined />}
                    </button>
                  );
                })}
                {engines.modelsLoading && !subModels?.length && (
                  <div className="amp-models-note">正在读取可用模型…</div>
                )}
                {engines.modelsError && (
                  <div className="amp-models-error">
                    <span>{engines.modelsError}</span>
                    <button
                      type="button"
                      className="amp-foot-link"
                      onClick={() => engines.ensureModels?.(true)}
                    >
                      重试
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="amp-models-note">
                升级至桌面端 1.18.2 可在此切换具体模型，当前可返回调整基础思考档位。
              </div>
            )}
            {engines.onEnableAuto && (
              <>
                <div className="amp-models-divider" />
                <div className="amp-models-actions">
                  <button
                    type="button"
                    className="amp-foot-link"
                    onClick={() => {
                      setPopoverOpen(false);
                      engines.onEnableAuto?.();
                    }}
                  >
                    <ThunderboltOutlined />
                    <span>切回智能自由路由</span>
                  </button>
                </div>
              </>
            )}
            {showChannel && showModels && models.length > 0 && (
              <>
                <div className="amp-models-divider" />
                <div className="amp-models-group-title">
                  手动指定模型（仅超级管理员 · 不参与路由）
                </div>
                <div className="amp-models-list is-compact">
                  {models.map((model) => {
                    const bucketLabel =
                      MODEL_COST_BUCKET_LABELS[
                        classifyModelCostBucket(model.id)
                      ];
                    return (
                      <button
                        type="button"
                        key={model.id}
                        className="amp-models-item"
                        onClick={() => {
                          setPopoverOpen(false);
                          onChange(model.id);
                        }}
                      >
                        <span className="amp-models-item-copy">
                          <span>{formatCloudModelLabel(model)}</span>
                          <small>
                            {bucketLabel}
                            {model.vision ? " · 多模态" : " · 仅文字"}
                          </small>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </>
            )}
            <div className="amp-models-divider" />
            <div className="amp-models-actions">
              <button
                type="button"
                className="amp-foot-link"
                onClick={() => {
                  setPopoverOpen(false);
                  engines.onOpen();
                }}
              >
                <ApiOutlined />
                <span>多引擎 · 订阅账号</span>
              </button>
              {canConfigure && onConfigure && (
                <button
                  type="button"
                  className="amp-foot-link"
                  onClick={() => {
                    setPopoverOpen(false);
                    onConfigure();
                  }}
                >
                  <SettingOutlined />
                  <span>配置模型列表</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    );

    return (
      <Popover
        trigger="click"
        placement="topRight"
        arrow={false}
        open={popoverOpen}
        onOpenChange={handlePopoverOpenChange}
        classNames={{ root: "assistant-model-dropdown amp-quick-popover" }}
        content={quickContent}
      >
        <Button
          type="text"
          size="small"
          className={
            "assistant-model-picker is-subscription-pill" +
            (triggerIsPeak ? " is-peak" : "")
          }
          aria-label={`${pillModelName} ${sliderState.label}（${engineName} · ${activeAccount.label}）`}
          title={triggerTitle}
          disabled={disabled}
          onMouseDown={(event) => event.preventDefault()}
        >
          {(isBusyState || isWarnState) && (
            <span
              className={
                "amp-status-dot" + (isBusyState ? " is-busy" : " is-warn")
              }
              aria-hidden="true"
            />
          )}
          <span className="amp-trigger-model">{pillModelName}</span>
          <span className="amp-trigger-effort">{sliderState.label}</span>
        </Button>
      </Popover>
    );
  }

  if (!showModels) {
    if (!engines?.available) return null;
    return (
      <Button
        type="text"
        size="small"
        className="assistant-model-picker"
        aria-label={triggerLabel}
        title={triggerTitle}
        disabled={disabled}
        onMouseDown={(event) => event.preventDefault()}
        onClick={engines.onOpen}
      >
        <ApiOutlined />
        <span>{triggerLabel}</span>
      </Button>
    );
  }

  return (
    <Dropdown
      trigger={["click"]}
      disabled={disabled}
      placement="topRight"
      classNames={{ root: "assistant-model-dropdown" }}
      menu={{
        style: { maxHeight: "min(560px, 70vh)", overflowY: "auto" },
        selectable: true,
        selectedKeys: selectedId ? [selectedId] : [],
        items: [
          ...((models.length > 0 || engines?.available)
            ? [
                {
                  key: AUTO_CHAT_MODEL_ID,
                  label: (
                    <div className="assistant-model-option">
                      <span className="assistant-model-option-head">
                        <span>
                          <ThunderboltOutlined style={{ marginRight: 6 }} />
                          个人订阅主通道（默认推荐）
                        </span>
                      </span>
                      <small>
                        {isAutoSubscriptionMode
                          ? `智能自由路由 · ${engines?.readyCount ?? 0} 个就绪账号按难度与额度切换`
                          : activeAccount
                            ? `已锁定 ${engineName}（${activePrefText}）`
                            : "Codex / Antigravity 按任务难度与额度自由路由"}
                      </small>
                    </div>
                  ),
                },
                { type: "divider" as const },
              ]
            : []),
          ...(showChannel ? models : []).map((model) => {
            const bucketLabel =
              MODEL_COST_BUCKET_LABELS[classifyModelCostBucket(model.id)];
            return {
              key: model.id,
              label: (
                <div className="assistant-model-option">
                  <span>{formatCloudModelLabel(model)}</span>
                  <small>
                    {bucketLabel}
                    {model.vision ? " · 多模态" : " · 仅文字"}
                  </small>
                </div>
              ),
            };
          }),
          ...(!models.length && (!engines?.available || loading || failed)
            ? [
                {
                  key: "notice",
                  disabled: true,
                  label: loading
                    ? "正在读取模型…"
                    : failed
                      ? "模型列表加载失败"
                      : "暂无已接通模型",
                },
              ]
            : []),
          ...(engines?.available
            ? [
                { type: "divider" as const },
                {
                  key: "engines",
                  icon: <ApiOutlined />,
                  label: (
                    <div className="assistant-model-option">
                      <span className="assistant-model-option-head">
                        <span>多引擎 · 订阅账号</span>
                        <span className="assistant-model-option-meta">
                          {activeAccount
                            ? `${engineName} · ${isAutoRouting ? engineStatus : "已锁定云端模型"}`
                            : "未开启"}
                        </span>
                      </span>
                      <small>管理 Codex / Antigravity 账号并设为小序首选</small>
                    </div>
                  ),
                },
              ]
            : []),
          { type: "divider" as const },
          {
            key: "refresh",
            label: "刷新模型列表",
            icon: <ReloadOutlined />,
            disabled: loading,
          },
          ...(canConfigure && onConfigure
            ? [
                {
                  key: "configure",
                  label: "配置模型列表",
                  icon: <SettingOutlined />,
                },
              ]
            : []),
        ],
        onClick: ({ key }) => {
          if (key === "refresh") {
            refresh();
          } else if (key === "configure") {
            onConfigure?.();
          } else if (key === "engines") {
            engines?.onOpen();
          } else {
            onChange(key);
          }
        },
      }}
    >
      <Button
        type="text"
        size="small"
        className="assistant-model-picker"
        aria-label="选择对话模型"
        title={triggerTitle}
        disabled={disabled}
        loading={loading}
        onMouseDown={(event) => event.preventDefault()}
      >
        {isAutoRouting && <ThunderboltOutlined />}
        <span>{triggerLabel}</span>
        <DownOutlined />
      </Button>
    </Dropdown>
  );
}
