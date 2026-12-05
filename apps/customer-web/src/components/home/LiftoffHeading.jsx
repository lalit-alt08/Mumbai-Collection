import { useEffect, useRef, useState } from "react";

/**
 * Antigravity-style masked word liftoff reveal for homepage category headings.
 */
export default function LiftoffHeading({ text, className = "" }) {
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
      { threshold: 0.15, rootMargin: "0px 0px -24px 0px" }
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [revealed]);

  const words = String(text || "").trim().split(/\s+/).filter(Boolean);

  return (
    <h2 ref={ref} aria-label={text} className={className}>
      {words.map((word, index) => (
        <span
          key={`${word}-${index}`}
          aria-hidden="true"
          className="inline-block overflow-hidden align-bottom mr-[0.26em] last:mr-0"
        >
          <span
            className={`inline-block transition-[transform,opacity] duration-700 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform ${
              revealed ? "translate-y-0 opacity-100" : "translate-y-[110%] opacity-0"
            }`}
            style={{ transitionDelay: `${index * 55}ms` }}
          >
            {word}
          </span>
        </span>
      ))}
    </h2>
  );
}
