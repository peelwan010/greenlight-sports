export interface LiveViewDecision {
  useDiscovery: boolean;
  liveCount: number;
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
