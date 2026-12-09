import { addNotification } from "../core/notifications";
import { loadSavedState, saveState, state } from "../core/state";
import type { SavedStateData } from "../types";
import { closeFleetPanel } from "./fleet-panel";

function closeOperationsPanels(): void {
	closeFleetPanel();
	const personnel = document.querySelector<HTMLDialogElement>("#personnel-panel");
	if (personnel?.open) personnel.close();
	personnel?.querySelector(".operations-content")?.replaceChildren();
}

export function refreshSaveControl(): void {
	const button = document.querySelector<HTMLButtonElement>("#btn-save");
	if (!button) return;
	button.disabled = !!state.isSandboxDemo;
	const label = state.isSandboxDemo ? "Sandbox mode (campaign save protected)" : "Save";
	if (button.textContent !== label) button.textContent = label;
}

export function setupSaveControls(continueGame: (saved: SavedStateData) => boolean): void {
	const loadButton = document.querySelector<HTMLButtonElement>("#btn-load");
	if (!loadButton) return;
	const label = document.getElementById("last-local-save");
	const showLastSave = (day?: number) => {
		loadButton.disabled = day === undefined;
		if (label) label.textContent = day === undefined ? "" : `Last local save: Day ${Math.floor(day)}`;
	};
	showLastSave(loadSavedState()?.simTime);
	refreshSaveControl();
	window.addEventListener("wake-render", refreshSaveControl);
	document.getElementById("btn-save")?.addEventListener("click", () => {
		if (state.isSandboxDemo) return;
		const saved = saveState();
		if (saved) showLastSave(state.simTime.days);
		addNotification("info", saved ? "Game saved." : "Unable to save the game.");
		window.dispatchEvent(new Event("wake-render"));
	});
	loadButton.addEventListener("click", () => {
		const saved = loadSavedState();
		showLastSave(saved?.simTime);
		if (saved && !window.confirm("Load last local save? Unsaved progress will be lost.")) return;
		const loaded = !!saved && continueGame(saved);
		if (loaded) closeOperationsPanels();
		addNotification("info", loaded ? "Game loaded." : "Unable to load the saved game.");
		window.dispatchEvent(new Event("wake-render"));
	});
}
