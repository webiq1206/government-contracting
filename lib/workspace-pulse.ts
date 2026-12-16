/** One visibility-aware read per active tab. No cached account data between requests. */
type Listener = (value: string | null, resumed: boolean) => void;

export function createPulse() {
  const listeners = new Set<Listener>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: AbortController | undefined;
  let failures = 0;
  function cancel() {
    clearTimeout(timer);
    active?.abort();
    active = undefined;
  }
  async function poll(resumed = false) {
    if (active || !listeners.size || document.visibilityState === "hidden") return;
    clearTimeout(timer);
    const current = active = new AbortController();
    const deadline = setTimeout(() => current.abort(), 12_000);
    let value: string | null = null;
    try {
      const response = await fetch("/api/today/pulse", { cache: "no-store", mode: "same-origin", signal: current.signal });
      if (response.ok) {
        const data = await response.json();
        if (typeof data?.fingerprint === "string" && data.fingerprint) value = data.fingerprint;
      }
    } catch {
      // Report transient failures to subscribers without retry storms.
    } finally {
      clearTimeout(deadline);
    }
    if (active !== current) return;
    active = undefined;
    failures = value === null ? Math.min(3, failures + 1) : 0;
    timer = setTimeout(() => void poll(), 60_000 * 2 ** failures);
    listeners.forEach(listener => listener(value, resumed));
  }
  function visibility() {
    if (document.visibilityState === "hidden") cancel();
    else void poll(true);
  }
  return (listener: Listener) => {
    listeners.add(listener);
    if (listeners.size === 1) {
      document.addEventListener("visibilitychange", visibility);
      void poll();
    }
    return () => {
      listeners.delete(listener);
      if (!listeners.size) {
        cancel();
        failures = 0;
        document.removeEventListener("visibilitychange", visibility);
      }
    };
  };
}

export const subscribeWorkspacePulse = createPulse();
