/**
 * 小序主对话 → AIGC 创作工坊一键衔接操作栏：
 * 根据结构化回复自动呈现「带入 AI 智能成片」「带入短剧工坊审片」「一键合成旁白配音」「带入电商详情页制作」。
 * 仅在具备对应权限且未产出过 /aigc? 直达证据卡片时渲染，避免冗余链接与重复建库。
 */
import { useMemo, useRef, useState } from "react";
import { App } from "antd";
import {
  ArrowRightOutlined,
  AudioOutlined,
  CheckOutlined,
  FileImageOutlined,
  LoadingOutlined,
  PictureOutlined,
  PlayCircleOutlined,
} from "@ant-design/icons";
import { extractChatAigcHandoff } from "../../../packages/contracts/src/chat-aigc-handoff";
import { detailDraft, studioApi } from "./aigc/api";

type HandoffSlot = "workflow" | "drama" | "detail";

/** 按消息 ID + 目标槽位缓存已创建项目跳转链接，防止切页或重渲染后重复落库 */
const createdHandoffLinks = new Map<string, string>();

/** 供对话消息列表判断是否需要隐藏冗余的静态 `/aigc` 裸链接 */
export function hasChatAigcHandoff(
  assistantText: string,
  userText: string | undefined,
  permissions: readonly string[],
  hasAigcEvidence: boolean,
): boolean {
  if (hasAigcEvidence || !permissions.includes("aigc.use")) return false;
  return extractChatAigcHandoff(assistantText, userText) !== null;
}

export interface AssistantAigcHandoffBarProps {
  messageId: string;
  assistantText: string;
  userText?: string;
  permissions: readonly string[];
  busy: boolean;
  hasAigcEvidence: boolean;
  onNavigate: (href: string) => void;
  onSendFollowUp: (prompt: string) => void;
}

export function AssistantAigcHandoffBar({
  messageId,
  assistantText,
  userText,
  permissions,
  busy,
  hasAigcEvidence,
  onNavigate,
  onSendFollowUp,
}: AssistantAigcHandoffBarProps) {
  const { message } = App.useApp();
  const canUseAigc = permissions.includes("aigc.use");
  const canReadProducts = permissions.includes("product.read");

  const plan = useMemo(() => {
    if (!canUseAigc || hasAigcEvidence) return null;
    return extractChatAigcHandoff(assistantText, userText);
  }, [assistantText, canUseAigc, hasAigcEvidence, userText]);

  const [pendingSlot, setPendingSlot] = useState<HandoffSlot | null>(null);
  const [savedLinks, setSavedLinks] = useState<Partial<Record<HandoffSlot, string>>>(
    () => ({
      workflow: createdHandoffLinks.get(`${messageId}:workflow`),
      drama: createdHandoffLinks.get(`${messageId}:drama`),
      detail: createdHandoffLinks.get(`${messageId}:detail`),
    }),
  );
  const lockRef = useRef<HandoffSlot | null>(null);

  if (!plan) return null;

  const rememberAndOpen = (slot: HandoffSlot, href: string, tip: string) => {
    createdHandoffLinks.set(`${messageId}:${slot}`, href);
    setSavedLinks((prev) => ({ ...prev, [slot]: href }));
    message.success(tip);
    onNavigate(href);
  };

  const handleVideoHandoff = async (target: "workflow" | "drama") => {
    if (plan.kind !== "video_script") return;
    const cached =
      savedLinks[target] || createdHandoffLinks.get(`${messageId}:${target}`);
    if (cached) {
      onNavigate(cached);
      return;
    }
    if (lockRef.current) return;
    lockRef.current = target;
    setPendingSlot(target);
    try {
      const res = (await studioApi("/drama/handoff", "POST", {
        target,
        title: plan.title,
        scriptText: plan.scriptText,
        aspectRatio: plan.aspectRatio,
        genre: plan.genre,
        visualStyle: "电影写实",
        targetDurationSec: plan.targetDurationSec,
        creativeBrief: plan.creativeBrief,
        ...(target === "drama" && plan.episodes?.length
          ? { episodes: plan.episodes }
          : {}),
      })) as { href: string };
      rememberAndOpen(
        target,
        res.href,
        target === "workflow"
          ? "已将分镜脚本同步至 AI 智能成片"
          : "已同步至短剧工坊审片看板",
      );
    } catch (err) {
      message.error(
        err instanceof Error ? err.message : "同步至 AIGC 工坊失败，请稍后重试",
      );
    } finally {
      lockRef.current = null;
      setPendingSlot(null);
    }
  };

  const handleDetailHandoff = async () => {
    if (plan.kind !== "detail_copy") return;
    const cached =
      savedLinks.detail || createdHandoffLinks.get(`${messageId}:detail`);
    if (cached) {
      onNavigate(cached);
      return;
    }
    if (lockRef.current) return;
    lockRef.current = "detail";
    setPendingSlot("detail");
    try {
      const project = (await studioApi("/detail-projects", "POST", {
        ...detailDraft("detail-default"),
        name: plan.title,
        brand: {
          name: plan.brandName,
          intro: "",
          tone: plan.brandTone,
          story: plan.brandStory,
        },
        product: {
          name: plan.productName || plan.title,
          category: plan.category,
          primaryColor: plan.primaryColor,
          material: plan.material,
          sellingPoints: plan.sellingPoints,
          truthFields: [],
        },
      })) as { id: string };
      rememberAndOpen(
        "detail",
        `/aigc?kind=detail&project=${encodeURIComponent(project.id)}`,
        "已将策划卖点同步至电商详情页工作室",
      );
    } catch (err) {
      message.error(
        err instanceof Error ? err.message : "同步至电商详情页工作室失败",
      );
    } finally {
      lockRef.current = null;
      setPendingSlot(null);
    }
  };

  if (plan.kind === "video_script") {
    const workflowLink = savedLinks.workflow;
    const dramaLink = savedLinks.drama;
    const summaryText =
      plan.episodeCount >= 2
        ? `已识别 ${plan.episodeCount} 集 / ${plan.shotCount} 镜 · ${plan.aspectRatio}`
        : `已识别 ${plan.shotCount} 镜 · 约 ${plan.targetDurationSec} 秒 · ${plan.aspectRatio}`;

    return (
      <div className="assistant-aigc-handoff" role="group" aria-label="衔接 AIGC 创作">
        <div className="assistant-aigc-handoff-head">
          <span className="assistant-aigc-handoff-label">衔接 AIGC 创作</span>
          <span className="assistant-aigc-handoff-meta">{summaryText}</span>
        </div>
        <div className="assistant-aigc-handoff-actions">
          {canReadProducts && (
            <button
              type="button"
              className="assistant-aigc-handoff-btn is-primary"
              disabled={pendingSlot !== null}
              onClick={() => void handleVideoHandoff("workflow")}
            >
              {pendingSlot === "workflow" ? (
                <LoadingOutlined />
              ) : workflowLink ? (
                <CheckOutlined />
              ) : (
                <PlayCircleOutlined />
              )}
              <span>
                {workflowLink ? "打开已同步成片项目" : "带入 AI 智能成片"}
              </span>
              <ArrowRightOutlined className="assistant-aigc-handoff-arrow" />
            </button>
          )}
          <button
            type="button"
            className="assistant-aigc-handoff-btn"
            disabled={pendingSlot !== null}
            onClick={() => void handleVideoHandoff("drama")}
          >
            {pendingSlot === "drama" ? (
              <LoadingOutlined />
            ) : dramaLink ? (
              <CheckOutlined />
            ) : (
              <PictureOutlined />
            )}
            <span>{dramaLink ? "打开短剧审片看板" : "带入短剧工坊审片"}</span>
          </button>
          {plan.voiceoverText.length >= 8 && (
            <button
              type="button"
              className="assistant-aigc-handoff-btn"
              disabled={busy || pendingSlot !== null}
              onClick={() =>
                onSendFollowUp(
                  `请直接调用音频生成工具 generate_audio，将以下旁白全文合成为可直接播放下载的 MP3 音频（风格自然知性、节奏从容，不要改写台词）：\n\n${plan.voiceoverText.slice(0, 1500)}`,
                )
              }
            >
              <AudioOutlined />
              <span>一键合成旁白配音 (MP3)</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  const detailLink = savedLinks.detail;
  return (
    <div className="assistant-aigc-handoff" role="group" aria-label="衔接 AIGC 创作">
      <div className="assistant-aigc-handoff-head">
        <span className="assistant-aigc-handoff-label">衔接 AIGC 创作</span>
        <span className="assistant-aigc-handoff-meta">
          已识别商品策划 · {plan.sellingPoints.length} 条卖点
        </span>
      </div>
      <div className="assistant-aigc-handoff-actions">
        <button
          type="button"
          className="assistant-aigc-handoff-btn is-primary"
          disabled={pendingSlot !== null}
          onClick={() => void handleDetailHandoff()}
        >
          {pendingSlot === "detail" ? (
            <LoadingOutlined />
          ) : detailLink ? (
            <CheckOutlined />
          ) : (
            <FileImageOutlined />
          )}
          <span>{detailLink ? "打开已同步详情页项目" : "带入电商详情页制作"}</span>
          <ArrowRightOutlined className="assistant-aigc-handoff-arrow" />
        </button>
      </div>
    </div>
  );
}
