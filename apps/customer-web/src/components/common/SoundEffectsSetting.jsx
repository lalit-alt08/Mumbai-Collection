import { useSyncExternalStore } from "react";
import { Volume2, VolumeX } from "lucide-react";
import { getSoundEffectsEnabled, setSoundEffectsEnabled, subscribeToSoundEffects } from "../../utils/interactionSound.js";

export default function SoundEffectsSetting() {
  const enabled = useSyncExternalStore(subscribeToSoundEffects, getSoundEffectsEnabled, () => false);

  return (
    <section className="store-theme-picker" aria-labelledby="store-sound-title">
      <div className="flex min-w-0 items-center gap-2">
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#F0F8E8] text-[#22499F]">
          {enabled ? <Volume2 size={15} aria-hidden="true" /> : <VolumeX size={15} aria-hidden="true" />}
        </div>
        <div>
          <h2 id="store-sound-title">Sound effects</h2>
          <p>Soft button clicks</p>
        </div>
      </div>
      <div className="store-theme-options">
        <button
          type="button"
          className="min-w-14 !min-h-10"
          aria-label="Sound effects"
          aria-pressed={enabled}
          data-click-sound="off"
          onClick={() => setSoundEffectsEnabled(!enabled)}
        >
          {enabled ? "On" : "Off"}
        </button>
      </div>
    </section>
  );
}
