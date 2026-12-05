import { describe, it, expect } from "vitest";

import { clockSyncEcho } from "./clockSync";

describe("clockSyncEcho", () => {
  it("answers with when the request was received and when the answer is sent", () => {
    expect(clockSyncEcho({}, 1000, 1250)).toEqual({ serverReceivedAt: 1000, serverSentAt: 1250 });
  });

  it("echoes the request's clientSentAt when it is a finite number", () => {
    expect(clockSyncEcho({ clientSentAt: 900, gameId: "g" }, 1000, 1250)).toEqual({
      clientSentAt: 900,
      serverReceivedAt: 1000,
      serverSentAt: 1250,
    });
  });

  it("ignores a clientSentAt that is not a finite number", () => {
    for (const clientSentAt of ["900", NaN, Infinity, null, undefined]) {
      expect(clockSyncEcho({ clientSentAt }, 1000, 1250)).toEqual({ serverReceivedAt: 1000, serverSentAt: 1250 });
    }
  });

  it("ignores a payload that is not an object", () => {
    for (const payload of [null, undefined, "x", 5]) {
      expect(clockSyncEcho(payload, 1000, 1250)).toEqual({ serverReceivedAt: 1000, serverSentAt: 1250 });
    }
  });

  it("stamps the send time with Date.now() by default", () => {
    const before = Date.now();
    const echo = clockSyncEcho({}, before);
    expect(echo.serverSentAt).toBeGreaterThanOrEqual(before);
    expect(echo.serverSentAt).toBeLessThanOrEqual(Date.now());
  });
});
