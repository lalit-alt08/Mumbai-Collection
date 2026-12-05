import { useEffect, useRef, useState } from "react";

const PARTICLE_COLORS = [
  "#60A5FA",
  "#93C5FD",
  "#4A7ADA",
  "#E2E8F0",
  "#FFBF80",
];

function pickColor(index) {
  // ~65% cool Antigravity blues, ~25% soft starlight white, ~10% warm amber accent
  const mod = index % 20;
  if (mod < 13) return PARTICLE_COLORS[mod % 3];
  if (mod < 18) return PARTICLE_COLORS[3];
  return PARTICLE_COLORS[4];
}

function createParticles(width, height) {
  const count = width < 640 ? 52 : width < 1024 ? 74 : 96;
  return Array.from({ length: count }, (_, i) => {
    const speed = 6 + Math.random() * 14;
    const angle = Math.random() * Math.PI * 2;
    return {
      x: Math.random() * width,
      y: Math.random() * height,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      radius: 0.75 + Math.random() * 1.25,
      baseAlpha: 0.25 + Math.random() * 0.55,
      twinkleSpeed: 0.8 + Math.random() * 1.6,
      phase: Math.random() * Math.PI * 2,
      color: pickColor(i),
      hasHalo: i % 5 === 0,
    };
  });
}

/**
 * Ambient drifting particle field rendered on the Home page in dark mode.
 * Intentionally runs on mobile regardless of reduced-motion or low-power settings.
 */
export default function DarkParticlesBackground() {
  const canvasRef = useRef(null);
  const [isDark, setIsDark] = useState(
    () =>
      typeof document !== "undefined" &&
      document.documentElement.dataset.storeTheme === "dark"
  );

  useEffect(() => {
    const root = document.documentElement;
    const syncTheme = () => {
      setIsDark(root.dataset.storeTheme === "dark");
    };
    syncTheme();

    const observer = new MutationObserver(syncTheme);
    observer.observe(root, {
      attributes: true,
      attributeFilter: ["data-store-theme"],
    });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!isDark) return undefined;
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;

    let width = window.innerWidth;
    let height = window.innerHeight;
    let particles = createParticles(width, height);
    let rafId = null;
    let lastTime = performance.now();

    const syncSize = () => {
      const nextWidth = window.innerWidth;
      const nextHeight = window.innerHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      canvas.width = Math.floor(nextWidth * dpr);
      canvas.height = Math.floor(nextHeight * dpr);
      canvas.style.width = `${nextWidth}px`;
      canvas.style.height = `${nextHeight}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Rescale existing particle positions if viewport changed, or recreate on breakpoint jump
      const prevMobile = width < 640;
      const nextMobile = nextWidth < 640;
      if (prevMobile !== nextMobile) {
        particles = createParticles(nextWidth, nextHeight);
      } else if (width > 0 && height > 0) {
        const sx = nextWidth / width;
        const sy = nextHeight / height;
        for (const p of particles) {
          p.x *= sx;
          p.y *= sy;
        }
      }
      width = nextWidth;
      height = nextHeight;
    };

    syncSize();

    const drawFrame = (now) => {
      if (document.hidden) {
        rafId = null;
        return;
      }

      const dt = Math.min((now - lastTime) / 1000, 0.05);
      lastTime = now;
      const timeSec = now / 1000;

      ctx.clearRect(0, 0, width, height);

      for (const p of particles) {
        p.x += p.vx * dt;
        p.y += p.vy * dt;

        if (p.x < -6) p.x = width + 6;
        else if (p.x > width + 6) p.x = -6;
        if (p.y < -6) p.y = height + 6;
        else if (p.y > height + 6) p.y = -6;

        const twinkle = 0.65 + 0.35 * Math.sin(timeSec * p.twinkleSpeed + p.phase);
        const alpha = p.baseAlpha * twinkle;

        if (p.hasHalo) {
          ctx.globalAlpha = alpha * 0.2;
          ctx.fillStyle = p.color;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.radius * 2.5, 0, Math.PI * 2);
          ctx.fill();
        }

        ctx.globalAlpha = alpha;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.globalAlpha = 1;
      rafId = window.requestAnimationFrame(drawFrame);
    };

    const startLoop = () => {
      if (rafId !== null || document.hidden) return;
      lastTime = performance.now();
      rafId = window.requestAnimationFrame(drawFrame);
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
      } else {
        startLoop();
      }
    };

    window.addEventListener("resize", syncSize, { passive: true });
    document.addEventListener("visibilitychange", onVisibilityChange);
    startLoop();

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", syncSize);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [isDark]);

  if (!isDark) return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0"
    />
  );
}
