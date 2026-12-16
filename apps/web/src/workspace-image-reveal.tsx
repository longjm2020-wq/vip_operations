import { useEffect, useRef } from "react";
import {
  getWorkspaceBackdropTheme,
  readWorkspaceBackdropId,
  subscribeWorkspaceBackdrop,
  type WorkspaceBackdropTheme,
} from "./workspace-backdrop-themes";

type Trace = {
  x: number;
  y: number;
  radius: number;
  angle: number;
  born: number;
  brush: number;
};
const lifetime = 1800;
const clamp = (value: number) => Math.max(0, Math.min(1, value));
const smooth = (value: number) => {
  const t = clamp(value);
  return t * t * (3 - 2 * t);
};
function noise(x: number, y: number, seed: number) {
  const hash = (a: number, b: number) => {
    let n = Math.imul(a, 374761393) ^ Math.imul(b, 668265263) ^ seed;
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
  };
  const ix = Math.floor(x),
    iy = Math.floor(y),
    fx = smooth(x - ix),
    fy = smooth(y - iy);
  const a = hash(ix, iy) * (1 - fx) + hash(ix + 1, iy) * fx;
  const b = hash(ix, iy + 1) * (1 - fx) + hash(ix + 1, iy + 1) * fx;
  return a * (1 - fy) + b * fy;
}

/** A small reusable alpha brush; the supplied photograph itself is unchanged. */
function cloudBrush(seed: number) {
  const brush = document.createElement("canvas");
  brush.width = brush.height = 192;
  const context = brush.getContext("2d")!;
  const pixels = context.createImageData(192, 192);
  for (let y = 0; y < 192; y++) {
    for (let x = 0; x < 192; x++) {
      const nx = (x - 96) / 96,
        ny = (y - 96) / 96;
      const angle = Math.atan2(ny, nx),
        radius = Math.hypot(nx, ny);
      const clouds =
        noise(x / 43, y / 43, seed) * 0.65 +
        noise(x / 18, y / 18, seed + 9) * 0.35;
      const edge =
        0.76 +
        Math.sin(angle * 3 + seed) * 0.09 +
        Math.sin(angle * 7 - seed) * 0.045 +
        (clouds - 0.5) * 0.18;
      const alpha = smooth((edge - radius) / 0.38) * (0.62 + clouds * 0.38);
      const offset = (y * 192 + x) * 4;
      pixels.data[offset] =
        pixels.data[offset + 1] =
        pixels.data[offset + 2] =
          255;
      pixels.data[offset + 3] = Math.round(alpha * 255);
    }
  }
  context.putImageData(pixels, 0, 0);
  return brush;
}

/**
 * 常驻微透航天背景 + 鼠标有机云雾聚光揭示。
 * 静止待命态下以低透明度微透显示航天背景（不至于纯黑），鼠标划过时在离屏层叠加高光探照灯。
 */
export function WorkspaceImageReveal() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current;
    const root = element?.closest<HTMLElement>(".personal-workspace");
    const stageShell =
      root?.closest<HTMLElement>(".workspace-stage-shell") || root;
    const stageContainer = root?.closest<HTMLElement>(".workspace-stage");
    const context = element?.getContext("2d");
    if (!element || !root || !stageShell || !context) return;
    const pointer = matchMedia("(any-hover: hover) and (any-pointer: fine)");
    const photo = new Image();
    photo.decoding = "async";
    const backdrop = document.createElement("canvas");
    const backdropContext = backdrop.getContext("2d");
    const spotlight = document.createElement("canvas");
    const spotlightContext = spotlight.getContext("2d");
    if (!backdropContext || !spotlightContext) return;
    let activeTheme: WorkspaceBackdropTheme = getWorkspaceBackdropTheme(
      readWorkspaceBackdropId(),
    );
    let brushes: HTMLCanvasElement[] = [];
    let traces: Trace[] = [];
    let frame = 0,
      paintedAt = 0,
      width = 0,
      height = 0,
      dpr = 1;
    let ready = false,
      requestedSrc = "",
      failed = false,
      disposed = false,
      visible = true;
    let last: { x: number; y: number; time: number } | undefined;
    const prepareBackdrop = () => {
      if (!ready || !width || !height) return;
      backdrop.width = element.width;
      backdrop.height = element.height;
      backdropContext.setTransform(dpr, 0, 0, dpr, 0, 0);
      backdropContext.clearRect(0, 0, width, height);
      const sourceWidth = photo.naturalWidth;
      const sourceHeight = photo.naturalHeight;
      if (!sourceWidth || !sourceHeight) return;
      // 采用与全视口底层背景完全一致的视口居中 cover 坐标系，保证主舞台与磨砂侧栏/顶栏像素级无缝衔接
      const viewportWidth = Math.max(width, window.innerWidth || width);
      const viewportHeight = Math.max(height, window.innerHeight || height);
      const scale = Math.max(
        viewportWidth / sourceWidth,
        viewportHeight / sourceHeight,
      );
      const imageWidth = sourceWidth * scale;
      const imageHeight = sourceHeight * scale;
      const rect = root.getBoundingClientRect();
      const left = (viewportWidth - imageWidth) / 2 - rect.left;
      const top = (viewportHeight - imageHeight) / 2 - rect.top;
      backdropContext.drawImage(photo, left, top, imageWidth, imageHeight);
    };
    const blocked =
      "button,a,input,textarea,select,summary,[contenteditable=true],[role=dialog],.assistant-compose,.assistant-bubble,.assistant-message,.team-execution-rail,.personal-workspace-panel,.workspace-world-controls";
    /** 是否允许渲染常驻微透工作台背景（动态实时画布由 WorkspaceShellBackdrop 直接负责交互，不叠加静态聚光）。 */
    const canShowBackdrop = () =>
      activeTheme.kind !== "dynamic" &&
      !document.hidden &&
      visible &&
      (!root.dataset.hologramPresence ||
        root.dataset.hologramPresence === "closed");
    /** 当前工作台场景是否允许触发鼠标云雾聚光探照灯（首页与对话页空白处均支持）。 */
    const canSpotlight = () => {
      if (
        !canShowBackdrop() ||
        !pointer.matches ||
        root.dataset.worldDragging === "true" ||
        root.dataset.nestDragging === "true"
      ) {
        return false;
      }
      const stage = stageContainer?.dataset.stage;
      return !stage || stage === "ambient" || stage === "chat";
    };
    const ensurePhotoLoaded = () => {
      if (failed || disposed || !canShowBackdrop()) return;
      if (requestedSrc === activeTheme.src) return;
      requestedSrc = activeTheme.src;
      ready = false;
      element.dataset.state = "loading";
      element.dataset.theme = activeTheme.id;
      photo.src = activeTheme.src;
    };
    const drawAmbientLayer = () => {
      // 常驻底图已由全视口 WorkspaceShellBackdrop 统一渲染，此处仅清空为透明画布并保留 dpr 坐标系供鼠标聚光层叠加
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      context.clearRect(0, 0, width, height);
    };
    const clear = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      traces = [];
      last = undefined;
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, element.width, element.height);
      element.dataset.state = canShowBackdrop() ? "idle" : "hidden";
    };
    /** 仅重置鼠标聚光轨迹，同时保持常驻微透航天底图不闪黑。 */
    const resetSpotlight = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      traces = [];
      last = undefined;
      if (!canShowBackdrop()) {
        clear();
        return;
      }
      if (ready && width && height) {
        drawAmbientLayer();
        element.dataset.state = "ambient";
      } else {
        ensurePhotoLoaded();
      }
    };
    const paint = (now: number) => {
      frame = 0;
      if (!canShowBackdrop()) {
        clear();
        return;
      }
      if (!ready || !width || !height) return;
      if (now - paintedAt < 1000 / 30) {
        schedule();
        return;
      }
      paintedAt = now;
      traces = canSpotlight()
        ? traces.filter((trace) => now - trace.born < lifetime)
        : [];
      // 第 1 层：始终绘制常驻微透航天底图
      drawAmbientLayer();
      if (!traces.length) {
        element.dataset.state = "ambient";
        return;
      }
      // 第 2 层：在独立离屏画布绘制有机云雾聚光，再用 source-in 揭示高光航天细节并叠加回主画布
      element.dataset.state = "revealing";
      spotlightContext.setTransform(dpr, 0, 0, dpr, 0, 0);
      spotlightContext.clearRect(0, 0, width, height);
      spotlightContext.globalCompositeOperation = "source-over";
      traces.forEach((trace) => {
        const age = now - trace.born;
        const fade =
          smooth(age / 150) * (1 - smooth((age - 380) / (lifetime - 380)));
        spotlightContext.save();
        spotlightContext.translate(trace.x, trace.y);
        spotlightContext.rotate(trace.angle);
        spotlightContext.globalAlpha = fade * 0.85;
        spotlightContext.drawImage(
          brushes[trace.brush],
          -trace.radius,
          -trace.radius * 0.78,
          trace.radius * 2,
          trace.radius * 1.56,
        );
        spotlightContext.restore();
      });
      // The full-coverage backdrop stays fixed; only the local mask moves.
      spotlightContext.globalCompositeOperation = "source-in";
      spotlightContext.globalAlpha = 0.82;
      spotlightContext.drawImage(backdrop, 0, 0, width, height);
      spotlightContext.globalCompositeOperation = "source-over";
      spotlightContext.globalAlpha = 1;

      context.globalCompositeOperation = "source-over";
      context.globalAlpha = 0.86;
      context.drawImage(spotlight, 0, 0, width, height);
      context.globalAlpha = 1;
      schedule();
    };
    const schedule = () => {
      if (!frame && !disposed && ready && canShowBackdrop())
        frame = requestAnimationFrame(paint);
    };
    const syncState = () => {
      if (!canShowBackdrop()) {
        clear();
        return;
      }
      ensurePhotoLoaded();
      if (!ready || !width || !height) return;
      if (!canSpotlight()) {
        resetSpotlight();
        return;
      }
      if (traces.length) {
        schedule();
      } else {
        drawAmbientLayer();
        element.dataset.state = "ambient";
      }
    };
    photo.onload = () => {
      if (disposed) return;
      ready = true;
      if (!brushes.length) {
        brushes = [cloudBrush(11), cloudBrush(37), cloudBrush(79)];
      }
      prepareBackdrop();
      syncState();
    };
    const unsubscribeTheme = subscribeWorkspaceBackdrop((nextId) => {
      const nextTheme = getWorkspaceBackdropTheme(nextId);
      if (
        nextTheme.id === activeTheme.id &&
        nextTheme.src === activeTheme.src
      ) {
        return;
      }
      activeTheme = nextTheme;
      failed = false;
      ready = false;
      requestedSrc = "";
      traces = [];
      last = undefined;
      syncState();
    });
    photo.onerror = () => {
      failed = true;
      clear();
      element.dataset.state = "error";
    };
    const leave = () => {
      last = undefined;
      if (!traces.length) return;
      const now = performance.now();
      traces.forEach((trace) => {
        trace.born = Math.min(trace.born, now - lifetime + 350);
      });
      schedule();
    };
    const move = (event: PointerEvent) => {
      if (
        !canSpotlight() ||
        event.pointerType === "touch" ||
        event.buttons ||
        failed
      )
        return;
      if (event.target instanceof Element && event.target.closest(blocked)) {
        leave();
        return;
      }
      const bounds = root.getBoundingClientRect();
      const x = event.clientX - bounds.left,
        y = event.clientY - bounds.top,
        now = performance.now();
      if (x < 0 || y < 0 || x > width || y > height) {
        leave();
        return;
      }
      ensurePhotoLoaded();
      const distance = last ? Math.hypot(x - last.x, y - last.y) : 0;
      if (last && distance < 16 && now - last.time < 85) return;
      const radius = Math.max(150, Math.min(245, width * 0.15));
      traces.push({
        x,
        y,
        radius: radius * (0.94 + Math.min(0.15, distance / 500)),
        angle: last ? Math.atan2(y - last.y, x - last.x) * 0.18 : -0.18,
        born: now,
        brush: Math.floor(now / 95) % 3,
      });
      traces = traces.slice(-4);
      last = { x, y, time: now };
      schedule();
    };
    const measure = () => {
      width = root.clientWidth;
      height = root.clientHeight;
      dpr = Math.min(1.5, devicePixelRatio || 1);
      element.width = Math.max(1, Math.round(width * dpr));
      element.height = Math.max(1, Math.round(height * dpr));
      spotlight.width = element.width;
      spotlight.height = element.height;
      prepareBackdrop();
      resetSpotlight();
    };
    const resize = new ResizeObserver(measure);
    resize.observe(root);
    const presence = new MutationObserver(() => {
      syncState();
    });
    presence.observe(root, {
      attributes: true,
      attributeFilter: [
        "data-scene-presence",
        "data-hologram-presence",
        "data-world-dragging",
        "data-nest-dragging",
      ],
    });
    const stageObserver = stageContainer
      ? new MutationObserver(() => {
          syncState();
        })
      : null;
    if (stageContainer && stageObserver) {
      stageObserver.observe(stageContainer, {
        attributes: true,
        attributeFilter: ["data-stage"],
      });
    }
    const intersection = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      syncState();
    });
    intersection.observe(root);
    const focus = (event: FocusEvent) => {
      if (event.target instanceof Element && event.target.closest(blocked))
        leave();
    };
    stageShell.addEventListener("pointermove", move, { passive: true });
    stageShell.addEventListener("pointerleave", leave, { passive: true });
    stageShell.addEventListener("pointercancel", resetSpotlight, {
      passive: true,
    });
    stageShell.addEventListener("focusin", focus);
    window.addEventListener("resize", measure, { passive: true });
    document.addEventListener("visibilitychange", syncState);
    pointer.addEventListener("change", syncState);
    measure();
    return () => {
      disposed = true;
      unsubscribeTheme();
      cancelAnimationFrame(frame);
      photo.onload = photo.onerror = null;
      resize.disconnect();
      presence.disconnect();
      stageObserver?.disconnect();
      intersection.disconnect();
      stageShell.removeEventListener("pointermove", move);
      stageShell.removeEventListener("pointerleave", leave);
      stageShell.removeEventListener("pointercancel", resetSpotlight);
      stageShell.removeEventListener("focusin", focus);
      window.removeEventListener("resize", measure);
      document.removeEventListener("visibilitychange", syncState);
      pointer.removeEventListener("change", syncState);
    };
  }, []);
  return (
    <canvas
      ref={canvas}
      className="workspace-image-reveal"
      data-state="idle"
      aria-hidden="true"
    />
  );
}
