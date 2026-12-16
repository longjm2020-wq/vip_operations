import { useEffect, useRef } from "react";
import {
  DISK_ELLIPSE_RATIO,
  DISK_TILT_RAD,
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

/**
 * 「事件视界」全视口动态背景画布：
 * 1. 绘制围绕中心事件视界旋转的多层银蓝开普勒吸积盘微粒与时空曲率网格；
 * 2. 鼠标作为次级微引力透镜，滑过时实时扭曲背景星轨网格、引起视角视差偏移并激发出银蓝引力涟漪。
 */
export function WorkspaceHorizonBackdrop() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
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

    const targetPointer = { x: -9999, y: -9999, inside: false, lastMoveAt: 0 };
    const pointer: HorizonPointer = { x: -9999, y: -9999, active: 0 };
    let ripples: HorizonRipple[] = [];
    let lastSpawn: { x: number; y: number; at: number } | null = null;

    const resize = () => {
      width = Math.max(window.innerWidth || 0, 320);
      height = Math.max(window.innerHeight || 0, 240);
      dpr = Math.min(window.devicePixelRatio || 1, 1.75);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;

      particles = createAccretionParticles(width, height);
      stars = createLensedStars(width, height);
      lastPaintAt = 0;
      lastStepAt = 0;
      render(performance.now(), true);
    };

    const drawDiskArcs = (
      cx: number,
      cy: number,
      diskInner: number,
      diskOuter: number,
      frontHalf: boolean,
    ) => {
      const startAngle = frontHalf ? 0 : Math.PI;
      const endAngle = frontHalf ? Math.PI : Math.PI * 2;
      const ringCount = 5;

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(DISK_TILT_RAD);

      for (let r = 0; r < ringCount; r++) {
        const t = r / (ringCount - 1);
        const rx = diskInner + (diskOuter - diskInner) * Math.pow(t, 1.12);
        const ry = rx * DISK_ELLIPSE_RATIO;
        const alpha = (frontHalf ? 0.24 : 0.14) * (1 - t * 0.55);

        ctx.beginPath();
        ctx.ellipse(0, 0, rx, ry, 0, startAngle, endAngle);
        ctx.strokeStyle =
          r % 2 === 0
            ? `rgba(176, 214, 255, ${alpha.toFixed(3)})`
            : `rgba(116, 178, 255, ${alpha.toFixed(3)})`;
        ctx.lineWidth = r === 0 ? 1.55 : 0.9;
        ctx.stroke();
      }

      ctx.restore();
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

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      // 1. 受黑洞与鼠标联合引力透镜弯曲的时空曲率网格
      const gridStep = 64;
      const segStep = 28;
      ctx.lineWidth = 0.75;
      ctx.strokeStyle = "rgba(116, 174, 238, 0.085)";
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
        const alpha = Math.min(0.85, (star.alpha + warped.strain * 0.36) * twinkle);
        ctx.beginPath();
        ctx.arc(warped.x, warped.y, star.size, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(196, 226, 255, ${alpha.toFixed(3)})`;
        ctx.fill();
      }

      // 3. 后半弧吸积盘光环与背后微粒
      drawDiskArcs(geom.cx, geom.cy, geom.diskInner, geom.diskOuter, false);
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        if (p.inFront) continue;
        const alpha = Math.min(0.92, p.baseAlpha * 0.65 + p.boost * 0.45);
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fillStyle =
          p.hueMix > 0.45
            ? `rgba(128, 192, 255, ${alpha.toFixed(3)})`
            : `rgba(214, 234, 255, ${alpha.toFixed(3)})`;
        ctx.fill();
      }

      // 4. 事件视界外层光子球光晕与中心暗影核
      const photonHalo = ctx.createRadialGradient(
        geom.cx,
        geom.cy,
        geom.eventRadius * 0.88,
        geom.cx,
        geom.cy,
        geom.eventRadius * 2.15,
      );
      photonHalo.addColorStop(0, "rgba(188, 224, 255, 0.38)");
      photonHalo.addColorStop(0.28, "rgba(104, 168, 255, 0.2)");
      photonHalo.addColorStop(1, "rgba(6, 12, 24, 0)");
      ctx.fillStyle = photonHalo;
      ctx.beginPath();
      ctx.arc(geom.cx, geom.cy, geom.eventRadius * 2.15, 0, Math.PI * 2);
      ctx.fill();

      ctx.beginPath();
      ctx.arc(geom.cx, geom.cy, geom.eventRadius * 0.96, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(4, 8, 18, 0.82)";
      ctx.fill();

      ctx.beginPath();
      ctx.arc(geom.cx, geom.cy, geom.eventRadius, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(196, 228, 255, 0.42)";
      ctx.lineWidth = 1.35;
      ctx.stroke();

      // 5. 前半弧吸积盘光环与前方旋转星尘
      drawDiskArcs(geom.cx, geom.cy, geom.diskInner, geom.diskOuter, true);
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        if (!p.inFront) continue;
        const alpha = Math.min(0.95, p.baseAlpha + p.boost * 0.52);
        const r = p.size * (1 + p.boost * 0.45);
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fillStyle =
          p.hueMix > 0.45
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
          `rgba(182, 224, 255, ${(0.12 * pointer.active).toFixed(3)})`,
        );
        pGlow.addColorStop(
          0.5,
          `rgba(102, 168, 255, ${(0.05 * pointer.active).toFixed(3)})`,
        );
        pGlow.addColorStop(1, "rgba(6, 12, 24, 0)");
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
        const alpha = Math.min(0.32, 0.25 * ripple.strength * fade);
        if (alpha < 0.015) continue;

        ctx.beginPath();
        ctx.arc(ripple.x, ripple.y, radius, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(176, 218, 255, ${alpha.toFixed(3)})`;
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
      data-horizon-canvas="true"
      aria-hidden="true"
    />
  );
}
