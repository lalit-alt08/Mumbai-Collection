import safeStorage from "./safeStorage.js";

export const SOUND_EFFECTS_STORAGE_KEY = "mumbai_sound_effects";
const SOUND_EFFECTS_CHANGED = "mumbai-sound-effects-changed";
const CLICK_URL = new URL("../assets/sounds/click.mp3", import.meta.url).href;
const CLICK_COOLDOWN_MS = 120;
const MAX_CLICK_DELAY_MS = 200;
const MAX_PREVIEW_DELAY_MS = 1500;
const CLICK_VOLUME = 0.35;
let player = null;
let pendingPlayback = null;
let lastTapAt = -Infinity;

export const getSoundEffectsEnabled = () => safeStorage.getItem(SOUND_EFFECTS_STORAGE_KEY) === "true";

function stopClickSound(resetCooldown = true) {
  const pending = pendingPlayback;
  pendingPlayback = null;
  if (pending) {
    clearTimeout(pending.timer);
    pending.resolve(false);
  }
  if (resetCooldown) lastTapAt = -Infinity;
  try { player?.pause(); } catch { /* Audio must never interrupt shopping. */ }
  try { if (player) player.currentTime = 0; } catch { /* Metadata may not be ready. */ }
}

function getPlayer() {
  try {
    if (typeof window === "undefined" || !window.Audio) return null;
    if (!player) {
      const audio = new window.Audio();
      audio.preload = "auto";
      audio.volume = CLICK_VOLUME;
      audio.src = CLICK_URL;
      audio.load();
      player = audio;
    } else if (player.error) {
      player.load();
    }
    return player;
  } catch {
    return null;
  }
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

export function playInteractionSound({ preview = false } = {}) {
  if (!getSoundEffectsEnabled() || document.hidden) return Promise.resolve(false);
  const now = performance.now();
  if (!preview && now - lastTapAt < CLICK_COOLDOWN_MS) return Promise.resolve(false);
  const audio = getPlayer();
  if (!audio) return Promise.resolve(false);
  const ready = audio.readyState >= 2;
  stopClickSound();
  lastTapAt = now;

  return new Promise(resolve => {
    const pending = { resolve, timer: null };
    pendingPlayback = pending;
    const finish = played => {
      // An old play() rejection must never pause a newer tap on the shared player.
      if (pendingPlayback !== pending) return;
      if (!played) { stopClickSound(false); return; }
      pendingPlayback = null;
      clearTimeout(pending.timer);
      resolve(true);
    };
    // Ready media can briefly seek when replayed. Do not let a busy React action
    // mistake its queued play notification for an audio download that stalled.
    pending.timer = setTimeout(() => finish(false), preview || ready ? MAX_PREVIEW_DELAY_MS : MAX_CLICK_DELAY_MS);
    try {
      // Invoke native playback synchronously within the trusted user gesture.
      // One cached media element also avoids AudioContext suspension/resume races.
      const playback = audio.play();
      Promise.resolve(playback).then(
        () => finish(getSoundEffectsEnabled() && !document.hidden),
        () => finish(false),
      );
    } catch {
      finish(false);
    }
  });
}

export function setSoundEffectsEnabled(enabled) {
  safeStorage.setItem(SOUND_EFFECTS_STORAGE_KEY, Boolean(enabled));
  if (!enabled) stopClickSound();
  window.dispatchEvent(new Event(SOUND_EFFECTS_CHANGED));
  return enabled ? playInteractionSound({ preview: true }) : Promise.resolve(false);
}

export function installInteractionSounds() {
  const onPreferenceChange = () => {
    if (getSoundEffectsEnabled()) getPlayer();
    else stopClickSound();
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
  document.addEventListener("click", onClick, true);
  document.addEventListener("visibilitychange", onVisibility);
  return () => {
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("visibilitychange", onVisibility);
    unsubscribe();
    stopClickSound();
  };
}
