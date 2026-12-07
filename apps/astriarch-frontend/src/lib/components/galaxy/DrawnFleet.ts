import type { FleetData, PlayerData, ClientModelData, StarShipType } from 'astriarch-engine';
import Konva from 'konva';
import { DrawnTravelLine, TravelLineType } from './DrawnTravelLine';
import { FleetMotion, fleetParsecsPerMs } from './fleetMotion';
import {
	expectedArrivalResolutionMs,
	isLaunchPending,
	launchLag
} from '#lib/services/serverRoundTrip.ts';

const FLEET_ICON_SIZE = 16;
const ETA_TEXT_SIZE = 8;

// SVG path data for different ship types
const SHIP_PATHS = {
	scout:
		'M36.2629 44.0343L27.1314 18L27.1314 44.0343L36.2629 52V44.0343Z M18 44.0343L27.1314 18L27.1314 44.0343L18 52L18 44.0343Z',
	destroyer:
		'M33.5075 22.702L25.5 11L25.5 28.4503L33.5075 33.9934L33.5075 42L40 36.8676L37.8358 32.1457L37.8358 20.649L35.0224 17.5695L33.5075 22.702Z M17.4925 22.702L25.5 11L25.5 28.4503L17.4925 33.9934L17.4925 42L11 36.8676L13.1642 32.1457L13.1642 20.649L15.9776 17.5695L17.4925 22.702Z',
	cruiser:
		'M44 36.2571L29.04 11L29.04 21.2971L27.0971 21.2971L27.0971 38.9771L30.0114 38.9771L30.0114 45L39.1429 38.0057L40.5029 38.0057L44 36.2571Z M10.1943 36.2571L25.1543 11L25.1543 21.2971L27.0971 21.2971L27.0971 38.9771L24.1829 38.9771L24.1829 45L15.0514 38.0057L13.6914 38.0057L10.1943 36.2571Z',
	battleship:
		'M23.5772 16.9008L28 11L28 40.6446L24.9594 45L11 39.9421L11 35.7273L21.0894 17.7438L21.0894 28.9835L23.5772 28.9835L23.5772 16.9008Z M32.4228 16.9008L28 11L28 40.6446L31.0407 45L45 39.9421L45 35.7273L34.9106 17.7438L34.9106 28.9835L32.4228 28.9835L32.4228 16.9008Z'
};

/**
 * True while a fleet is still traveling. A fleet that reached an unowned planet
 * stays in fleetsInTransit (with parsecsToDestination <= 0 and
 * awaitingConflictResolution set) until the server resolves the conflict; it
 * has arrived, so it must not be drawn as in transit.
 */
export function isFleetInTransit(f: FleetData): boolean {
	return (
		!!f.totalTravelDistance &&
		f.totalTravelDistance > 0 &&
		f.parsecsToDestination !== null &&
		f.parsecsToDestination > 0 &&
		!f.awaitingConflictResolution &&
		!!f.destinationHexMidPoint &&
		!!f.travelingFromHexMidPoint
	);
}

/**
 * True while a fleet is drawn on the galaxy: in transit, or arrived at a planet the
 * player doesn't own and awaiting the server's resolution. It stays drawn (easing
 * in, see FleetMotion.setArrivalDelay()) until the resolution removes it, so it
 * never looks landed before the planet's fate is known.
 */
export function isFleetDrawn(f: FleetData): boolean {
	if (isFleetInTransit(f)) return true;
	return (
		!!f.awaitingConflictResolution &&
		!!f.totalTravelDistance &&
		f.totalTravelDistance > 0 &&
		f.parsecsToDestination !== null &&
		!!f.destinationHexMidPoint &&
		!!f.travelingFromHexMidPoint
	);
}

/**
 * The id of the planet the fleet is headed to, or null if the destination planet
 * isn't known. Scans the known planets, so DrawnFleet caches it.
 */
export function destinationPlanetId(fleet: FleetData, model: ClientModelData): number | null {
	const dest = fleet.destinationHexMidPoint;
	if (!dest || !model.clientPlanets) return null;
	const planet = model.clientPlanets.find(
		(p) =>
			!!p.boundingHexMidPoint &&
			Math.abs(p.boundingHexMidPoint.x - dest.x) < 0.5 &&
			Math.abs(p.boundingHexMidPoint.y - dest.y) < 0.5
	);
	return planet ? planet.id : null;
}

/** True if planet `planetId` is the main player's; null if the planet isn't known. */
function isPlanetOwned(planetId: number | null, model: ClientModelData): boolean | null {
	return planetId === null ? null : planetId in (model.mainPlayerOwnedPlanets ?? {});
}

/**
 * True if the fleet is headed to a planet the main player owns (the client lands
 * it itself), false if to one it doesn't (the server resolves the arrival), and
 * null if the destination planet isn't known.
 */
export function isDestinationOwned(fleet: FleetData, model: ClientModelData): boolean | null {
	return isPlanetOwned(destinationPlanetId(fleet, model), model);
}

/** Whole turns ("years") left; at least 1 while the fleet is in transit. */
export function turnsToDestination(parsecsToDestination: number, parsecsPerTurn = 1): number {
	return Math.max(1, Math.ceil(parsecsToDestination / parsecsPerTurn));
}

export function createDrawnFleet(fleetData: FleetData, gameModel: ClientModelData) {
	return new DrawnFleet(fleetData, gameModel);
}

export class DrawnFleet {
	public group: Konva.Group;
	private fleetData: FleetData;
	private owner: PlayerData | null = null;

	// Visual elements
	private travelLine!: DrawnTravelLine;
	private fleetIcon!: Konva.Path; // Changed from Konva.Rect to Konva.Path for SVG
	private etaText!: Konva.Text;

	// Calculated position properties
	private travelDistancePoint = { x: 0, y: 0 };

	// Motion between model ticks: the fleet is extrapolated along its line at the
	// engine's speed for its owner, so it lands where the next tick puts it.
	private motion = new FleetMotion();
	private drawnParsecs: number | null = null;
	/**
	 * The destination planet's id (see destinationPlanetId()), keyed by the destination
	 * midpoint, so update() (every tick) doesn't scan the planets. Looked up again when
	 * the destination changes or wasn't found.
	 */
	private destination: { key: string; id: number | null } | null = null;

	constructor(fleetData: FleetData, gameModel: ClientModelData) {
		this.group = new Konva.Group();
		this.fleetData = fleetData;

		this.createVisualElements();
		this.update(gameModel);
	}

	/**
	 * Determines the largest hull type in the fleet (highest priority ship type)
	 */
	private getLargestHullType(): StarShipType {
		const { starships } = this.fleetData;

		// Return scout as default if no starships
		if (!starships || starships.length === 0) {
			return 2 as StarShipType; // Scout
		}

		// Priority order: Battleship > Cruiser > Destroyer > Scout > System Defense
		const priorities = {
			[5]: 5, // Battleship
			[4]: 4, // Cruiser
			[3]: 3, // Destroyer
			[2]: 2, // Scout
			[1]: 1, // System Defense
			[6]: 1 // Space Platform (treated like defender)
		};

		let largestType = 2; // Default to Scout
		let highestPriority = 0;

		for (const ship of starships) {
			const priority = priorities[ship.type] || 0;
			if (priority > highestPriority) {
				highestPriority = priority;
				largestType = ship.type;
			}
		}

		return largestType as StarShipType;
	}

	/**
	 * Gets the SVG path data for the specified ship type
	 */
	private getShipIconPath(shipType: StarShipType): string {
		switch (shipType) {
			case 2: // Scout
				return SHIP_PATHS.scout;
			case 3: // Destroyer
				return SHIP_PATHS.destroyer;
			case 4: // Cruiser
				return SHIP_PATHS.cruiser;
			case 5: // Battleship
				return SHIP_PATHS.battleship;
			default:
				return SHIP_PATHS.scout; // Default fallback
		}
	}

	private createVisualElements() {
		// Fleet icon (starship representation) - will be updated in updateFleetIcon
		const largestHullType = this.getLargestHullType();
		const pathData = this.getShipIconPath(largestHullType);

		this.fleetIcon = new Konva.Path({
			// Named (with the fleet id) so e2e tests can find a fleet's icon on the stage
			name: 'fleet-icon',
			fleetId: this.fleetData.id,
			data: pathData,
			fill: '#00FFFF',
			stroke: 'white',
			strokeWidth: 0.5,
			scaleX: FLEET_ICON_SIZE / 55, // Scale down from original SVG size
			scaleY: FLEET_ICON_SIZE / 55,
			offsetX: 27.5, // Center the icon (half of original width)
			offsetY: 35, // Center the icon (half of original height)
			visible: false,
			perfectDrawEnabled: false,
			shadowForStrokeEnabled: false,
			listening: false // Disable events
		});
		this.group.add(this.fleetIcon);

		// ETA text showing turns remaining
		this.etaText = new Konva.Text({
			x: 8,
			y: -4,
			text: 'ETA',
			fontSize: ETA_TEXT_SIZE,
			fontFamily: 'Orbitron, monospace',
			fontStyle: 'bold',
			fill: '#00FFFF',
			visible: false,
			perfectDrawEnabled: false,
			listening: false // Disable events
		});
		this.group.add(this.etaText);

		// Travel line will be created when needed in updateTravelLine
	}
	/**
	 * Updates the fleet in place. Pass the latest FleetData when the model was
	 * replaced (e.g. a server state sync), so the same Konva nodes are reused.
	 */
	public update(clientGameModel: ClientModelData, fleetData: FleetData = this.fleetData) {
		this.fleetData = fleetData;
		// Only the main player's fleets are drawn, so the main player sets the speed.
		const now = performance.now();
		this.motion.record(
			fleetData.parsecsToDestination,
			fleetParsecsPerMs(clientGameModel.mainPlayer, clientGameModel.gameOptions.gameSpeed),
			now,
			fleetData.totalTravelDistance
		);
		// Start slower until the server confirms an optimistic launch (it launches later)
		this.motion.setLaunchLead(isLaunchPending(fleetData.id) ? launchLag.ms : 0, now);
		// A planet the player doesn't own: the server resolves the arrival, so ease in to
		// reach the planet about when that resolution is expected.
		const owned = isPlanetOwned(this.destinationPlanetId(clientGameModel), clientGameModel);
		this.motion.setArrivalDelay(owned === false ? expectedArrivalResolutionMs() : 0, now);
		// The model position after a tick or sync (eased near the end); the current
		// extrapolated position when this update didn't move the fleet.
		this.drawnParsecs = this.motion.drawnParsecsAt(now);

		// Only the main player's fleets (in transit or just launched) are drawn
		this.owner = clientGameModel.mainPlayer;

		this.updateFleetIcon();
		this.updateTravelLine();
		this.updateVisualElements();
	}

	/** The destination planet's id, looked up once per destination (see `destination`). */
	private destinationPlanetId(clientGameModel: ClientModelData): number | null {
		const dest = this.fleetData.destinationHexMidPoint;
		if (!dest) return null;
		const key = `${dest.x},${dest.y}`;
		if (!this.destination || this.destination.key !== key || this.destination.id === null) {
			this.destination = { key, id: destinationPlanetId(this.fleetData, clientGameModel) };
		}
		return this.destination.id;
	}

	/**
	 * Updates the fleet icon to match the largest hull type in the current fleet
	 */
	private updateFleetIcon() {
		const largestHullType = this.getLargestHullType();
		const pathData = this.getShipIconPath(largestHullType);

		// Update the path data for the fleet icon
		this.fleetIcon.data(pathData);

		// Update the icon scale based on ship type (larger ships = slightly larger icons)
		let scale = FLEET_ICON_SIZE / 55; // Base scale
		switch (largestHullType) {
			case 5: // Battleship
				scale *= 1.2;
				break;
			case 4: // Cruiser
				scale *= 1.1;
				break;
			case 3: // Destroyer
				scale *= 1.05;
				break;
			default: // Scout and others
				break;
		}

		this.fleetIcon.scaleX(scale);
		this.fleetIcon.scaleY(scale);
	}

	/** In transit, or easing in while it awaits resolution (see isFleetDrawn()). */
	private isInTransit(): boolean {
		return isFleetDrawn(this.fleetData);
	}

	public updateTravelLine() {
		// Only show travel elements if fleet is actually traveling
		if (
			!this.isInTransit() ||
			!this.fleetData.totalTravelDistance ||
			this.fleetData.parsecsToDestination === null ||
			!this.fleetData.destinationHexMidPoint ||
			!this.fleetData.travelingFromHexMidPoint
		) {
			this.hideAllElements();
			return;
		}

		// Create travel line if it doesn't exist
		if (!this.travelLine) {
			this.travelLine = new DrawnTravelLine({
				type: TravelLineType.FLEET_IN_TRANSIT,
				fromX: 0,
				fromY: 0,
				toX: 0,
				toY: 0
			});
			this.group.add(this.travelLine.group);
		}

		// Calculate travel progress (from the extrapolated position, see animate()),
		// which FleetMotion keeps on the route
		const parsecsToDestination = Math.min(
			this.fleetData.totalTravelDistance,
			Math.max(0, this.drawnParsecs ?? this.fleetData.parsecsToDestination)
		);
		const traveled =
			(this.fleetData.totalTravelDistance - parsecsToDestination) /
			this.fleetData.totalTravelDistance;

		// Calculate current position along travel line
		const fromX = this.fleetData.travelingFromHexMidPoint.x;
		const fromY = this.fleetData.travelingFromHexMidPoint.y;
		const toX = this.fleetData.destinationHexMidPoint.x;
		const toY = this.fleetData.destinationHexMidPoint.y;

		this.travelDistancePoint.x = fromX - (fromX - toX) * traveled;
		this.travelDistancePoint.y = fromY - (fromY - toY) * traveled;

		// Calculate travel direction for positioning and rotation
		const deltaX = toX - fromX;
		const deltaY = toY - fromY;
		const distance = Math.sqrt(deltaX * deltaX + deltaY * deltaY);

		// Normalize direction vector
		const directionX = deltaX / distance;
		const directionY = deltaY / distance;

		// Calculate distance from fleet to destination
		const distanceToDestination = Math.sqrt(
			Math.pow(toX - this.travelDistancePoint.x, 2) + Math.pow(toY - this.travelDistancePoint.y, 2)
		);

		// Start the travel line a few pixels in front of the fleet icon
		const offsetDistance = 8; // pixels to offset from fleet icon
		const lineStartX = this.travelDistancePoint.x + directionX * offsetDistance;
		const lineStartY = this.travelDistancePoint.y + directionY * offsetDistance;

		// Only show travel line if fleet is far enough from destination
		const shouldShowTravelLine = distanceToDestination > offsetDistance;

		if (shouldShowTravelLine) {
			// Update travel line from offset position to destination
			this.travelLine.updateEndpoints(lineStartX, lineStartY, toX, toY);
			this.travelLine.show();
		} else {
			// Hide travel line when fleet is too close to destination
			this.travelLine.hide();
		}

		// Position fleet icon at current travel position
		this.fleetIcon.x(this.travelDistancePoint.x);
		this.fleetIcon.y(this.travelDistancePoint.y);

		// Calculate and apply rotation to match travel direction
		const angleRadians = Math.atan2(deltaY, deltaX);
		const angleDegrees = (angleRadians * 180) / Math.PI;

		// Rotate the ship icon to face the travel direction
		// The original SVG ships point upward, so we need to adjust by 90 degrees
		this.fleetIcon.rotation(angleDegrees + 90);

		// Calculate ETA
		const turnsToDestination = this.calculateTurnsToDestination();
		const turnText = turnsToDestination > 1 ? ' Years' : ' Year';
		const etaString = `${turnsToDestination}${turnText}`;
		this.etaText.text(etaString);

		// Position ETA text relative to fleet icon with smart offset
		let offsetX = 8;
		if (toX > fromX) {
			// Traveling left to right, show text to the left of icon
			if (turnsToDestination > 9) offsetX = -40;
			else if (turnsToDestination === 1) offsetX = -30;
			else offsetX = -35;
		}

		this.etaText.x(this.travelDistancePoint.x + offsetX);
		this.etaText.y(this.travelDistancePoint.y + 4);

		// Don't show elements here - let updateVisualElements handle visibility after color updates
	}

	/**
	 * True while animate() can still move this fleet: it is in transit and its
	 * last model update is recent enough to extrapolate from. False while it
	 * awaits conflict resolution, while the game is paused, or when ticks stop.
	 */
	public canMove(now: number): boolean {
		return this.isInTransit() && this.motion.isMoving(now);
	}

	/**
	 * True while animate() would still draw this fleet in a new place before the
	 * next model tick: it can move (see canMove()), and the distance it can
	 * still move from where it is drawn until that tick (MS_PER_TICK after the
	 * last re-anchor, when update() re-anchors the drawn position) is at least
	 * `minLayerPx` along its line. False at a slow game speed and a zoomed-out
	 * view, where it would never draw, and for the rest of a tick once animate()
	 * can't move it far enough again before the tick.
	 */
	public canMoveVisibly(now: number, minLayerPx: number): boolean {
		if (!this.canMove(now)) return false;
		const from = this.drawnParsecs ?? this.motion.drawnParsecsAt(now);
		if (from === null) return false;
		return this.motion.parsecsBeforeNextTick(from) * this.pxPerParsec() >= minLayerPx;
	}

	/** Layer pixels per parsec along this fleet's line; 0 without a route. */
	private pxPerParsec(): number {
		const {
			totalTravelDistance,
			travelingFromHexMidPoint: from,
			destinationHexMidPoint: to
		} = this.fleetData;
		if (!totalTravelDistance || !from || !to) return 0;
		return Math.hypot(to.x - from.x, to.y - from.y) / totalTravelDistance;
	}

	/**
	 * Moves the fleet to its extrapolated position for `now`. Called every frame
	 * while some fleet can move visibly (see canMoveVisibly()); only touches
	 * Konva (and so only causes a redraw) when the fleet has moved at least
	 * `minLayerPx` along its line. Returns true if the fleet was moved.
	 */
	public animate(now: number, minLayerPx: number): boolean {
		const parsecs = this.motion.drawnParsecsAt(now);
		const pxPerParsec = this.pxPerParsec();
		if (!this.isInTransit() || parsecs === null || pxPerParsec === 0) {
			return false;
		}

		const movedPx = Math.abs((this.drawnParsecs ?? parsecs) - parsecs) * pxPerParsec;
		if (movedPx < minLayerPx) return false;

		this.drawnParsecs = parsecs;
		this.updateTravelLine();
		return true;
	}

	private calculateTurnsToDestination(): number {
		if (this.fleetData.parsecsToDestination === null || !this.owner) {
			return 0;
		}

		// TODO: Get actual fleet speed from game engine
		// For now, assume base speed of 1 parsec per turn
		const fleetSpeed = 1;
		// A fleet the server launches later than the client is briefly further out than its route
		const parsecs = Math.min(
			this.fleetData.parsecsToDestination,
			this.fleetData.totalTravelDistance ?? Infinity
		);
		return turnsToDestination(parsecs, fleetSpeed);
	}

	private updateVisualElements() {
		// Always use cyan for consistent UI theme
		const color = '#00FFFF';

		// Update colors based on cyan theme
		if (this.travelLine) {
			this.travelLine.updateStyleCustom(color);
		}
		this.fleetIcon.fill(color);
		this.etaText.fill(color);

		// Show fleet icon and ETA text if fleet is traveling (travel line visibility handled in updateTravelLine)
		if (this.isInTransit()) {
			this.fleetIcon.visible(true);
			this.etaText.visible(true);
		} else {
			this.hideAllElements();
		}
	}

	private hideAllElements() {
		if (this.travelLine) {
			this.travelLine.hide();
		}
		this.fleetIcon.visible(false);
		this.etaText.visible(false);
	}

	// eslint-disable-next-line @typescript-eslint/no-unused-vars
	public isInBounds(_x: number, _y: number): boolean {
		// Fleet icons are typically not interactive for hit testing
		// This matches the original implementation
		return false;
	}

	public getFleetData(): FleetData {
		return this.fleetData;
	}

	public destroyFleet() {
		// Clean up Konva objects
		this.group.destroyChildren();
		this.group.destroy();
	}
}
