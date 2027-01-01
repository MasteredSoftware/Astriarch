<script lang="ts">
	import { Card } from '#lib/components/astriarch/index.ts';
	import * as Tooltip from '#lib/components/ui/tooltip/index.ts';
	import { getLabelParts } from '#lib/utils/hotkeyLabel.ts';

	let {
		name,
		description = '',
		cost = {},
		enabled = true,
		disabledReason = undefined,
		rejectedLabel = undefined,
		onClick = undefined,
		onReject = undefined,
		hotkey = undefined,
		hotkeyContext = 'planet-overview'
	}: {
		name: string;
		description?: string;
		cost?: Record<string, number>;
		enabled?: boolean;
		/** Why it can't be built right now, shown in the tooltip */
		disabledReason?: string;
		/** A few words shown on the card when a click is rejected, e.g. "Can't afford" */
		rejectedLabel?: string;
		/** Return false if the item was not added after all (e.g. validation failed) */
		onClick?: (() => void | boolean) | undefined;
		/** Clicked or hotkeyed while not enabled */
		onReject?: (() => void) | undefined;
		hotkey?: string | undefined;
		hotkeyContext?: string;
	} = $props();

	// Resource color mapping based on our design system (removed food)
	const resourceColors: Record<string, string> = {
		energy: 'var(--astriarch-energy)', // Yellow
		ore: 'var(--astriarch-ore)', // Orange
		iridium: 'var(--astriarch-iridium)' // Purple
	};

	// Filter out zero costs and sort for consistent display order
	let displayCosts = $derived(
		Object.entries(cost)
			.filter(([, amount]) => amount > 0)
			.sort(([a], [b]) => {
				const order = ['energy', 'ore', 'iridium'];
				return order.indexOf(a) - order.indexOf(b);
			})
	);

	const labelParts = $derived(getLabelParts(name, hotkey));

	// Names too wide for one line of the card ("Space Platform", "Custom Battleship") wrap to two
	// smaller lines. Those are as tall as a normal name plus its margin (28px), so the costs line
	// up with the other cards.
	const nameClass = $derived(
		name.length > 10
			? 'text-astriarch-caption-12-semibold !leading-[14px]'
			: 'text-astriarch-body-14-semibold mb-1'
	);

	// The rejection label replaces the cost row until its fade-out animation ends.
	// Counting rejections restarts the fade on each one.
	let rejection = $state<{ label: string; count: number } | undefined>();

	function showRejection() {
		rejection = { label: rejectedLabel ?? "Can't build", count: (rejection?.count ?? 0) + 1 };
		onReject?.();
	}

	function handleClick(): boolean {
		const accepted = onClick?.() !== false;
		if (!accepted) showRejection();
		return accepted;
	}
</script>

<!-- Card content that's shared between tooltip and non-tooltip versions -->
{#snippet cardContent()}
	<Card
		class="group relative w-full text-left"
		size="md"
		{enabled}
		onclick={onClick ? handleClick : undefined}
		onreject={showRejection}
		{hotkey}
		{hotkeyContext}
	>
		<div class="p-3">
			<!-- Item name -->
			<div
				class="{nameClass} text-astriarch-ui-white
                  {enabled ? '' : 'text-astriarch-ui-medium-grey'}"
			>
				{#if hotkey}
					{#if labelParts.match}
						{labelParts.before}<u class="underline decoration-2">{labelParts.match}</u
						>{labelParts.after}
					{:else}
						{name}
					{/if}
				{:else}
					{name}
				{/if}
			</div>

			<!-- Resource costs, or why the last click was rejected -->
			{#if rejection}
				{#key rejection.count}
					<div
						class="rejection-label text-astriarch-caption-12-semibold"
						aria-hidden="true"
						onanimationend={() => (rejection = undefined)}
					>
						{rejection.label}
					</div>
				{/key}
			{:else if displayCosts.length > 0}
				<div class="flex items-center gap-1.5">
					{#each displayCosts as [resource, amount] (resource)}
						<div class="flex items-center gap-0.5">
							<!-- Colored resource circle -->
							<div
								class="h-2.5 w-2.5 flex-shrink-0 rounded-full
                       {enabled ? '' : 'opacity-50'}"
								style="background-color: {resourceColors[resource] ||
									'var(--astriarch-ui-medium-grey)'}"
							></div>
							<!-- Resource amount -->
							<span
								class="text-astriarch-caption-12-semibold
                           {enabled ? 'text-astriarch-ui-white' : 'text-astriarch-ui-medium-grey'}"
							>
								{amount}
							</span>
						</div>
					{/each}
				</div>
			{/if}
		</div>
	</Card>
{/snippet}

<!-- One persistent live region, outside the Card (whose role="button" makes its children
     presentational), so screen readers announce text written into it -->
<span class="sr-only" role="status">{rejection?.label ?? ''}</span>

{#if description || (!enabled && disabledReason)}
	<Tooltip.Provider>
		<Tooltip.Root>
			<Tooltip.Trigger class="w-full">
				{@render cardContent()}
			</Tooltip.Trigger>
			<Tooltip.Content>
				<div
					class="bg-astriarch-ui-dark-blue/95 border-astriarch-primary/60 text-astriarch-ui-white text-astriarch-caption-12-medium max-w-xs rounded-md border px-3 py-2 backdrop-blur-sm"
					style="box-shadow: 0 10px 15px -3px rgba(0, 255, 255, 0.2), 0 4px 6px -2px rgba(0, 255, 255, 0.1);"
				>
					{description}
					{#if !enabled && disabledReason}
						<div class="text-astriarch-ui-light-grey {description ? 'mt-1' : ''}">
							{disabledReason}
						</div>
					{/if}
				</div>
			</Tooltip.Content>
		</Tooltip.Root>
	</Tooltip.Provider>
{:else}
	{@render cardContent()}
{/if}

<style>
	.rejection-label {
		color: #ff6b6b;
		animation: rejection-fade 1.6s ease-in forwards;
	}

	/* Hold, then fade; the end of this animation removes the label */
	@keyframes rejection-fade {
		0%,
		70% {
			opacity: 1;
		}
		100% {
			opacity: 0;
		}
	}
</style>
