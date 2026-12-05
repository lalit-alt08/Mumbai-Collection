import { useEffect, useRef, useState } from "react";
import { useMediaQuery } from "../../hooks/useMediaQuery";

const REVEAL_THRESHOLD = 0.6;

/**
 * Magic UI-style "Slide Up by Word" reveal for category titles.
 */
export default function LiftoffHeading({ as: Tag = "h2", text, className = "" }) {
  const ref = useRef(null);
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const canAnimate = !reducedMotion && typeof IntersectionObserver !== "undefined";
  const [phase, setPhase] = useState("waiting");

  useEffect(() => {
    const node = ref.current;
    if (!canAnimate || !node) return undefined;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) {
            setPhase((current) => current === "waiting" ? current : "offscreen");
          } else if (entry.intersectionRatio >= REVEAL_THRESHOLD) {
            setPhase((current) => {
              if (current === "waiting") return "first";
              if (current === "offscreen") return "replay";
              return current;
            });
          }
        }
      },
      { threshold: [0, REVEAL_THRESHOLD] }
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [canAnimate]);

  const words = String(text || "").trim().split(/\s+/).filter(Boolean);
  const replaying = phase === "replay";
  const revealed = !canAnimate || phase === "first" || replaying;
  const transition = canAnimate && revealed
    ? `transition-[transform,opacity] ease-[cubic-bezier(0.22,1,0.36,1)] ${replaying ? "duration-[650ms]" : "duration-[1350ms]"}`
    : "transition-none";

  return (
    <Tag ref={ref} aria-label={text} className={className}>
      {words.map((word, index) => (
        <span
          key={`${word}-${index}`}
          aria-hidden="true"
          className={`inline-block mr-[0.26em] last:mr-0 ${transition}`}
          style={{
            transform: revealed ? "translateY(0)" : "translateY(26px)",
            opacity: revealed ? 1 : 0,
            transitionDelay: canAnimate && revealed ? `${replaying ? index * 70 : 60 + index * 160}ms` : "0ms",
          }}
        >
          {word}
        </span>
      ))}
    </Tag>
  );
}
