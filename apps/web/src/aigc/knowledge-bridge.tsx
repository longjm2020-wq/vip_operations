/**
 * AIGC 创作工作台四大板块共享「知识库增强」桥接组件与数据 Hook。
 * - 自动按当前板块拉取账号自有及超管保密授权的知识库笔记，并优先置顶领域推荐分类；
 * - 统一提供「启用开关 + 指定挂载笔记多选 + 命中依据脱敏标签 + 管理知识库入口」；
 * - 与全站清透暗色玻璃与 `#2F70E3` 主品牌色保持视觉一致。
 */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Select, Switch, Tag, Tooltip } from "antd";
import {
  BookOutlined,
  LockOutlined,
  RightOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import { Link } from "react-router-dom";
import {
  AIGC_KNOWLEDGE_DOMAIN_META,
  type AigcKnowledgeDomain,
  type AigcKnowledgeHitSummary,
  type AigcKnowledgeOptionsResponse,
} from "../../../../packages/contracts/src/aigc-knowledge";
import { studioApi } from "./api";

/** 拉取指定创作板块的可用知识库笔记清单与推荐分类统计。 */
export function useAigcKnowledgeOptions(domain: AigcKnowledgeDomain) {
  const [data, setData] = useState<AigcKnowledgeOptionsResponse>({
    available: false,
    domain,
    recommendedCategories: [],
    totalCount: 0,
    ownedCount: 0,
    confidentialCount: 0,
    notes: [],
  });
  const [loading, setLoading] = useState(true);

  const reload = useCallback(
    async (query = "") => {
      setLoading(true);
      try {
        const params = new URLSearchParams({ domain });
        if (query.trim()) params.set("q", query.trim());
        const res = (await studioApi(
          `/knowledge/options?${params.toString()}`,
        )) as AigcKnowledgeOptionsResponse;
        setData(res);
      } catch {
        setData((prev) => ({ ...prev, available: false }));
      } finally {
        setLoading(false);
      }
    },
    [domain],
  );

  useEffect(() => {
    void reload();
  }, [reload]);

  return { data, loading, reload };
}

/** 渲染脱敏后的知识库命中依据标签行（保密笔记仅显示「受保护知识库」，不泄露章节名）。 */
export function AigcKnowledgeHitTags({
  hits,
}: {
  hits?: ReadonlyArray<AigcKnowledgeHitSummary>;
}) {
  if (!hits?.length) return null;
  return (
    <div className="aigc-kb-hits" aria-label="本次增强命中的知识库依据">
      <span className="aigc-kb-hits-label">
        <ThunderboltOutlined /> 已引用：
      </span>
      {hits.map((hit, idx) => (
        <Tooltip
          key={`${hit.noteId}-${idx}`}
          title={
            hit.confidential
              ? "超级管理员保密授权知识库 · 仅用于能力增强，不回显正文"
              : `${hit.category || "通用规范"}${hit.heading ? ` · ${hit.heading}` : ""}`
          }
        >
          <Tag className={`aigc-kb-hit-tag${hit.confidential ? " is-confidential" : ""}`}>
            {hit.confidential ? (
              <>
                <LockOutlined /> 受保护知识库
              </>
            ) : (
              <>
                {hit.pinned ? "★ " : ""}
                {hit.title}
              </>
            )}
          </Tag>
        </Tooltip>
      ))}
    </div>
  );
}

/** 四大创作板块通用的清透暗色玻璃「知识库增强」控制条。 */
export function AigcKnowledgeBar({
  domain,
  enabled,
  noteIds,
  onChange,
  hits,
  compact = false,
  extra,
  className = "",
}: {
  domain: AigcKnowledgeDomain;
  enabled: boolean;
  noteIds: string[];
  onChange: (next: { knowledgeEnabled: boolean; knowledgeNoteIds: string[] }) => void;
  hits?: ReadonlyArray<AigcKnowledgeHitSummary>;
  compact?: boolean;
  extra?: ReactNode;
  className?: string;
}) {
  const { data, loading } = useAigcKnowledgeOptions(domain);
  const meta = AIGC_KNOWLEDGE_DOMAIN_META[domain];

  const options = data.notes.map((note) => ({
    value: note.id,
    label: (
      <span className="aigc-kb-option">
        {note.sharedReadOnly && <LockOutlined className="aigc-kb-option-lock" />}
        <span className="aigc-kb-option-title">{note.title}</span>
        {note.recommended && (
          <Tag color="blue" className="aigc-kb-mini-tag">
            推荐
          </Tag>
        )}
        <Tag className="aigc-kb-mini-tag">{note.category}</Tag>
      </span>
    ),
    searchText: `${note.title} ${note.category} ${note.tags.join(" ")}`,
  }));

  return (
    <div
      className={`aigc-kb-bar${compact ? " is-compact" : ""}${enabled ? "" : " is-disabled"}${className ? ` ${className}` : ""}`}
      data-aigc-kb-domain={domain}
    >
      <div className="aigc-kb-bar-main">
        <div className="aigc-kb-bar-head">
          <Tooltip title={meta.hint}>
            <span className="aigc-kb-bar-title">
              <BookOutlined /> 知识库增强
            </span>
          </Tooltip>
          <Switch
            size="small"
            checked={enabled}
            aria-label={`${meta.label}启用知识库增强`}
            onChange={(checked) =>
              onChange({ knowledgeEnabled: checked, knowledgeNoteIds: noteIds })
            }
          />
          {data.available && (
            <span className="aigc-kb-count">
              {data.totalCount} 篇可用
              {data.confidentialCount > 0 ? `（含 ${data.confidentialCount} 篇授权）` : ""}
            </span>
          )}
        </div>

        <div className="aigc-kb-bar-controls">
          <Select
            mode="multiple"
            size="small"
            allowClear
            showSearch
            maxCount={12}
            maxTagCount={compact ? 1 : 2}
            loading={loading}
            disabled={!enabled || !data.available}
            className="aigc-kb-select"
            placeholder={
              !data.available
                ? "当前账号未开通知识库"
                : data.totalCount === 0
                  ? "暂无笔记 · 可点击右侧去新增"
                  : "自动按场景召回（也可指定挂载笔记）"
            }
            value={noteIds}
            options={options}
            filterOption={(input, option) =>
              String(option?.searchText || "")
                .toLowerCase()
                .includes(input.trim().toLowerCase())
            }
            onChange={(nextIds) =>
              onChange({
                knowledgeEnabled: enabled,
                knowledgeNoteIds: nextIds.slice(0, 12),
              })
            }
          />
          {extra}
          <Link
            to="/my-workspace?tab=knowledge"
            className="aigc-kb-manage-link"
            title="前往工作台知识库新增或整理笔记"
          >
            管理知识库 <RightOutlined />
          </Link>
        </div>
      </div>

      {!compact && enabled && data.available && data.totalCount === 0 && (
        <div className="aigc-kb-empty-hint">{meta.emptyHint}</div>
      )}
      {enabled && <AigcKnowledgeHitTags hits={hits} />}
    </div>
  );
}
