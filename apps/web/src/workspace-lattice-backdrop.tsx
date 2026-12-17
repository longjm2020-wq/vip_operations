import { useEffect, useRef, useState } from "react";
import {
  WorkspaceImageWarpRenderer,
  type WarpImpulseSample,
} from "./workspace-image-warp";
import {
  LATTICE_IMPULSE_LIFETIME_MS,
  LATTICE_IMPULSE_SPEED,
  buildLatticeEdges,
  createLatticeNodes,
  pruneLatticeImpulses,
  sampleNeuralStrandPoints,
  stepLatticeNodes,
  type LatticeEdge,
  type LatticeImpulse,
  type LatticeNode,
  type LatticePointer,
} from "./workspace-lattice-field";

const MAX_IMPULSES = 8;
const LATTICE_BACKDROP_SRC = "/brand/workspace-lattice-reveal.jpg";

/** 将平滑连续折线压入 Path2D（Quadratic 贝塞尔拟合，避免折线棱角）。 */
function appendSmoothCurve(path: Path2D, coords: Float32Array): void {
  const count = coords.length >> 1;
  if (count < 2) return;
  path.moveTo(coords[0], coords[1]);
  for (let i = 1; i < count - 1; i++) {
    const cx = coords[i * 2];
    const cy = coords[i * 2 + 1];
    const nx = (cx + coords[(i + 1) * 2]) * 0.5;
    const ny = (cy + coords[(i + 1) * 2 + 1]) * 0.5;
    path.quadraticCurveTo(cx, cy, nx, ny);
  }
  path.lineTo(coords[(count - 1) * 2], coords[(count - 1) * 2 + 1]);
}

/**
 * 「量子神经织网」全视口动态背景画布：
 * 1. 叠加在底图微透层之上，构建流动量子神经丝带、拓扑突触与粒子群；
 * 2. 鼠标滑过时实时点亮局部神经网络、牵引微粒位移、建立临时突触吸附线并触发传导脉冲波。
 */
export function WorkspaceLatticeBackdrop() {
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
    let nodes: LatticeNode[] = [];
    let edges: LatticeEdge[] = [];
    let pointerSnapDist = 200;
    let frame = 0;
    let lastPaintAt = 0;
    let disposed = false;
    let isLight = document.documentElement.dataset.theme === "light";

    const targetPointer = { x: -9999, y: -9999, inside: false, lastMoveAt: 0 };
    const pointer: LatticePointer = { x: -9999, y: -9999, active: 0 };
    let impulses: LatticeImpulse[] = [];
    let lastSpawn: { x: number; y: number; at: number } | null = null;

    const warpRenderer = new WorkspaceImageWarpRenderer(
      warpCanvas,
      LATTICE_BACKDROP_SRC,
      "lattice",
      (ready) => {
        if (disposed) return;
        setWarpReady(ready);
        if (ready) {
          lastPaintAt = 0;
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

      nodes = createLatticeNodes(width, height);
      const maxEdgeDist = Math.max(125, Math.min(210, Math.min(width, height) * 0.23));
      pointerSnapDist = Math.max(165, Math.min(240, maxEdgeDist * 1.15));
      edges = buildLatticeEdges(nodes, maxEdgeDist, 4);
      lastPaintAt = 0;
      render(performance.now(), true);
    };

    const render = (now: number, force = false) => {
      frame = 0;
      if (disposed || !width || !height) return;

      const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      const idle =
        !targetPointer.inside &&
        pointer.active < 0.015 &&
        impulses.length === 0;
      const interval = reduced ? 1000 : idle ? 38 : 20;
      if (!force && lastPaintAt && now - lastPaintAt < interval) {
        schedule();
        return;
      }
      lastPaintAt = now;

      const recentlyMoved = targetPointer.inside && now - targetPointer.lastMoveAt < 2600;
      const targetActive = recentlyMoved ? 1 : targetPointer.inside ? 0.58 : 0;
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

      impulses = pruneLatticeImpulses(impulses, now);
      const timeSec = reduced ? 0 : now * 0.001;
      stepLatticeNodes(nodes, width, height, timeSec, now, pointer, impulses);

      // 先同步推进底层「量子神经织网」图像纹理的逐像素流动与鼠标推波扭曲
      const warpImpulses: WarpImpulseSample[] = impulses.map((item) => ({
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

      // 1. 鼠标跟随神经磁场微光（叠加于底图之上，增强交互反馈）
      if (pointer.active > 0.015 && !reduced) {
        const halo = ctx.createRadialGradient(
          pointer.x,
          pointer.y,
          0,
          pointer.x,
          pointer.y,
          240,
        );
        halo.addColorStop(
          0,
          isLight
            ? `rgba(47, 112, 227, ${(0.075 * pointer.active).toFixed(3)})`
            : `rgba(62, 230, 224, ${(0.12 * pointer.active).toFixed(3)})`,
        );
        halo.addColorStop(
          0.5,
          isLight
            ? `rgba(38, 162, 196, ${(0.035 * pointer.active).toFixed(3)})`
            : `rgba(84, 152, 255, ${(0.055 * pointer.active).toFixed(3)})`,
        );
        halo.addColorStop(
          1,
          isLight ? "rgba(244, 248, 254, 0)" : "rgba(8, 18, 32, 0)",
        );
        ctx.fillStyle = halo;
        ctx.fillRect(pointer.x - 240, pointer.y - 240, 480, 480);
      }

      // 2. 多股主干量子神经光丝（沿对角线轻盈舒展流淌）
      const strandGrad = ctx.createLinearGradient(0, height * 0.2, width, height * 0.8);
      if (isLight) {
        strandGrad.addColorStop(0, "rgba(24, 148, 174, 0.2)");
        strandGrad.addColorStop(0.5, "rgba(47, 112, 227, 0.2)");
        strandGrad.addColorStop(1, "rgba(92, 102, 212, 0.16)");
      } else {
        strandGrad.addColorStop(0, "rgba(54, 224, 212, 0.26)");
        strandGrad.addColorStop(0.5, "rgba(92, 168, 255, 0.24)");
        strandGrad.addColorStop(1, "rgba(128, 126, 255, 0.2)");
      }

      ctx.strokeStyle = strandGrad;
      ctx.lineCap = "round";
      for (let s = 0; s < 4; s++) {
        const pts = sampleNeuralStrandPoints(width, height, timeSec, s, 32, pointer);
        const path = new Path2D();
        appendSmoothCurve(path, pts);
        ctx.globalAlpha = s % 2 === 0 ? (isLight ? 0.42 : 0.56) : isLight ? 0.24 : 0.34;
        ctx.lineWidth = s === 0 ? 1.4 : 0.95;
        ctx.stroke(path);
      }
      ctx.globalAlpha = 1;

      // 3. 量子突触拓扑连线 + 行进光信号脉冲粒子
      const basePath = new Path2D();
      const signalPoints: Array<{ x: number; y: number; alpha: number }> = [];

      for (let i = 0; i < edges.length; i++) {
        const edge = edges[i];
        const a = nodes[edge.a];
        const b = nodes[edge.b];
        const energy = Math.max(a.activation, b.activation);

        if (energy > 0.2) {
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.strokeStyle = isLight
            ? a.hueMix > 0.5
              ? `rgba(47, 112, 227, ${(0.12 + energy * 0.28).toFixed(3)})`
              : `rgba(24, 152, 178, ${(0.14 + energy * 0.3).toFixed(3)})`
            : a.hueMix > 0.5
              ? `rgba(116, 178, 255, ${(0.18 + energy * 0.42).toFixed(3)})`
              : `rgba(72, 232, 220, ${(0.2 + energy * 0.44).toFixed(3)})`;
          ctx.lineWidth = 0.85 + energy * 1.1;
          ctx.stroke();

          if (!reduced) {
            const travel = (timeSec * 0.65 + edge.pulseOffset) % 1;
            signalPoints.push({
              x: a.x + (b.x - a.x) * travel,
              y: a.y + (b.y - a.y) * travel,
              alpha: isLight ? 0.26 + energy * 0.34 : 0.38 + energy * 0.52,
            });
          }
        } else {
          basePath.moveTo(a.x, a.y);
          basePath.lineTo(b.x, b.y);
        }
      }

      ctx.strokeStyle = isLight
        ? "rgba(47, 112, 227, 0.1)"
        : "rgba(86, 168, 226, 0.14)";
      ctx.lineWidth = 0.75;
      ctx.stroke(basePath);

      // 4. 鼠标吸附临时神经丝（动态将指针与附近高亮量子节点织网连接）
      if (pointer.active > 0.02) {
        const snapSq = pointerSnapDist * pointerSnapDist;
        for (let i = 0; i < nodes.length; i++) {
          const n = nodes[i];
          if (n.layer === 0) continue;
          const dx = pointer.x - n.x;
          const dy = pointer.y - n.y;
          const dSq = dx * dx + dy * dy;
          if (dSq >= snapSq) continue;
          const factor = 1 - Math.sqrt(dSq) / pointerSnapDist;
          const alpha = factor * factor * (isLight ? 0.3 : 0.48) * pointer.active;
          if (alpha < 0.02) continue;

          ctx.beginPath();
          ctx.moveTo(pointer.x, pointer.y);
          ctx.lineTo(n.x, n.y);
          ctx.strokeStyle = isLight
            ? `rgba(47, 112, 227, ${alpha.toFixed(3)})`
            : `rgba(98, 238, 232, ${alpha.toFixed(3)})`;
          ctx.lineWidth = 0.7 + factor * 0.8;
          ctx.stroke();
        }
      }

      // 5. 滑动触发的量子激发波环
      for (let i = 0; i < impulses.length; i++) {
        const impulse = impulses[i];
        const ageMs = now - impulse.born;
        if (ageMs < 0 || ageMs >= LATTICE_IMPULSE_LIFETIME_MS) continue;
        const radius = ageMs * 0.001 * LATTICE_IMPULSE_SPEED;
        const fade =
          Math.exp(-1.1 * (ageMs * 0.001)) *
          (1 - ageMs / LATTICE_IMPULSE_LIFETIME_MS);
        const alpha = Math.min(
          isLight ? 0.22 : 0.32,
          (isLight ? 0.18 : 0.26) * impulse.strength * fade,
        );
        if (alpha < 0.015) continue;

        ctx.beginPath();
        ctx.arc(impulse.x, impulse.y, radius, 0, Math.PI * 2);
        ctx.strokeStyle = isLight
          ? `rgba(47, 112, 227, ${alpha.toFixed(3)})`
          : `rgba(94, 236, 230, ${alpha.toFixed(3)})`;
        ctx.lineWidth = 1.1;
        ctx.stroke();
      }

      // 6. 沿突触传导线游走的量子脉冲微光点
      for (let i = 0; i < signalPoints.length; i++) {
        const pt = signalPoints[i];
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 1.6, 0, Math.PI * 2);
        ctx.fillStyle = isLight
          ? `rgba(47, 112, 227, ${pt.alpha.toFixed(3)})`
          : `rgba(170, 248, 255, ${pt.alpha.toFixed(3)})`;
        ctx.fill();
      }

      // 7. 渲染三层量子节点粒子（发光核 + 外晕）
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        const baseAlpha = isLight
          ? n.layer === 0
            ? 0.14
            : n.layer === 1
              ? 0.26
              : 0.38
          : n.layer === 0
            ? 0.22
            : n.layer === 1
              ? 0.42
              : 0.62;
        const alpha = Math.min(isLight ? 0.64 : 0.95, baseAlpha + n.activation * (isLight ? 0.34 : 0.55));
        const r = n.radius * (1 + n.activation * 0.55);

        if (n.activation > 0.24) {
          ctx.beginPath();
          ctx.arc(n.x, n.y, r * 3.1, 0, Math.PI * 2);
          ctx.fillStyle = isLight
            ? n.hueMix > 0.5
              ? `rgba(47, 112, 227, ${(n.activation * 0.1).toFixed(3)})`
              : `rgba(24, 152, 178, ${(n.activation * 0.11).toFixed(3)})`
            : n.hueMix > 0.5
              ? `rgba(116, 178, 255, ${(n.activation * 0.16).toFixed(3)})`
              : `rgba(74, 236, 224, ${(n.activation * 0.18).toFixed(3)})`;
          ctx.fill();
        }

        ctx.beginPath();
        ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
        ctx.fillStyle = isLight
          ? n.hueMix > 0.55
            ? `rgba(47, 112, 227, ${alpha.toFixed(3)})`
            : `rgba(24, 152, 178, ${alpha.toFixed(3)})`
          : n.hueMix > 0.55
            ? `rgba(148, 198, 255, ${alpha.toFixed(3)})`
            : `rgba(112, 244, 236, ${alpha.toFixed(3)})`;
        ctx.fill();
      }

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
        if (dist >= 44 && dt >= 70) {
          spawnImpulse(x, y, Math.min(1.2, 0.72 + dist / Math.max(60, dt * 1.8)), now);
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
      spawnImpulse(event.clientX, event.clientY, 1.25, now);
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

    const themeObserver = new MutationObserver(() => {
      const nextLight = document.documentElement.dataset.theme === "light";
      if (nextLight === isLight) return;
      isLight = nextLight;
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
        data-warp-canvas="lattice"
        data-warp-ready={warpReady ? "true" : "false"}
        aria-hidden="true"
      />
      <canvas
        ref={canvasRef}
        className="workspace-future-backdrop-canvas"
        data-lattice-canvas="true"
        aria-hidden="true"
      />
    </>
  );
}
