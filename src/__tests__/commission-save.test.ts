/** @vitest-environment jsdom */
import * as THREE from "three";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../rendering/scene", () => ({
	scene: { add: vi.fn(), remove: vi.fn() },
	labelContainer: { appendChild: vi.fn() },
	trailGroups: { add: vi.fn() },
	cometGroup: { add: vi.fn() },
}));

import {
	addConstructionProject,
	addShipbuildProject,
	getProjectsForColony,
	queueResearchProjectForScientist,
	rebuildProjectIndex,
	seedMissingStartingCommandStaff,
	seedStartingColonies,
	tickColony,
} from "../core/colonies";
import { getCommanderOrders, resolveShipDirective } from "../core/commander";
import { setImmediateCommand, tickShipSimulation } from "../core/commands";
import {
	createEngineDesign,
	createShipDesign,
	deleteShipDesign,
	reviseShipDesign,
	setShipDesignObsolete,
} from "../core/designs";
import { findShip, rebuildEntityMaps } from "../core/entities";
import {
	addFleetOrder,
	addFleetShip,
	assignFleetCaptain,
	completeFleetShipOrder,
	completeFleetTransfer,
	createFleet,
	detachFleetShip,
	disbandFleet,
	fleetOrderProblem,
	getFleetCaptainCandidates,
	getFleetDispatchCandidates,
	preflightFleetOrder,
	rejoinFleetShip,
	removeFleetOrder,
	removeFleetShip,
	resumeFleet,
	setFleetFlagship,
	startFleetSurveyOnArrival,
	suspendFleetShip,
	tickFleets,
} from "../core/fleets";
import { GameClock } from "../core/game-clock";
import {
	assignAdministrator,
	assignCaptain,
	boardPersonnel,
	getDeadheadBerths,
	getScientistsAtColony,
	promoteToCommodore,
	seedPersonnel,
	setAcademyTrack,
	setScientistLabs,
} from "../core/personnel";
import {
	getSurveyDuration,
	resolveAssignedCaptain,
	resolveCommander,
	resolveFleetCaptain,
} from "../core/ship-utils";
import {
	loadSavedState,
	restoreColonyState,
	restoreSurveyState,
	saveState,
	state,
} from "../core/state";
import {
	commitTransferSim,
	completeTransferSim,
	estimateShipLeg,
	initiateTransfer,
	setTransferHooks,
} from "../core/transfers";
import { seededRandom } from "../core/utils";
import { getSolSystem } from "../data/sol-data";
import {
	asteroidProxy,
	commissionCompletedShipbuilds,
	completeTransferState,
	createShip,
	recreateSavedShips,
	visualCommitTransfer,
} from "../rendering/ship-transfer";
import type { FleetState, PlanetEntry, ShipEntry } from "../types";
import { isShipEntry } from "../types";
import { renderColonyPanel } from "../ui/colony-panel";
import { openFleetPanel, updateFleetPanel } from "../ui/fleet-panel";
import { openPersonnelPanel } from "../ui/personnel-panel";
import { setupSaveControls } from "../ui/save-controls";

function makeWorld() {
	const data = getSolSystem().bodies;
	const bodies = ["Earth", "Mars"].map((name, i) => {
		const body = data.find((item) => item.name === name);
		if (!body) throw new Error(`Missing ${name} fixture`);
		const mesh = new THREE.Mesh();
		mesh.position.x = i + 1;
		return {
			data: body,
			mesh,
			speed: 0,
			angle: 0,
			isMoon: false,
			survey: { surveyLevel: 0, deposits: [] },
		} as unknown as PlanetEntry;
	});
	state.bodyMeshes = bodies.slice();
	rebuildEntityMaps();
	return { earth: bodies[0], mars: bodies[1] };
}

function makeYard() {
	const bodies = makeWorld();
	seedStartingColonies();
	const colony = state.colonies.get("Earth");
	const engine = createEngineDesign({
		name: "Yard Drive",
		tierId: "conventional",
		powerPct: 100,
		sizeHS: 10,
	});
	if (!colony || !engine.ok) throw new Error("Could not seed yard fixture");
	const draft = {
		name: "Hauler",
		engineDesignId: engine.value.id,
		engineCount: 1,
		components: [
			{ componentId: "bridge-standard", count: 1 },
			{ componentId: "crew-small", count: 1 },
			{ componentId: "fuel-standard", count: 1 },
			{ componentId: "cargo-standard", count: 1 },
			{ componentId: "reactor-fission", count: 1 },
		],
	};
	const design = createShipDesign(draft);
	if (!design.ok) throw new Error("Yard fixture design rejected");
	const revision = reviseShipDesign(design.value.id, { ...draft, engineCount: 2 });
	if (!revision.ok) throw new Error("Yard fixture revision rejected");
	return { colony, draft, design: revision.value, ...bodies };
}

beforeEach(() => {
	document.body.replaceChildren();
	const store = new Map<string, string>();
	vi.stubGlobal("localStorage", {
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => store.set(key, value),
	});
	state.currentSystemKey = "sol";
	state.simTime = new GameClock(0);
	state.masterRng = seededRandom(42);
	state.personnelRngDraws = 0;
	state.idCounters = {
		design: 0,
		project: 0,
		ship: 0,
		scientist: 0,
		officer: 0,
		administrator: 0,
		fleet: 0,
		"fleet-order": 0,
		notification: 0,
		command: 0,
	};
	state.fleets.clear();
	state.notifications = [];
	state.shipDesigns.clear();
	state.engineDesigns.clear();
	state.researchedTechs.clear();
});

describe("shipyard commissioning and Continue", () => {
	it("seeds missing v10 command staff at the first colony without replacing saved scientists", () => {
		const { colony } = makeYard();
		const scientists = [...state.scientists.keys()];
		expect(saveState()).toBe(true);
		const raw = JSON.parse(localStorage.getItem("solar-sim-state") ?? "{}");
		raw.version = 10;
		delete raw.officers;
		delete raw.administrators;
		localStorage.setItem("solar-sim-state", JSON.stringify(raw));
		const saved = loadSavedState();
		if (!saved) throw new Error("v10 save should load");
		restoreColonyState(saved);
		seedMissingStartingCommandStaff(saved);
		expect([...state.scientists.keys()]).toEqual(scientists);
		expect([...state.officers.values()].map(({ rank }) => rank)).toEqual([
			"commodore",
			"captain",
			"captain",
		]);
		expect([...state.officers.values()]).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ colonyBodyName: colony.bodyName, assignment: null }),
			]),
		);
		expect([...state.administrators.values()]).toEqual([
			expect.objectContaining({ colonyBodyName: colony.bodyName, assignment: null }),
		]);
		const explicit = { ...saved, officers: [], administrators: [] };
		restoreColonyState(explicit);
		seedMissingStartingCommandStaff(explicit);
		expect(state.officers.size + state.administrators.size).toBe(0);
	});

	it("rejects duplicates system-wide and only spawns completed projects with local fuel", () => {
		const { colony, design } = makeYard();
		const other = structuredClone(colony);
		other.bodyName = "Mars";
		other.installations.shipyard = 0;
		state.colonies.set(other.bodyName, other);
		expect(addShipbuildProject(other, design.id, "No shipyard")).toBeNull();
		const build = addShipbuildProject(colony, design.id, "Our Hauler");
		if (!build) throw new Error("Yard fixture project rejected");
		expect(deleteShipDesign(design.id).ok).toBe(false);
		other.installations.shipyard = 1;
		expect(addShipbuildProject(other, design.id, " our hauler ")).toBeNull();
		expect(setShipDesignObsolete(design.id, true).ok).toBe(true);
		expect(addShipbuildProject(other, design.id, "Obsolete build")).toBeNull();
		expect(findShip(build.shipName)[1]).toBe(false);
		expect(commissionCompletedShipbuilds()).toEqual([]);
		colony.stockpile.fuelKg = 287;
		build.progressBp = build.totalBp;
		tickColony(colony, 0);
		const [ship] = commissionCompletedShipbuilds();
		expect(ship.designId).toBe(design.id);
		expect(ship.crew.count).toBe(design.crewRequired);
		expect(ship.fuelKg).toBe(287);
		expect(colony.stockpile.fuelKg).toBe(0);
		setShipDesignObsolete(design.id, false);
		expect(addShipbuildProject(other, design.id, build.shipName)).toBeNull();
	});

	it("recreates a commissioned ship mid-transfer from v11 with progress and unique next IDs", () => {
		const { colony, draft, design, earth, mars } = makeYard();
		const build = addShipbuildProject(colony, design.id, "Survey Hauler");
		if (!build) throw new Error("Yard fixture project rejected");
		build.progressBp = build.totalBp;
		tickColony(colony, 0);
		const [ship] = commissionCompletedShipbuilds();
		const queued = addShipbuildProject(colony, design.id, "Queued Hauler");
		const blocked = addShipbuildProject(colony, design.id, "Blocked Hauler");
		if (!queued || !blocked) throw new Error("Could not queue yard fixtures");
		queued.paused = true;
		queued.progressBp = 3;
		blocked.progressBp = blocked.totalBp;
		colony.stockpile.resources.iron = 0;
		colony.academyProgress = 0.4;
		const [scientist] = getScientistsAtColony("Earth");
		expect(queueResearchProjectForScientist(scientist.id, "survey-automation", 1).ok).toBe(true);
		const project = state.researchProjects.get("survey-automation");
		if (!project) throw new Error("Research project not started");
		project.progressRp = 14;
		earth.survey = {
			surveyLevel: 2,
			deposits: [
				{ resourceId: "iron", quantity: 1000, mined: 37, accessibility: 1, minSurveyLevel: 1 },
			],
		};
		state.simTime = new GameClock(8);
		setTransferHooks(visualCommitTransfer, () => {}, asteroidProxy);
		expect(initiateTransfer(ship, mars)).toBe(true);
		ship.action = {
			type: "transfer-to",
			commandId: "step-1",
			target: "Mars",
			startTime: 0,
			duration: 0,
			progress: 0,
		};
		ship.missionOrders = [
			{ id: "step-0", type: "load-cargo" },
			{ id: "step-1", type: "transfer-to", target: "Mars" },
		];
		ship.missionOrderIndex = 1;
		ship.missionTransferStepId = "step-1";
		state.simTime.advanceDays(ship.transferTimeDays / 2);
		const savedVesselId = ship.id;
		const counters = { ...state.idCounters };
		expect(saveState()).toBe(true);
		const saved = loadSavedState();
		if (!saved) throw new Error("v11 save was unreadable");
		expect(saved.version).toBe(11);
		expect(saved.idCounters).toEqual(counters);
		const world = makeWorld();
		state.colonies.clear();
		state.shipDesigns.clear();
		state.idCounters.design = 0;
		state.idCounters.project = 0;
		state.idCounters.ship = 0;
		state.simTime = new GameClock(saved.simTime);
		restoreColonyState(saved);
		rebuildProjectIndex();
		restoreSurveyState(saved);
		recreateSavedShips(saved);
		const [restored] = findShip(ship.data.name);
		expect(state.bodyMeshes.filter(isShipEntry)).toHaveLength(1);
		expect(restored).not.toBe(ship);
		expect(restored).toMatchObject({
			id: savedVesselId,
			designId: design.id,
			designStats: ship.designStats,
			shipState: "transferring",
			transferTarget: "Mars",
			fuelKg: ship.fuelKg,
			transferStartTime: ship.transferStartTime,
			transferTimeDays: ship.transferTimeDays,
			transferFuelTotal: ship.transferFuelTotal,
			p0x: ship.p0x,
			p1x: ship.p1x,
			action: ship.action,
			missionOrderIndex: 1,
			missionTransferStepId: "step-1",
		});
		expect(world.earth.survey).toEqual(earth.survey);
		const restoredColony = state.colonies.get("Earth");
		if (!restoredColony) throw new Error("Restored colony missing");
		expect(restoredColony.shipbuildProjects).toEqual([queued, blocked]);
		expect(restoredColony.academyProgress).toBe(0.4);
		const restoredProject = state.researchProjects.get(project.techId);
		if (!restoredProject) throw new Error("Research project missing after Continue");
		expect(getProjectsForColony("Earth").has(restoredProject)).toBe(true);
		expect(restoredProject.progressRp).toBe(14);
		const newBuild = addShipbuildProject(restoredColony, design.id, "After Continue");
		expect(newBuild?.id).toBe(`shipbuild-${counters.project}`);
		expect(newBuild?.id).not.toBe(queued.id);
		const newDesign = createShipDesign(draft);
		expect(newDesign.ok && newDesign.value.id).toBe(`ship-${counters.design + 1}`);
		const newShip = createShip({ name: "Next Ship", hostPlanetName: "Earth", designId: design.id });
		expect(newShip?.id).toBe(`vessel-${counters.ship + 1}`);
	});

	it("uses real spare berths and releases duties, then disembarks only at the selected colony", () => {
		const { colony, design } = makeYard();
		const mars = structuredClone(colony);
		mars.bodyName = mars.name = "Mars";
		state.colonies.set("Mars", mars);
		const [scientist] = getScientistsAtColony("Earth");
		const full = createShip({ name: "No Berths", hostPlanetName: "Earth" });
		const ride = createShip({
			name: "Personnel Shuttle",
			hostPlanetName: "Earth",
			designId: design.id,
		});
		if (!ride || !full) throw new Error("Could not create transfer ships");
		expect(queueResearchProjectForScientist(scientist.id, "survey-automation", 1).ok).toBe(true);
		const project = state.researchProjects.get("survey-automation");
		if (!project) throw new Error("Missing scientist project");
		project.progressRp = 13;
		expect(boardPersonnel(scientist.id, full, "Mars")).toBe(false);
		expect(boardPersonnel(scientist.id, ride, "Earth")).toBe(false);
		expect(scientist.assignedLabs).toBe(1);
		const berths = design.crewCapacity - design.crewRequired;
		expect(getDeadheadBerths(ride)).toBe(berths);
		expect(boardPersonnel(scientist.id, ride, "Mars")).toBe(true);
		expect(boardPersonnel(scientist.id, ride, "Mars")).toBe(false);
		expect(scientist.colonyBodyName).toBeNull();
		expect(scientist.assignedLabs).toBe(0);
		expect(getDeadheadBerths(ride)).toBe(berths - 1);
		expect(setScientistLabs(scientist.id, 1)).toBe(false);
		expect(project).toMatchObject({
			paused: true,
			leadScientistId: null,
			progressRp: 13,
			assignedLabs: 0,
		});

		const [captain] = state.officers.values();
		const [administrator] = state.administrators.values();
		expect(assignCaptain(full, captain.id)).toBe(true);
		expect(assignAdministrator("Earth", administrator.id)).toBe(true);
		expect(boardPersonnel(captain.id, ride, "Mars")).toBe(true);
		expect(boardPersonnel(administrator.id, ride, "Mars")).toBe(true);
		expect(full.captainId).toBeNull();
		expect(captain.assignment).toBeNull();
		expect(administrator.assignment).toBeNull();
		seedPersonnel("Earth", berths, false);
		const waiting = getScientistsAtColony("Earth");
		for (const person of waiting.slice(0, berths - 3))
			expect(boardPersonnel(person.id, ride, "Mars")).toBe(true);
		expect(getDeadheadBerths(ride)).toBe(0);
		expect(boardPersonnel(waiting[berths - 3].id, ride, "Mars")).toBe(false);
		expect(ride.passengers).toHaveLength(berths);

		commitTransferSim(ride, 8, "Venus");
		state.simTime.advanceDays(4);
		tickColony(colony, 4);
		expect(scientist.colonyBodyName).toBeNull();
		state.simTime.advanceDays(4);
		completeTransferState(ride);
		expect(ride.passengers).toHaveLength(berths);
		expect(scientist.colonyBodyName).toBeNull();

		commitTransferSim(ride, 8, "Mars");
		state.simTime.advanceDays(8);
		completeTransferState(ride);
		expect(ride.passengers).toEqual([]);
		expect(scientist.colonyBodyName).toBe("Mars");
		expect(scientist.assignedLabs).toBe(0);
		expect(captain.colonyBodyName).toBe("Mars");
		expect(administrator.colonyBodyName).toBe("Mars");
		expect(assignAdministrator("Mars", administrator.id)).toBe(true);
	});

	it("round-trips v11 academy tracks, named captains, administrators and passengers with unique next IDs", () => {
		const { colony, design, mars } = makeYard();
		const otherColony = structuredClone(colony);
		otherColony.bodyName = otherColony.name = "Mars";
		state.colonies.set("Mars", otherColony);
		const ship = createShip({
			name: "Personnel Transport",
			hostPlanetName: "Earth",
			designId: design.id,
		});
		if (!ship) throw new Error("Could not create transport");
		const [officer] = state.officers.values();
		const [administrator] = state.administrators.values();
		const [passenger] = state.scientists.values();
		expect(assignCaptain(ship, officer.id)).toBe(true);
		expect(assignAdministrator("Earth", administrator.id)).toBe(true);
		expect(boardPersonnel(passenger.id, ship, "Mars")).toBe(true);
		setAcademyTrack(colony, "naval");
		colony.installations.school = 2;
		colony.academyProgress = 0.5;
		setTransferHooks(visualCommitTransfer, () => {}, asteroidProxy);
		expect(initiateTransfer(ship, mars)).toBe(true);
		state.simTime.advanceDays(ship.transferTimeDays / 2);
		const counters = { ...state.idCounters };
		const draws = state.personnelRngDraws;
		expect(saveState()).toBe(true);
		const saved = loadSavedState();
		if (!saved) throw new Error("v11 save was unreadable");
		expect(saved.version).toBe(11);
		expect(saved.personnelRngDraws).toBe(draws);
		makeWorld();
		state.simTime = new GameClock(saved.simTime);
		restoreColonyState(saved);
		rebuildProjectIndex();
		recreateSavedShips(saved);
		const [restored] = findShip(ship.data.name);
		const restoredColony = state.colonies.get("Earth");
		if (!restored || !restoredColony) throw new Error("Missing restored ship or colony");
		expect(state.idCounters).toEqual(counters);
		expect(state.personnelRngDraws).toBe(draws);
		expect(restored).toMatchObject({
			captainId: officer.id,
			passengers: [{ personId: passenger.id, destinationBodyName: "Mars" }],
		});
		expect(resolveAssignedCaptain(restored)).toEqual(officer);
		expect(state.administrators.get(administrator.id)).toEqual(administrator);
		expect(state.scientists.get(passenger.id)).toEqual(passenger);
		expect(restoredColony).toMatchObject({
			academyTrack: "naval",
			academyProgress: 0.5,
			installations: { school: 2 },
		});
		state.simTime.advanceDays(ship.transferTimeDays / 2);
		completeTransferState(restored);
		expect(state.scientists.get(passenger.id)?.colonyBodyName).toBe("Mars");
		expect(resolveAssignedCaptain(restored)?.colonyBodyName).toBe("Mars");
		expect(restored.passengers).toEqual([]);

		for (const [track, field, prefix] of [
			["naval", "officers", "officer"],
			["administration", "administrators", "administrator"],
			["science", "scientists", "scientist"],
		] as const) {
			setAcademyTrack(restoredColony, track);
			restoredColony.academyProgress = 0.9999;
			const oldIds = new Set(state[field].keys());
			tickColony(restoredColony, 1);
			expect(oldIds.has(`${prefix}-${counters[prefix]}`)).toBe(false);
			expect(state[field].has(`${prefix}-${counters[prefix]}`)).toBe(true);
			expect(state[field].size).toBe(oldIds.size + 1);
		}
	});
});

function addLegacyShip(name: string, hostPlanetName = "Earth"): ShipEntry {
	const ship = createShip({ name, hostPlanetName, fuelCapacityKg: 500_000 });
	if (!ship) throw new Error(`Could not create ${name}`);
	ship.fuelKg = ship.fuelCapacityKg;
	return ship;
}

function makeFleet() {
	const world = makeYard();
	const lead = addLegacyShip("Lead");
	const escort = addLegacyShip("Escort");
	const fleet = createFleet("Pathfinders");
	if (!fleet || !addFleetShip(fleet, lead) || !addFleetShip(fleet, escort))
		throw new Error("Failed to form test fleet");
	setTransferHooks(visualCommitTransfer, () => {}, asteroidProxy);
	return { ...world, fleet, lead, escort };
}

function addTestTransfer(fleet: FleetState) {
	const step = addFleetOrder(fleet, { type: "transfer", target: "Mars" });
	if (!step) throw new Error("Could not queue fleet order");
	return step;
}

function recordArrival(ship: ShipEntry, id: string, target: string) {
	ship.action = {
		type: "transfer-to",
		commandId: id,
		target,
		startTime: 0,
		duration: 0,
		progress: 0,
	};
	const done = completeFleetTransfer(ship, target);
	ship.action = { type: null, commandId: null, startTime: 0, duration: 0, progress: 0 };
	if (done) ship.hostPlanetName = target;
	return done;
}

describe("Operations panels", () => {
	it("confirms Load, closes open dialogs, and binds old callbacks to live entities rather than stale snapshots", () => {
		const { colony, fleet } = makeFleet();
		document.body.innerHTML = `
			<button id="btn-load">Load</button><span id="last-local-save"></span>
			<dialog id="fleet-panel"><div class="operations-content"></div></dialog>
			<dialog id="personnel-panel"><div class="operations-content"></div></dialog>`;
		const dialogs = Array.from(document.querySelectorAll("dialog"));
		// jsdom lacks show()/close() in some releases.
		for (const dialog of dialogs) {
			dialog.show = () => {
				dialog.open = true;
			};
			dialog.close = () => {
				dialog.open = false;
			};
		}
		openFleetPanel(fleet.id);
		openPersonnelPanel();
		const wait = document.querySelector<HTMLInputElement>("#fleet-panel input[type=checkbox]");
		const fill = [...document.querySelectorAll<HTMLButtonElement>("#personnel-panel button")].find(
			(button) => button.parentElement?.textContent?.includes("Governor"),
		);
		const load = document.querySelector<HTMLButtonElement>("#btn-load");
		if (!wait || !fill || !load) throw new Error("Missing panel controls");
		state.simTime.advanceDays(42.5);
		expect(saveState()).toBe(true);
		const restore = vi.fn((saved) => {
			restoreColonyState(saved);
			return true;
		});
		setupSaveControls(restore);
		expect(document.getElementById("last-local-save")?.textContent).toBe("Last local save: Day 42");
		const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
		try {
			load.click();
			expect(confirm).toHaveBeenCalledWith("Load last local save? Unsaved progress will be lost.");
			expect(restore).not.toHaveBeenCalled();
			expect(dialogs.every((dialog) => dialog.open)).toBe(true);
			load.click();
			expect(restore).toHaveBeenCalledOnce();
			expect(
				dialogs.every(
					(dialog) => !dialog.open && !dialog.querySelector(".operations-content")?.hasChildNodes(),
				),
			).toBe(true);

			wait.checked = true;
			wait.dispatchEvent(new Event("change"));
			fill.click();
			expect(fleet.waitForDetached).toBe(false);
			expect(state.fleets.get(fleet.id)?.waitForDetached).toBe(true);
			expect(colony.governorId).toBeNull();
			const live = state.colonies.get(colony.bodyName);
			expect(live?.governorId).toBeTruthy();
			expect(state.administrators.get(live?.governorId ?? "")?.assignment).toEqual({
				kind: "colony",
				bodyName: "Earth",
			});
		} finally {
			confirm.mockRestore();
		}
	});

	it("preserves a fleet order draft when a fleet changes status during editing", () => {
		const { fleet } = makeFleet();
		document.body.innerHTML =
			'<dialog id="fleet-panel"><div class="operations-content"></div></dialog>';
		const panel = document.querySelector<HTMLDialogElement>("#fleet-panel");
		if (!panel) throw new Error("Missing fleet dialog");
		panel.open = true;
		openFleetPanel(fleet.id);
		const picker = (label: string) =>
			panel.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`);
		const type = picker("Fleet order type");
		const target = picker("Target body");
		if (!type || !target) throw new Error("Missing fleet order pickers");
		type.value = "survey";
		type.dispatchEvent(new Event("change"));
		target.value = "Mars";
		target.dispatchEvent(new Event("change"));
		const now = vi.spyOn(performance, "now").mockReturnValue(10_000);
		try {
			fleet.paused = true;
			updateFleetPanel();
			expect(picker("Fleet order type")?.value).toBe("survey");
			expect(picker("Target body")?.value).toBe("Mars");
			expect(panel.querySelector("#fleet-preflight")?.textContent).toContain("Paused");
		} finally {
			now.mockRestore();
		}
	});

	it("shows academy track outcomes and only resets progress after confirmation", () => {
		const { colony, earth } = makeYard();
		colony.academyProgress = 0.42;
		document.body.innerHTML = '<div id="info-colony-section"></div>';
		renderColonyPanel(earth);
		const track = document.querySelector<HTMLSelectElement>("#colony-academy-track");
		if (!track) throw new Error("Missing academy selector");
		expect(track.textContent).toContain("Naval → Ship & Fleet Officers");
		expect(document.getElementById("colony-academy-warning")?.textContent).toContain("resets");
		const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
		try {
			track.value = "naval";
			track.dispatchEvent(new Event("change"));
			expect(track.value).toBe("science");
			expect(colony.academyProgress).toBe(0.42);
			track.value = "naval";
			track.dispatchEvent(new Event("change"));
			expect(confirm).toHaveBeenCalledTimes(2);
			expect(colony.academyTrack).toBe("naval");
			expect(colony.academyProgress).toBe(0);
		} finally {
			confirm.mockRestore();
		}
	});
});

describe("Persistent fleet orders", () => {
	it("enforces exclusive membership, replaces departing flagships, and appoints only a local idle commodore", () => {
		const { fleet, lead, escort } = makeFleet();
		const other = createFleet("Other");
		if (!other) throw new Error("Missing second fleet");
		const [commodore, captain] = state.officers.values();
		expect(createFleet(" PATHFINDERS ")).toBeNull();
		expect(addFleetShip(other, lead)).toBe(false);
		expect(setFleetFlagship(fleet, "Nonmember")).toBe(false);
		expect(setFleetFlagship(fleet, escort.data.name)).toBe(true);
		expect(assignFleetCaptain(fleet, captain.id)).toBe(false);
		expect(promoteToCommodore(captain)).toBe(false);
		captain.experience = 30;
		expect(promoteToCommodore(captain)).toBe(true);
		expect(getFleetCaptainCandidates(fleet)).toEqual([commodore, captain]);
		commodore.colonyBodyName = "Mars";
		expect(assignFleetCaptain(fleet, commodore.id)).toBe(false);
		commodore.colonyBodyName = "Earth";
		expect(assignFleetCaptain(fleet, commodore.id)).toBe(true);
		expect(assignCaptain(lead, commodore.id)).toBe(false);
		expect(removeFleetShip(fleet, escort.data.name)).toBe(true);
		expect(fleet.flagshipName).toBe(lead.data.name);
		expect(addFleetShip(other, escort)).toBe(true);
		disbandFleet(fleet);
		expect(lead.fleetId).toBeNull();
		expect(commodore.assignment).toBeNull();
		expect(state.fleets.has(fleet.id)).toBe(false);
	});

	it("shares half the commodore's skills, with a 0.5 effective cap and the same fuel and ETA as the dispatched leg", () => {
		const { fleet, lead, escort, mars } = makeFleet();
		const [commodore, captain] = state.officers.values();
		commodore.skills = { navigation: 0.4, survey: 0.4, engineering: 0.4, leadership: 0.5 };
		captain.skills = { navigation: 0.4, survey: 0.45, engineering: 0.35, leadership: 0.4 };
		expect(assignCaptain(lead, captain.id)).toBe(true);
		const baseSurvey = getSurveyDuration(mars.data.mass, escort, 2);
		const baseLeg = estimateShipLeg(escort, mars);
		expect(assignFleetCaptain(fleet, commodore.id)).toBe(true);
		expect(resolveCommander(lead).skills).toEqual({
			navigation: 0.5,
			survey: 0.5,
			engineering: 0.5,
			leadership: 0.5,
		});
		expect(resolveCommander(escort).skills).toEqual({
			navigation: 0.2,
			survey: 0.2,
			engineering: 0.2,
			leadership: 0.25,
		});
		expect(getSurveyDuration(mars.data.mass, escort, 2)).toBeLessThan(baseSurvey);
		const fleetLeg = estimateShipLeg(escort, mars, undefined, escort.fuelKg, true);
		const personalLeg = estimateShipLeg(escort, mars);
		const flagshipLeg = estimateShipLeg(lead, mars, undefined, lead.fuelKg, true);
		if (!fleetLeg || !personalLeg || !baseLeg || !flagshipLeg)
			throw new Error("Fleet legs must be affordable");
		expect(fleetLeg.rocketFuelKg).toBeCloseTo(baseLeg.rocketFuelKg * 0.8);
		expect(fleetLeg.opBurnKg).toBeCloseTo(personalLeg.opBurnKg * 0.9);
		addTestTransfer(fleet);
		expect(preflightFleetOrder(fleet).etaDays).toBeCloseTo(
			Math.max(fleetLeg.transferDays, flagshipLeg.transferDays),
		);
		tickFleets(0);
		const fuelBefore = escort.fuelKg;
		expect(initiateTransfer(escort, mars, false, escort.fuelKg, true)).toBe(true);
		expect(escort.transferTimeDays).toBeCloseTo(fleetLeg.transferDays);
		expect(escort.transferFuelTotal).toBeCloseTo(fleetLeg.totalFuelKg);
		const elapsed = escort.transferTimeDays / 2;
		tickShipSimulation(escort, elapsed, elapsed);
		expect(escort.fuelKg).toBeCloseTo(fuelBefore - fleetLeg.totalFuelKg / 2);
	});

	it("reports blocking fuel and survey-sensor gaps before opening an order", () => {
		const { fleet, lead, escort, design } = makeFleet();
		const step = addTestTransfer(fleet);
		const fuel = escort.fuelKg;
		escort.fuelKg = 0;
		const blocked = preflightFleetOrder(fleet);
		expect(blocked.participatingShips).toEqual([lead.data.name, escort.data.name]);
		expect(blocked.blockingShips).toEqual([
			{ shipName: escort.data.name, reason: expect.stringMatching(/fuel/i) },
		]);
		expect(blocked.etaDays).toBeNull();
		tickFleets(1);
		expect(fleet.activeOrderId).toBeNull();
		expect(getFleetDispatchCandidates(fleet)).toEqual([]);
		expect(resolveShipDirective(lead, getCommanderOrders(lead))).toEqual({
			source: "fleet",
			command: { action: "idle" },
		});
		escort.fuelKg = fuel;
		const survey = addFleetOrder(fleet, { type: "survey", target: "Mars" });
		if (!survey) throw new Error("Survey order failed");
		escort.designId = design.id;
		expect(preflightFleetOrder(fleet, survey)).toMatchObject({
			participatingShips: [lead.data.name],
			skippedShips: [escort.data.name],
			blockingShips: [],
		});
		lead.designId = design.id;
		expect(preflightFleetOrder(fleet, survey).blockingShips).toHaveLength(2);
		state.simTime.advanceDays(0.49);
		tickFleets(0.49);
		expect(fleet.activeOrderId).toBeNull();
		state.simTime.advanceDays(0.01);
		tickFleets(0.01);
		expect(fleet.activeOrderId).toBe(step.id);
		expect(getFleetDispatchCandidates(fleet)).toEqual([lead, escort]);
	});

	it("binds a survey barrier only to equipped ships and does not accept a transfer event", () => {
		const { fleet, lead, escort, mars, design } = makeFleet();
		escort.designId = design.id;
		const study = addFleetOrder(fleet, { type: "survey", target: "Mars" });
		const leg = estimateShipLeg(lead, mars, undefined, lead.fuelKg, true);
		if (!study || !leg) throw new Error("Missing survey plan");
		const check = preflightFleetOrder(fleet);
		expect(check.etaDays).toBeCloseTo(leg.transferDays + getSurveyDuration(mars.data.mass, lead, 1));
		tickFleets(1);
		expect(fleet.participatingShips).toEqual([lead.data.name]);
		expect(recordArrival(lead, study.id, "Mars")).toBe(false);
		expect(completeFleetShipOrder(escort, study.id, "survey")).toBe(false);
		tickFleets(1);
		expect(fleet.orderIndex).toBe(0);
		expect(completeFleetShipOrder(lead, study.id, "survey")).toBe(true);
		tickFleets(1);
		expect(fleet.orderIndex).toBe(1);
	});

	it("surveys Europa from the matching moon arrival instead of dispatching another transfer", () => {
		const { fleet, lead, escort, mars, design } = makeFleet();
		const jupiter = { ...mars, mesh: new THREE.Mesh(), data: { ...mars.data, name: "Jupiter" } };
		const europa = {
			...mars,
			mesh: new THREE.Mesh(),
			data: { ...mars.data, name: "Europa", type: "Moon" as const },
			parentMesh: jupiter.mesh,
			isMoon: true,
			survey: { surveyLevel: 0, deposits: [] },
		};
		jupiter.mesh.position.x = 3;
		europa.mesh.position.x = 3.01;
		state.bodyMeshes.push(jupiter, europa);
		rebuildEntityMaps();
		escort.designId = design.id;
		const step = addFleetOrder(fleet, { type: "survey", target: "Europa" });
		if (!step) throw new Error("Missing moon survey");
		tickFleets(0.25);
		expect(getFleetDispatchCandidates(fleet)).toEqual([lead]);
		expect(initiateTransfer(lead, europa, false, lead.fuelKg, true)).toBe(true);
		lead.action = {
			type: "transfer-to",
			commandId: step.id,
			target: "Europa",
			startTime: 0,
			duration: 0,
			progress: 0,
		};
		const arrival = completeTransferSim(lead);
		expect(lead.hostPlanetName).toBe("Jupiter");
		expect(lead.stationTarget).toBeNull();
		expect(startFleetSurveyOnArrival(lead, "Jupiter")).toBe(false);
		expect(startFleetSurveyOnArrival(lead, arrival)).toBe(true);
		expect(lead.stationTarget).toBe("Europa");
		expect(lead.action).toMatchObject({
			type: "survey-nearest",
			target: "Europa",
			commandId: step.id,
			surveyLevel: 1,
		});
		expect(lead.action.duration).toBeGreaterThan(0);
		expect(getFleetDispatchCandidates(fleet)).toEqual([]);
		expect(fleet.orderIndex).toBe(0);
		state.simTime.advanceDays(lead.action.duration);
		expect(completeFleetShipOrder(lead, step.id, "survey")).toBe(true);
		tickFleets(0.25);
		expect(fleet.orderIndex).toBe(1);
		expect(getFleetDispatchCandidates(fleet)).toEqual([]);
	});

	it("drops a destroyed participant from a waiting barrier and its captain's aura", () => {
		const { fleet, lead, escort } = makeFleet();
		const [commodore] = state.officers.values();
		expect(assignFleetCaptain(fleet, commodore.id)).toBe(true);
		expect(resolveCommander(escort).skills.survey).toBeGreaterThan(0);
		const step = addTestTransfer(fleet);
		fleet.waitForDetached = true;
		tickFleets(1);
		expect(recordArrival(lead, step.id, "Mars")).toBe(true);
		escort.maintenance.hullIntegrity = 0;
		tickShipSimulation(escort, 1, 1);
		expect(escort.maintenance.hullIntegrity).toBe(0);
		tickFleets(1);
		expect(fleet.detachedShips).toEqual(["Escort"]);
		expect(fleet.diversionReasons.Escort).toBe("Hull destroyed");
		expect(resolveCommander(escort).skills.survey).toBe(0);
		expect(fleet.orderIndex).toBe(1);
	});

	it("rejects fully surveyed targets and leaves the queue intact for unknown IDs", () => {
		const { fleet, mars } = makeFleet();
		const step = addTestTransfer(fleet);
		mars.survey = { surveyLevel: 3, deposits: [] };
		expect(fleetOrderProblem({ type: "survey", target: "Mars" })).toBe(
			"Mars is already fully surveyed.",
		);
		expect(addFleetOrder(fleet, { type: "survey", target: "Mars" })).toBeNull();
		expect(removeFleetOrder(fleet, "not-an-order")).toBe(false);
		expect(fleet.orders).toEqual([step]);
	});

	it("advances only for exact order IDs and the recorded participants, preserving personal missions", () => {
		const { fleet, lead, escort } = makeFleet();
		const mission = { id: "personal-transfer", type: "transfer-to" as const, target: "Earth" };
		lead.missionOrders.push(mission);
		const step = addTestTransfer(fleet);
		const next = addFleetOrder(fleet, { type: "hold", days: 2 });
		if (!next) throw new Error("Missing hold order");
		tickFleets(1);
		const newcomer = addLegacyShip("Newcomer");
		expect(addFleetShip(fleet, newcomer)).toBe(true);
		expect(resolveShipDirective(lead, getCommanderOrders(lead))).toEqual({
			source: "fleet",
			command: { action: "transfer", target: "Mars" },
		});
		expect(fleet.participatingShips).toEqual([lead.data.name, escort.data.name]);
		expect(completeFleetShipOrder(newcomer, step.id, "transfer")).toBe(false);
		expect(recordArrival(lead, "personal-transfer", "Mars")).toBe(false);
		expect(recordArrival(lead, step.id, "Earth")).toBe(false);
		expect(recordArrival(lead, step.id, "Mars")).toBe(true);
		expect(recordArrival(escort, next.id, "Mars")).toBe(false);
		tickFleets(1);
		expect(fleet.orderIndex).toBe(0);
		expect(recordArrival(escort, step.id, "Mars")).toBe(true);
		tickFleets(1);
		expect(fleet.orderIndex).toBe(1);
		tickFleets(1);
		fleet.paused = true;
		tickFleets(10);
		expect(fleet.holdDaysRemaining).toBe(2);
		resumeFleet(fleet);
		tickFleets(2);
		expect(fleet.orderIndex).toBe(2);
		expect(lead.missionOrders).toEqual([mission]);
		expect(lead.missionOrderIndex).toBe(0);
		expect(resolveShipDirective(lead, getCommanderOrders(lead)).source).toBe("mission");
	});

	it("safety detaches without advancing the cursor; rejoin restarts the same barrier", () => {
		const { fleet, lead, escort } = makeFleet();
		const step = addTestTransfer(fleet);
		tickFleets(1);
		expect(recordArrival(lead, step.id, "Mars")).toBe(true);
		escort.fuelKg = 100;
		escort.commandTree.entries = [
			{
				id: "service",
				command: "refuel",
				condition: { type: "fuel-below", threshold: 50 },
				enabled: true,
				origin: "ship",
			},
		];
		setImmediateCommand(escort, "idle");
		expect(resolveShipDirective(escort, getCommanderOrders(escort)).source).toBe("immediate");
		escort.immediateCommand = null;
		expect(resolveShipDirective(escort, getCommanderOrders(escort))).toEqual({
			source: "safety",
			command: { action: "refuel" },
		});
		suspendFleetShip(escort, true, "refueling");
		expect(fleet.diversionReasons[escort.data.name]).toBe("refueling");
		expect(state.notifications).toContainEqual(
			expect.objectContaining({
				type: "fleet-diverted",
				message: "Pathfinders paused: Escort diverted for refueling",
			}),
		);
		expect(fleet.detachedShips).toEqual([escort.data.name]);
		expect(fleet.paused).toBe(true);
		expect(recordArrival(escort, step.id, "Mars")).toBe(false);
		tickFleets(1);
		expect(fleet.orderIndex).toBe(0);
		expect(fleet.activeOrderId).toBe(step.id);
		escort.fuelKg = escort.fuelCapacityKg;
		expect(rejoinFleetShip(fleet, escort.data.name)).toBe(true);
		resumeFleet(fleet);
		expect(recordArrival(escort, step.id, "Mars")).toBe(true);
		tickFleets(1);
		expect(fleet.orderIndex).toBe(1);
	});

	it("keeps an indefinite hold and detached barrier until explicitly released", () => {
		const { fleet, lead, escort } = makeFleet();
		const hold = addFleetOrder(fleet, { type: "hold", days: null });
		if (!hold) throw new Error("Missing indefinite hold");
		fleet.waitForDetached = true;
		tickFleets(1);
		expect(detachFleetShip(fleet, escort.data.name)).toBe(true);
		tickFleets(10);
		expect(fleet.activeOrderId).toBe(hold.id);
		resumeFleet(fleet);
		tickFleets(10);
		expect(fleet.orderIndex).toBe(0);
		expect(lead.fleetCompletedOrderId).toBeNull();
		expect(rejoinFleetShip(fleet, escort.data.name)).toBe(true);
		tickFleets(1);
		expect(fleet.orderIndex).toBe(1);
	});

	it("round-trips v11 governor policy, jobs and a mid-order fleet barrier with unique next IDs", () => {
		const { colony, fleet, lead, escort, mars } = makeFleet();
		const trailing = addLegacyShip("Trailing");
		expect(addFleetShip(fleet, trailing)).toBe(true);
		const [governor] = state.administrators.values();
		const [commodore] = state.officers.values();
		expect(assignAdministrator("Earth", governor.id)).toBe(true);
		expect(assignFleetCaptain(fleet, commodore.id)).toBe(true);
		colony.governorPolicy.enabled = true;
		colony.governorPolicy.domains.education = true;
		colony.governorPolicy.allocationCapPct = 29;
		colony.installations.school = 0;
		tickColony(colony, 1);
		expect(colony.constructionProjects[0]?.owner).toBe("governor");
		const step = addTestTransfer(fleet);
		const hold = addFleetOrder(fleet, { type: "hold", days: 3 });
		tickFleets(1);
		expect(recordArrival(lead, step.id, "Mars")).toBe(true);
		lead.hostPlanetName = "Mars";
		expect(initiateTransfer(escort, mars, false, escort.fuelKg, true)).toBe(true);
		escort.action = {
			type: "transfer-to",
			commandId: step.id,
			target: "Mars",
			startTime: 0,
			duration: 0,
			progress: 0,
		};
		expect(detachFleetShip(fleet, trailing.data.name)).toBe(true);
		fleet.paused = true;
		state.simTime.advanceDays(escort.transferTimeDays / 2);

		expect(saveState()).toBe(true);
		const saved = loadSavedState();
		if (!saved) throw new Error("Missing v11 save");
		expect(saved.version).toBe(11);
		makeWorld();
		state.simTime = new GameClock(saved.simTime);
		restoreColonyState(saved);
		recreateSavedShips(saved);
		const restored = state.fleets.get(fleet.id);
		const [arrived] = findShip(lead.data.name);
		const [inTransit] = findShip(escort.data.name);
		if (!restored || !arrived || !inTransit) throw new Error("Missing restored fleet or ships");
		expect(state.colonies.get("Earth")).toMatchObject({
			governorId: governor.id,
			governorPolicy: colony.governorPolicy,
			constructionProjects: colony.constructionProjects,
		});
		expect(restored).toEqual(fleet);
		expect(resolveFleetCaptain(restored)).toEqual(commodore);
		expect(arrived).toMatchObject({ fleetId: fleet.id, fleetCompletedOrderId: step.id });
		expect(inTransit).toMatchObject({
			fleetId: fleet.id,
			shipState: "transferring",
			action: { commandId: step.id },
		});
		completeTransferState(inTransit);
		expect(completeFleetTransfer(inTransit, "Mars")).toBe(true);
		tickFleets(1);
		expect(restored.orderIndex).toBe(0);
		resumeFleet(restored);
		tickFleets(1);
		expect(restored.orderIndex).toBe(1);
		const newFleet = createFleet("New after load");
		expect(newFleet?.id).toBe(`fleet-${saved.idCounters?.fleet}`);
		const newStep = addFleetOrder(restored, { type: "hold", days: 4 });
		expect(newStep?.id).toBe(`fleet-order-${saved.idCounters?.["fleet-order"]}`);
		expect([step.id, hold?.id]).not.toContain(newStep?.id);
		const project = addConstructionProject("Earth", "mine", 1, 20);
		expect(project?.id).toBe(`build-${saved.idCounters?.project}`);
		expect(project?.id).not.toBe(colony.constructionProjects[0].id);
	});
});
