import { describe, it, expect } from "vitest";

import { CLIENT_CYCLE_TOLERANCE_MS, acceptedLaunchCycle, advanceTargetCycle } from "./clientCycleTolerance";

// Fastest (10s per cycle) and Normal (30s per cycle)
describe.each([10_000, 30_000])("client cycle tolerance at %ims per cycle", (msPerCycle) => {
  const ms = (n: number) => n / msPerCycle;

  it("allows 500ms", () => {
    expect(CLIENT_CYCLE_TOLERANCE_MS).toBe(500);
  });

  describe("advanceTargetCycle", () => {
    it("advances to the client's cycle when it is at most the tolerance ahead", () => {
      expect(advanceTargetCycle(10, 10 + ms(200), msPerCycle)).toBe(10 + ms(200));
      expect(advanceTargetCycle(10, 10 + ms(CLIENT_CYCLE_TOLERANCE_MS), msPerCycle)).toBe(
        10 + ms(CLIENT_CYCLE_TOLERANCE_MS),
      );
    });

    it("keeps the server's cycle when the client is further ahead", () => {
      expect(advanceTargetCycle(10, 10 + ms(CLIENT_CYCLE_TOLERANCE_MS + 1), msPerCycle)).toBe(10);
      expect(advanceTargetCycle(10, 10 + ms(2000), msPerCycle)).toBe(10);
    });

    it("keeps the server's cycle when the client is behind", () => {
      expect(advanceTargetCycle(10, 10 - ms(100), msPerCycle)).toBe(10);
      expect(advanceTargetCycle(10, 10, msPerCycle)).toBe(10);
    });

    it("keeps the server's cycle without a valid client cycle", () => {
      for (const clientCycle of [undefined, 0, -1, NaN, Infinity]) {
        expect(advanceTargetCycle(10, clientCycle, msPerCycle)).toBe(10);
      }
    });
  });

  describe("acceptedLaunchCycle", () => {
    const at = (clientCycle: number | undefined) =>
      acceptedLaunchCycle({ clientCycle, serverCycleAtReceipt: 10, serverCycleNow: 10 + ms(80), msPerCycle });

    it("launches at the client's cycle when it is at most the tolerance behind receipt", () => {
      expect(at(10 - ms(300))).toBe(10 - ms(300));
      expect(at(10 - ms(CLIENT_CYCLE_TOLERANCE_MS))).toBeCloseTo(10 - ms(CLIENT_CYCLE_TOLERANCE_MS), 12);
      expect(at(10 + ms(50))).toBe(10 + ms(50));
    });

    it("launches the tolerance before receipt when the client is further behind", () => {
      expect(at(10 - ms(1500))).toBeCloseTo(10 - ms(CLIENT_CYCLE_TOLERANCE_MS), 12);
    });

    it("never launches later than the server's current cycle", () => {
      expect(at(10 + ms(1000))).toBe(10 + ms(80));
    });

    it("has no launch cycle for an invalid client cycle", () => {
      for (const clientCycle of [undefined, 0, -1, NaN, Infinity]) {
        expect(at(clientCycle)).toBeUndefined();
      }
    });
  });
});
