import { useEffect, useRef, useState } from "react";
import {
  WorkspaceImageWarpRenderer,
  type WarpImpulseSample,
} from "./workspace-image-warp";
import {
  HORIZON_RIPPLE_LIFETIME_MS,
  HORIZON_RIPPLE_SPEED,
  applyGravitationalLensing,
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

const MAX_RIPPLES = 8;
const HORIZON_BACKDROP_SRC = "/brand/workspace-horizon-reveal.jpg";

/**
 * 「事件视界」全视口动态背景画布：
 * 1. 绘制围绕中心事件视界旋转的多层银蓝开普勒吸积盘微粒与时空曲率网格；
 * 2. 鼠标作为次级微引力透镜，滑过时实时扭曲背景星轨网格、引起视角视差偏移并激发出银蓝引力涟漪。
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

    let width = 0;
    let height = 0;
    let dpr = 1;
    let particles: AccretionParticle[] = [];
    let stars: LensedStar[] = [];
    let frame = 0;
    let lastPaintAt = 0;
    let lastStepAt = 0;
    let disposed = false;
    let isLight = document.documentElement.dataset.theme === "light";

    const targetPointer = { x: -9999, y: -9999, inside: false, lastMoveAt: 0 };
    const pointer: HorizonPointer = { x: -9999, y: -9999, active: 0 };
    let ripples: HorizonRipple[] = [];
    let lastSpawn: { x: number; y: number; at: number } | null = null;

    const warpRenderer = new WorkspaceImageWarpRenderer(
      warpCanvas,
      HORIZON_BACKDROP_SRC,
      "horizon",
      (ready) => {
        if (disposed) return;
        setWarpReady(ready);
        if (ready) {
          lastPaintAt = 0;
          lastStepAt = 0;
          render(performance.now(), true);
        }
      },
    );

    const resize = () => {
      width = Math.max(window.innerWidth || 0, 320);
      height = Math.max(window.innerHeight || 0, 240);
      dpr = Math.min(window.devicePixelRatio || 1, 1.75);
      const pxW = Math.round(width * dpr);
      const pxH = Math.round(height * dpr);
      warpCanvas.width = pxW;
      warpCanvas.height = pxH;
      warpCanvas.style.width = `${width}px`;
      warpCanvas.style.height = `${height}px`;
      canvas.width = pxW;
      canvas.height = pxH;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;

      particles = createAccretionParticles(width, height);
      stars = createLensedStars(width, height);
      lastPaintAt = 0;
      lastStepAt = 0;
      render(performance.now(), true);
    };

    const render = (now: number, force = false) => {
      frame = 0;
      if (disposed || !width || !height) return;

      const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      const idle =
        !targetPointer.inside &&
        pointer.active < 0.015 &&
        ripples.length === 0;
      const interval = reduced ? 1000 : idle ? 36 : 20;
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

      const recentlyMoved = targetPointer.inside && now - targetPointer.lastMoveAt < 2600;
      const targetActive = recentlyMoved ? 1 : targetPointer.inside ? 0.62 : 0;
      pointer.active += (targetActive - pointer.active) * 0.14;
      if (targetPointer.inside) {
        if (pointer.x < -1000) {
          pointer.x = targetPointer.x;
          pointer.y = targetPointer.y;
        } else {
          pointer.x += (targetPointer.x - pointer.x) * 0.18;
          pointer.y += (targetPointer.y - pointer.y) * 0.18;
        }
      }

      ripples = pruneHorizonRipples(ripples, now);
      const timeSec = reduced ? 0 : now * 0.001;
      const geom = getHorizonGeometry(width, height, pointer);
      stepAccretionParticles(
        particles,
        geom.cx,
        geom.cy,
        geom.eventRadius,
        dtSec,
        now,
        pointer,
        ripples,
      );

      // 先推进「事件视界」黑洞吸积盘原图纹理的引力透镜偏折与旋涡波纹
      const warpImpulses: WarpImpulseSample[] = ripples.map((item) => ({
        x: item.x,
        y: item.y,
        ageSec: Math.max(0, (now - item.born) * 0.001),
        strength: item.strength,
      }));
      warpRenderer.render({
        width,
        height,
        timeSec,
        pointerX: pointer.x,
        pointerY: pointer.y,
        pointerActive: pointer.active,
        impulses: warpImpulses,
        reducedMotion: Boolean(reduced),
      });

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      // 1. 受黑洞与鼠标联合引力透镜弯曲的时空曲率网格
      const gridStep = 64;
      const segStep = 28;
      ctx.lineWidth = 0.75;
      ctx.strokeStyle = isLight
        ? "rgba(47, 112, 227, 0.068)"
        : "rgba(116, 174, 238, 0.085)";
      const gridPath = new Path2D();

      for (let gx = gridStep * 0.5; gx < width; gx += gridStep) {
        let first = true;
        for (let gy = 0; gy <= height; gy += segStep) {
          const warped = applyGravitationalLensing(
            gx,
            gy,
            geom.cx,
            geom.cy,
            geom.eventRadius,
            pointer,
          );
          if (first) {
            gridPath.moveTo(warped.x, warped.y);
            first = false;
          } else {
            gridPath.lineTo(warped.x, warped.y);
          }
        }
      }
      for (let gy = gridStep * 0.5; gy < height; gy += gridStep) {
        let first = true;
        for (let gx = 0; gx <= width; gx += segStep) {
          const warped = applyGravitationalLensing(
            gx,
            gy,
            geom.cx,
            geom.cy,
            geom.eventRadius,
            pointer,
          );
          if (first) {
            gridPath.moveTo(warped.x, warped.y);
            first = false;
          } else {
            gridPath.lineTo(warped.x, warped.y);
          }
        }
      }
      ctx.stroke(gridPath);

      // 2. 远景受引力偏折弯曲的背景恒星点
      for (let i = 0; i < stars.length; i++) {
        const star = stars[i];
        const warped = applyGravitationalLensing(
          star.baseX,
          star.baseY,
          geom.cx,
          geom.cy,
          geom.eventRadius,
          pointer,
        );
        const distCore = Math.hypot(warped.x - geom.cx, warped.y - geom.cy);
        if (distCore < geom.eventRadius * 1.03) continue;
        const twinkle = reduced
          ? 1
          : 0.78 + 0.22 * Math.sin(timeSec * 1.4 + star.twinklePhase);
        const alpha = Math.min(
          isLight ? 0.36 : 0.85,
          (star.alpha + warped.strain * 0.36) * twinkle * (isLight ? 0.5 : 1),
        );
        ctx.beginPath();
        ctx.arc(warped.x, warped.y, star.size, 0, Math.PI * 2);
        ctx.fillStyle = isLight
          ? `rgba(68, 112, 184, ${alpha.toFixed(3)})`
          : `rgba(196, 226, 255, ${alpha.toFixed(3)})`;
        ctx.fill();
      }

      // 3. 悬浮银蓝开普勒吸积盘环带星尘微粒（与底层弯曲黑洞图像融合，不再绘制重复黑洞实心圆盖遮）
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        const alpha = Math.min(
          isLight ? 0.45 : 0.92,
          ((p.inFront ? p.baseAlpha : p.baseAlpha * 0.55) + p.boost * 0.5) *
            (isLight ? 0.56 : 1),
        );
        const r = p.size * (1 + p.boost * 0.45);
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fillStyle = isLight
          ? p.hueMix > 0.45
            ? `rgba(47, 112, 227, ${alpha.toFixed(3)})`
            : `rgba(88, 128, 196, ${alpha.toFixed(3)})`
          : p.hueMix > 0.45
            ? `rgba(146, 206, 255, ${alpha.toFixed(3)})`
            : `rgba(226, 240, 255, ${alpha.toFixed(3)})`;
        ctx.fill();
      }

      // 6. 鼠标局部引力透镜光环与扩张引力波涟漪
      if (pointer.active > 0.02 && !reduced) {
        const pGlow = ctx.createRadialGradient(
          pointer.x,
          pointer.y,
          0,
          pointer.x,
          pointer.y,
          190,
        );
        pGlow.addColorStop(
          0,
          isLight
            ? `rgba(47, 112, 227, ${(0.065 * pointer.active).toFixed(3)})`
            : `rgba(182, 224, 255, ${(0.12 * pointer.active).toFixed(3)})`,
        );
        pGlow.addColorStop(
          0.5,
          isLight
            ? `rgba(88, 134, 214, ${(0.03 * pointer.active).toFixed(3)})`
            : `rgba(102, 168, 255, ${(0.05 * pointer.active).toFixed(3)})`,
        );
        pGlow.addColorStop(
          1,
          isLight ? "rgba(244, 248, 254, 0)" : "rgba(6, 12, 24, 0)",
        );
        ctx.fillStyle = pGlow;
        ctx.fillRect(pointer.x - 190, pointer.y - 190, 380, 380);
      }

      for (let i = 0; i < ripples.length; i++) {
        const ripple = ripples[i];
        const ageMs = now - ripple.born;
        if (ageMs < 0 || ageMs >= HORIZON_RIPPLE_LIFETIME_MS) continue;
        const radius = ageMs * 0.001 * HORIZON_RIPPLE_SPEED;
        const fade =
          Math.exp(-1.05 * (ageMs * 0.001)) *
          (1 - ageMs / HORIZON_RIPPLE_LIFETIME_MS);
        const alpha = Math.min(
          isLight ? 0.22 : 0.32,
          (isLight ? 0.17 : 0.25) * ripple.strength * fade,
        );
        if (alpha < 0.015) continue;

        ctx.beginPath();
        ctx.arc(ripple.x, ripple.y, radius, 0, Math.PI * 2);
        ctx.strokeStyle = isLight
          ? `rgba(47, 112, 227, ${alpha.toFixed(3)})`
          : `rgba(176, 218, 255, ${alpha.toFixed(3)})`;
        ctx.lineWidth = 1.15;
        ctx.stroke();
      }

      schedule();
    };

    const schedule = () => {
      if (!frame && !disposed && !document.hidden) {
        frame = requestAnimationFrame((ts) => render(ts));
      }
    };

    const spawnRipple = (x: number, y: number, strength: number, now: number) => {
      ripples.push({ x, y, born: now, strength });
      if (ripples.length > MAX_RIPPLES) {
        ripples = ripples.slice(-MAX_RIPPLES);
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
        spawnRipple(x, y, 0.85, now);
      } else {
        const dist = Math.hypot(x - lastSpawn.x, y - lastSpawn.y);
        const dt = now - lastSpawn.at;
        if (dist >= 46 && dt >= 75) {
          spawnRipple(x, y, Math.min(1.2, 0.72 + dist / Math.max(60, dt * 1.8)), now);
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
      spawnRipple(event.clientX, event.clientY, 1.25, now);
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
        lastStepAt = 0;
        render(performance.now(), true);
      }
    };

    const themeObserver = new MutationObserver(() => {
      const nextLight = document.documentElement.dataset.theme === "light";
      if (nextLight === isLight) return;
      isLight = nextLight;
      lastPaintAt = 0;
      lastStepAt = 0;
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
      warpRenderer.dispose();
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
