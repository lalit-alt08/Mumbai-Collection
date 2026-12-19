let sharedContext = null;

export function getSharedAudioContext() {
  try {
    if (typeof window === "undefined") return null;
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return null;
    if (!sharedContext || sharedContext.state === "closed") {
      sharedContext = new AudioContextClass();
    }
    return sharedContext;
  } catch {
    return null;
  }
}
