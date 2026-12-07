/**
 * How far (ms of game time) the server trusts a client's cycle, for SEND_SHIPS only: the
 * fleet launches at the command's client cycle when it is at most this far behind the
 * server's cycle when the command arrived (so client and server agree on the fleet's
 * timeline). The client runs its game clock on the server's clock (measured from round
 * trips), so a valid client cycle is close to the server's. The command carries the cycle
 * of the client's last tick (up to one 200ms tick old) plus the one-way trip, so this is
 * larger than one tick.
 *
 * ADVANCE_GAME_TIME always advances the game to the server's own time: a client cycle
 * ahead of it would move the game's clock forward for every player.
 */
export const CLIENT_CYCLE_TOLERANCE_MS = 500;

function isValidClientCycle(clientCycle: number | undefined): clientCycle is number {
  return clientCycle !== undefined && Number.isFinite(clientCycle) && clientCycle > 0;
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
