import AppRouter from "./router/AppRouter";
import { useEffect } from "react";
import { installInteractionSounds } from "./utils/interactionSound.js";

function App() {
  useEffect(() => installInteractionSounds(), []);
  useEffect(() => {
    document.documentElement.dataset.appReady = "true";
    window.dispatchEvent(new Event("mc-app-ready"));
  }, []);
  return <AppRouter />;
}

export default App;
