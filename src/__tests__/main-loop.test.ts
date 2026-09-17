/** @vitest-environment jsdom */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GameClock } from "../core/game-clock";
import { state } from "../core/state";
import { type ColonyState, isShipEntry, type ShipEntry } from "../types";

// Keep the actual clock, ship simulation and cargo execution. Replace display boundaries
// so the application loop can run without a WebGL context or interactive DOM.
vi.mock("../rendering/scene", async () => {
	const THREE = await import("three");
	return {
		scene: new THREE.Scene(),
		camera: new THREE.PerspectiveCamera(),
		controls: Object.assign(new THREE.EventDispatcher(), {
			target: new THREE.Vector3(),
			update: vi.fn(),
		}),
		renderer: { render: vi.fn() },
		cometGroup: new THREE.Group(),
		trailGroups: new THREE.Group(),
		labelContainer: document.createElement("div"),
		ZOOM_BASE: 300,
	};
});
vi.mock("../rendering/rendering", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../rendering/rendering")>();
	return {
		...actual,
		createBodies: vi.fn(),
		createComets: vi.fn(),
		createAsteroidBelts: () => [],
		updatePositions: vi.fn(),
		updateAsteroids: vi.fn(),
	};
});
vi.mock("../ui/ui", () => ({
	buildBodyList: vi.fn(),
	initSurveyCounts: vi.fn(),
	setupUI: vi.fn(),
	updateHUD: vi.fn(),
	updateLabels: vi.fn(),
	updatePerfDisplay: vi.fn(),
}));
vi.mock("../ui/selection", () => ({
	selectBody: vi.fn(),
	setupClickHandlers: vi.fn(),
	updateAllPinnedPanels: vi.fn(),
	updateFlyTo: vi.fn(),
	updateFollow: vi.fn(),
	updateSelectedBody: vi.fn(),
}));

let now = 0;
let nextId = 0;
const frames = new Map<number, FrameRequestCallback>();
let cargoShip: ShipEntry;

function frame(): void {
	now += 34;
	const callbacks = [...frames.values()];
	frames.clear();
	for (const callback of callbacks) callback(now);
}

function wake(): void {
	window.dispatchEvent(new Event("wake-render"));
}

beforeAll(async () => {
	vi.spyOn(performance, "now").mockImplementation(() => now);
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
		const id = ++nextId;
		frames.set(id, callback);
		return id;
	});
	vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
	await import("../main");
	const ship = state.bodyMeshes.find(
		(entry) => isShipEntry(entry) && entry.data.name === "ISS Sheetz",
	);
	if (!ship || !isShipEntry(ship)) throw new Error("Expected startup cargo ship");
	cargoShip = ship;
	state.bodyMeshes = [];
	state.colonies.clear();
});

afterAll(() => {
	state.timeSpeed = 0;
	wake();
	frame();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("application simulation loop", () => {
	it("does not advance through paused wall time when the loop resumes", () => {
		state.simTime = new GameClock(0);
		state.timeSpeed = 1;
		frame();
		state.timeSpeed = 0;
		frame();
		expect(frames.size).toBe(0);
		const pausedDay = state.simTime.days;
		now += 60_000;
		state.timeSpeed = 1;
		wake();
		frame();
		expect(state.simTime.days - pausedDay).toBeCloseTo(0.034, 8);
	});

	it("accrues cargo work every frame rather than only on commander evaluations", () => {
		const colony: ColonyState = {
			bodyName: "Earth",
			name: "Earth",
			population: 0,
			habitability: 1,
			installations: {
				constructionFactory: 0,
				repairYard: 0,
				fuelDepot: 0,
				mine: 0,
				lab: 0,
				academy: 0,
				storage: 0,
				shipyard: 0,
				automatedMine: 0,
				massDriver: 0,
				fuelRefinery: 0,
			},
			stockpile: { fuelKg: 0, supplies: 0, resources: { iron: 5000 }, flatPacked: {} },
			researchPoints: 0,
			constructionProjects: [],
			productionProjects: [],
			shipbuildProjects: [],
			transferQueue: [],
			massDriverTarget: null,
			academyProgress: 0,
		};
		state.colonies.set("Earth", colony);
		state.bodyMeshes = [cargoShip];
		state.simTime = new GameClock(10);
		state.timeSpeed = 1;
		cargoShip.commandTree = { entries: [] };
		cargoShip.missionOrders = [{ id: "load", type: "load-cargo", itemId: "iron", quantity: 2000 }];
		cargoShip.missionOrderIndex = 0;
		cargoShip.cargoHold = {};
		for (let i = 0; i < 30; i++) frame();
		expect(cargoShip.cargoHold.iron).toBe(1020);
		expect(colony.stockpile.resources.iron).toBe(3980);
	});
});
