import { useEffect, useRef, useState } from "react";
import {
  BASE_CAMERA_PITCH_RAD,
  applyGravitationalLensing,
  computeHorizonFlareEnergy,
  createAccretionParticles,
  createLensedStars,
  getHorizonGeometry,
  pruneHorizonRipples,
  stepAccretionParticles,
  type AccretionParticle,
  type HorizonPointer,
  type HorizonRipple,
  type LensedStar,
} from "./workspace-horizon-field";
import { WorkspaceHorizonRenderer } from "./workspace-horizon-shader";

const MAX_RIPPLES = 6;
const REDUCED_MOTION_TIME_SEC = 12.0;

/**
 * 「事件视界」全视口动态背景画布：
 * 1. 底层由 GPU 实时 3D 广义相对论黑洞光线步进着色器驱动（星际炽蓝电浆吸积盘、锐利光子环、双极微光喷流与真实引力透镜偏折星海）；
 * 2. 前景 2D 画布与底层几何 100% 同源对齐：绘制局部渐显时空曲率度规网格、引力透镜偏折星芒与带速度拖尾的开普勒流光弧；
 * 3. 鼠标充当 3D 轨道视差镜头与广域平滑弱引力透镜（绝无水波圈）；点击沿吸积盘旋臂触发相对论吸积耀斑与光子环增亮。
 */
export function WorkspaceHorizonBackdrop() {
  const warpCanvasRef = useRef<HTMLCanvasElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [warpReady, setWarpReady] = useState(false);

  useEffect(() => {
    const warpCanvas = warpCanvasRef.current;
    const canvas = canvasRef.current;
    if (!warpCanvas || !canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");

    let width = 0;
    let height = 0;
    let dpr = 1;
    let glDpr = 1;
    let particles: AccretionParticle[] = [];
    let stars: LensedStar[] = [];
    let frame = 0;
    let lastPaintAt = 0;
    let lastStepAt = 0;
    let emaDrawMs = 0;
    let disposed = false;

    const targetPointer = { x: -9999, y: -9999, inside: false, lastMoveAt: 0 };
    const pointer: HorizonPointer = { x: -9999, y: -9999, active: 0 };
    let ripples: HorizonRipple[] = [];

    const renderer = new WorkspaceHorizonRenderer(warpCanvas, (ready) => {
      if (disposed) return;
      setWarpReady(ready);
      if (ready && width > 0 && height > 0) {
        lastPaintAt = 0;
        lastStepAt = 0;
        render(performance.now(), true);
      }
    });

    const resize = () => {
      width = Math.max(window.innerWidth || 0, 320);
      height = Math.max(window.innerHeight || 0, 240);
      dpr = Math.min(window.devicePixelRatio || 1, 1.75);
      // 按渲染器能力分档设置像素预算：硬件 GPU 维持约 110 万像素锐利画质，软件光栅器自动降档避免阻塞 UI
      glDpr = renderer.isSoftwareRenderer()
        ? Math.min(1, Math.sqrt(260000 / Math.max(1, width * height)))
        : Math.min(
            window.devicePixelRatio || 1,
            1.25,
            Math.sqrt(1100000 / Math.max(1, width * height)),
          );

      warpCanvas.width = Math.max(1, Math.round(width * glDpr));
      warpCanvas.height = Math.max(1, Math.round(height * glDpr));
      warpCanvas.style.width = `${width}px`;
      warpCanvas.style.height = `${height}px`;

      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;

      particles = createAccretionParticles(width, height);
      stars = createLensedStars(width, height);

      const geom = getHorizonGeometry(width, height, {
        x: -9999,
        y: -9999,
        active: 0,
      });
      stepAccretionParticles(
        particles,
        geom.cx,
        geom.cy,
        geom.eventRadius,
        0,
        performance.now(),
        { x: -9999, y: -9999, active: 0 },
        [],
        geom.pitch,
      );

      lastPaintAt = 0;
      lastStepAt = 0;
      render(performance.now(), true);
    };

    const drawLocalMetricGrid = (
      cx: number,
      cy: number,
      eventRadius: number,
    ) => {
      // 仅在鼠标弱引力透镜活跃附近柔和显影时空曲率线，静止时保持黑洞球核纯黑与吸积丝缕绝对纯粹
      if (pointer.active <= 0.02) return;
      const probeReach = 280;
      const minGx = Math.max(32, Math.floor((pointer.x - probeReach) / 64) * 64 + 32);
      const maxGx = Math.min(width, pointer.x + probeReach);
      const minGy = Math.max(32, Math.floor((pointer.y - probeReach) / 64) * 64 + 32);
      const maxGy = Math.min(height, pointer.y + probeReach);
      const segStep = 24;
      ctx.save();
      ctx.lineWidth = 0.72;

      for (let gx = minGx; gx <= maxGx; gx += 64) {
        const startY = Math.max(0, pointer.y - probeReach);
        const endY = Math.min(height, pointer.y + probeReach);
        let prev = applyGravitationalLensing(
          gx,
          startY,
          cx,
          cy,
          eventRadius,
          pointer,
        );
        for (let gy = startY + segStep; gy <= endY; gy += segStep) {
          const cur = applyGravitationalLensing(
            gx,
            gy,
            cx,
            cy,
            eventRadius,
            pointer,
          );
          const midX = (prev.x + cur.x) * 0.5;
          const midY = (prev.y + cur.y) * 0.5;
          const pDist = Math.hypot(midX - pointer.x, midY - pointer.y);
          const coreDist = Math.hypot(midX - cx, midY - cy);
          if (pDist < probeReach && coreDist > eventRadius * 1.25) {
            const pFall = 1 - pDist / probeReach;
            const alpha = Math.min(
              0.15,
              pFall * pFall * 0.16 * pointer.active,
            );
            if (alpha > 0.008) {
              ctx.beginPath();
              ctx.moveTo(prev.x, prev.y);
              ctx.lineTo(cur.x, cur.y);
              ctx.strokeStyle = `rgba(118, 198, 255, ${alpha.toFixed(3)})`;
              ctx.stroke();
            }
          }
          prev = cur;
        }
      }

      for (let gy = minGy; gy <= maxGy; gy += 64) {
        const startX = Math.max(0, pointer.x - probeReach);
        const endX = Math.min(width, pointer.x + probeReach);
        let prev = applyGravitationalLensing(
          startX,
          gy,
          cx,
          cy,
          eventRadius,
          pointer,
        );
        for (let gx = startX + segStep; gx <= endX; gx += segStep) {
          const cur = applyGravitationalLensing(
            gx,
            gy,
            cx,
            cy,
            eventRadius,
            pointer,
          );
          const midX = (prev.x + cur.x) * 0.5;
          const midY = (prev.y + cur.y) * 0.5;
          const pDist = Math.hypot(midX - pointer.x, midY - pointer.y);
          const coreDist = Math.hypot(midX - cx, midY - cy);
          if (pDist < probeReach && coreDist > eventRadius * 1.25) {
            const pFall = 1 - pDist / probeReach;
            const alpha = Math.min(
              0.15,
              pFall * pFall * 0.16 * pointer.active,
            );
            if (alpha > 0.008) {
              ctx.beginPath();
              ctx.moveTo(prev.x, prev.y);
              ctx.lineTo(cur.x, cur.y);
              ctx.strokeStyle = `rgba(118, 198, 255, ${alpha.toFixed(3)})`;
              ctx.stroke();
            }
          }
          prev = cur;
        }
      }
      ctx.restore();
    };

    const drawLensedStars = (
      cx: number,
      cy: number,
      eventRadius: number,
      timeSec: number,
      reduced: boolean,
    ) => {
      for (let i = 0; i < stars.length; i++) {
        const star = stars[i];
        const warped = applyGravitationalLensing(
          star.baseX,
          star.baseY,
          cx,
          cy,
          eventRadius,
          pointer,
        );
        const distCore = Math.hypot(warped.x - cx, warped.y - cy);
        if (distCore < eventRadius * 1.05) continue;

        const twinkle = reduced
          ? 1
          : 0.74 + 0.26 * Math.sin(timeSec * 1.55 + star.twinklePhase);
        const alpha = Math.min(
          0.92,
          (star.alpha + warped.strain * 0.38) * twinkle,
        );
        const rgb =
          star.tone < 0.36
            ? "168, 232, 255"
            : star.tone < 0.75
              ? "232, 244, 255"
              : "178, 198, 255";

        if (star.size >= 1.85) {
          // 亮星叠加柔和微晕与极细十字星芒
          const haloR = star.size * 3.4;
          const halo = ctx.createRadialGradient(
            warped.x,
            warped.y,
            0,
            warped.x,
            warped.y,
            haloR,
          );
          halo.addColorStop(0, `rgba(${rgb}, ${(alpha * 0.36).toFixed(3)})`);
          halo.addColorStop(1, `rgba(${rgb}, 0)`);
          ctx.fillStyle = halo;
          ctx.fillRect(
            warped.x - haloR,
            warped.y - haloR,
            haloR * 2,
            haloR * 2,
          );

          const spike = star.size * (2.9 + warped.strain * 1.6);
          ctx.strokeStyle = `rgba(${rgb}, ${(alpha * 0.3).toFixed(3)})`;
          ctx.lineWidth = 0.6;
          ctx.beginPath();
          ctx.moveTo(warped.x - spike, warped.y);
          ctx.lineTo(warped.x + spike, warped.y);
          ctx.moveTo(warped.x, warped.y - spike);
          ctx.lineTo(warped.x, warped.y + spike);
          ctx.stroke();
        }

        ctx.beginPath();
        ctx.arc(warped.x, warped.y, star.size, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
        ctx.fill();
      }
    };

    const drawAccretionStreams = () => {
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.lineCap = "round";

      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        if (p.occluded) continue;

        const layerAlpha = p.inFront ? p.baseAlpha : p.baseAlpha * 0.5;
        const alpha = Math.min(0.95, layerAlpha + p.boost * 0.48);
        if (alpha < 0.03) continue;

        const rgb =
          p.hueMix < 0.34
            ? "226, 248, 255"
            : p.hueMix < 0.68
              ? "104, 214, 255"
              : "110, 148, 255";

        // 沿轨道切向绘制透明渐变流光弧尾
        const grad = ctx.createLinearGradient(p.prevX, p.prevY, p.x, p.y);
        grad.addColorStop(0, `rgba(${rgb}, 0)`);
        grad.addColorStop(1, `rgba(${rgb}, ${(alpha * 0.72).toFixed(3)})`);

        ctx.strokeStyle = grad;
        ctx.lineWidth = Math.max(0.65, p.size * (0.68 + p.boost * 0.28));
        ctx.beginPath();
        ctx.moveTo(p.prevX, p.prevY);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();

        // 头部高能星核
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.max(0.55, p.size * (0.38 + p.boost * 0.24)), 0, Math.PI * 2);
        ctx.fillStyle = `rgba(235, 250, 255, ${Math.min(0.92, alpha * 0.85).toFixed(3)})`;
        ctx.fill();
      }
      ctx.restore();
    };

    const render = (now: number, force = false) => {
      frame = 0;
      if (disposed || !width || !height) return;

      const reduced = Boolean(motion?.matches);
      const idle =
        !targetPointer.inside &&
        pointer.active < 0.015 &&
        ripples.length === 0;
      const interval = reduced
        ? 1000
        : renderer.isSoftwareRenderer()
          ? Math.max(idle ? 140 : 85, Math.min(240, Math.round(emaDrawMs * 2.2)))
          : Math.max(idle ? 36 : 20, Math.min(120, Math.round(emaDrawMs * 2.5)));
      if (!force && lastPaintAt && now - lastPaintAt < interval) {
        schedule();
        return;
      }

      const dtSec = reduced
        ? 0
        : lastStepAt
          ? Math.min(0.08, Math.max(0.008, (now - lastStepAt) * 0.001))
          : 0.016;
      lastPaintAt = now;
      lastStepAt = now;

      if (reduced) {
        pointer.active = 0;
        ripples = [];
      } else {
        const recentlyMoved =
          targetPointer.inside && now - targetPointer.lastMoveAt < 2600;
        const targetActive = recentlyMoved ? 1 : targetPointer.inside ? 0.62 : 0;
        pointer.active += (targetActive - pointer.active) * 0.14;
        if (targetPointer.inside) {
          if (pointer.x < -1000) {
            pointer.x = targetPointer.x;
            pointer.y = targetPointer.y;
          } else {
            pointer.x += (targetPointer.x - pointer.x) * 0.16;
            pointer.y += (targetPointer.y - pointer.y) * 0.16;
          }
        }
        ripples = pruneHorizonRipples(ripples, now);
      }

      const timeSec = reduced ? REDUCED_MOTION_TIME_SEC : now * 0.001;
      const geom = getHorizonGeometry(width, height, pointer);
      const [flare0, flare1] = reduced
        ? [
            { front: 0, intensity: 0 },
            { front: 0, intensity: 0 },
          ]
        : computeHorizonFlareEnergy(ripples, now);

      stepAccretionParticles(
        particles,
        geom.cx,
        geom.cy,
        geom.eventRadius,
        dtSec,
        now,
        pointer,
        ripples,
        reduced ? BASE_CAMERA_PITCH_RAD : geom.pitch,
      );

      // 1. 驱动底层 GPU 实时 3D 广义相对论黑洞光线步进渲染器（星际炽蓝电浆）
      const paintStart = performance.now();
      renderer.render({
        width,
        height,
        timeSec,
        cx: geom.cx,
        cy: geom.cy,
        eventRadius: geom.eventRadius,
        yaw: reduced ? 0 : geom.yaw,
        pitch: reduced ? BASE_CAMERA_PITCH_RAD : geom.pitch,
        pointerX: pointer.x,
        pointerY: pointer.y,
        pointerActive: pointer.active,
        flare0: [flare0.front, flare0.intensity],
        flare1: [flare1.front, flare1.intensity],
        reducedMotion: reduced,
      });
      const drawMs = performance.now() - paintStart;
      emaDrawMs = emaDrawMs ? emaDrawMs * 0.75 + drawMs * 0.25 : drawMs;

      // 2. 前景同源对齐层：局部渐显度规曲率网格 + 引力透镜星芒 + 开普勒流光弧
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      drawLocalMetricGrid(geom.cx, geom.cy, geom.eventRadius);
      drawLensedStars(geom.cx, geom.cy, geom.eventRadius, timeSec, reduced);
      drawAccretionStreams();

      // 3. 克制深邃的暗冷银蓝微引力晕（不绘制水面扩散白圈）
      if (pointer.active > 0.02 && !reduced) {
        const pGlow = ctx.createRadialGradient(
          pointer.x,
          pointer.y,
          0,
          pointer.x,
          pointer.y,
          155,
        );
        pGlow.addColorStop(
          0,
          `rgba(128, 212, 255, ${(0.055 * pointer.active).toFixed(3)})`,
        );
        pGlow.addColorStop(
          0.52,
          `rgba(56, 134, 245, ${(0.024 * pointer.active).toFixed(3)})`,
        );
        pGlow.addColorStop(1, "rgba(4, 10, 22, 0)");
        ctx.fillStyle = pGlow;
        ctx.fillRect(pointer.x - 155, pointer.y - 155, 310, 310);
      }

      if (!reduced) {
        schedule();
      }
    };

    const schedule = () => {
      if (!frame && !disposed && !document.hidden && !motion?.matches) {
        frame = requestAnimationFrame((ts) => render(ts));
      }
    };

    const spawnFlare = (x: number, y: number, strength: number, now: number) => {
      ripples.push({ x, y, born: now, strength });
      if (ripples.length > MAX_RIPPLES) {
        ripples = ripples.slice(-MAX_RIPPLES);
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      if (motion?.matches || event.pointerType === "touch") return;
      targetPointer.x = event.clientX;
      targetPointer.y = event.clientY;
      targetPointer.inside = true;
      targetPointer.lastMoveAt = performance.now();
      schedule();
    };

    const onPointerDown = (event: PointerEvent) => {
      if (motion?.matches) return;
      const now = performance.now();
      targetPointer.x = event.clientX;
      targetPointer.y = event.clientY;
      targetPointer.inside = true;
      targetPointer.lastMoveAt = now;
      spawnFlare(event.clientX, event.clientY, 0.95, now);
      schedule();
    };

    const onPointerLeave = () => {
      targetPointer.inside = false;
    };

    const onMotionChange = () => {
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      pointer.active = 0;
      targetPointer.inside = false;
      ripples = [];
      lastPaintAt = 0;
      lastStepAt = 0;
      render(performance.now(), true);
    };

    const onVisibility = () => {
      if (document.hidden) {
        if (frame) {
          cancelAnimationFrame(frame);
          frame = 0;
        }
      } else {
        lastPaintAt = 0;
        lastStepAt = 0;
        render(performance.now(), true);
      }
    };

    motion?.addEventListener("change", onMotionChange);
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
      renderer.dispose();
      motion?.removeEventListener("change", onMotionChange);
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
        data-warp-canvas="horizon"
        data-warp-ready={warpReady ? "true" : "false"}
        aria-hidden="true"
      />
      <canvas
        ref={canvasRef}
        className="workspace-future-backdrop-canvas"
        data-horizon-canvas="true"
        aria-hidden="true"
      />
    </>
  );
}
