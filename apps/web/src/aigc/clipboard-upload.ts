/**
 * AIGC 通用剪贴板复制粘贴上传工具：
 * - 支持从截图工具/浏览器直接复制的图片 Blob（自动生成带扩展名的可读文件名）
 * - 支持 Windows 资源管理器 Ctrl+C 复制的本地文件，并与 items/files 自动去重
 * - 通过模块级单实例 paste 监听器按「聚焦 > 悬停 > 默认兜底」路由给唯一目标，
 *   不干扰文本输入框的正常粘贴，也不会一次 Ctrl+V 重复上传到多个框。
 */
import { useEffect, useRef } from "react";

const MIME_TO_EXT: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "video/quicktime": ".mov",
  "audio/mpeg": ".mp3",
  "audio/mp3": ".mp3",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/mp4": ".m4a",
  "audio/x-m4a": ".m4a",
  "text/plain": ".txt",
  "application/json": ".json",
  "text/markdown": ".md",
  "text/csv": ".csv",
};

const EXT_TO_MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".txt": "text/plain",
  ".json": "application/json",
  ".md": "text/markdown",
  ".csv": "text/csv",
};

/** 校验单个文件是否符合 accept 规则（支持扩展名、MIME 及通配符 image/*）。 */
export function matchAccept(file: File, accept: string): boolean {
  const rules = String(accept || "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  if (!rules.length) return true;

  const mime = String(file.type || "").toLowerCase();
  const rawName = String(file.name || "").toLowerCase();
  const dotIdx = rawName.lastIndexOf(".");
  const fileExt = dotIdx >= 0 ? rawName.slice(dotIdx) : "";
  const inferredExt = fileExt || MIME_TO_EXT[mime] || "";
  const inferredMime = mime || EXT_TO_MIME[fileExt] || "";

  return rules.some((rule) => {
    if (rule.startsWith(".")) {
      if (inferredExt === rule) return true;
      if (rule === ".jpeg" && inferredExt === ".jpg") return true;
      if (rule === ".jpg" && inferredExt === ".jpeg") return true;
      return false;
    }
    if (rule.endsWith("/*")) {
      const prefix = rule.slice(0, -1);
      return inferredMime.startsWith(prefix);
    }
    return inferredMime === rule;
  });
}

/** 从剪贴板 DataTransfer 提取符合 accept 的文件列表（自动去重并补齐截图文件名）。 */
export function extractClipboardFiles(
  clipboardData: DataTransfer | null | undefined,
  accept: string,
): File[] {
  if (!clipboardData) return [];
  const rawFiles: File[] = [];
  const seen = new Set<string>();
  const stamp = Date.now();
  let seq = 0;

  const pushIfUnique = (file: File | null) => {
    if (!file || file.size <= 0) return;
    if (!matchAccept(file, accept)) return;
    const origName = String(file.name || "").trim();
    const key = `${origName || "__anon__"}:${file.size}:${file.type || ""}`;
    // 浏览器对截图 Blob 同时出现在 items 和 files 时，无名图片按 size+type 去重
    const anonKey =
      !origName || /^image\.(png|jpe?g|webp)$/i.test(origName)
        ? `__anon__:${file.size}:${file.type || ""}`
        : "";
    if (seen.has(key) || (anonKey && seen.has(anonKey))) return;
    seen.add(key);
    if (anonKey) seen.add(anonKey);

    let normalized = file;
    const hasExt = /\.[a-z0-9]{2,5}$/i.test(origName);
    if (!origName || !hasExt || /^image\.(png|jpe?g|webp)$/i.test(origName)) {
      seq += 1;
      const ext =
        MIME_TO_EXT[String(file.type || "").toLowerCase()] ||
        (origName.includes(".") ? origName.slice(origName.lastIndexOf(".")) : ".png");
      const safeName = `pasted-${stamp}-${seq}${ext}`;
      normalized = new File([file], safeName, {
        type: file.type || EXT_TO_MIME[ext.toLowerCase()] || "application/octet-stream",
        lastModified: file.lastModified || stamp,
      });
    }
    rawFiles.push(normalized);
  };

  const items = clipboardData.items;
  if (items && items.length > 0) {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item && item.kind === "file") {
        pushIfUnique(item.getAsFile());
      }
    }
  }

  const files = clipboardData.files;
  if (files && files.length > 0) {
    for (let i = 0; i < files.length; i++) {
      pushIfUnique(files[i]);
    }
  }

  return rawFiles;
}

/** 判断元素是否为可编辑文本控件（避免拦截用户的正常文本粘贴）。 */
export function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName?.toUpperCase?.() || "";
  if (tag === "TEXTAREA") return true;
  if (tag === "INPUT") {
    const type = String((el as HTMLInputElement).type || "text").toLowerCase();
    return !["file", "button", "submit", "reset", "checkbox", "radio", "color", "range"].includes(
      type,
    );
  }
  if ((el as HTMLElement).isContentEditable) return true;
  return Boolean(el.closest?.('[contenteditable="true"], [contenteditable=""]'));
}

export interface ClipboardPasteRegistration {
  id: number;
  accept: string;
  disabled: boolean;
  isHovered: boolean;
  isFocused: boolean;
  priority: "normal" | "fallback";
  onFiles: (files: File[]) => void;
}

const registry = new Map<number, ClipboardPasteRegistration>();
let nextRegId = 1;
let listenerAttached = false;

function handleGlobalPaste(event: ClipboardEvent) {
  if (event.defaultPrevented) return;
  const clipboard = event.clipboardData;
  if (!clipboard) return;
  const activeEl = typeof document !== "undefined" ? document.activeElement : null;
  const inEditable = isEditableElement(activeEl);

  const activeEntries = [...registry.values()].filter((entry) => !entry.disabled);
  if (!activeEntries.length) return;

  // 1. 聚焦的上传区最高优先级
  const focused = activeEntries.filter((entry) => entry.isFocused);
  // 2. 悬停的上传区次之
  const hovered = activeEntries.filter((entry) => entry.isHovered);
  // 3. 无聚焦/悬停且焦点不在文本输入框内时，使用 fallback 主上传区
  const fallbacks = inEditable
    ? []
    : activeEntries.filter((entry) => entry.priority === "fallback");

  const candidates: ClipboardPasteRegistration[] = [];
  if (focused.length) candidates.push(focused[focused.length - 1]);
  else if (hovered.length) candidates.push(hovered[hovered.length - 1]);
  else if (fallbacks.length) candidates.push(fallbacks[fallbacks.length - 1]);

  if (!candidates.length) return;

  // 仅当目标能实际提取出匹配文件时才阻止默认粘贴行为
  for (const target of candidates) {
    const matched = extractClipboardFiles(clipboard, target.accept);
    if (matched.length > 0) {
      // 如果用户在文本输入框里聚焦粘贴且目标仅是悬停，仅在剪贴板确实包含图片/文件时接管
      event.preventDefault();
      target.onFiles(matched);
      return;
    }
  }
}

function ensureGlobalListener() {
  if (listenerAttached || typeof window === "undefined") return;
  window.addEventListener("paste", handleGlobalPaste);
  listenerAttached = true;
}

function cleanupGlobalListenerIfIdle() {
  if (!listenerAttached || registry.size > 0 || typeof window === "undefined") return;
  window.removeEventListener("paste", handleGlobalPaste);
  listenerAttached = false;
}

/**
 * 订阅全局粘贴事件，按「聚焦 > 悬停 > fallback」路由给唯一上传区。
 */
export function useClipboardPasteUpload(options: {
  accept: string;
  disabled?: boolean;
  isHovered: boolean;
  isFocused: boolean;
  priority?: "normal" | "fallback";
  onFiles: (files: File[]) => void;
}) {
  const idRef = useRef<number>(0);
  const onFilesRef = useRef(options.onFiles);
  onFilesRef.current = options.onFiles;

  useEffect(() => {
    ensureGlobalListener();
    const id = nextRegId++;
    idRef.current = id;
    registry.set(id, {
      id,
      accept: options.accept,
      disabled: Boolean(options.disabled),
      isHovered: options.isHovered,
      isFocused: options.isFocused,
      priority: options.priority || "normal",
      onFiles: (files) => onFilesRef.current(files),
    });
    return () => {
      registry.delete(id);
      cleanupGlobalListenerIfIdle();
    };
  }, []);

  useEffect(() => {
    const entry = registry.get(idRef.current);
    if (!entry) return;
    entry.accept = options.accept;
    entry.disabled = Boolean(options.disabled);
    entry.isHovered = options.isHovered;
    entry.isFocused = options.isFocused;
    entry.priority = options.priority || "normal";
  }, [
    options.accept,
    options.disabled,
    options.isHovered,
    options.isFocused,
    options.priority,
  ]);
}
