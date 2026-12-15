import type { ReactNode } from "react";
import "./ai-channel-shell.css";

export type ChannelTone = "ok" | "info" | "warn" | "error" | "idle";

/**
 * 统一渠道状态胶囊徽章（带 6px 状态圆点）
 * 用于替代各渠道原本风格不统一的 Alert 横幅与杂乱 Tag。
 */
export function ChannelStatusPill({
  tone,
  children,
}: {
  tone: ChannelTone;
  children: ReactNode;
}) {
  return (
    <span className={`ai-ch-pill is-${tone}`}>
      <span className="ai-ch-pill-dot" aria-hidden="true" />
      <span>{children}</span>
    </span>
  );
}

/**
 * 算力渠道面板统一外层容器
 */
export function ChannelPanel({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`ai-ch-panel${className ? ` ${className}` : ""}`}>
      {children}
    </div>
  );
}

/**
 * 算力渠道统一头部：左侧（标题 + 状态胶囊 + 副标题/端点/外链），右侧（开关与主操作）
 */
export function ChannelHeader({
  title,
  status,
  subtitle,
  extra,
}: {
  title: ReactNode;
  status?: ReactNode;
  subtitle?: ReactNode;
  extra?: ReactNode;
}) {
  return (
    <header className="ai-ch-header">
      <div className="ai-ch-header-main">
        <div className="ai-ch-title-row">
          <h3 className="ai-ch-title">{title}</h3>
          {status}
        </div>
        {subtitle && <div className="ai-ch-subtitle">{subtitle}</div>}
      </div>
      {extra && <div className="ai-ch-header-extra">{extra}</div>}
    </header>
  );
}

/**
 * 算力渠道内部统一分段区块（可选轻量边框卡片或无框分组）
 */
export function ChannelSection({
  title,
  description,
  extra,
  surface = "plain",
  children,
}: {
  title?: ReactNode;
  description?: ReactNode;
  extra?: ReactNode;
  surface?: "plain" | "subtle";
  children: ReactNode;
}) {
  return (
    <section className={`ai-ch-section is-${surface}`}>
      {(title || description || extra) && (
        <div className="ai-ch-section-head">
          <div className="ai-ch-section-titles">
            {title && <h4 className="ai-ch-section-title">{title}</h4>}
            {description && (
              <span className="ai-ch-section-desc">{description}</span>
            )}
          </div>
          {extra && <div className="ai-ch-section-extra">{extra}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

/**
 * 紧凑表单字段项（统一 label、可选右侧状态与控件排版）
 */
export function ChannelField({
  label,
  htmlFor,
  extra,
  hint,
  fullWidth = false,
  children,
}: {
  label: ReactNode;
  htmlFor?: string;
  extra?: ReactNode;
  hint?: ReactNode;
  fullWidth?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={`ai-ch-field${fullWidth ? " is-full" : ""}`}>
      <div className="ai-ch-field-head">
        {htmlFor ? (
          <label className="ai-ch-field-label" htmlFor={htmlFor}>
            {label}
          </label>
        ) : (
          <span className="ai-ch-field-label">{label}</span>
        )}
        {extra && <span className="ai-ch-field-extra">{extra}</span>}
      </div>
      {children}
      {hint && <span className="ai-ch-field-hint">{hint}</span>}
    </div>
  );
}

/**
 * 统一底部操作条：左侧精简状态提示，右侧主/次操作按钮
 */
export function ChannelActionBar({
  hint,
  children,
}: {
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="ai-ch-actions">
      <div className="ai-ch-actions-hint">{hint}</div>
      <div className="ai-ch-actions-buttons">{children}</div>
    </div>
  );
}
