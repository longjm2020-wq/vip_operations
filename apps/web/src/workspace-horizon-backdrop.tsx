import { useEffect, useRef, useState } from "react";
import {
  BASE_CAMERA_PITCH_RAD,
  MAX_BURST_PARTICLES,
  computeHorizonFlareEnergy,
  createAccretionParticles,
  createLensedStars,
  getHorizonGeometry,
  pruneHorizonRipples,
  spawnHorizonBurstParticles,
  spawnHorizonTrailParticles,
  stepAccretionParticles,
  stepHorizonBurstParticles,
  type AccretionParticle,
  type HorizonBurstFlash,
  type HorizonBurstParticle,
  type HorizonPointer,
  type HorizonRipple,
  type LensedStar,
} from "./workspace-horizon-field";
import { WorkspaceHorizonRenderer } from "./workspace-horizon-shader";

const MAX_RIPPLES = 6;
const MAX_BURST_FLASHES = 4;
const REDUCED_MOTION_TIME_SEC = 12.0;

/**
 * 「事件视界」全视口动态背景画布：
 * 1. 底层由 GPU 实时 3D 广义相对论黑洞光线步进着色器驱动（星际炽蓝电浆吸积盘、锐利光子环、双极微光喷流与真实引力透镜偏折星海）；
 * 2. 前景 2D 画布与底层几何 100% 同源对齐：绘制带速度拖尾的开普勒流光弧、星芒、以及鼠标星际电浆火花与点击粒子爆炸特效（无网格、无水波圈）；
 * 3. 鼠标充当 3D 轨道视差镜头与粒子火花发射源；点击同时触发爆心炽白闪核、全向电浆粒子爆炸与吸积盘相对论耀斑。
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
    let burstParticles: HorizonBurstParticle[] = [];
    let burstFlashes: HorizonBurstFlash[] = [];
    let burstSeed = 1;
    let lastTrailAt = 0;
    let lastTrailX = -9999;
    let lastTrailY = -9999;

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

    const drawLensedStars = (
      cx: number,
      cy: number,
      eventRadius: number,
      timeSec: number,
      reduced: boolean,
    ) => {
      for (let i = 0; i < stars.length; i++) {
        const star = stars[i];
        const dx = star.baseX - cx;
        const dy = star.baseY - cy;
        const distSq = dx * dx + dy * dy;
        let wx = star.baseX;
        let wy = star.baseY;
        let strain = 0;
        const maxReach = eventRadius * 5.2;
        if (distSq > 4 && distSq < maxReach * maxReach) {
          const dist = Math.sqrt(distSq);
          const lensRadius = eventRadius * 1.52;
          const force =
            (lensRadius * lensRadius) /
            (distSq + eventRadius * eventRadius * 0.82);
          const bend = Math.min(38, force * 26);
          wx += (dx / dist) * bend;
          wy += (dy / dist) * bend;
          strain = Math.min(1, force * 0.72);
        }
        const distCore = Math.hypot(wx - cx, wy - cy);
        if (distCore < eventRadius * 1.05) continue;

        const twinkle = reduced
          ? 1
          : 0.74 + 0.26 * Math.sin(timeSec * 1.55 + star.twinklePhase);
        const alpha = Math.min(0.92, (star.alpha + strain * 0.38) * twinkle);
        const rgb =
          star.tone < 0.36
            ? "168, 232, 255"
            : star.tone < 0.75
              ? "232, 244, 255"
              : "178, 198, 255";

        if (star.size >= 1.85) {
          // 亮星叠加柔和微晕与极细十字星芒
          const haloR = star.size * 3.4;
          const halo = ctx.createRadialGradient(wx, wy, 0, wx, wy, haloR);
          halo.addColorStop(0, `rgba(${rgb}, ${(alpha * 0.36).toFixed(3)})`);
          halo.addColorStop(1, `rgba(${rgb}, 0)`);
          ctx.fillStyle = halo;
          ctx.fillRect(wx - haloR, wy - haloR, haloR * 2, haloR * 2);

          const spike = star.size * (2.9 + strain * 1.6);
          ctx.strokeStyle = `rgba(${rgb}, ${(alpha * 0.3).toFixed(3)})`;
          ctx.lineWidth = 0.6;
          ctx.beginPath();
          ctx.moveTo(wx - spike, wy);
          ctx.lineTo(wx + spike, wy);
          ctx.moveTo(wx, wy - spike);
          ctx.lineTo(wx, wy + spike);
          ctx.stroke();
        }

        ctx.beginPath();
        ctx.arc(wx, wy, star.size, 0, Math.PI * 2);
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

    const drawBurstParticles = (nowMs: number) => {
      if (burstFlashes.length === 0 && burstParticles.length === 0) return;
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.lineCap = "round";

      // 1. 短寿命爆心炽白冰青放射辉光 + 十字星爆闪（无硬边水波圆环）
      for (let i = 0; i < burstFlashes.length; i++) {
        const f = burstFlashes[i];
        const ageMs = nowMs - f.born;
        if (ageMs < 0 || ageMs >= f.lifeMs) continue;
        const t = ageMs / f.lifeMs;
        const fade = Math.pow(1 - t, 1.45);
        const r = f.radius * (0.42 + t * 0.88);
        const grad = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, r);
        grad.addColorStop(0, `rgba(240, 252, 255, ${(0.95 * fade).toFixed(3)})`);
        grad.addColorStop(0.22, `rgba(82, 208, 255, ${(0.62 * fade).toFixed(3)})`);
        grad.addColorStop(0.54, `rgba(56, 126, 255, ${(0.28 * fade).toFixed(3)})`);
        grad.addColorStop(0.82, `rgba(116, 98, 255, ${(0.09 * fade).toFixed(3)})`);
        grad.addColorStop(1, "rgba(18, 42, 110, 0)");
        ctx.fillStyle = grad;
        ctx.fillRect(f.x - r, f.y - r, r * 2, r * 2);

        if (t < 0.72) {
          const flareFade = Math.pow(1 - t / 0.72, 1.5);
          const arm = f.radius * (0.68 + t * 0.55);
          ctx.strokeStyle = `rgba(130, 224, 255, ${(0.42 * flareFade).toFixed(3)})`;
          ctx.lineWidth = 2.2 * flareFade + 0.6;
          ctx.beginPath();
          ctx.moveTo(f.x - arm, f.y);
          ctx.lineTo(f.x + arm, f.y);
          ctx.moveTo(f.x, f.y - arm * 0.75);
          ctx.lineTo(f.x, f.y + arm * 0.75);
          ctx.stroke();

          ctx.strokeStyle = `rgba(244, 252, 255, ${(0.65 * flareFade).toFixed(3)})`;
          ctx.lineWidth = 0.9;
          ctx.beginPath();
          ctx.moveTo(f.x - arm * 0.78, f.y);
          ctx.lineTo(f.x + arm * 0.78, f.y);
          ctx.moveTo(f.x, f.y - arm * 0.58);
          ctx.lineTo(f.x, f.y + arm * 0.58);
          ctx.stroke();
        }
      }

      // 2. 三层星际炽蓝电浆爆炸火花与星芒余烬
      for (let i = 0; i < burstParticles.length; i++) {
        const p = burstParticles[i];
        const lifeT = p.age / p.life;
        if (lifeT >= 1) continue;
        const alpha = Math.pow(1 - lifeT, 1.25);
        if (alpha < 0.02) continue;

        const rgb =
          p.hueMix < 0.34
            ? "142, 238, 255"
            : p.hueMix < 0.7
              ? "58, 178, 255"
              : "132, 118, 255";

        const speed = Math.hypot(p.vx, p.vy);
        if (p.spark || speed > 45) {
          const tailLen = Math.min(
            42,
            Math.max(p.spark ? 8 : 4, speed * (p.spark ? 0.095 : 0.055)),
          );
          const inv = speed > 0.01 ? 1 / speed : 0;
          const tx = p.x - p.vx * inv * tailLen;
          const ty = p.y - p.vy * inv * tailLen;

          // 外层宽电浆辉晕尾迹
          ctx.strokeStyle = `rgba(${rgb}, ${(alpha * (p.spark ? 0.28 : 0.18)).toFixed(3)})`;
          ctx.lineWidth = Math.max(2.6, p.size * (3.6 - lifeT * 1.4));
          ctx.beginPath();
          ctx.moveTo(tx, ty);
          ctx.lineTo(p.x, p.y);
          ctx.stroke();

          // 中层饱满冰青/电蓝主尾线
          ctx.strokeStyle = `rgba(${rgb}, ${(alpha * (p.spark ? 0.88 : 0.68)).toFixed(3)})`;
          ctx.lineWidth = Math.max(1.0, p.size * (1.35 - lifeT * 0.45));
          ctx.beginPath();
          ctx.moveTo(tx, ty);
          ctx.lineTo(p.x, p.y);
          ctx.stroke();

          // 内层炽白核心短段
          const coreX = p.x - p.vx * inv * (tailLen * 0.46);
          const coreY = p.y - p.vy * inv * (tailLen * 0.46);
          ctx.strokeStyle = `rgba(242, 252, 255, ${(alpha * 0.96).toFixed(3)})`;
          ctx.lineWidth = Math.max(0.6, p.size * 0.52);
          ctx.beginPath();
          ctx.moveTo(coreX, coreY);
          ctx.lineTo(p.x, p.y);
          ctx.stroke();
        }

        // 外层等离子微晕圆点
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.max(1.2, p.size * (2.05 - lifeT * 0.7)), 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${rgb}, ${(alpha * 0.26).toFixed(3)})`;
        ctx.fill();

        // 高亮炽白光核圆点
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.max(0.65, p.size * (0.76 - lifeT * 0.26)), 0, Math.PI * 2);
        ctx.fillStyle = `rgba(242, 252, 255, ${Math.min(0.98, alpha * 0.96).toFixed(3)})`;
        ctx.fill();

        // 星芒余烬额外叠加炽蓝十字星芒
        if (p.size >= 2.1) {
          const spike = p.size * (4.1 - lifeT * 1.6);
          ctx.strokeStyle = `rgba(${rgb}, ${(alpha * 0.62).toFixed(3)})`;
          ctx.lineWidth = 0.85;
          ctx.beginPath();
          ctx.moveTo(p.x - spike, p.y);
          ctx.lineTo(p.x + spike, p.y);
          ctx.moveTo(p.x, p.y - spike);
          ctx.lineTo(p.x, p.y + spike);
          ctx.stroke();
        }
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
        ripples.length === 0 &&
        burstParticles.length === 0 &&
        burstFlashes.length === 0;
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
        burstParticles = [];
        burstFlashes = [];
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
        burstFlashes = burstFlashes.filter(
          (f) => now - f.born >= 0 && now - f.born < f.lifeMs,
        );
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
      if (!reduced && burstParticles.length > 0) {
        burstParticles = stepHorizonBurstParticles(
          burstParticles,
          geom.cx,
          geom.cy,
          geom.eventRadius,
          dtSec,
        );
      }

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

      // 2. 前景同源对齐层：引力透镜星芒 + 开普勒流光弧 + 鼠标星际电浆粒子爆炸与火花
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      drawLensedStars(geom.cx, geom.cy, geom.eventRadius, timeSec, reduced);
      drawAccretionStreams();
      if (!reduced) {
        drawBurstParticles(now);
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
      const now = performance.now();
      const x = event.clientX;
      const y = event.clientY;
      targetPointer.x = x;
      targetPointer.y = y;
      targetPointer.inside = true;
      targetPointer.lastMoveAt = now;

      if (lastTrailX > -1000 && now - lastTrailAt >= 22) {
        const dx = x - lastTrailX;
        const dy = y - lastTrailY;
        if (Math.hypot(dx, dy) >= 12) {
          const spawned = spawnHorizonTrailParticles(x, y, dx, dy, burstSeed++);
          burstParticles = burstParticles.concat(spawned);
          if (burstParticles.length > MAX_BURST_PARTICLES) {
            burstParticles = burstParticles.slice(-MAX_BURST_PARTICLES);
          }
          lastTrailAt = now;
          lastTrailX = x;
          lastTrailY = y;
        }
      } else if (lastTrailX <= -1000) {
        lastTrailX = x;
        lastTrailY = y;
        lastTrailAt = now;
      }
      schedule();
    };

    const onPointerDown = (event: PointerEvent) => {
      if (motion?.matches) return;
      const now = performance.now();
      const x = event.clientX;
      const y = event.clientY;
      targetPointer.x = x;
      targetPointer.y = y;
      targetPointer.inside = true;
      targetPointer.lastMoveAt = now;
      lastTrailX = x;
      lastTrailY = y;
      lastTrailAt = now;

      spawnFlare(x, y, 0.95, now);
      const spawned = spawnHorizonBurstParticles(x, y, 60, 1.0, burstSeed++);
      burstParticles = burstParticles.concat(spawned);
      if (burstParticles.length > MAX_BURST_PARTICLES) {
        burstParticles = burstParticles.slice(-MAX_BURST_PARTICLES);
      }
      burstFlashes.push({ x, y, born: now, lifeMs: 460, radius: 115 });
      if (burstFlashes.length > MAX_BURST_FLASHES) {
        burstFlashes = burstFlashes.slice(-MAX_BURST_FLASHES);
      }
      schedule();
    };

    const onPointerLeave = () => {
      targetPointer.inside = false;
      lastTrailX = -9999;
      lastTrailY = -9999;
    };

    const onMotionChange = () => {
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      pointer.active = 0;
      targetPointer.inside = false;
      lastTrailX = -9999;
      lastTrailY = -9999;
      ripples = [];
      burstParticles = [];
      burstFlashes = [];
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
