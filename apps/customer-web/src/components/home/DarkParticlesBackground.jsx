import { useEffect, useRef, useState } from "react";

const DARK_COLORS = [
  "#60A5FA",
  "#93C5FD",
  "#38BDF8",
  "#F8FAFC",
  "#FFBF80",
];

// Vibrant brand-matched colors for the #EAF3DF light-mode home background.
const LIGHT_COLORS = [
  "#1D4ED8",
  "#2563EB",
  "#0284C7",
  "#0D9488",
  "#15803D",
  "#4F46E5",
];

function pickColor(index, isDark) {
  if (isDark) {
    // ~65% bright Antigravity blues, ~25% crisp starlight white, ~10% warm amber accent
    const mod = index % 20;
    if (mod < 13) return DARK_COLORS[mod % 3];
    if (mod < 18) return DARK_COLORS[3];
    return DARK_COLORS[4];
  }
  // ~50% brand royal blue, ~25% sky/teal, ~25% botanical green/indigo
  const mod = index % 12;
  if (mod < 6) return LIGHT_COLORS[mod % 2];
  if (mod < 9) return LIGHT_COLORS[2 + (mod % 2)];
  return LIGHT_COLORS[4 + (mod % 2)];
}

function createParticles(width, height, isDark) {
  const count = width < 640 ? 155 : width < 1024 ? 210 : 260;
  const minAlpha = isDark ? 0.48 : 0.30;
  const alphaSpan = isDark ? 0.47 : 0.40;
  return Array.from({ length: count }, (_, i) => {
    const speed = 8 + Math.random() * 16;
    const angle = Math.random() * Math.PI * 2;
    return {
      x: Math.random() * width,
      y: Math.random() * height,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      radius: 1.0 + Math.random() * 1.4,
      baseAlpha: minAlpha + Math.random() * alphaSpan,
      twinkleSpeed: 0.9 + Math.random() * 1.7,
      phase: Math.random() * Math.PI * 2,
      color: pickColor(i, isDark),
      hasHalo: i % 3 === 0,
    };
  });
}

/**
 * Ambient drifting particle field rendered on the Home page in both dark and light mode.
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
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;

    let width = window.innerWidth;
    let height = window.innerHeight;
    let particles = createParticles(width, height, isDark);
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
        particles = createParticles(nextWidth, nextHeight, isDark);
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
          ctx.globalAlpha = alpha * (isDark ? 0.28 : 0.20);
          ctx.fillStyle = p.color;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.radius * 2.8, 0, Math.PI * 2);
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

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 transform-gpu"
    />
  );
}
