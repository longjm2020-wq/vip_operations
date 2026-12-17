import { useEffect, useRef } from "react";
import {
  createPulseField,
  createPulseRenderer,
  type PulseWave,
} from "./workspace-pulse-field";

export function WorkspacePulseBackdrop() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const paint = createPulseRenderer(ctx);
    let field: ReturnType<typeof createPulseField>;
    let frame = 0,
      last = 0,
      time = 0,
      touched = -Infinity;
    const focus = { x: 0.55, y: 0.53 };
    const target = { ...focus };
    const waves: PulseWave[] = [];

    function draw(now: number) {
      if (document.hidden) return;
      if (!motion.matches) {
        frame = requestAnimationFrame(draw);
        const elapsed = now - last;
        if (last && elapsed < (time - touched < 1.6 ? 15 : 32)) return;
        const dt = last ? Math.min(0.08, elapsed / 1000) : 0;
        last = now;
        time += dt;
        const auto = Math.min(1, Math.max(0, (time - touched - 3) / 1.9));
        const ax = 0.55 + 0.107 * Math.sin(time * 0.53);
        const ay = 0.53 + 0.076 * Math.sin(time * 0.79);
        const ease = 1 - Math.exp(-dt * 4.8);
        focus.x += (target.x + (ax - target.x) * auto - focus.x) * ease;
        focus.y += (target.y + (ay - target.y) * auto - focus.y) * ease;
        while (waves.length && time - waves[0].start > 1.5) waves.shift();
      }
      paint(
        field,
        time,
        focus,
        waves,
        document.documentElement.dataset.theme === "light",
      );
    }

    function refresh() {
      cancelAnimationFrame(frame);
      last = 0;
      if (motion.matches) {
        time = 0;
        touched = -Infinity;
        focus.x = 0.55;
        focus.y = 0.53;
        waves.length = 0;
      }
      draw(performance.now());
    }
    const resize = () => {
      const w = Math.max(1, window.innerWidth),
        h = Math.max(1, window.innerHeight);
      const dpr = Math.min(
        window.devicePixelRatio || 1,
        2,
        Math.sqrt(3000000 / (w * h)),
      );
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      ctx.setTransform(canvas.width / w, 0, 0, canvas.height / h, 0, 0);
      field = createPulseField(w, h);
      refresh();
    };
    const move = (e: PointerEvent) => {
      if (motion.matches || !e.isPrimary) return;
      target.x = e.clientX / field.w;
      target.y = e.clientY / field.h;
      touched = time;
      if (e.type === "pointerdown" && e.button === 0) {
        waves.push({ ...target, start: time });
        if (waves.length > 3) waves.shift();
      }
    };
    const leave = () => {
      touched = time - 3;
    };
    const observer = new MutationObserver(refresh);
    observer.observe(document.documentElement, {
      attributeFilter: ["data-theme"],
    });
    window.addEventListener("resize", resize);
    window.addEventListener("pointermove", move, { passive: true });
    window.addEventListener("pointerdown", move, { passive: true });
    window.addEventListener("blur", leave);
    document.addEventListener("mouseleave", leave);
    document.addEventListener("visibilitychange", refresh);
    motion.addEventListener("change", refresh);
    resize();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerdown", move);
      window.removeEventListener("blur", leave);
      document.removeEventListener("mouseleave", leave);
      document.removeEventListener("visibilitychange", refresh);
      motion.removeEventListener("change", refresh);
    };
  }, []);
  return (
    <canvas
      ref={ref}
      className="workspace-future-backdrop-canvas"
      data-pulse-canvas="true"
      aria-hidden="true"
    />
  );
}
