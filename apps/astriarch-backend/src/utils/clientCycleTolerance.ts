/**
 * How far (ms of game time) the server trusts a client's cycle. The client runs its game
 * clock on the server's clock (measured from round trips), so a valid client cycle is close
 * to the server's:
 * - ADVANCE_GAME_TIME advances the game to the client's cycle when it is at most this far
 *   ahead (so an arrival the client saw is resolved).
 * - SEND_SHIPS launches the fleet at the command's client cycle when it is at most this far
 *   behind the server's cycle when the command arrived (so client and server agree on the
 *   fleet's timeline). The command carries the cycle of the client's last tick (up to one
 *   200ms tick old) plus the one-way trip, so this is larger than one tick.
 */
export const CLIENT_CYCLE_TOLERANCE_MS = 500;

function isValidClientCycle(clientCycle: number | undefined): clientCycle is number {
  return clientCycle !== undefined && Number.isFinite(clientCycle) && clientCycle > 0;
}

/**
 * The cycle to advance the game to for an ADVANCE_GAME_TIME at `serverCycle`: the client's
 * cycle when it is ahead by at most CLIENT_CYCLE_TOLERANCE_MS, otherwise the server's.
 */
export function advanceTargetCycle(serverCycle: number, clientCycle: number | undefined, msPerCycle: number): number {
  if (!isValidClientCycle(clientCycle)) return serverCycle;
  // In ms, with a rounding allowance (cycles are fractions of msPerCycle)
  const aheadMs = (clientCycle - serverCycle) * msPerCycle;
  return aheadMs > 0 && aheadMs <= CLIENT_CYCLE_TOLERANCE_MS + 1e-6 ? clientCycle : serverCycle;
}

/**
 * The cycle to launch a SEND_SHIPS command's fleet at: the command's client cycle, but no
 * earlier than CLIENT_CYCLE_TOLERANCE_MS before the server's cycle when the command was
 * received (so the server's own processing time doesn't count against the client) and no
 * later than the server's current cycle. Undefined for an invalid client cycle (the server
 * launches at its current cycle).
 */
export function acceptedLaunchCycle({
  clientCycle,
  serverCycleAtReceipt,
  serverCycleNow,
  msPerCycle,
}: {
  clientCycle: number | undefined;
  serverCycleAtReceipt: number;
  serverCycleNow: number;
  msPerCycle: number;
}): number | undefined {
  if (!isValidClientCycle(clientCycle)) return undefined;
  const earliest = serverCycleAtReceipt - CLIENT_CYCLE_TOLERANCE_MS / msPerCycle;
  return Math.min(Math.max(clientCycle, earliest), serverCycleNow);
}
