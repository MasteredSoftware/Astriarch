<script lang="ts">
	import Dialog from '#lib/components/astriarch/dialog/Dialog.svelte';
	import ChipButton from '#lib/components/astriarch/chip-button/ChipButton.svelte';

	export let onExitToMainMenu: () => void = () => {};
	export let onResignCommand: () => void = () => {};
	export let onCancel: () => void = () => {};

	let open = true;

	function handleExitToMainMenu() {
		open = false;
		onExitToMainMenu();
	}

	function handleResignCommand() {
		open = false;
		onResignCommand();
	}

	function handleCancel() {
		open = false;
		onCancel();
	}
</script>

<Dialog
	bind:open
	title="EXIT GAME"
	size="small"
	variant="warning"
	showCloseButton={true}
	onCancel={handleCancel}
	cancelButtonText="Cancel"
>
	<!-- Exit Game Options -->
	<div class="space-y-4">
		<!-- Instructions -->
		<div class="text-center">
			<p class="font-orbitron text-base tracking-wide text-white/90">
				Choose how you'd like to exit:
			</p>
		</div>

		<!-- Exit Options -->
		<div class="space-y-3">
			<!-- Exit to Main Menu -->
			<ChipButton variant="accent" size="lg" onclick={handleExitToMainMenu}>
				<div class="flex flex-col items-center gap-1">
					<span class="text-base">Exit to Main Menu</span>
					<span class="text-xs text-white/60">Return to lobby (game continues)</span>
				</div>
			</ChipButton>

			<!-- Resign Command -->
			<ChipButton variant="danger" size="lg" onclick={handleResignCommand}>
				<div class="flex flex-col items-center gap-1">
					<span class="text-base">Resign Command</span>
					<span class="text-xs text-white/60">Quit game and forfeit</span>
				</div>
			</ChipButton>
		</div>

		<!-- Warning Message -->
		<div class="rounded border border-yellow-500/30 bg-yellow-900/20 p-3 text-center">
			<p class="font-orbitron text-xs tracking-wide text-yellow-300">
				⚠️ Resigning will end your participation in the game
			</p>
		</div>
	</div>
</Dialog>

<style>
	:global(.font-orbitron) {
		font-family: 'Orbitron', monospace;
	}
</style>
