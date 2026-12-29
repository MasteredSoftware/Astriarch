/**
 * Test-only routes for the E2E suite and the perf benchmark.
 *
 * These routes are ONLY registered when NODE_ENV=test and should NEVER
 * be reachable in production or staging environments.
 *
 * POST /api/test/cleanup
 *   Removes games and sessions whose name starts with the given prefix
 *   (default "__e2e__") so that E2E test runs start from a clean state.
 *
 * POST /api/test/galaxy-seed  { "seed": <integer> | null }
 *   Sets (or, with null, clears) the galaxy seed used to generate new games,
 *   so the perf benchmark always draws the same map. The seed is process-wide:
 *   it applies to EVERY game started on this backend while it is set, until it
 *   is cleared or the process exits. Only galaxy generation is seeded; gameplay
 *   randomness after that is unaffected.
 *
 * POST /api/test/grant-planet  { "gameName": "__e2e__...", "minHexDistance"?: <integer 1-50> }
 *   Gives the human player of the named in-progress game the unowned planet
 *   nearest its home planet (with minHexDistance: the nearest one at least that
 *   many hexes away), plus one Scout on that planet, by editing the stored game
 *   state directly (no events, no event-checksum update). Responds with
 *   { ok, playerId, homePlanetId, grantedPlanetId, hexDistance }. Connected
 *   clients only see the change after they send SYNC_STATE. Only game names
 *   starting with "__e2e__" are accepted; an invalid minHexDistance gets a 400.
 *   If no planet qualifies, responds 500 with { error, detail } where detail is
 *   the helper's error message.
 *
 * POST /api/test/setup-fleet-attack  { "gameName": "__e2e__...", "scouts"?, "destroyers"?, "cruisers"?, "battleships"? }
 *   Issue #83 scenario: with the first AI's home planet T, gives the human planets
 *   T+2 (staging, holding a large mixed fleet; default 10/10/15/12 ships, strength 744)
 *   and T-2 (every citizen protesting), and gives the AI planet T+1, by editing the stored
 *   game state directly (no events). Each count must be an integer from 0 to 200 when
 *   given, otherwise 400. Responds with { ok, ...FleetAttackSetupResult }. Connected
 *   clients only see the change after SYNC_STATE. Only "__e2e__" game names are
 *   accepted. If the helper throws, responds 500 with { error, detail }.
 *
 * POST /api/test/hand-over-planets  { "gameName": "__e2e__...", "position": <integer 0-7> }
 *   Gives every planet of the player at `position` to the first computer player and drops
 *   their fleets in transit, so the game's next advance destroys them (#123 scenario).
 *   Responds with { ok, playerId, planetIds }. Only "__e2e__" game names are accepted.
 *
 * POST /api/test/game-clock  { "gameName": "__e2e__..." }
 *   Responds with the stored game's { currentCycle, lastSnapshotTime }: how far the server
 *   has played it, whatever the clients show. Also `lastTickAt`: when the server's game
 *   clock last finished advancing the game (ms since the epoch), or null before its first tick.
 *
 * POST /api/test/set-build-state  { "gameName": "__e2e__...", "resources"?, "planets"? }
 *   "Build next ship" (buildLastStarship) scenarios. `resources` ({ energy?, ore?, iridium?, food? },
 *   each a finite number >= 0) sets the human's stored totals (on the home planet; zeroed on the
 *   other owned planets). Each `planets` entry ({ planetId, buildLastStarship?, starshipTypeLastBuilt?,
 *   addSpacePlatforms?, factories?, farms?, mines?, colonies?, buildQueue?: [{ starshipType, remainingCycles? }] }) edits one
 *   planet the human owns; buildQueue replaces the queue without refunds, and `remainingCycles`
 *   (first item only; a 400 on any later item) leaves that many cycles of the planet's production
 *   to finish the item (the planet also gets full production: one Builder, no protest, normal
 *   happiness). Edits the stored game directly (no events). Responds with
 *   { ok, playerId, homePlanetId, ownedPlanetIds, currentCycle }. Connected clients only see the
 *   change after SYNC_STATE. Only "__e2e__" game names are accepted; a malformed body gets a 400;
 *   if the helper throws, responds 500 with { error, detail }.
 */

import { Router, Request, Response } from "express";
import mongoose from "mongoose";
import type * as engine from "astriarch-engine";
import { ServerGameModel } from "../models/Game";
import { saveGameWithConcurrencyProtection } from "../database/DocumentPersistence";
import { logger } from "../utils/logger";
import { WebSocketServer } from "../websocket/WebSocketServer";
import { setTestGalaxySeed } from "../utils/testGalaxySeed";
import { grantNearestPlanetWithScout, GrantPlanetResult, handOverPlanetsToComputer } from "../utils/testScenarios";
import { setupFleetAttack, FleetAttackCounts, FleetAttackSetupResult } from "../utils/testFleetAttackScenario";
import { setBuildState, BuildStateOptions, BuildStateResult } from "../utils/testBuildScenario";

const router: Router = Router();

router.post("/cleanup", async (req: Request, res: Response) => {
  const prefix: string = (req.body?.prefix as string) || "__e2e__";

  // Extra safety guard — only allow the e2e prefix pattern.
  if (!prefix.startsWith("__e2e__")) {
    res.status(400).json({ error: "Invalid prefix: must start with '__e2e__'" });
    return;
  }

  try {
    // Remove games whose name starts with the prefix.
    const gameResult = await ServerGameModel.deleteMany({
      name: { $regex: `^${escapeRegex(prefix)}` },
    });

    // Remove all sessions — safe because this route only exists in NODE_ENV=test.
    const db = mongoose.connection.db;
    let sessionCount = 0;
    if (db) {
      try {
        const sessionResult = await db.collection("sessions").deleteMany({});
        sessionCount = sessionResult.deletedCount ?? 0;
      } catch {
        // Sessions collection may not exist yet — not a fatal error.
      }
    }

    logger.info(
      `[test/cleanup] Deleted ${gameResult.deletedCount} game(s) and ${sessionCount} session(s) with prefix "${prefix}"`,
    );

    res.json({
      ok: true,
      gamesDeleted: gameResult.deletedCount,
      sessionsDeleted: sessionCount,
    });
  } catch (error) {
    logger.error("[test/cleanup] Cleanup failed:", error);
    res.status(500).json({ error: "Cleanup failed" });
  }
});

router.post("/galaxy-seed", (req: Request, res: Response) => {
  const seed: unknown = req.body?.seed;
  if (seed !== null && !(typeof seed === "number" && Number.isInteger(seed))) {
    res.status(400).json({ error: "seed must be an integer or null" });
    return;
  }
  setTestGalaxySeed(seed);
  logger.info(`[test/galaxy-seed] Galaxy seed ${seed === null ? "cleared" : `set to ${seed}`}`);
  res.json({ ok: true, seed });
});

router.post("/grant-planet", async (req: Request, res: Response) => {
  const gameName: unknown = req.body?.gameName;
  if (typeof gameName !== "string" || !gameName.startsWith("__e2e__")) {
    res.status(400).json({ error: "Invalid gameName: must start with '__e2e__'" });
    return;
  }
  const minHexDistance: unknown = req.body?.minHexDistance;
  if (
    minHexDistance !== undefined &&
    !(
      typeof minHexDistance === "number" &&
      Number.isInteger(minHexDistance) &&
      minHexDistance >= 1 &&
      minHexDistance <= 50
    )
  ) {
    res.status(400).json({ error: "minHexDistance must be an integer from 1 to 50 when given" });
    return;
  }

  try {
    const game = await ServerGameModel.findOne({ name: gameName, status: "in_progress" });
    if (!game) {
      res.status(404).json({ error: `In-progress game not found: ${gameName}` });
      return;
    }

    let result: GrantPlanetResult | null = null;
    await saveGameWithConcurrencyProtection(ServerGameModel, String(game._id), async (doc) => {
      result = grantNearestPlanetWithScout(doc.gameState as engine.ModelData, { minHexDistance });
      return { gameState: doc.gameState };
    });
    if (!result) {
      throw new Error("grant-planet transform did not run");
    }
    const granted: GrantPlanetResult = result;

    logger.info(
      `[test/grant-planet] Game "${gameName}": granted planet ${granted.grantedPlanetId} (+1 Scout) to player ${granted.playerId}, ${granted.hexDistance} hex(es) from home planet ${granted.homePlanetId}`,
    );
    res.json({ ok: true, ...granted });
  } catch (error) {
    logger.error("[test/grant-planet] Grant failed:", error);
    // Test-only route: include the cause so the e2e failure names it.
    res
      .status(500)
      .json({ error: "Grant planet failed", detail: error instanceof Error ? error.message : String(error) });
  }
});

const FLEET_ATTACK_COUNT_KEYS = ["scouts", "destroyers", "cruisers", "battleships"] as const;

router.post("/setup-fleet-attack", async (req: Request, res: Response) => {
  const gameName: unknown = req.body?.gameName;
  if (typeof gameName !== "string" || !gameName.startsWith("__e2e__")) {
    res.status(400).json({ error: "Invalid gameName: must start with '__e2e__'" });
    return;
  }
  const counts: FleetAttackCounts = {};
  for (const key of FLEET_ATTACK_COUNT_KEYS) {
    const value: unknown = req.body?.[key];
    if (value === undefined) continue;
    if (!(typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 200)) {
      res.status(400).json({ error: `${key} must be an integer from 0 to 200 when given` });
      return;
    }
    counts[key] = value;
  }

  try {
    const game = await ServerGameModel.findOne({ name: gameName, status: "in_progress" });
    if (!game) {
      res.status(404).json({ error: `In-progress game not found: ${gameName}` });
      return;
    }

    let result: FleetAttackSetupResult | null = null;
    await saveGameWithConcurrencyProtection(ServerGameModel, String(game._id), async (doc) => {
      result = setupFleetAttack(doc.gameState as engine.ModelData, counts);
      return { gameState: doc.gameState };
    });
    if (!result) {
      throw new Error("setup-fleet-attack transform did not run");
    }
    const setup: FleetAttackSetupResult = result;

    logger.info(
      `[test/setup-fleet-attack] Game "${gameName}": ${setup.shipIds.length} ships (strength ${setup.fleetStrength}) on planet ${setup.stagingPlanetId}, target ${setup.targetPlanetId}, AI spare ${setup.aiSparePlanetId}, protesting planet ${setup.collisionPlanetId}`,
    );
    res.json({ ok: true, ...setup });
  } catch (error) {
    logger.error("[test/setup-fleet-attack] Setup failed:", error);
    res
      .status(500)
      .json({ error: "Setup fleet attack failed", detail: error instanceof Error ? error.message : String(error) });
  }
});

const isNonNegativeNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
const isSmallInt = (v: unknown, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max;
const isStarshipType = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 6;

/** Returns an error message for a malformed set-build-state body, or null if it is valid. */
export function validateBuildStateBody(body: Record<string, unknown>): string | null {
  const resources = body.resources;
  if (resources !== undefined) {
    if (typeof resources !== "object" || resources === null) return "resources must be an object";
    for (const [key, value] of Object.entries(resources)) {
      if (!["energy", "ore", "iridium", "food"].includes(key)) return `unknown resource: ${key}`;
      if (!isNonNegativeNumber(value)) return `resources.${key} must be a finite number >= 0`;
    }
  }
  const planets = body.planets;
  if (planets !== undefined) {
    if (!Array.isArray(planets)) return "planets must be an array";
    for (const p of planets as Record<string, unknown>[]) {
      if (typeof p !== "object" || p === null || !Number.isInteger(p.planetId)) return "each planet needs a planetId";
      if (p.buildLastStarship !== undefined && typeof p.buildLastStarship !== "boolean") {
        return "buildLastStarship must be a boolean";
      }
      if (
        p.starshipTypeLastBuilt !== undefined &&
        p.starshipTypeLastBuilt !== null &&
        !isStarshipType(p.starshipTypeLastBuilt)
      ) {
        return "starshipTypeLastBuilt must be a StarShipType (1-6) or null";
      }
      if (p.addSpacePlatforms !== undefined && !isSmallInt(p.addSpacePlatforms, 10)) {
        return "addSpacePlatforms must be an integer from 0 to 10";
      }
      for (const key of ["factories", "farms", "mines", "colonies"] as const) {
        if (p[key] !== undefined && !isSmallInt(p[key], 10)) {
          return `${key} must be an integer from 0 to 10`;
        }
      }
      if (p.buildQueue !== undefined) {
        if (!Array.isArray(p.buildQueue) || p.buildQueue.length > 10)
          return "buildQueue must be an array of at most 10";
        for (const [index, q] of (p.buildQueue as Record<string, unknown>[]).entries()) {
          if (typeof q !== "object" || q === null || !isStarshipType(q.starshipType)) {
            return "each buildQueue item needs a starshipType (1-6)";
          }
          // Production only advances the first item, so progress on a later one would never be reached.
          if (index > 0 && q.remainingCycles !== undefined) {
            return "remainingCycles is only valid on the first buildQueue item";
          }
          if (
            q.remainingCycles !== undefined &&
            !(typeof q.remainingCycles === "number" && q.remainingCycles >= 0 && q.remainingCycles <= 100)
          ) {
            return "buildQueue remainingCycles must be a number from 0 to 100";
          }
        }
      }
    }
  }
  return null;
}

router.post("/hand-over-planets", async (req: Request, res: Response) => {
  const gameName: unknown = req.body?.gameName;
  const position: unknown = req.body?.position;
  if (typeof gameName !== "string" || !gameName.startsWith("__e2e__")) {
    res.status(400).json({ error: "Invalid gameName: must start with '__e2e__'" });
    return;
  }
  if (!(typeof position === "number" && Number.isInteger(position) && position >= 0 && position <= 7)) {
    res.status(400).json({ error: "position must be an integer from 0 to 7" });
    return;
  }

  try {
    const game = await ServerGameModel.findOne({ name: gameName, status: "in_progress" });
    const dbPlayer = game?.players?.find((p) => p.position === position);
    if (!game || !dbPlayer) {
      res.status(404).json({ error: `In-progress game ${gameName} with a player at position ${position} not found` });
      return;
    }

    let planetIds: number[] = [];
    await saveGameWithConcurrencyProtection(ServerGameModel, String(game._id), async (doc) => {
      planetIds = handOverPlanetsToComputer(doc.gameState as engine.ModelData, dbPlayer.Id);
      return { gameState: doc.gameState };
    });

    logger.info(`[test/hand-over-planets] Game "${gameName}": planets ${planetIds} of ${dbPlayer.Id} handed over`);
    res.json({ ok: true, playerId: dbPlayer.Id, planetIds });
  } catch (error) {
    logger.error("[test/hand-over-planets] Failed:", error);
    res
      .status(500)
      .json({ error: "Hand over planets failed", detail: error instanceof Error ? error.message : String(error) });
  }
});

router.post("/game-clock", async (req: Request, res: Response) => {
  const gameName: unknown = req.body?.gameName;
  if (typeof gameName !== "string" || !gameName.startsWith("__e2e__")) {
    res.status(400).json({ error: "Invalid gameName: must start with '__e2e__'" });
    return;
  }
  try {
    const game = await ServerGameModel.findOne({ name: gameName });
    if (!game) {
      res.status(404).json({ error: `Game not found: ${gameName}` });
      return;
    }
    const { currentCycle, lastSnapshotTime } = game.gameState as engine.ModelData;
    const lastTickAt = WebSocketServer.getInstance()?.lastGameClockTick(String(game._id)) ?? null;
    res.json({ currentCycle, lastSnapshotTime, lastTickAt });
  } catch (error) {
    logger.error("[test/game-clock] Failed:", error);
    res
      .status(500)
      .json({ error: "Game clock failed", detail: error instanceof Error ? error.message : String(error) });
  }
});

router.post("/set-build-state", async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const gameName = body.gameName;
  if (typeof gameName !== "string" || !gameName.startsWith("__e2e__")) {
    res.status(400).json({ error: "Invalid gameName: must start with '__e2e__'" });
    return;
  }
  const invalid = validateBuildStateBody(body);
  if (invalid) {
    res.status(400).json({ error: invalid });
    return;
  }
  const options: BuildStateOptions = {
    resources: body.resources as BuildStateOptions["resources"],
    planets: body.planets as BuildStateOptions["planets"],
  };

  try {
    const game = await ServerGameModel.findOne({ name: gameName, status: "in_progress" });
    if (!game) {
      res.status(404).json({ error: `In-progress game not found: ${gameName}` });
      return;
    }

    let result: BuildStateResult | null = null;
    await saveGameWithConcurrencyProtection(ServerGameModel, String(game._id), async (doc) => {
      result = setBuildState(doc.gameState as engine.ModelData, options);
      return { gameState: doc.gameState };
    });
    if (!result) {
      throw new Error("set-build-state transform did not run");
    }
    const state: BuildStateResult = result;

    logger.info(`[test/set-build-state] Game "${gameName}": ${JSON.stringify(options)}`);
    res.json({ ok: true, ...state });
  } catch (error) {
    logger.error("[test/set-build-state] Failed:", error);
    res
      .status(500)
      .json({ error: "Set build state failed", detail: error instanceof Error ? error.message : String(error) });
  }
});

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export { router as testRoutes };
