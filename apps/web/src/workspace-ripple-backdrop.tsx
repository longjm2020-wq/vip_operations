import { useEffect, useRef } from "react";
import {
  buildContourRings,
  displaceContourVertex,
  pruneRippleImpulses,
  type ContourRing,
  type PointerFocus,
  type RippleImpulse,
} from "./workspace-ripple-field";

const MAX_IMPULSES = 10;

/**
 * 全视口等高线水波动态背景画布：
 * 采用 4 组致密有机地形等高线曲线族 + 二次贝塞尔平滑连线，
 * 还原深海作战图的细腻等高线与微格底纹，并随鼠标滑过如丝绸水面般实时起伏、荡开扩散涟漪并点亮波前微光。
 */
export function WorkspaceRippleBackdrop() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const baseLayer = document.createElement("canvas");
    const baseCtx = baseLayer.getContext("2d");
    if (!baseCtx) return;

    let width = 0;
    let height = 0;
    let dpr = 1;
    let rings: ContourRing[] = [];
    let frame = 0;
    let lastPaintAt = 0;
    let disposed = false;

    // 预分配每条闭合曲线的临时顶点缓冲，避免渲染循环反复产生垃圾回收压力
    let workX = new Float32Array(96);
    let workY = new Float32Array(96);
    let workE = new Float32Array(96);

    const targetPointer = { x: -9999, y: -9999, inside: false, lastMoveAt: 0 };
    const pointer: PointerFocus = { x: -9999, y: -9999, active: 0 };
    let impulses: RippleImpulse[] = [];
    let lastSpawn: { x: number; y: number; at: number } | null = null;

    /** 离屏缓存深海暗蓝底色、双环境暗雾与 32px 制图微网格（仅在视口尺寸变化时绘制一次）。 */
    const rebuildBaseLayer = () => {
      if (!width || !height) return;
      baseLayer.width = canvas.width;
      baseLayer.height = canvas.height;
      baseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      baseCtx.clearRect(0, 0, width, height);

      baseCtx.fillStyle = "#081220";
      baseCtx.fillRect(0, 0, width, height);

      // 左下青碧与右上深蓝柔光，还原作战地图的深海层次
      const leftGlow = baseCtx.createRadialGradient(
        width * 0.18,
        height * 0.65,
        0,
        width * 0.18,
        height * 0.65,
        Math.max(width, height) * 0.52,
      );
      leftGlow.addColorStop(0, "rgba(13, 69, 75, 0.45)");
      leftGlow.addColorStop(1, "rgba(8, 18, 32, 0)");
      baseCtx.fillStyle = leftGlow;
      baseCtx.fillRect(0, 0, width, height);

      const rightGlow = baseCtx.createRadialGradient(
        width * 0.82,
        height * 0.2,
        0,
        width * 0.82,
        height * 0.2,
        Math.max(width, height) * 0.56,
      );
      rightGlow.addColorStop(0, "rgba(23, 55, 97, 0.52)");
      rightGlow.addColorStop(1, "rgba(8, 18, 32, 0)");
      baseCtx.fillStyle = rightGlow;
      baseCtx.fillRect(0, 0, width, height);

      // 32px 极细制图坐标微网格
      const gridGap = 32;
      baseCtx.strokeStyle = "rgba(98, 146, 198, 0.06)";
      baseCtx.lineWidth = 1;
      baseCtx.beginPath();
      for (let gx = 0.5; gx < width; gx += gridGap) {
        baseCtx.moveTo(gx, 0);
        baseCtx.lineTo(gx, height);
      }
      for (let gy = 0.5; gy < height; gy += gridGap) {
        baseCtx.moveTo(0, gy);
        baseCtx.lineTo(width, gy);
      }
      baseCtx.stroke();
    };

    const resize = () => {
      width = Math.max(1, window.innerWidth || canvas.clientWidth || 1280);
      height = Math.max(1, window.innerHeight || canvas.clientHeight || 720);
      dpr = Math.min(1.5, window.devicePixelRatio || 1);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);

      const segments = width >= 1200 ? 84 : 64;
      rings = buildContourRings(width, height, segments);
      if (workX.length < segments) {
        workX = new Float32Array(segments);
        workY = new Float32Array(segments);
        workE = new Float32Array(segments);
      }
      rebuildBaseLayer();
      render(performance.now(), true);
    };

    const render = (now: number, force = false) => {
      frame = 0;
      if (disposed || document.hidden || !width || !height) return;

      const interactive = pointer.active > 0.015 || impulses.length > 0;
      const minInterval = interactive ? 1000 / 55 : 1000 / 24;
      if (!force && now - lastPaintAt < minInterval) {
        schedule();
        return;
      }
      lastPaintAt = now;

      // 指针平滑阻尼追踪：静止 1.8 秒后缓慢复原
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

      // 铺入缓存深海底色与网格
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(baseLayer, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // 鼠标邻近极柔和青蓝水波暗晕
      if (pointer.active > 0.015) {
        const halo = ctx.createRadialGradient(
          pointer.x,
          pointer.y,
          0,
          pointer.x,
          pointer.y,
          250,
        );
        halo.addColorStop(
          0,
          `rgba(86, 212, 232, ${(0.085 * pointer.active).toFixed(3)})`,
        );
        halo.addColorStop(
          0.55,
          `rgba(72, 146, 228, ${(0.036 * pointer.active).toFixed(3)})`,
        );
        halo.addColorStop(1, "rgba(8, 18, 32, 0)");
        ctx.fillStyle = halo;
        ctx.fillRect(pointer.x - 250, pointer.y - 250, 500, 500);
      }

      // 合并柔和流光路径（低/高双阶羽化），消除硬切边界
      const cyanMinor = new Path2D();
      const cyanMajor = new Path2D();
      const blueMinor = new Path2D();
      const blueMajor = new Path2D();
      const litSoft = new Path2D();
      const litPeak = new Path2D();

      const margin = 80;
      for (let ri = 0; ri < rings.length; ri++) {
        const ring = rings[ri];
        const pts = ring.points;
        const count = pts.length;
        let visibleInViewport = false;

        for (let i = 0; i < count; i++) {
          const d = displaceContourVertex(pts[i], now, pointer, impulses);
          workX[i] = d.x;
          workY[i] = d.y;
          workE[i] = d.energy;
          if (
            !visibleInViewport &&
            d.x >= -margin &&
            d.x <= width + margin &&
            d.y >= -margin &&
            d.y <= height + margin
          ) {
            visibleInViewport = true;
          }
        }
        if (!visibleInViewport) continue;

        // 簇 1（右上）偏星蓝 #669aff，簇 0（左下）与簇 2（右下）偏青碧 #39b9c9
        const isBlue = ring.clusterIndex === 1;
        const target = isBlue
          ? ring.major
            ? blueMajor
            : blueMinor
          : ring.major
            ? cyanMajor
            : cyanMinor;

        // 二次贝塞尔中点闭合绘制：彻底零折角、零锯齿，丝绸般圆润顺滑
        const lastX = workX[count - 1];
        const lastY = workY[count - 1];
        let midX = (lastX + workX[0]) * 0.5;
        let midY = (lastY + workY[0]) * 0.5;
        target.moveTo(midX, midY);

        for (let i = 0; i < count; i++) {
          const next = i + 1 < count ? i + 1 : 0;
          const nx = (workX[i] + workX[next]) * 0.5;
          const ny = (workY[i] + workY[next]) * 0.5;
          target.quadraticCurveTo(workX[i], workY[i], nx, ny);

          if (interactive && workE[i] > 0.08) {
            litSoft.moveTo(midX, midY);
            litSoft.quadraticCurveTo(workX[i], workY[i], nx, ny);
            if (workE[i] > 0.34) {
              litPeak.moveTo(midX, midY);
              litPeak.quadraticCurveTo(workX[i], workY[i], nx, ny);
            }
          }
          midX = nx;
          midY = ny;
        }
      }

      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      // 青碧等高线（次线 + 主线）
      ctx.strokeStyle = "#39b9c9";
      ctx.globalAlpha = 0.14;
      ctx.lineWidth = 0.75;
      ctx.stroke(cyanMinor);

      ctx.globalAlpha = 0.24;
      ctx.lineWidth = 1.15;
      ctx.stroke(cyanMajor);

      // 星蓝等高线（次线 + 主线）
      ctx.strokeStyle = "#669aff";
      ctx.globalAlpha = 0.14;
      ctx.lineWidth = 0.75;
      ctx.stroke(blueMinor);

      ctx.globalAlpha = 0.24;
      ctx.lineWidth = 1.15;
      ctx.stroke(blueMajor);

      // 鼠标经过与扩散涟漪波峰处的双阶羽化流光（结合指针径向渐变，无生硬切边）
      if (interactive) {
        if (pointer.active > 0.02) {
          const softGrad = ctx.createRadialGradient(
            pointer.x,
            pointer.y,
            0,
            pointer.x,
            pointer.y,
            340,
          );
          softGrad.addColorStop(0, "rgba(122, 232, 245, 0.34)");
          softGrad.addColorStop(0.55, "rgba(96, 198, 238, 0.14)");
          softGrad.addColorStop(1, "rgba(96, 198, 238, 0.05)");
          ctx.strokeStyle = softGrad;
        } else {
          ctx.strokeStyle = "rgba(104, 214, 238, 0.18)";
        }
        ctx.globalAlpha = 1;
        ctx.lineWidth = 1.05;
        ctx.stroke(litSoft);

        ctx.strokeStyle = "#88ecfa";
        ctx.globalAlpha = Math.min(0.32, 0.14 + pointer.active * 0.18);
        ctx.lineWidth = 1.25;
        ctx.stroke(litPeak);
      }

      ctx.globalAlpha = 1;
      schedule();
    };

    const schedule = () => {
      if (!frame && !disposed && !document.hidden) {
        frame = requestAnimationFrame((ts) => render(ts));
      }
    };

    const spawnImpulse = (x: number, y: number, strength: number, now: number) => {
      impulses.push({ x, y, born: now, strength });
      if (impulses.length > MAX_IMPULSES) {
        impulses = impulses.slice(-MAX_IMPULSES);
      }
      lastSpawn = { x, y, at: now };
    };

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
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
        if (dist >= 30 && dt >= 48) {
          const speedBoost = Math.min(
            1.28,
            0.72 + dist / Math.max(45, dt * 1.5),
          );
          spawnImpulse(x, y, speedBoost, now);
        }
      }
      schedule();
    };

    const onPointerDown = (event: PointerEvent) => {
      const now = performance.now();
      targetPointer.x = event.clientX;
      targetPointer.y = event.clientY;
      targetPointer.inside = true;
      targetPointer.lastMoveAt = now;
      spawnImpulse(event.clientX, event.clientY, 1.35, now);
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
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("mouseleave", onPointerLeave);
      window.removeEventListener("blur", onPointerLeave);
      window.removeEventListener("resize", resize);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      className="workspace-future-backdrop-canvas"
      data-ripple-canvas="true"
      aria-hidden="true"
    />
  );
}
