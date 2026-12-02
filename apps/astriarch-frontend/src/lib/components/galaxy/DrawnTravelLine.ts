import Konva from 'konva';

export enum TravelLineType {
	FLEET_IN_TRANSIT = 'fleet_in_transit',
	WAYPOINT = 'waypoint',
	PROSPECTIVE = 'prospective'
}

export interface TravelLineOptions {
	type: TravelLineType;
	fromX: number;
	fromY: number;
	toX: number;
	toY: number;
	color?: string;
	alpha?: number;
	zIndex?: number;
}

export class DrawnTravelLine {
	public group: Konva.Group;
	private line!: Konva.Line;
	private type: TravelLineType;
	private fromPoint: { x: number; y: number };
	private toPoint: { x: number; y: number };
	/** The running animateIn() tween (draws the line toward toPoint), if any. */
	private drawInTween: Konva.Tween | null = null;
	/** The running animateOut() tween (fades the line, then hides it), if any. */
	private fadeOutTween: Konva.Tween | null = null;
	/** Resolves the promise animateOut() returned; called when the fade finishes or is cancelled. */
	private resolveFadeOut: (() => void) | null = null;
	/** The promise animateOut() returned for the running fade, returned again by a repeat call. */
	private fadeOutPromise: Promise<void> | null = null;
	/** The alpha applyStyle() last applied; a finished or cancelled fade restores it. */
	private restingAlpha = 0.9;

	constructor(options: TravelLineOptions) {
		this.group = new Konva.Group({ perfectDrawEnabled: false });
		this.type = options.type;
		this.fromPoint = { x: options.fromX, y: options.fromY };
		this.toPoint = { x: options.toX, y: options.toY };

		this.createLine();
		this.applyStyle(options.color, options.alpha);
		this.updatePoints();

		if (options.zIndex !== undefined) {
			this.group.zIndex(options.zIndex);
		}
	}

	private createLine() {
		this.line = new Konva.Line({
			points: [0, 0, 0, 0],
			stroke: '#00FFFF',
			strokeWidth: 1,
			lineCap: 'round',
			lineJoin: 'round',
			perfectDrawEnabled: false,
			shadowForStrokeEnabled: false,
			listening: false // Disable events
		});

		this.group.add(this.line);
	}

	private applyStyle(customColor?: string, customAlpha?: number) {
		let color: string;
		let strokeWidth: number;
		let dash: number[] | undefined;
		let alpha: number;

		switch (this.type) {
			case TravelLineType.FLEET_IN_TRANSIT:
				color = customColor || '#00FFFF'; // Cyan
				strokeWidth = 1;
				dash = undefined; // Solid line
				alpha = customAlpha !== undefined ? customAlpha : 0.8;
				break;

			case TravelLineType.WAYPOINT:
				color = customColor || '#FFFF00'; // Yellow
				strokeWidth = 1;
				dash = [4, 4]; // Dashed line like the original game
				alpha = customAlpha !== undefined ? customAlpha : 0.6;
				break;

			case TravelLineType.PROSPECTIVE:
				color = customColor || '#00FF00'; // Green
				strokeWidth = 2;
				dash = [8, 4]; // Longer dashes for better visibility
				alpha = customAlpha !== undefined ? customAlpha : 0.9;
				break;

			default:
				color = '#FFFFFF';
				strokeWidth = 1;
				dash = undefined;
				alpha = 0.5;
		}

		this.line.stroke(color);
		this.line.strokeWidth(strokeWidth);
		this.line.dash(dash);
		this.line.opacity(alpha);
		this.restingAlpha = alpha;

		// Add glow effect for prospective lines to make them more prominent
		if (this.type === TravelLineType.PROSPECTIVE) {
			this.line.shadowColor(color);
			this.line.shadowBlur(3);
			this.line.shadowOpacity(0.5);
		} else {
			this.line.shadowBlur(0);
		}
	}

	private updatePoints() {
		this.line.points([this.fromPoint.x, this.fromPoint.y, this.toPoint.x, this.toPoint.y]);
	}

	/** The opacity this line draws at when fully shown (the alpha applyStyle() applied). */
	private restingOpacity(): number {
		return this.restingAlpha;
	}

	/** Stops a running draw-in tween, leaving the line's points wherever the tween left them. */
	private stopDrawIn() {
		this.drawInTween?.destroy();
		this.drawInTween = null;
	}

	/** Stops a running fade-out without hiding the line, and restores its opacity. */
	private cancelFadeOut() {
		if (!this.fadeOutTween) return;
		this.fadeOutTween.destroy();
		this.fadeOutTween = null;
		this.line.opacity(this.restingOpacity());
		this.resolveFadeOut?.();
		this.resolveFadeOut = null;
		this.fadeOutPromise = null;
	}

	/**
	 * Update the travel line endpoints. A draw-in still running is stopped, so the
	 * line ends at the new endpoints instead of where the tween was headed.
	 */
	public updateEndpoints(fromX: number, fromY: number, toX: number, toY: number) {
		// Setting points always triggers a redraw (arrays aren't compared), so skip no-ops.
		// While a draw-in runs, the drawn points differ from the cached ones, so it is never a no-op.
		if (
			!this.drawInTween &&
			this.fromPoint.x === fromX &&
			this.fromPoint.y === fromY &&
			this.toPoint.x === toX &&
			this.toPoint.y === toY
		) {
			return;
		}
		this.stopDrawIn();
		this.fromPoint = { x: fromX, y: fromY };
		this.toPoint = { x: toX, y: toY };
		this.updatePoints();
	}

	/**
	 * Update the travel line style with custom color and alpha
	 */
	public updateStyleCustom(color?: string, alpha?: number) {
		this.applyStyle(color, alpha);
	}

	/**
	 * Change the type of travel line (updates styling automatically)
	 */
	public setType(type: TravelLineType, color?: string, alpha?: number) {
		this.type = type;
		this.applyStyle(color, alpha);
	}

	/**
	 * Show the travel line
	 */
	public show() {
		this.group.visible(true);
	}

	/**
	 * Hide the travel line
	 */
	public hide() {
		// With no draw-in running, the drawn points already match the endpoints, and
		// writing points (an array) always requests a redraw, so reset them only here.
		if (this.drawInTween) {
			this.stopDrawIn();
			this.updatePoints();
		}
		this.cancelFadeOut();
		this.group.visible(false);
	}

	/**
	 * Check if the travel line is currently visible. A line fading out (animateOut())
	 * counts as not visible, so callers that want it shown call animateIn() again.
	 */
	public isVisible(): boolean {
		return this.group.visible() && !this.fadeOutTween;
	}

	/**
	 * Get the current type of the travel line
	 */
	public getType(): TravelLineType {
		return this.type;
	}

	/**
	 * Get the current endpoints
	 */
	public getEndpoints() {
		return {
			from: { ...this.fromPoint },
			to: { ...this.toPoint }
		};
	}

	/**
	 * Animate the line drawing from start to end. Cancels a fade-out still running.
	 */
	public animateIn(duration: number = 0.5) {
		this.stopDrawIn();
		this.cancelFadeOut();
		// Start with no length
		this.line.points([this.fromPoint.x, this.fromPoint.y, this.fromPoint.x, this.fromPoint.y]);
		this.show();

		// Animate to full length. updateEndpoints() stops this tween, so it can never
		// finish on endpoints that were replaced while it ran.
		const tween = new Konva.Tween({
			node: this.line,
			points: [this.fromPoint.x, this.fromPoint.y, this.toPoint.x, this.toPoint.y],
			duration: duration,
			easing: Konva.Easings.EaseOut,
			onFinish: () => {
				if (this.drawInTween !== tween) return;
				this.drawInTween = null;
				tween.destroy();
			}
		});
		this.drawInTween = tween;
		tween.play();
	}

	/**
	 * Animate the line disappearing. The returned promise resolves when the fade
	 * finishes, or when animateIn() or hide() cancels it. Calling it again during a
	 * fade returns the same pending promise; the new duration is ignored.
	 */
	public animateOut(duration: number = 0.3): Promise<void> {
		if (this.fadeOutTween && this.fadeOutPromise) return this.fadeOutPromise;
		if (!this.group.visible()) return Promise.resolve();
		// Finish drawing at the current endpoints, then fade
		this.stopDrawIn();
		this.updatePoints();
		const promise = new Promise<void>((resolve) => {
			this.resolveFadeOut = resolve;
			const tween = new Konva.Tween({
				node: this.line,
				opacity: 0,
				duration: duration,
				easing: Konva.Easings.EaseIn,
				onFinish: () => {
					// A cancelled fade (animateIn() re-showed the line) must not hide it
					if (this.fadeOutTween !== tween) return;
					this.fadeOutTween = null;
					tween.destroy();
					this.group.visible(false);
					// Restore opacity for future use
					this.line.opacity(this.restingOpacity());
					this.resolveFadeOut = null;
					this.fadeOutPromise = null;
					resolve();
				}
			});
			this.fadeOutTween = tween;
			tween.play();
		});
		this.fadeOutPromise = promise;
		return promise;
	}

	/**
	 * Clean up the travel line
	 */
	public destroy() {
		this.stopDrawIn();
		this.cancelFadeOut();
		this.group.destroyChildren();
		this.group.destroy();
	}
}
