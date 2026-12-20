import { useEffect, useMemo, useState } from "react";
import {
  Button,
  Empty,
  Modal,
  Segmented,
  Select,
  Tooltip,
} from "antd";
import {
  AppstoreAddOutlined,
  AudioOutlined,
  CheckOutlined,
  CloseOutlined,
  EnvironmentOutlined,
  HistoryOutlined,
  PictureOutlined,
  SafetyCertificateOutlined,
  SkinOutlined,
  SlidersOutlined,
  SoundOutlined,
  ThunderboltOutlined,
  ToolOutlined,
  UserOutlined,
  VideoCameraOutlined,
} from "@ant-design/icons";
import type {
  Employee,
  EmployeeCatalog,
  EmployeeCreativeSpec,
} from "../../../packages/contracts/src/assistant-employees";
import type { TeamVideoModel } from "../../../packages/contracts/src/assistant-team";
import {
  creativeHubSections,
  type CreativeHubSection,
  type useWorkspaceCreativeAssets,
} from "./workspace-creative-hub";
import "./workspace-media-composer-bar.css";

export type ComposerMediaKind = "image" | "video";

export type ComposerCreativeDraft = {
  enabled: boolean;
  mediaKind: ComposerMediaKind;
  modelId: string;
  mode: string;
  aspectRatio: string;
  resolution: string;
  duration: number;
  count: number;
  characterIds: string[];
  voiceIds: string[];
  assetIds: string[];
};

export const initialComposerCreativeDraft = (
  mediaKind: ComposerMediaKind = "video",
): ComposerCreativeDraft => ({
  enabled: false,
  mediaKind,
  modelId: "",
  mode: mediaKind === "video" ? "参考图生视频" : "多图融合",
  aspectRatio: mediaKind === "video" ? "9:16" : "3:4",
  resolution: mediaKind === "video" ? "720p" : "2K",
  duration: 15,
  count: 1,
  characterIds: [],
  voiceIds: [],
  assetIds: [],
});

const aspectLabels: Record<string, string> = {
  "9:16": "竖屏 9:16",
  "16:9": "横屏 16:9",
  "1:1": "方图 1:1",
  "3:4": "竖版 3:4",
  "4:3": "横版 4:3",
  "2:3": "竖版 2:3",
  "3:2": "横版 3:2",
  "4:5": "竖版 4:5",
  "5:4": "横版 5:4",
  "21:9": "电影 21:9",
};

const resolutionLabels: Record<string, string> = {
  "480p": "480P 标清",
  "720p": "720P 高清",
  "768p": "768P 高清",
  "1080p": "1080P 全高清",
  "2k": "2K 超清",
  "4k": "4K 超清",
  "1K": "1K 标清",
  "2K": "2K 高清",
  "4K": "4K 超清",
};

const videoModes = ["参考图生视频", "首帧生视频", "首尾帧", "文生视频"];

function labelAspect(ratio: string) {
  return aspectLabels[ratio] || ratio;
}

function labelResolution(res: string) {
  return resolutionLabels[res] || resolutionLabels[res.toLowerCase()] || res.toUpperCase();
}

/** 筛选当前视频模型支持的常见展示时长（避免 4..30 全量 27 项下拉过长，同时保留当前模型全集关键档位）。 */
function pickVideoDurations(durations: readonly number[]): number[] {
  if (durations.length <= 10) return [...durations];
  const preferred = [3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30];
  const filtered = preferred.filter((d) => durations.includes(d));
  return filtered.length ? filtered : [...durations];
}

type CreativeAssetsData = ReturnType<typeof useWorkspaceCreativeAssets>;

/** 将用户自定义的模型规格与创作资产库选材编排为清晰中文 Prompt 规格块与结构化载荷。 */
export function buildCreativeSpecPayloadAndPrompt(
  draft: ComposerCreativeDraft,
  catalog: EmployeeCatalog | undefined,
  creativeAssets: CreativeAssetsData,
  options: {
    forceMediaSpec: boolean;
  },
): {
  promptSuffix: string;
  creativeSpec?: EmployeeCreativeSpec;
} {
  const selectedChars = creativeAssets.characters.filter((c) =>
    draft.characterIds.includes(c.id),
  );
  const selectedVoices = creativeAssets.voices.filter((v) =>
    draft.voiceIds.includes(v.id),
  );
  const allAssets = [
    ...creativeAssets.garments,
    ...creativeAssets.props,
    ...creativeAssets.scenes,
  ];
  const selectedAssets = allAssets.filter((a) => draft.assetIds.includes(a.id));
  const hasSelectedAssets =
    selectedChars.length > 0 ||
    selectedVoices.length > 0 ||
    selectedAssets.length > 0;
  const includeMediaSpec = options.forceMediaSpec || draft.enabled;

  if (!includeMediaSpec && !hasSelectedAssets) {
    return { promptSuffix: "", creativeSpec: undefined };
  }

  const imageModels = catalog?.imageModels || [];
  const videoModels = catalog?.videoModels || [];
  const activeVideo = videoModels.find((m) => m.id === draft.modelId) || videoModels[0];
  const activeImage = imageModels.find((m) => m.id === draft.modelId) || imageModels[0];

  const parts: string[] = [];
  let modelId: string | undefined;
  let modelName: string | undefined;

  if (includeMediaSpec) {
    if (draft.mediaKind === "video") {
      modelId = activeVideo?.id;
      modelName = activeVideo?.name;
      if (modelName) parts.push(`视频模型：${modelName}`);
      if (draft.mode) parts.push(`模式：${draft.mode}`);
      if (draft.aspectRatio) parts.push(`画面比例：${draft.aspectRatio}`);
      if (draft.resolution) parts.push(`清晰度：${labelResolution(draft.resolution)}`);
      if (draft.duration) parts.push(`时长：${draft.duration}s`);
    } else {
      modelId = activeImage?.id;
      modelName = activeImage?.name;
      if (modelName) parts.push(`生图模型：${modelName}`);
      if (draft.aspectRatio) parts.push(`图片比例：${draft.aspectRatio}`);
      if (draft.resolution) parts.push(`分辨率：${labelResolution(draft.resolution)}`);
    }
  }

  const assetLabels: string[] = [
    ...selectedChars.map((c) => `形象「${c.name}」`),
    ...selectedVoices.map((v) => `音色「${v.name}」`),
    ...selectedAssets.map((a) => {
      const k =
        a.kind === "garment" ? "服饰" : a.kind === "prop" ? "道具" : "场景";
      return `${k}「${a.name}」`;
    }),
  ];
  if (assetLabels.length) {
    parts.push(`选用创作资产：${assetLabels.join("、")}`);
  }

  const promptSuffix = parts.length
    ? `\n\n【任务创作规格】${parts.join("｜")}`
    : "";

  const creativeSpec: EmployeeCreativeSpec = {
    ...(includeMediaSpec
      ? {
          mediaKind: draft.mediaKind,
          ...(modelId ? { modelId } : {}),
          ...(modelName ? { modelName } : {}),
          ...(draft.mediaKind === "video" && draft.mode
            ? { mode: draft.mode }
            : {}),
          ...(draft.aspectRatio ? { aspectRatio: draft.aspectRatio } : {}),
          ...(draft.resolution ? { resolution: draft.resolution } : {}),
          ...(draft.mediaKind === "video" && draft.duration
            ? { duration: draft.duration }
            : {}),
        }
      : { mediaKind: "auto" }),
    characterIds: selectedChars.map((c) => c.id),
    voiceIds: selectedVoices.map((v) => v.id),
    assetIds: selectedAssets.map((a) => a.id),
  };

  return { promptSuffix, creativeSpec };
}

/**
 * 输入框上方已选「创作资产库」素材视觉芯片栏：
 * 展示从形象库/音频库/服饰库/道具库/场景库选用的素材与缩略图，可一键移除。
 */
export function SelectedCreativeAssetChips({
  draft,
  creativeAssets,
  disabled,
  onChange,
}: {
  draft: ComposerCreativeDraft;
  creativeAssets: CreativeAssetsData;
  disabled?: boolean;
  onChange: (next: ComposerCreativeDraft) => void;
}) {
  const selectedChars = creativeAssets.characters.filter((c) =>
    draft.characterIds.includes(c.id),
  );
  const selectedVoices = creativeAssets.voices.filter((v) =>
    draft.voiceIds.includes(v.id),
  );
  const allAssets = [
    ...creativeAssets.garments,
    ...creativeAssets.props,
    ...creativeAssets.scenes,
  ];
  const selectedAssets = allAssets.filter((a) => draft.assetIds.includes(a.id));

  if (
    !selectedChars.length &&
    !selectedVoices.length &&
    !selectedAssets.length
  ) {
    return null;
  }

  return (
    <div
      className="composer-asset-chips"
      aria-label="已选用的创作资产库素材"
    >
      {selectedChars.map((ch) => {
        const thumb = ch.faceUrl || ch.frontUrl || ch.sideUrl || ch.backUrl;
        const viewCount = [
          ch.faceUrl,
          ch.frontUrl,
          ch.backUrl,
          ch.sideUrl,
        ].filter(Boolean).length;
        return (
          <span key={`ch:${ch.id}`} className="composer-asset-chip">
            {thumb ? (
              <img src={thumb} alt={ch.name} />
            ) : (
              <UserOutlined className="composer-asset-chip-ico" />
            )}
            <span>
              形象 · {ch.name}
              {viewCount > 0 ? ` (${viewCount}图)` : ""}
            </span>
            <button
              type="button"
              aria-label={`移除形象 ${ch.name}`}
              disabled={disabled}
              onClick={() =>
                onChange({
                  ...draft,
                  characterIds: draft.characterIds.filter((id) => id !== ch.id),
                })
              }
            >
              <CloseOutlined />
            </button>
          </span>
        );
      })}
      {selectedVoices.map((v) => (
        <span key={`v:${v.id}`} className="composer-asset-chip">
          <SoundOutlined className="composer-asset-chip-ico" />
          <span>音色 · {v.name}</span>
          <button
            type="button"
            aria-label={`移除音色 ${v.name}`}
            disabled={disabled}
            onClick={() =>
              onChange({
                ...draft,
                voiceIds: draft.voiceIds.filter((id) => id !== v.id),
              })
            }
          >
            <CloseOutlined />
          </button>
        </span>
      ))}
      {selectedAssets.map((a) => {
        const kindText =
          a.kind === "garment" ? "服饰" : a.kind === "prop" ? "道具" : "场景";
        return (
          <span key={`a:${a.id}`} className="composer-asset-chip">
            {a.imageUrl ? (
              <img src={a.imageUrl} alt={a.name} />
            ) : a.kind === "garment" ? (
              <SkinOutlined className="composer-asset-chip-ico" />
            ) : a.kind === "prop" ? (
              <ToolOutlined className="composer-asset-chip-ico" />
            ) : (
              <EnvironmentOutlined className="composer-asset-chip-ico" />
            )}
            <span>
              {kindText} · {a.name}
            </span>
            <button
              type="button"
              aria-label={`移除${kindText} ${a.name}`}
              disabled={disabled}
              onClick={() =>
                onChange({
                  ...draft,
                  assetIds: draft.assetIds.filter((id) => id !== a.id),
                })
              }
            >
              <CloseOutlined />
            </button>
          </span>
        );
      })}
    </div>
  );
}

/**
 * 任务发送前自定义模型参数编排条：
 * 按所选生图/生视频模型的真实能力动态呈现模式、画幅比例、清晰度/分辨率、时长、生成数量与素材要求提示。
 */
export function WorkspaceMediaComposerBar({
  targetEmployee,
  isTeamDispatch,
  catalog,
  draft,
  attachmentCount,
  selectedCreativeImageCount,
  disabled,
  onChange,
}: {
  targetEmployee?: {
    id: string;
    name: string;
    kind: string;
    imageModel?: Employee["imageModel"];
    videoModel?: Employee["videoModel"];
  };
  isTeamDispatch: boolean;
  catalog?: EmployeeCatalog;
  draft: ComposerCreativeDraft;
  attachmentCount: number;
  selectedCreativeImageCount: number;
  disabled?: boolean;
  onChange: (next: ComposerCreativeDraft) => void;
}) {
  const imageModels = catalog?.imageModels || [];
  const videoModels = catalog?.videoModels || [];
  const isImageEmployee = targetEmployee?.kind === "image";
  const isVideoEmployee = targetEmployee?.kind === "video";
  const autoShow = isImageEmployee || isVideoEmployee;
  const visible = autoShow || draft.enabled;

  // 切换目标员工（修图师 / 视频师）时自动匹配对应的媒体类型与员工默认模型
  useEffect(() => {
    if (!targetEmployee) return;
    if (targetEmployee.kind === "video" && videoModels.length) {
      const preferredId =
        targetEmployee.videoModel &&
        targetEmployee.videoModel.mode !== "auto" &&
        targetEmployee.videoModel.modelIds[0]
          ? targetEmployee.videoModel.modelIds[0]
          : videoModels[0].id;
      const model =
        videoModels.find((m) => m.id === preferredId) || videoModels[0];
      if (
        draft.mediaKind !== "video" ||
        !videoModels.some((m) => m.id === draft.modelId)
      ) {
        const resList = model.resolutions?.length
          ? model.resolutions
          : [model.resolution];
        const nextAspect = model.aspects.includes(draft.aspectRatio)
          ? draft.aspectRatio
          : model.aspects.includes("9:16")
            ? "9:16"
            : model.aspects[0] || "9:16";
        const nextDuration = model.durations.includes(draft.duration)
          ? draft.duration
          : model.durations.includes(15)
            ? 15
            : model.durations[0] || 10;
        const nextRes = resList.includes(draft.resolution)
          ? draft.resolution
          : resList[0] || "720p";
        onChange({
          ...draft,
          mediaKind: "video",
          modelId: model.id,
          mode:
            model.inputMode === "first-frame" ? "首帧生视频" : "参考图生视频",
          aspectRatio: nextAspect,
          resolution: nextRes,
          duration: nextDuration,
        });
      }
    } else if (targetEmployee.kind === "image" && imageModels.length) {
      const preferredId =
        targetEmployee.imageModel &&
        targetEmployee.imageModel.mode !== "auto" &&
        targetEmployee.imageModel.modelIds[0]
          ? targetEmployee.imageModel.modelIds[0]
          : imageModels[0].id;
      const model =
        imageModels.find((m) => m.id === preferredId) || imageModels[0];
      if (
        draft.mediaKind !== "image" ||
        !imageModels.some((m) => m.id === draft.modelId)
      ) {
        const aspects = model.aspects?.length
          ? model.aspects
          : ["1:1", "3:4", "4:3", "9:16", "16:9"];
        const resList = model.resolutions?.length
          ? model.resolutions
          : ["1K", "2K", "4K"];
        onChange({
          ...draft,
          mediaKind: "image",
          modelId: model.id,
          mode: model.reference ? "多图融合" : "文生图",
          aspectRatio: aspects.includes(draft.aspectRatio)
            ? draft.aspectRatio
            : aspects.includes("3:4")
              ? "3:4"
              : aspects[0],
          resolution: resList.includes(draft.resolution)
            ? draft.resolution
            : "2K",
        });
      }
    }
  }, [
    targetEmployee?.id,
    targetEmployee?.kind,
    imageModels.length,
    videoModels.length,
  ]);

  const activeVideo: TeamVideoModel | undefined = useMemo(() => {
    if (draft.mediaKind !== "video") return undefined;
    return videoModels.find((m) => m.id === draft.modelId) || videoModels[0];
  }, [draft.mediaKind, draft.modelId, videoModels]);

  const activeImage = useMemo(() => {
    if (draft.mediaKind !== "image") return undefined;
    return imageModels.find((m) => m.id === draft.modelId) || imageModels[0];
  }, [draft.mediaKind, draft.modelId, imageModels]);

  if (!autoShow && !isTeamDispatch && !draft.enabled) {
    return null;
  }

  if (!visible) {
    return null;
  }

  const handleKindSwitch = (kind: ComposerMediaKind) => {
    if (kind === "video") {
      const model = videoModels[0];
      const resList = model?.resolutions?.length
        ? model.resolutions
        : [model?.resolution || "720p"];
      onChange({
        ...draft,
        enabled: true,
        mediaKind: "video",
        modelId: model?.id || "",
        mode: model?.inputMode === "first-frame" ? "首帧生视频" : "参考图生视频",
        aspectRatio: model?.aspects.includes("9:16")
          ? "9:16"
          : model?.aspects[0] || "9:16",
        resolution: resList[0] || "720p",
        duration: model?.durations.includes(15)
          ? 15
          : model?.durations[0] || 10,
      });
    } else {
      const model = imageModels[0];
      const aspects = model?.aspects?.length
        ? model.aspects
        : ["1:1", "3:4", "4:3", "9:16", "16:9"];
      const resList = model?.resolutions?.length
        ? model.resolutions
        : ["1K", "2K", "4K"];
      onChange({
        ...draft,
        enabled: true,
        mediaKind: "image",
        modelId: model?.id || "",
        mode: model?.reference ? "多图融合" : "文生图",
        aspectRatio: aspects.includes("3:4") ? "3:4" : aspects[0],
        resolution: resList.includes("2K") ? "2K" : resList[0],
      });
    }
  };

  const handleVideoModelChange = (nextId: string) => {
    const model = videoModels.find((m) => m.id === nextId);
    if (!model) return;
    const resList = model.resolutions?.length
      ? model.resolutions
      : [model.resolution];
    onChange({
      ...draft,
      modelId: model.id,
      mode: model.inputMode === "first-frame" ? "首帧生视频" : draft.mode || "参考图生视频",
      aspectRatio: model.aspects.includes(draft.aspectRatio)
        ? draft.aspectRatio
        : model.aspects[0] || "9:16",
      resolution: resList.includes(draft.resolution)
        ? draft.resolution
        : resList[0] || "720p",
      duration: model.durations.includes(draft.duration)
        ? draft.duration
        : model.durations[0] || 10,
    });
  };

  const handleImageModelChange = (nextId: string) => {
    const model = imageModels.find((m) => m.id === nextId);
    if (!model) return;
    const aspects = model.aspects?.length
      ? model.aspects
      : ["1:1", "3:4", "4:3", "9:16", "16:9"];
    const resList = model.resolutions?.length
      ? model.resolutions
      : ["1K", "2K", "4K"];
    onChange({
      ...draft,
      modelId: model.id,
      mode: !model.reference && draft.mode !== "文生图" ? "文生图" : draft.mode,
      aspectRatio: aspects.includes(draft.aspectRatio)
        ? draft.aspectRatio
        : aspects[0],
      resolution: resList.includes(draft.resolution)
        ? draft.resolution
        : resList[0],
    });
  };

  const totalRefImages = attachmentCount + selectedCreativeImageCount;
  const videoResOptions = activeVideo?.resolutions?.length
    ? activeVideo.resolutions
    : activeVideo?.resolution
      ? [activeVideo.resolution]
      : ["480p", "720p", "1080p"];
  const videoDurationOptions = activeVideo?.durations?.length
    ? pickVideoDurations(activeVideo.durations)
    : [5, 10, 15, 30];
  const videoAspectOptions = activeVideo?.aspects?.length
    ? activeVideo.aspects
    : ["9:16", "16:9", "1:1", "3:4", "4:3"];

  const imageAspectOptions = activeImage?.aspects?.length
    ? activeImage.aspects
    : ["1:1", "3:4", "4:3", "9:16", "16:9"];
  const imageResOptions = activeImage?.resolutions?.length
    ? activeImage.resolutions
    : ["1K", "2K", "4K"];

  const materialHint =
    draft.mediaKind === "video" && activeVideo
      ? activeVideo.minImages > 0
        ? `需 ${activeVideo.minImages}~${activeVideo.maxImages} 张参考图（当前 ${totalRefImages} 张）`
        : `最多 ${activeVideo.maxImages} 张参考图`
      : draft.mediaKind === "image" && activeImage
        ? activeImage.reference
          ? `支持最多 ${activeImage.maxImages || 8} 张参考图（当前 ${totalRefImages} 张）`
          : "当前模型为纯文生图"
        : "";

  return (
    <div
      className="composer-media-spec-bar"
      aria-label="生图与生视频任务参数预设"
    >
      <div className="composer-media-spec-row">
        {!autoShow && (
          <Segmented
            size="small"
            className="composer-media-kind-seg"
            value={draft.mediaKind}
            disabled={disabled}
            options={[
              { value: "image", label: "生图", icon: <PictureOutlined /> },
              { value: "video", label: "生视频", icon: <VideoCameraOutlined /> },
            ]}
            onChange={(val) => handleKindSwitch(val as ComposerMediaKind)}
          />
        )}

        {draft.mediaKind === "video" ? (
          <>
            {videoModels.length > 0 && (
              <Select
                size="small"
                className="composer-spec-pill composer-spec-pill--model"
                aria-label="选择生视频模型"
                popupMatchSelectWidth={false}
                value={activeVideo?.id}
                disabled={disabled}
                options={videoModels.map((m) => ({
                  value: m.id,
                  label: m.name,
                }))}
                onChange={handleVideoModelChange}
              />
            )}
            <Select
              size="small"
              className="composer-spec-pill"
              aria-label="选择生视频模式"
              popupMatchSelectWidth={false}
              value={draft.mode}
              disabled={disabled}
              options={videoModes.map((m) => ({ value: m, label: m }))}
              onChange={(mode) => onChange({ ...draft, mode })}
            />
            <Select
              size="small"
              className="composer-spec-pill"
              aria-label="选择视频画面比例"
              popupMatchSelectWidth={false}
              value={
                videoAspectOptions.includes(draft.aspectRatio)
                  ? draft.aspectRatio
                  : videoAspectOptions[0]
              }
              disabled={disabled}
              options={videoAspectOptions.map((r) => ({
                value: r,
                label: labelAspect(r),
              }))}
              onChange={(aspectRatio) => onChange({ ...draft, aspectRatio })}
            />
            <Select
              size="small"
              className="composer-spec-pill"
              aria-label="选择视频清晰度"
              popupMatchSelectWidth={false}
              value={
                videoResOptions.includes(draft.resolution)
                  ? draft.resolution
                  : videoResOptions[0]
              }
              disabled={disabled}
              options={videoResOptions.map((r) => ({
                value: r,
                label: labelResolution(r),
              }))}
              onChange={(resolution) => onChange({ ...draft, resolution })}
            />
            {videoDurationOptions.length === 1 ? (
              <span
                className="composer-spec-locked"
                title="当前所选视频模型为固定时长"
              >
                时长 {videoDurationOptions[0]}s
              </span>
            ) : (
              <Select
                size="small"
                className="composer-spec-pill composer-spec-pill--narrow"
                aria-label="选择视频时长"
                popupMatchSelectWidth={false}
                value={
                  videoDurationOptions.includes(draft.duration)
                    ? draft.duration
                    : videoDurationOptions[0]
                }
                disabled={disabled}
                options={videoDurationOptions.map((d) => ({
                  value: d,
                  label: `${d}s`,
                }))}
                onChange={(duration) => onChange({ ...draft, duration })}
              />
            )}
          </>
        ) : (
          <>
            {imageModels.length > 0 && (
              <Select
                size="small"
                className="composer-spec-pill composer-spec-pill--model"
                aria-label="选择生图模型"
                popupMatchSelectWidth={false}
                value={activeImage?.id}
                disabled={disabled}
                options={imageModels.map((m) => ({
                  value: m.id,
                  label: m.name,
                }))}
                onChange={handleImageModelChange}
              />
            )}
            <Select
              size="small"
              className="composer-spec-pill"
              aria-label="选择图片比例"
              popupMatchSelectWidth={false}
              value={
                imageAspectOptions.includes(draft.aspectRatio)
                  ? draft.aspectRatio
                  : imageAspectOptions[0]
              }
              disabled={disabled}
              options={imageAspectOptions.map((r) => ({
                value: r,
                label: labelAspect(r),
              }))}
              onChange={(aspectRatio) => onChange({ ...draft, aspectRatio })}
            />
            <Select
              size="small"
              className="composer-spec-pill"
              aria-label="选择图片分辨率"
              popupMatchSelectWidth={false}
              value={
                imageResOptions.includes(draft.resolution)
                  ? draft.resolution
                  : imageResOptions[0]
              }
              disabled={disabled}
              options={imageResOptions.map((r) => ({
                value: r,
                label: labelResolution(r),
              }))}
              onChange={(resolution) => onChange({ ...draft, resolution })}
            />
          </>
        )}

        {materialHint && (
          <span className="composer-spec-hint" title={materialHint}>
            {materialHint}
          </span>
        )}
      </div>
    </div>
  );
}

/**
 * 输入框底部工具栏触发按钮组：
 * 1. 「从创作资产库选用素材」按钮（形象/音频/服饰/道具/场景一站勾选）
 * 2. 协作模式下按需展开/收起「创作规格」按钮
 */
export function ComposerCreativeTriggers({
  canToggleSpec,
  specOpen,
  selectedAssetCount,
  disabled,
  pickingLocalFolder,
  reviewMode,
  onToggleReviewMode,
  showCarryHistory,
  carryHistory,
  onToggleCarryHistory,
  onOpenAssetPicker,
  onToggleSpec,
  onPickLocalFolder,
}: {
  canToggleSpec: boolean;
  specOpen: boolean;
  selectedAssetCount: number;
  disabled?: boolean;
  pickingLocalFolder?: boolean;
  reviewMode?: "fast" | "strict";
  onToggleReviewMode?: () => void;
  showCarryHistory?: boolean;
  carryHistory?: boolean;
  onToggleCarryHistory?: () => void;
  onOpenAssetPicker: () => void;
  onToggleSpec: () => void;
  onPickLocalFolder?: () => void;
}) {
  return (
    <>
      {onPickLocalFolder && (
        <Tooltip title="直接选择本机原片/视频文件夹（零上传极速运行本机多核/显卡加速脚本，高清成品留在本机）">
          <Button
            size="small"
            type="text"
            className="composer-creative-btn"
            icon={<ThunderboltOutlined />}
            aria-label="选择本机文件夹"
            loading={pickingLocalFolder}
            disabled={disabled}
            onClick={onPickLocalFolder}
          >
            <span>本机文件夹</span>
          </Button>
        </Tooltip>
      )}
      <Tooltip title="从创作资产库选用形象、音频、服饰、道具或场景">
        <Button
          size="small"
          type="text"
          className={`composer-creative-btn${selectedAssetCount > 0 ? " is-active" : ""}`}
          icon={<AppstoreAddOutlined />}
          aria-label="从创作资产库选用素材"
          disabled={disabled}
          onClick={onOpenAssetPicker}
        >
          <span>素材库</span>
          {selectedAssetCount > 0 && (
            <em className="composer-creative-badge">{selectedAssetCount}</em>
          )}
        </Button>
      </Tooltip>
      {canToggleSpec && (
        <Tooltip title="自定义生图/生视频模型、比例、分辨率与时长">
          <Button
            size="small"
            type="text"
            className={`composer-creative-btn${specOpen ? " is-active" : ""}`}
            icon={<SlidersOutlined />}
            aria-label="自定义生图生视频规格"
            aria-pressed={specOpen}
            disabled={disabled}
            onClick={onToggleSpec}
          >
            <span>规格</span>
          </Button>
        </Tooltip>
      )}
      {onToggleReviewMode && (
        <Tooltip
          title={
            reviewMode === "strict"
              ? "已开启严格验收：额外拉入质检员独立复审（点击切回快速直出）"
              : "快速直出（推荐）：仅做 0-Token 代码硬校验防缺文件/报错，不卡点等待大模型质检（点击切换严格验收）"
          }
        >
          <Button
            size="small"
            type="text"
            className={`composer-creative-btn${reviewMode === "strict" ? " is-active" : ""}`}
            icon={<SafetyCertificateOutlined />}
            aria-label="切换验收模式"
            aria-pressed={reviewMode === "strict"}
            disabled={disabled}
            onClick={onToggleReviewMode}
          >
            <span>{reviewMode === "strict" ? "严格验收" : "快速直出"}</span>
          </Button>
        </Tooltip>
      )}
      {showCarryHistory && onToggleCarryHistory && (
        <Tooltip title="默认不带历史上下文以省 Token，开启后仅带最近 2 条摘要">
          <Button
            size="small"
            type="text"
            className={`composer-creative-btn${carryHistory ? " is-active" : ""}`}
            icon={<HistoryOutlined />}
            aria-label="关联近期记忆"
            aria-pressed={Boolean(carryHistory)}
            disabled={disabled}
            onClick={onToggleCarryHistory}
          >
            <span>关联记忆</span>
          </Button>
        </Tooltip>
      )}
    </>
  );
}

/** 从「创作资产库」选用素材弹窗（形象库 / 音频库 / 服饰库 / 道具库 / 场景库）。 */
export function CreativeAssetPickerModal({
  open,
  draft,
  creativeAssets,
  onChange,
  onClose,
}: {
  open: boolean;
  draft: ComposerCreativeDraft;
  creativeAssets: CreativeAssetsData;
  onChange: (next: ComposerCreativeDraft) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<CreativeHubSection>("characters");

  const toggleId = (
    field: "characterIds" | "voiceIds" | "assetIds",
    id: string,
    max: number,
  ) => {
    const prev = draft[field];
    if (prev.includes(id)) {
      onChange({ ...draft, [field]: prev.filter((x) => x !== id) });
    } else if (prev.length < max) {
      onChange({ ...draft, [field]: [...prev, id] });
    }
  };

  const counts: Record<CreativeHubSection, number> = {
    characters: creativeAssets.characters.length,
    voices: creativeAssets.voices.length,
    garments: creativeAssets.garments.length,
    props: creativeAssets.props.length,
    scenes: creativeAssets.scenes.length,
  };
  const totalSelected =
    draft.characterIds.length + draft.voiceIds.length + draft.assetIds.length;

  const currentAssetList =
    tab === "garments"
      ? creativeAssets.garments
      : tab === "props"
        ? creativeAssets.props
        : tab === "scenes"
          ? creativeAssets.scenes
          : [];

  return (
    <Modal
      open={open}
      width={680}
      title="从创作资产库选用素材"
      onCancel={onClose}
      footer={
        <div className="composer-picker-footer">
          <span className="composer-picker-summary">
            已选用 {totalSelected} 项素材（发送任务时自动附带参考图与描述编排进 Prompt）
          </span>
          <div style={{ display: "flex", gap: 8 }}>
            {totalSelected > 0 && (
              <Button
                size="small"
                onClick={() =>
                  onChange({
                    ...draft,
                    characterIds: [],
                    voiceIds: [],
                    assetIds: [],
                  })
                }
              >
                清空已选
              </Button>
            )}
            <Button size="small" type="primary" onClick={onClose}>
              确认选用
            </Button>
          </div>
        </div>
      }
    >
      <div className="composer-picker-body">
        <Segmented
          size="small"
          block
          value={tab}
          options={creativeHubSections.map((sec) => ({
            value: sec.key,
            label: `${sec.shortLabel}${counts[sec.key] > 0 ? ` (${counts[sec.key]})` : ""}`,
            icon: sec.icon,
          }))}
          onChange={(val) => setTab(val as CreativeHubSection)}
        />

        <div className="composer-picker-grid">
          {tab === "characters" &&
            (creativeAssets.characters.length ? (
              creativeAssets.characters.map((ch) => {
                const picked = draft.characterIds.includes(ch.id);
                const thumb =
                  ch.faceUrl || ch.frontUrl || ch.sideUrl || ch.backUrl;
                const views = [
                  ch.faceUrl,
                  ch.frontUrl,
                  ch.backUrl,
                  ch.sideUrl,
                ].filter(Boolean).length;
                return (
                  <button
                    key={ch.id}
                    type="button"
                    className={`composer-picker-card${picked ? " is-selected" : ""}`}
                    onClick={() => toggleId("characterIds", ch.id, 6)}
                  >
                    <div className="composer-picker-thumb">
                      {thumb ? (
                        <img src={thumb} alt={ch.name} />
                      ) : (
                        <UserOutlined />
                      )}
                    </div>
                    <div className="composer-picker-info">
                      <strong>{ch.name}</strong>
                      <small>
                        {views}/4 视图
                        {ch.voiceName ? ` · ${ch.voiceName}` : ""}
                      </small>
                      {ch.persona && <p>{ch.persona}</p>}
                    </div>
                    {picked && (
                      <span className="composer-picker-check">
                        <CheckOutlined />
                      </span>
                    )}
                  </button>
                );
              })
            ) : (
              <div className="composer-picker-empty">
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description="形象库暂无角色，可前往顶部「创作资产库」新建"
                />
              </div>
            ))}

          {tab === "voices" &&
            (creativeAssets.voices.length ? (
              creativeAssets.voices.map((voice) => {
                const picked = draft.voiceIds.includes(voice.id);
                return (
                  <button
                    key={voice.id}
                    type="button"
                    className={`composer-picker-card${picked ? " is-selected" : ""}`}
                    onClick={() => toggleId("voiceIds", voice.id, 4)}
                  >
                    <div className="composer-picker-thumb composer-picker-thumb--voice">
                      <AudioOutlined />
                    </div>
                    <div className="composer-picker-info">
                      <strong>{voice.name}</strong>
                      <small>模型：{voice.model}</small>
                    </div>
                    {picked && (
                      <span className="composer-picker-check">
                        <CheckOutlined />
                      </span>
                    )}
                  </button>
                );
              })
            ) : (
              <div className="composer-picker-empty">
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description="音频库暂无克隆音色"
                />
              </div>
            ))}

          {(tab === "garments" || tab === "props" || tab === "scenes") &&
            (currentAssetList.length ? (
              currentAssetList.map((asset) => {
                const picked = draft.assetIds.includes(asset.id);
                return (
                  <button
                    key={asset.id}
                    type="button"
                    className={`composer-picker-card${picked ? " is-selected" : ""}`}
                    onClick={() => toggleId("assetIds", asset.id, 12)}
                  >
                    <div className="composer-picker-thumb">
                      {asset.imageUrl ? (
                        <img src={asset.imageUrl} alt={asset.name} />
                      ) : tab === "garments" ? (
                        <SkinOutlined />
                      ) : tab === "props" ? (
                        <ToolOutlined />
                      ) : (
                        <EnvironmentOutlined />
                      )}
                    </div>
                    <div className="composer-picker-info">
                      <strong>{asset.name}</strong>
                      {asset.description && <p>{asset.description}</p>}
                    </div>
                    {picked && (
                      <span className="composer-picker-check">
                        <CheckOutlined />
                      </span>
                    )}
                  </button>
                );
              })
            ) : (
              <div className="composer-picker-empty">
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description="该分类暂无持久化素材，可前往顶部「创作资产库」新建"
                />
              </div>
            ))}
        </div>
      </div>
    </Modal>
  );
}
