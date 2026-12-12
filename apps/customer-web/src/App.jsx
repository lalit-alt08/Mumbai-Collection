import AppRouter from "./router/AppRouter";
import { useEffect } from "react";

function App() {
  useEffect(() => {
    document.documentElement.dataset.appReady = "true";
    window.dispatchEvent(new Event("mc-app-ready"));
  }, []);
  return <AppRouter />;
}

export default App;
