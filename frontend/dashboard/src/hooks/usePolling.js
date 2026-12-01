import { useEffect } from "react";

/** Call `fn` every `ms` while the tab is visible, and once when it becomes visible again. */
export function usePolling(fn, ms) {
  useEffect(() => {
    const whenVisible = () => {
      if (document.visibilityState === "visible") fn();
    };
    const timer = window.setInterval(whenVisible, ms);
    document.addEventListener("visibilitychange", whenVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", whenVisible);
    };
  }, [fn, ms]);
}
