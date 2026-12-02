import { useEffect, useState } from "react";

export function useMediaQuery(query, fallback = false) {
  const [matches, setMatches] = useState(() => globalThis.matchMedia?.(query).matches ?? fallback);

  useEffect(() => {
    const media = globalThis.matchMedia?.(query);
    if (!media) return;
    const update = () => setMatches(media.matches);
    update();

    if (media.addEventListener) {
      media.addEventListener("change", update);
      return () => media.removeEventListener("change", update);
    }
    media.addListener(update);
    return () => media.removeListener(update);
  }, [query]);

  return matches;
}
