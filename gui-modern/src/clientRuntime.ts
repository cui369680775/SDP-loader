export const DEFAULT_WIREGUARD_TOKEN_REFRESH_SEC = 20;

export function wireGuardObserveIntervals(tokenRefreshSec: unknown, resultPullSec: unknown) {
  const refreshIntervalSec = Math.max(1, Number(tokenRefreshSec) || DEFAULT_WIREGUARD_TOKEN_REFRESH_SEC);
  const pollIntervalSec = Math.max(1, Number(resultPullSec) || 5);
  return {
    refreshIntervalSec,
    pollIntervalSec,
    healthIntervalSec: Math.max(5, pollIntervalSec)
  };
}
