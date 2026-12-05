import type { ClockSyncFields } from "astriarch-engine";

/**
 * The clock-sync fields for an answer to a request (PONG, the ADVANCE_GAME_TIME
 * response, COMMAND_ACK; see ClockSyncFields): when the request was received
 * (`receivedAt`, stamped before any processing), when the answer is sent (`now`),
 * and the request's `clientSentAt` echoed back, so the client can measure the
 * round trip without the server's processing time and the server clock's offset.
 */
export function clockSyncEcho(requestPayload: unknown, receivedAt: number, now: number = Date.now()): ClockSyncFields {
  const echo: ClockSyncFields = {};
  if (typeof requestPayload === "object" && requestPayload !== null) {
    const clientSentAt = (requestPayload as { clientSentAt?: unknown }).clientSentAt;
    if (typeof clientSentAt === "number" && Number.isFinite(clientSentAt)) {
      echo.clientSentAt = clientSentAt;
    }
  }
  echo.serverReceivedAt = receivedAt;
  echo.serverSentAt = now;
  return echo;
}
