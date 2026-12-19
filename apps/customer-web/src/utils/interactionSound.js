import safeStorage from "./safeStorage.js";
import { getSharedAudioContext } from "./audioContext.js";

export const SOUND_EFFECTS_STORAGE_KEY = "mumbai_sound_effects";
const SOUND_EFFECTS_CHANGED = "mumbai-sound-effects-changed";
const CLICK_URL = new URL("../assets/sounds/click.mp3", import.meta.url).href;
const CLICK_COOLDOWN_MS = 120;
const MAX_CLICK_DELAY_MS = 200;
const MAX_PREVIEW_DELAY_MS = 1500;
const CLICK_VOLUME = 0.18;
let encodedClip = null;
let decodedClip = null;
let readyClip = null;
let activeSource = null;
let requestSequence = 0;
let lastTapAt = -Infinity;

export const getSoundEffectsEnabled = () => safeStorage.getItem(SOUND_EFFECTS_STORAGE_KEY) === "true";

function stopClickSound() {
  requestSequence += 1;
  lastTapAt = -Infinity;
  const source = activeSource;
  activeSource = null;
  try { source?.stop(); } catch { /* Audio must never interrupt the UI. */ }
}

export function subscribeToSoundEffects(onChange) {
  const onStorage = event => {
    if (event.key === null || event.key === SOUND_EFFECTS_STORAGE_KEY) onChange();
  };
  window.addEventListener(SOUND_EFFECTS_CHANGED, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(SOUND_EFFECTS_CHANGED, onChange);
    window.removeEventListener("storage", onStorage);
  };
}

function loadEncodedClip() {
  if (!encodedClip) {
    encodedClip = Promise.resolve().then(() => fetch(CLICK_URL)).then(response => {
      if (!response.ok) throw new Error("Click sound unavailable");
      return response.arrayBuffer();
    }).catch(() => { encodedClip = null; return null; });
  }
  return encodedClip;
}

function loadDecodedClip(context) {
  if (!decodedClip) {
    decodedClip = loadEncodedClip().then(bytes => {
      if (!bytes) throw new Error("Click sound unavailable");
      return context.decodeAudioData(bytes.slice(0));
    }).then(buffer => {
      readyClip = buffer;
      return buffer;
    }).catch(() => { decodedClip = null; return null; });
  }
  return decodedClip;
}

function startClip(context, buffer) {
  let source;
  let gain;
  try {
    try { activeSource?.stop(); } catch { /* Already stopped by the browser. */ }
    source = context.createBufferSource();
    gain = context.createGain();
    source.buffer = buffer;
    gain.gain.setValueAtTime(CLICK_VOLUME, context.currentTime);
    source.connect(gain);
    gain.connect(context.destination);
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
      if (activeSource === source) activeSource = null;
    };
    activeSource = source;
    source.start();
    return true;
  } catch {
    try { source?.disconnect(); gain?.disconnect(); } catch { /* Best effort. */ }
    if (activeSource === source) activeSource = null;
    return false;
  }
}

export async function playInteractionSound({ preview = false } = {}) {
  try {
    if (!getSoundEffectsEnabled() || document.hidden) return false;
    const now = performance.now();
    if (now - lastTapAt < CLICK_COOLDOWN_MS) return false;
    lastTapAt = now;
    const sequence = ++requestSequence;
    const context = getSharedAudioContext();
    if (!context) return false;
    // Start ready audio before React performs the button's potentially expensive action.
    // Even awaiting an already resolved promise here drops clicks on slower phones.
    if (readyClip && context.state === "running") return startClip(context, readyClip);

    // Resume still happens inside a user gesture. Ordinary taps never queue stale feedback.
    const resume = context.state === "running" ? Promise.resolve() : context.resume();
    const [buffer] = await Promise.all([loadDecodedClip(context), resume]);
    const maxDelay = preview ? MAX_PREVIEW_DELAY_MS : MAX_CLICK_DELAY_MS;
    if (!buffer || sequence !== requestSequence || !getSoundEffectsEnabled() || document.hidden ||
        context.state !== "running" || performance.now() - now > maxDelay) return false;
    return startClip(context, buffer);
  } catch {
    return false;
  }
}

export function setSoundEffectsEnabled(enabled) {
  safeStorage.setItem(SOUND_EFFECTS_STORAGE_KEY, Boolean(enabled));
  if (!enabled) stopClickSound();
  window.dispatchEvent(new Event(SOUND_EFFECTS_CHANGED));
  // Enabling explicitly requests a preview, which may need to load the clip first.
  if (enabled) return playInteractionSound({ preview: true });
}

export function installInteractionSounds() {
  const onPreferenceChange = () => {
    if (getSoundEffectsEnabled()) {
      const context = getSharedAudioContext();
      if (context) void loadDecodedClip(context);
    } else stopClickSound();
  };
  const onClick = event => {
    if (!event.isTrusted || event.button > 0 || !getSoundEffectsEnabled()) return;
    const target = event.target?.closest ? event.target : event.target?.parentElement;
    if (!target || target.closest('[data-click-sound="off"]')) return;
    const hapticSwitch = target.closest(".haptic-tap-target__switch");
    const control = hapticSwitch
      ? hapticSwitch.closest(".haptic-tap-target")?.querySelector('button, a[href], [role="button"]')
      : target.closest('button, a[href], [role="button"], [role="tab"], [role="switch"], summary, input[type="button"], input[type="submit"], input[type="reset"], input[type="checkbox"], input[type="radio"]');
    if (!control || control.matches(":disabled") || hapticSwitch?.disabled ||
        control.closest('[aria-disabled="true"], [inert], [hidden], [aria-hidden="true"]')) return;
    void playInteractionSound();
  };
  const onVisibility = () => { if (document.hidden) stopClickSound(); };
  const unsubscribe = subscribeToSoundEffects(onPreferenceChange);
  onPreferenceChange();
  // Capture also observes controls whose React handlers stop propagation.
  document.addEventListener("click", onClick, true);
  document.addEventListener("visibilitychange", onVisibility);
  return () => {
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("visibilitychange", onVisibility);
    unsubscribe();
    stopClickSound();
  };
}
