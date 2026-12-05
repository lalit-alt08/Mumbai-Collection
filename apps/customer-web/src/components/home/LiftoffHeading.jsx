import { useEffect, useRef, useState } from "react";

/**
 * Magic UI-style "Slide Up by Word" reveal for category titles.
 */
export default function LiftoffHeading({ as: Tag = "h2", text, className = "" }) {
  const ref = useRef(null);
  const [revealed, setRevealed] = useState(
    () => typeof IntersectionObserver === "undefined"
  );

  useEffect(() => {
    if (revealed) return undefined;
    const node = ref.current;
    if (!node) return undefined;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setRevealed(true);
          observer.disconnect();
        }
      },
      { threshold: 0.15, rootMargin: "0px 0px -20px 0px" }
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [revealed]);

  const words = String(text || "").trim().split(/\s+/).filter(Boolean);

  return (
    <Tag ref={ref} aria-label={text} className={className}>
      {words.map((word, index) => (
        <span
          key={`${word}-${index}`}
          aria-hidden="true"
          className="inline-block mr-[0.26em] last:mr-0 transition-[transform,opacity] duration-[950ms] ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform"
          style={{
            transform: revealed ? "translateY(0)" : "translateY(20px)",
            opacity: revealed ? 1 : 0,
            transitionDelay: `${index * 110}ms`,
          }}
        >
          {word}
        </span>
      ))}
    </Tag>
  );
}
