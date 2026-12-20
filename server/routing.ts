/** Road routing providers (OSRM HTTP API v5).
 *
 * The public OSRM demo server is shared and sometimes slow or rate limited. We
 * keep a list of OSRM-compatible servers and "hedge": the first provider gets a
 * head start, and if it has not answered within HEDGE_MS (or it fails) the next
 * one is asked in parallel. The first successful HTTP answer wins and the others
 * are cancelled. A provider that keeps failing is moved to the end of the list
 * for a short while, so a broken server does not add its timeout to every trip.
 *
 * ROUTING_URL accepts one or more base URLs separated by commas, e.g. a
 * self-hosted OSRM first and a public server as fallback. Each base URL must
 * serve `/{route|table}/v1/driving/...`.
 */
export const DEFAULT_ROUTING_URLS = [
  'https://router.project-osrm.org',
  // FOSSGIS OSRM (the engine used on openstreetmap.org), car profile.
  'https://routing.openstreetmap.de/routed-car'
] as const;

const HEDGE_MS = 1_500;
/** Recalculation while driving: the driver is waiting at the wheel, so the
 * second provider is asked after 0.7 s instead of 1.5 s. */
export const NAVIGATION_HEDGE_MS = 700;
const FAILURES_BEFORE_PAUSE = 2;
const PAUSE_MS = 2 * 60_000;
const health = new Map<string, { failures: number; pauseUntil: number }>();

export function routingBaseUrls(): string[] {
  const configured = (process.env.ROUTING_URL || '').split(',')
    .map(value => value.trim().replace(/\/+$/, ''))
    .filter(value => /^https?:\/\//i.test(value));
  return configured.length ? [...new Set(configured)] : [...DEFAULT_ROUTING_URLS];
}

/** Identifies the configured primary router in cache keys. */
export function primaryRoutingUrl() {
  return routingBaseUrls()[0];
}

export function resetRoutingHealth() {
  health.clear();
}

function paused(base: string, now: number) {
  return (health.get(base)?.pauseUntil ?? 0) > now;
}

function recordSuccess(base: string) {
  health.delete(base);
}

function recordFailure(base: string) {
  const state = health.get(base) ?? { failures: 0, pauseUntil: 0 };
  state.failures++;
  if (state.failures >= FAILURES_BEFORE_PAUSE) {
    state.pauseUntil = Date.now() + PAUSE_MS;
    state.failures = 0;
  }
  health.set(base, state);
}

/** Healthy providers first, keeping the configured order otherwise. */
export function orderedRoutingUrls(now = Date.now()) {
  const bases = routingBaseUrls();
  return [...bases.filter(base => !paused(base, now)), ...bases.filter(base => paused(base, now))];
}

type RoutingInit = { signal?: AbortSignal; headers?: Record<string, string> };

/**
 * Fetch `path` (starting with `/route/...` or `/table/...`) from the routing
 * providers. Resolves with the first `ok` response. If none is ok, resolves
 * with the first non-ok response, or rejects with the first error.
 */
export function fetchRouting(path: string, mapFetch: typeof fetch, init: RoutingInit = {},
  { hedgeMs = HEDGE_MS }: { hedgeMs?: number } = {}): Promise<Response> {
  const bases = orderedRoutingUrls();
  const { signal } = init;
  const headers = { 'User-Agent': 'RoteiroDeViagem/1.0', ...init.headers };
  return new Promise<Response>((resolve, reject) => {
    const controllers: AbortController[] = [];
    let next = 0, running = 0, settled = false;
    let firstBad: Response | undefined, firstError: unknown, timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      finish();
    };
    const onAbort = () => settle(() => {
      controllers.forEach(controller => controller.abort(signal?.reason));
      reject(signal?.reason ?? new Error('Consulta de rota cancelada.'));
    });
    const giveUp = () => {
      if (running > 0 || next < bases.length) return;
      settle(() => firstBad ? resolve(firstBad) : reject(firstError ?? new Error('Serviço de rotas indisponível.')));
    };
    const launch = () => {
      if (settled || next >= bases.length) return;
      const base = bases[next++];
      const controller = new AbortController();
      controllers.push(controller);
      running++;
      clearTimeout(timer);
      if (next < bases.length) timer = setTimeout(launch, hedgeMs);
      const requestSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      Promise.resolve()
        .then(() => mapFetch(`${base}${path}`, { signal: requestSignal, headers }))
        .then(response => {
          running--;
          if (settled) return;
          if (response.ok) {
            recordSuccess(base);
            settle(() => {
              controllers.forEach(other => { if (other !== controller) other.abort(); });
              resolve(response);
            });
            return;
          }
          // 4xx other than 429 is a bad request: another provider would answer the same.
          if (response.status >= 500 || response.status === 429) recordFailure(base);
          firstBad ??= response;
          launch();
          giveUp();
        }, error => {
          running--;
          if (settled) return;
          // A cancellation from the caller (possibly via a wrapping fetch) ends the whole lookup.
          if ((error as Error)?.name === 'AbortError' || (error as Error)?.name === 'TimeoutError') {
            settle(() => {
              controllers.forEach(other => other.abort());
              reject(error);
            });
            return;
          }
          recordFailure(base);
          firstError ??= error;
          launch();
          giveUp();
        });
    };
    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
    launch();
  });
}
