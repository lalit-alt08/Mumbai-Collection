import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Volume2, VolumeX } from "lucide-react";
import { getSoundEffectsEnabled, playInteractionSound, setSoundEffectsEnabled, subscribeToSoundEffects } from "../../utils/interactionSound.js";

export default function SoundEffectsSetting() {
  const enabled = useSyncExternalStore(subscribeToSoundEffects, getSoundEffectsEnabled, () => false);
  const [testResult, setTestResult] = useState("");
  const [testing, setTesting] = useState(false);
  const testSequence = useRef(0);
  const testInFlight = useRef(false);
  useEffect(() => () => { testSequence.current++; }, []);
  useEffect(() => {
    if (!enabled) { testSequence.current++; testInFlight.current = false; setTestResult(""); setTesting(false); }
  }, [enabled]);

  const testSound = async () => {
    if (testInFlight.current) return;
    testInFlight.current = true;
    const sequence = ++testSequence.current;
    setTesting(true);
    const played = await playInteractionSound({ preview: true });
    if (sequence !== testSequence.current) return;
    setTestResult(played
      ? "Sound started. Check media volume if it’s quiet."
      : "Couldn’t play sound. Check your browser’s sound settings, then try again.");
    testInFlight.current = false;
    setTesting(false);
  };

  return (
    <section className="store-theme-picker" aria-labelledby="store-sound-title">
      <div className="flex min-w-0 items-center gap-2">
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#F0F8E8] text-[#22499F]">
          {enabled ? <Volume2 size={15} aria-hidden="true" /> : <VolumeX size={15} aria-hidden="true" />}
        </div>
        <div>
          <h2 id="store-sound-title">Sound effects</h2>
          <p role="status" className="max-w-48">{testResult || "Soft button clicks"}</p>
        </div>
      </div>
      <div className="store-theme-options">
        <button
          type="button"
          className="min-w-14 !min-h-10"
          aria-label="Sound effects"
          aria-pressed={enabled}
          data-click-sound="off"
          onClick={() => {
            testSequence.current++;
            testInFlight.current = false;
            setTestResult("");
            setTesting(false);
            setSoundEffectsEnabled(!enabled);
          }}
        >
          {enabled ? "On" : "Off"}
        </button>
        {enabled && (
          <button
            type="button"
            className="!min-h-10 min-w-11"
            aria-label="Test sound"
            data-click-sound="off"
            disabled={testing}
            onClick={testSound}
          >
            {testing ? "…" : "Test"}
          </button>
        )}
      </div>
    </section>
  );
}
