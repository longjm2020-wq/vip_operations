import { useEffect, useRef } from "react";
import { drawRippleTide } from "./workspace-ripple-tide";
import {
  RIPPLE_LIFETIME_MS,
  RIPPLE_WAVE_SPEED,
  appendSmoothPolylineToPath,
  pruneRippleImpulses,
  baseTerrainHeight,
  sampleRippleDisturbance,
  traceContourPolylines,
  type PointerFocus,
  type RippleImpulse,
} from "./workspace-ripple-field";

const CONTOUR_LEVELS = [
  -0.92, -0.81, -0.7, -0.59, -0.48, -0.37, -0.26, -0.15, -0.04, 0.07, 0.18,
  0.29, 0.4, 0.51, 0.62, 0.73, 0.84, 0.95, 1.06, 1.17,
];
const MAX_IMPULSES = 10;
/** 光丝曲面与前景等高线从同一帧水波网格取样。 */
export function WorkspaceRippleBackdrop() {
  const warpCanvasRef = useRef<HTMLCanvasElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const warpCanvas = warpCanvasRef.current;
    const canvas = canvasRef.current;
    if (!warpCanvas || !canvas) return;
    const ctx = canvas.getContext("2d");
    const tideCtx = warpCanvas.getContext("2d");
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const bloom = document.createElement("canvas").getContext("2d");
    const glowLayer = document.createElement("canvas");
    const glowCtx = glowLayer.getContext("2d");
    const maskLayer = document.createElement("canvas");
    const maskCtx = maskLayer.getContext("2d");
    if (!ctx || !tideCtx || !bloom || !glowCtx || !maskCtx) return;

    let width = 0;
    let height = 0;
    let dpr = 1;
    let cols = 0;
    let rows = 0;
    let stepX = 18;
    let stepY = 18;
    let heights = new Float32Array(0);
    let disturbance = new Float32Array(0);
    let baseGradient: CanvasGradient | null = null;
    let glowGradient: CanvasGradient | null = null;
    let frame = 0;
    let lastPaintAt = 0;
    let disposed = false;
    let isLight = document.documentElement.dataset.theme === "light";

    const targetPointer = { x: -9999, y: -9999, inside: false, lastMoveAt: 0 };
    const pointer: PointerFocus = { x: -9999, y: -9999, active: 0 };
    let impulses: RippleImpulse[] = [];
    let lastSpawn: { x: number; y: number; at: number } | null = null;

    const rebuildBaseLayer = () => {
      if (!width || !height) return;
      glowLayer.width = canvas.width;
      glowLayer.height = canvas.height;
      maskLayer.width = canvas.width;
      maskLayer.height = canvas.height;

      baseGradient = ctx.createLinearGradient(0, height, width, 0);
      glowGradient = glowCtx.createLinearGradient(0, height, width, 0);
      const colors = isLight
        ? ["#067e7a", "#596b90", "#af623e"]
        : ["#50cfbd", "#989aca", "#f0b481"];
      const highlights = isLight
        ? ["#047d73", "#485aa5", "#b15b20"]
        : ["#8effe5", "#cedafa", "#ffdc9f"];
      for (let i = 0; i < 3; i++) {
        baseGradient.addColorStop(i / 2, colors[i]);
        glowGradient.addColorStop(i / 2, highlights[i]);
      }
    };

    const resize = () => {
      width = Math.max(1, window.innerWidth || canvas.clientWidth || 1280);
      height = Math.max(1, window.innerHeight || canvas.clientHeight || 720);
      dpr = Math.min(1.5, window.devicePixelRatio || 1);
      const pxW = Math.round(width * dpr);
      const pxH = Math.round(height * dpr);
      bloom.canvas.width = Math.ceil(width / 22);
      bloom.canvas.height = Math.ceil(height / 22);
      warpCanvas.width = pxW;
      warpCanvas.height = pxH;
      warpCanvas.style.width = `${width}px`;
      warpCanvas.style.height = `${height}px`;
      canvas.width = pxW;
      canvas.height = pxH;

      // ~17px 精细拓扑网格，兼顾超丝滑曲率与极速帧率
      const targetCell = Math.max(
        15,
        Math.min(20, Math.hypot(width, height) / 92),
      );
      cols = Math.max(36, Math.min(92, Math.ceil(width / targetCell)));
      rows = Math.max(22, Math.min(58, Math.ceil(height / targetCell)));
      stepX = width / cols;
      stepY = height / rows;

      const totalPoints = (cols + 1) * (rows + 1);
      if (heights.length !== totalPoints) {
        heights = new Float32Array(totalPoints);
        disturbance = new Float32Array(totalPoints);
      }
      rebuildBaseLayer();
      render(performance.now(), true);
    };

    const render = (now: number, force = false) => {
      if (force && frame) cancelAnimationFrame(frame);
      frame = 0;
      if (disposed || document.hidden || !width || !height) return;

      if (motion.matches) now = 0;
      const interactive = pointer.active > 0.015 || impulses.length > 0;
      const minInterval = interactive ? 1000 / 55 : 1000 / 24;
      if (!force && now - lastPaintAt < minInterval) {
        schedule();
        return;
      }
      lastPaintAt = now;

      const idleMs = now - targetPointer.lastMoveAt;
      const desiredActive =
        targetPointer.inside && idleMs < 2000
          ? Math.max(0, 1 - Math.max(0, idleMs - 750) / 1250)
          : 0;
      if (targetPointer.inside) {
        if (pointer.x < -1000) {
          pointer.x = targetPointer.x;
          pointer.y = targetPointer.y;
        } else {
          pointer.x += (targetPointer.x - pointer.x) * 0.2;
          pointer.y += (targetPointer.y - pointer.y) * 0.2;
        }
      }
      pointer.active +=
        (desiredActive - pointer.active) *
        (desiredActive > pointer.active ? 0.18 : 0.075);
      if (pointer.active < 0.004) pointer.active = 0;

      impulses = pruneRippleImpulses(impulses, now, MAX_IMPULSES);

      const stride = cols + 1;
      for (let gy = 0; gy <= rows; gy++) {
        const py = gy * stepY;
        const rowOffset = gy * stride;
        for (let gx = 0; gx <= cols; gx++) {
          const px = gx * stepX;
          const offset = rowOffset + gx;
          const wave = sampleRippleDisturbance(px, py, now, pointer, impulses);
          disturbance[offset] = wave;
          heights[offset] =
            baseTerrainHeight(px, py, width, height, now * 0.001) + wave;
        }
      }

      tideCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawRippleTide(
        tideCtx,
        bloom,
        width,
        height,
        { cols, rows, heights, disturbance },
        now * 0.001,
        isLight,
      );
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // 鼠标邻近柔和环境水光晕
      if (pointer.active > 0.015) {
        const halo = ctx.createRadialGradient(
          pointer.x,
          pointer.y,
          0,
          pointer.x,
          pointer.y,
          280,
        );
        halo.addColorStop(
          0,
          isLight
            ? `rgba(47, 112, 227, ${(0.055 * pointer.active).toFixed(3)})`
            : `rgba(119, 244, 206, ${(0.075 * pointer.active).toFixed(3)})`,
        );
        halo.addColorStop(
          0.55,
          isLight
            ? `rgba(56, 174, 206, ${(0.025 * pointer.active).toFixed(3)})`
            : `rgba(182, 162, 230, ${(0.032 * pointer.active).toFixed(3)})`,
        );
        halo.addColorStop(
          1,
          isLight ? "rgba(244, 248, 254, 0)" : "rgba(8, 18, 32, 0)",
        );
        ctx.fillStyle = halo;
        ctx.fillRect(pointer.x - 280, pointer.y - 280, 560, 560);
      }

      // 第 2 层：拓扑提取完整连续等高线，合批为主次两条 Path2D
      const minorPath = new Path2D();
      const majorPath = new Path2D();

      for (let li = 0; li < CONTOUR_LEVELS.length; li++) {
        const polylines = traceContourPolylines(
          heights,
          cols,
          rows,
          stepX,
          stepY,
          CONTOUR_LEVELS[li],
        );
        const target = li % 4 === 1 ? majorPath : minorPath;
        for (let pi = 0; pi < polylines.length; pi++) {
          appendSmoothPolylineToPath(target, polylines[pi]);
        }
      }

      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.strokeStyle = baseGradient || "#4ca6d8";

      ctx.globalAlpha = isLight ? 0.09 : 0.115;
      ctx.lineWidth = 0.85;
      ctx.stroke(minorPath);

      ctx.globalAlpha = isLight ? 0.14 : 0.19;
      ctx.lineWidth = 1.25;
      ctx.stroke(majorPath);
      ctx.globalAlpha = 1;

      // 第 3 层：离屏完整高光路径 + 连续径向渐变遮罩（绝不截取片段，过渡如丝绒般平滑无断层）
      if (interactive) {
        glowCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        glowCtx.clearRect(0, 0, width, height);
        glowCtx.globalCompositeOperation = "source-over";
        glowCtx.lineCap = "round";
        glowCtx.lineJoin = "round";
        glowCtx.strokeStyle = glowGradient || (isLight ? "#2F70E3" : "#75ecf7");

        glowCtx.globalAlpha = isLight ? 0.42 : 0.72;
        glowCtx.lineWidth = 1.15;
        glowCtx.stroke(minorPath);

        glowCtx.globalAlpha = isLight ? 0.62 : 1;
        glowCtx.lineWidth = 1.45;
        glowCtx.stroke(majorPath);

        // 在 maskLayer 上绘制连续平滑的高斯遮罩（指针光斑 + 各水波扩散圆环）
        maskCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        maskCtx.clearRect(0, 0, width, height);
        maskCtx.globalCompositeOperation = "lighter";

        if (pointer.active > 0.01) {
          const r = 270;
          const pGrad = maskCtx.createRadialGradient(
            pointer.x,
            pointer.y,
            0,
            pointer.x,
            pointer.y,
            r,
          );
          pGrad.addColorStop(
            0,
            `rgba(255, 255, 255, ${(0.68 * pointer.active).toFixed(3)})`,
          );
          pGrad.addColorStop(
            0.45,
            `rgba(255, 255, 255, ${(0.32 * pointer.active).toFixed(3)})`,
          );
          pGrad.addColorStop(1, "rgba(255, 255, 255, 0)");
          maskCtx.fillStyle = pGrad;
          maskCtx.fillRect(pointer.x - r, pointer.y - r, r * 2, r * 2);
        }

        for (let i = 0; i < impulses.length; i++) {
          const impulse = impulses[i];
          const ageMs = now - impulse.born;
          if (ageMs < 0 || ageMs >= RIPPLE_LIFETIME_MS) continue;
          const ageSec = ageMs * 0.001;
          const waveFront = ageSec * RIPPLE_WAVE_SPEED;
          const bandWidth = 84 + ageSec * 28;
          const outer = waveFront + bandWidth * 1.45;
          const inner = Math.max(0, waveFront - bandWidth * 1.45);
          const attack = Math.min(1, ageMs / 160);
          const decay =
            Math.exp(-1.15 * ageSec) * (1 - ageMs / RIPPLE_LIFETIME_MS);
          const peakAlpha = Math.min(
            0.58,
            0.46 * impulse.strength * attack * decay,
          );
          if (peakAlpha < 0.01) continue;

          const rGrad = maskCtx.createRadialGradient(
            impulse.x,
            impulse.y,
            inner,
            impulse.x,
            impulse.y,
            outer,
          );
          const midStop =
            outer > inner
              ? Math.max(
                  0.05,
                  Math.min(0.95, (waveFront - inner) / (outer - inner)),
                )
              : 0.5;
          rGrad.addColorStop(0, "rgba(255, 255, 255, 0)");
          rGrad.addColorStop(
            midStop,
            `rgba(255, 255, 255, ${peakAlpha.toFixed(3)})`,
          );
          rGrad.addColorStop(1, "rgba(255, 255, 255, 0)");
          maskCtx.fillStyle = rGrad;
          maskCtx.fillRect(
            impulse.x - outer,
            impulse.y - outer,
            outer * 2,
            outer * 2,
          );
        }

        maskCtx.globalCompositeOperation = "source-over";

        // 用连续渐变遮罩裁切高光层并合成回主画布
        glowCtx.setTransform(1, 0, 0, 1, 0, 0);
        glowCtx.globalCompositeOperation = "destination-in";
        glowCtx.globalAlpha = 1;
        glowCtx.drawImage(maskLayer, 0, 0);

        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(glowLayer, 0, 0);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }

      schedule();
    };

    const schedule = () => {
      if (!frame && !disposed && !document.hidden && !motion.matches) {
        frame = requestAnimationFrame((ts) => render(ts));
      }
    };

    const spawnImpulse = (
      x: number,
      y: number,
      strength: number,
      now: number,
    ) => {
      impulses.push({ x, y, born: now, strength });
      if (impulses.length > MAX_IMPULSES) {
        impulses = impulses.slice(-MAX_IMPULSES);
      }
      lastSpawn = { x, y, at: now };
    };

    const onPointerMove = (event: PointerEvent) => {
      if (motion.matches || event.pointerType === "touch") return;
      const now = performance.now();
      const x = event.clientX;
      const y = event.clientY;
      targetPointer.x = x;
      targetPointer.y = y;
      targetPointer.inside = true;
      targetPointer.lastMoveAt = now;

      if (!lastSpawn) {
        spawnImpulse(x, y, 0.85, now);
      } else {
        const dist = Math.hypot(x - lastSpawn.x, y - lastSpawn.y);
        const dt = now - lastSpawn.at;
        if (dist >= 32 && dt >= 52) {
          const speedBoost = Math.min(
            1.22,
            0.72 + dist / Math.max(48, dt * 1.6),
          );
          spawnImpulse(x, y, speedBoost, now);
        }
      }
      schedule();
    };

    const onPointerDown = (event: PointerEvent) => {
      if (motion.matches) return;
      const now = performance.now();
      targetPointer.x = event.clientX;
      targetPointer.y = event.clientY;
      targetPointer.inside = true;
      targetPointer.lastMoveAt = now;
      spawnImpulse(event.clientX, event.clientY, 1.3, now);
      schedule();
    };

    const onPointerLeave = () => {
      targetPointer.inside = false;
    };

    const onVisibility = () => {
      if (document.hidden) {
        if (frame) {
          cancelAnimationFrame(frame);
          frame = 0;
        }
      } else {
        lastPaintAt = 0;
        render(performance.now(), true);
      }
    };

    const onMotionChange = () => {
      pointer.active = 0;
      targetPointer.inside = false;
      impulses = [];
      lastSpawn = null;
      render(performance.now(), true);
    };
    motion.addEventListener("change", onMotionChange);

    const themeObserver = new MutationObserver(() => {
      const nextLight = document.documentElement.dataset.theme === "light";
      if (nextLight === isLight) return;
      isLight = nextLight;
      rebuildBaseLayer();
      lastPaintAt = 0;
      render(performance.now(), true);
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });

    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerdown", onPointerDown, { passive: true });
    document.addEventListener("mouseleave", onPointerLeave, { passive: true });
    window.addEventListener("blur", onPointerLeave, { passive: true });
    window.addEventListener("resize", resize, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);

    resize();

    return () => {
      disposed = true;
      if (frame) cancelAnimationFrame(frame);
      themeObserver.disconnect();
      motion.removeEventListener("change", onMotionChange);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("mouseleave", onPointerLeave);
      window.removeEventListener("blur", onPointerLeave);
      window.removeEventListener("resize", resize);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  return (
    <>
      <canvas
        ref={warpCanvasRef}
        className="workspace-future-backdrop-canvas"
        data-warp-canvas="ripple"
        aria-hidden="true"
      />
      <canvas
        ref={canvasRef}
        className="workspace-future-backdrop-canvas"
        data-ripple-canvas="true"
        aria-hidden="true"
      />
    </>
  );
}
