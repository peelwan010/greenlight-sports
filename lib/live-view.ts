export interface LiveViewDecision {
  useDiscovery: boolean;
  liveCount: number;
}

export const LIVE_CHECK_FAILED_TEXT = "Couldn't check live matches";

/**
 * A discovery attempt failed when the request itself failed, the route flagged
 * it, or sources errored with no live games found: in that case 0 live is not
 * a confirmed answer and must never be shown as "0 live".
 */
export function liveCheckFailed(
  discovery: { live: number; errors: string[]; failed?: boolean } | null | undefined,
  transportFailed = false,
): boolean {
  if (transportFailed) return true;
  if (!discovery) return false;
  return discovery.failed === true || (discovery.live === 0 && discovery.errors.length > 0);
}

export function liveStatusLabel(input: { liveCount: number; checkFailed: boolean }): string {
  if (input.checkFailed && input.liveCount <= 0) return LIVE_CHECK_FAILED_TEXT;
  return `${input.liveCount} LIVE`;
}

/**
 * Decides whether the Live page shows its saved snapshot's live matches or the
 * direct ESPN discovery list. A stale snapshot is ignored completely (even if it
 * still carries a match that looked live), so one stale match can never hide
 * the real live games.
 */
export function resolveLiveView(input: { stale: boolean; boardLive: number; discoveryLive: number }): LiveViewDecision {
  if (input.stale) return { useDiscovery: true, liveCount: Math.max(0, input.discoveryLive) };
  if (input.boardLive > 0) return { useDiscovery: false, liveCount: input.boardLive };
  if (input.discoveryLive > 0) return { useDiscovery: true, liveCount: input.discoveryLive };
  return { useDiscovery: false, liveCount: 0 };
}
