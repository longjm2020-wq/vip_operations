import { useEffect, useRef } from "react";
import { COURT_HEIGHT, drawAmberCourt } from "./workspace-amber-field";

import { createAmberStars, drawAmberStars } from "./workspace-amber-stars";

export function WorkspaceAmberBackdrop() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d", { alpha: false });
    if (!ctx || !canvas) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const focus = { x: 0.5, y: 0.5, strength: 0 };
    const target = { ...focus };
    const flash = { x: 0.5, y: 0.5, age: Infinity };
    let stars: ReturnType<typeof createAmberStars> | undefined;
    const sky = new Image();
    sky.onload = () => {
      if (motion.matches) refresh();
    };
    let frame = 0;
    let last = 0;
    let time = 0;
    let touched = -Infinity;

    function draw(now: number) {
      frame = 0;
      if (document.hidden || !canvas || !ctx) return;
      const dt = Math.min(0.1, (now - last) * 0.001);
      const active = now - touched < 1800 || flash.age < 1.8;
      if (!motion.matches) {
        frame = requestAnimationFrame(draw);
        if (last && dt < (active ? 1 / 45 : 1 / 24)) return;
        time += dt;
        flash.age += dt;
        if (now - touched > 1500) target.strength = 0;
        const ease = 1 - Math.exp(-dt * 7);
        focus.x += (target.x - focus.x) * ease;
        focus.y += (target.y - focus.y) * ease;
        focus.strength +=
          (target.strength - focus.strength) *
          (1 - Math.exp(-dt * (target.strength ? 6 : 2.5)));
      }
      last = now;
      const width = (COURT_HEIGHT * canvas.width) / canvas.height;
      const scale = canvas.height / COURT_HEIGHT;
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      const light = document.documentElement.dataset.theme === "light";
      drawAmberCourt(ctx, width, time, light, focus, flash);
      if (!light) {
        if (!stars) {
          stars = createAmberStars();
          sky.src = "/brand/workspace-amber-haze.webp";
        }
        drawAmberStars(
          ctx,
          stars,
          sky,
          Math.max(1, window.innerWidth),
          Math.max(1, window.innerHeight),
          time,
          focus,
          flash,
        );
      }
    }
    function refresh() {
      cancelAnimationFrame(frame);
      last = 0;
      if (motion.matches) {
        time = 0;
        touched = -Infinity;
        focus.strength = target.strength = 0;
        flash.age = Infinity;
      }
      draw(performance.now());
    }
    const resize = () => {
      const { innerWidth: w, innerHeight: h } = window;
      const dpr = Math.min(
        window.devicePixelRatio || 1,
        1.5,
        Math.sqrt(2400000 / Math.max(1, w * h)),
      );
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      refresh();
    };
    const move = (e: PointerEvent) => {
      if (motion.matches) return;
      touched = performance.now();
      target.x = e.clientX / Math.max(1, window.innerWidth);
      target.y = e.clientY / Math.max(1, window.innerHeight);
      target.strength = 1;
      if (e.type === "pointerdown") {
        flash.x = target.x;
        flash.y = target.y;
        flash.age = 0;
      }
    };
    const leave = () => {
      target.strength = 0;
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
      sky.onload = null;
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
      data-amber-canvas="true"
      aria-hidden="true"
    />
  );
}
