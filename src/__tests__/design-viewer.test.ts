// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { previewShipbuild, seedStartingColonies } from "../core/colonies";
import { rebuildEntityMaps } from "../core/entities";
import { GameClock } from "../core/game-clock";
import { getScientistsAtColony, setScientistLabs } from "../core/personnel";
import { state } from "../core/state";
import type { PlanetEntry } from "../types";
import { refreshColonyShipyard, renderColonyPanel } from "../ui/colony-panel";
import { closeDesignViewer, openDesignViewer } from "../ui/design-viewer";
import { closeResearchViewer, openResearchViewer } from "../ui/research-viewer";

const windows = new Map<string, { view: Window; content: Blob; focus: ReturnType<typeof vi.fn> }>();

let postingWindow: Window | null = null;

// jsdom does not populate postMessage's source window. Keep the real popout scripts
// and synthesize only the transport, using the window whose handler is executing.
function inWindow(view: Window | null, run: () => void): void {
	const previous = postingWindow;
	postingWindow = view;
	try {
		run();
	} finally {
		postingWindow = previous;
	}
}

function emit(source: Window, data: unknown): void {
	window.dispatchEvent(
		new MessageEvent("message", { source, data, origin: window.location.origin }),
	);
}

async function load(name: string) {
	const opened = windows.get(name);
	if (!opened) throw new Error(`${name} was not opened`);
	const html = await new Promise<string>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result));
		reader.onerror = () => reject(reader.error);
		reader.readAsText(opened.content);
	});
	const { view } = opened;
	inWindow(view, () => {
		view.document.open();
		view.document.write(html);
		view.document.close();
	});
	return opened;
}

function click(doc: Document, selector: string): void {
	const btn = doc.querySelector<HTMLButtonElement>(selector);
	if (!btn || btn.disabled) throw new Error(`Button unavailable: ${selector}`);
	inWindow(doc.defaultView, () => btn.click());
}

function type(input: HTMLInputElement, value: string): void {
	input.value = value;
	inWindow(input.ownerDocument.defaultView, () => input.dispatchEvent(new Event("input")));
}

function planet(name: string, distance: number) {
	return {
		data: { name, distance, type: "Planet", mass: 5e24 },
		mesh: { position: { x: distance, y: 0, z: 0 } },
	} as PlanetEntry;
}

beforeEach(() => {
	state.researchedTechs.clear();
	state.researchProjects.clear();
	state.simTime = new GameClock(0);
	state.shipDesigns.clear();
	state.engineDesigns.clear();
	state.colonies.clear();
	state.bodyMeshes = [planet("Earth", 1), planet("Mars", 1.5)];
	rebuildEntityMaps();
	seedStartingColonies();
	let blob: Blob;
	const BaseURL = URL;
	vi.stubGlobal(
		"URL",
		class extends BaseURL {
			static createObjectURL(content: Blob) {
				blob = content;
				return "blob:drift-test";
			}
			static revokeObjectURL() {
				/* no generated URL */
			}
		},
	);
	vi.spyOn(window, "postMessage").mockImplementation((data) => {
		if (!postingWindow) throw new Error("Missing message source");
		emit(postingWindow, data);
	});
	vi.spyOn(window, "open").mockImplementation((_url, name) => {
		const frame = document.createElement("iframe");
		document.body.append(frame);
		const view = frame.contentWindow;
		if (!view || !name) throw new Error("Could not create simulated popout");
		Object.defineProperty(view, "opener", { value: window });
		vi.spyOn(view, "postMessage").mockImplementation((data) => {
			inWindow(view, () =>
				view.dispatchEvent(
					new MessageEvent("message", { source: window, origin: view.location.origin, data }),
				),
			);
		});
		const focus = vi.spyOn(view, "focus").mockImplementation(() => {});
		windows.set(name, { view, content: blob, focus });
		return view;
	});
});

afterEach(() => {
	closeDesignViewer();
	closeResearchViewer();
	windows.clear();
	document.body.replaceChildren();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("mission designer popout", () => {
	it("fixes missing reactor capacity, keeps edits on refresh, and queues the published design", async () => {
		expect(openDesignViewer()).toBe(true);
		const { view } = await load("drift-designs");
		const doc = view.document;
		const draftName = doc.querySelector<HTMLInputElement>("#design-name");
		const shipName = doc.querySelector<HTMLInputElement>("#ship-name");
		if (!draftName || !shipName) throw new Error("Missing designer inputs");
		expect(doc.querySelector<HTMLSelectElement>("#origin")?.value).toBe("Earth");
		expect(doc.querySelector<HTMLSelectElement>("#destination")?.value).toBe("Mars");
		expect(doc.querySelector("#route-report")?.textContent).toContain("Round trip feasible");
		type(draftName, "Pathfinder");
		type(shipName, "ISS Pathfinder");
		click(doc, '[data-part="reactor-fission"] [data-step="-1"]');
		expect(doc.querySelector<HTMLButtonElement>("#save")?.disabled).toBe(true);
		click(doc, "#blocks [data-fix]");
		expect(doc.querySelector<HTMLButtonElement>("#save")?.disabled).toBe(false);
		expect(openDesignViewer()).toBe(true);
		expect(draftName.value).toBe("Pathfinder");
		expect(shipName.value).toBe("ISS Pathfinder");
		click(doc, "#save-queue");
		const [design] = state.shipDesigns.values();
		expect(design).toMatchObject({ name: "Pathfinder", role: "surveyor", revision: 1 });
		expect(state.colonies.get("Earth")?.shipbuildProjects[0]).toMatchObject({
			shipName: "ISS Pathfinder",
			designId: design.id,
		});
	});

	it("refreshes the open colony yard immediately and uses the same finish ETA and material holds", async () => {
		const earth = state.bodyMeshes[0] as PlanetEntry;
		const colony = state.colonies.get("Earth");
		if (!colony) throw new Error("Missing Earth colony");
		document.body.insertAdjacentHTML("beforeend", '<div id="info-colony-section"></div>');
		renderColonyPanel(earth);
		expect(openDesignViewer()).toBe(true);
		const { view } = await load("drift-designs");
		const doc = view.document;
		const shipName = doc.querySelector<HTMLInputElement>("#ship-name");
		if (!shipName) throw new Error("Missing ship name input");
		type(shipName, "ISS First Hull");
		click(doc, "#save-queue");
		const [design] = state.shipDesigns.values();
		expect(document.querySelector("#colony-ship-queue")?.textContent).toContain("ISS First Hull");
		expect(document.querySelector("#colony-ship-design")?.textContent).toContain("v1");

		click(doc, '[data-hull] [data-library="queue"]');
		type(shipName, "ISS Second Hull");
		const report = previewShipbuild(colony, design);
		expect(report.startDays).toBeGreaterThan(0);
		if (report.finishDays === null) throw new Error("Expected available materials");
		const finish = Number(report.finishDays.toFixed(2));
		expect(doc.querySelector("#yard-report")?.textContent).toContain(
			`Projected finishin ${finish} d`,
		);
		expect(document.querySelector("#colony-ship-cost")?.textContent).toContain(
			`ETA: ${report.finishDays.toFixed(2)} d`,
		);
		colony.stockpile.resources.iron = 0;
		refreshColonyShipyard("Earth");
		expect(openDesignViewer()).toBe(true);
		expect(doc.querySelector("#yard-report")?.textContent).toContain(
			"Waiting for Iron (0 stock, 0/d inflow)",
		);
		expect(document.querySelector("#colony-ship-cost")?.textContent).toContain(
			"Blocked by a build ahead",
		);
	});

	it("labels commercial options, clears queue mode after draft edits, and reports blocked research popups", async () => {
		expect(openDesignViewer()).toBe(true);
		const { view } = await load("drift-designs");
		const doc = view.document;
		const shipName = doc.querySelector<HTMLInputElement>("#ship-name");
		const draftName = doc.querySelector<HTMLInputElement>("#design-name");
		const rating = doc.querySelector<HTMLSelectElement>("#rating");
		const size = doc.querySelector<HTMLSelectElement>("#size");
		if (!shipName || !draftName || !rating || !size) throw new Error("Missing designer fields");
		expect(doc.body.textContent).toContain("Assumes full tank, empty cargo, no time on station");
		expect(doc.body.textContent).toContain("A positive power margin is spare electrical capacity.");
		inWindow(view, () => {
			rating.value = "50";
			rating.dispatchEvent(new Event("change"));
			expect([...size.options].find((option) => option.value === "25")?.textContent).toContain(
				"commercial: 10x fuel economy",
			);
			size.value = "25";
			size.dispatchEvent(new Event("change"));
			expect([...rating.options].find((option) => option.value === "50")?.textContent).toContain(
				"commercial: 10x fuel economy",
			);
		});
		click(doc, "#save");
		type(shipName, "ISS New Build");
		click(doc, '[data-hull] [data-library="queue"]');
		expect(doc.querySelector<HTMLButtonElement>("#save-queue")?.disabled).toBe(true);
		type(draftName, "New Design");
		expect(doc.querySelector<HTMLButtonElement>("#save-queue")?.disabled).toBe(false);
		click(doc, '[data-hull] [data-library="queue"]');
		click(doc, '[data-part="reactor-fission"] [data-step="1"]');
		expect(doc.querySelector<HTMLButtonElement>("#save-queue")?.disabled).toBe(false);

		expect(doc.querySelector("#locked-drive-list")?.textContent).toContain(
			"Requires Nuclear Pulse Engine",
		);
		vi.mocked(window.open).mockReturnValueOnce(null);
		click(doc, '#locked-drive-list [data-tech="nuclear-pulse-engine"]');
		expect(doc.querySelector("#status")?.textContent).toBe(
			"Popup blocked — open Research in the main window to view Nuclear Pulse Engine",
		);
	});

	it("opens the locked tech in research and focuses a new tech in the existing popout", async () => {
		expect(openDesignViewer()).toBe(true);
		const { view } = await load("drift-designs");
		click(view.document, '[data-tech="deep-scan-array"]');
		const research = await load("drift-research");
		const doc = research.view.document;
		const highlighted = () => doc.querySelector<HTMLElement>("#tech-tbody tr.selected")?.dataset.tid;
		expect(highlighted()).toBe("deep-scan-array");
		expect(doc.querySelector("#tech-detail")?.textContent).toContain("Predictive Analysis");
		click(view.document, '[data-tech="compact-fission"]');
		expect(research.focus).toHaveBeenCalledOnce();
		expect(highlighted()).toBe("compact-fission");
		expect(doc.querySelector("#tech-detail")?.textContent).toContain("Compact Fission Reactor");
		click(doc, '[data-tid="survey-automation"]');
		emit(research.view, { type: "ready" });
		expect(highlighted()).toBe("survey-automation");
	});
});

describe("research lab controls", () => {
	it("disables Create with no labs, preserves an unsubmitted edit across snapshots, and clears rejection on success", async () => {
		const [scientist, labUser] = getScientistsAtColony("Earth");
		const colony = state.colonies.get("Earth");
		if (!colony) throw new Error("Missing colony");
		scientist.adminCap = 4;
		labUser.adminCap = 4;
		expect(setScientistLabs(labUser.id, colony.installations.lab)).toBe(true);
		expect(openResearchViewer()).toBe(true);
		const { view } = await load("drift-research");
		const doc = view.document;
		const input = doc.querySelector<HTMLInputElement>("#assign-input");
		const create = doc.querySelector<HTMLButtonElement>("#btn-create");
		if (!input || !create) throw new Error("Missing research controls");
		const select = (selector: string) => doc.querySelector<HTMLElement>(selector)?.click();
		select(`[data-sid="${scientist.id}"]`);
		select('[data-tid="survey-automation"]');
		expect(create.disabled).toBe(true);
		expect(doc.querySelector("#lab-guidance")?.textContent).toBe("No free labs at Earth");

		expect(setScientistLabs(labUser.id, 0)).toBe(true);
		emit(view, { type: "ready" });
		type(input, "3");
		emit(view, { type: "ready" });
		expect(input.value).toBe("3");
		emit(view, {
			type: "research-action",
			action: "assign-project",
			scientistId: scientist.id,
			techId: "survey-automation",
			labs: 0,
		});
		expect(doc.querySelector("#research-status")?.textContent).toContain("Assign at least one lab");
		click(doc, "#btn-set-labs");
		expect(scientist.assignedLabs).toBe(3);
		expect(doc.querySelector("#research-status")?.textContent).toBe("");
		expect(create.disabled).toBe(false);
		click(doc, "#btn-create");
		expect(state.researchProjects.get("survey-automation")?.assignedLabs).toBe(3);
		select(`[data-sid="${scientist.id}"]`);
		type(input, "2");
		click(doc, "#btn-set-labs");
		expect(state.researchProjects.get("survey-automation")?.assignedLabs).toBe(2);
	});
});
