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
	completeMissionTransfer,
	getMissionTransferTarget,
	hasMissionOrders,
	planDeployOutpost,
	planHaulLoop,
	tickMissionOrders,
} from "../core/cargo";
import {
	addConstructionProject,
	addProductionProject,
	addShipbuildProject,
	canGrantShoreLeave,
	canPlanOutpost,
	canRefuel,
	canService,
	computeProjectRpPerDay,
	foundOutpost,
	getAcademyTraining,
	getMineralBottleneck,
	getNearestColonyForShip,
	getProjectsForColony,
	getSurveySpeedMultiplier,
	hasStockpile,
	queueResearchProjectForScientist,
	rebuildProjectIndex,
	resetColonyWarningState,
	seedMissingStartingCommandStaff,
	seedStartingColonies,
	setResearchAiAssisted,
	tickColonies,
	tickColony,
} from "../core/colonies";
import { computeColonySupplies } from "../core/colony-economy";
import { getCommanderOrders, resolveShipDirective } from "../core/commander";
import {
	checkCondition,
	getHullWearAge,
	getShipHullCeiling,
	setImmediateCommand,
	tickShipSimulation,
} from "../core/commands";
import {
	createEngineDesign,
	createShipDesign,
	deleteShipDesign,
	reviseShipDesign,
	type ShipDesignDraft,
	setShipDesignObsolete,
} from "../core/designs";
import { findBody, findShip, rebuildEntityMaps } from "../core/entities";
import {
	addFleetOrder,
	addFleetShip,
	assignFleetCaptain,
	completeFleetShipOrder,
	completeFleetSurveyLeg,
	completeFleetTransfer,
	createFleet,
	detachFleetShip,
	disbandFleet,
	dispatchFleetOrder,
	fleetOrderProblem,
	getFleetCaptainCandidates,
	getFleetDirective,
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
import { getClaimedTargets, invalidateIntentsCache, publishIntent } from "../core/intents";
import {
	assignAdministrator,
	assignCaptain,
	boardPersonnel,
	getCaptainCandidates,
	getDeadheadBerths,
	getPersonnelDestinations,
	getScientistsAtColony,
	promoteToCommodore,
	seedPersonnel,
	setAcademyTrack,
	setScientistLabs,
} from "../core/personnel";
import {
	EARTH_MASS_KG,
	getSurveyDuration,
	resolveAssignedCaptain,
	resolveCommander,
	resolveFleetCaptain,
	resolveOperationalProfile,
	resolveShipSurveyProfile,
	shipUsesCrewMorale,
} from "../core/ship-utils";
import { getBestSites, getColonyEnvironment } from "../core/site-profiles";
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
import { RESEARCH_DEFS } from "../data/research";
import { generateDeposits } from "../data/resources";
import { getSolSystem } from "../data/sol-data";
import { generateSystem } from "../data/system-generator";
import { DIST_SCALE } from "../math/orbit";
import { computeShipResourceCost } from "../math/ship-design-calc";
import {
	asteroidProxy,
	commissionCompletedShipbuilds,
	completeTransfer,
	completeTransferState,
	createShip,
	recreateSavedShips,
	setOnTransferComplete,
	visualCommitTransfer,
} from "../rendering/ship-transfer";
import type { ColonyState, FleetState, MineralProject, PlanetEntry, ShipEntry } from "../types";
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

function addLuna(earth: PlanetEntry): PlanetEntry {
	const moon = earth.data.moons?.find((body) => body.name === "Luna");
	if (!moon) throw new Error("No Luna in Sol");
	earth.mesh.position.x = DIST_SCALE;
	const mesh = new THREE.Mesh();
	mesh.position.x = DIST_SCALE + 0.1;
	const luna: PlanetEntry = {
		...earth,
		data: { ...moon, type: "Moon", moons: [] },
		mesh,
		parentMesh: earth.mesh,
		isMoon: true,
		survey: {
			surveyLevel: 1,
			deposits: generateDeposits(42, "Luna", "Moon", moon.radius, { isSol: true }),
		},
	};
	state.bodyMeshes.push(luna);
	rebuildEntityMaps();
	return luna;
}

function runCargoOrder(ship: ShipEntry): void {
	const target = getMissionTransferTarget(ship);
	if (!target) {
		tickMissionOrders(ship, 3);
		return;
	}
	const [destination] = findBody(target);
	if (!destination) throw new Error(`No body named ${target}`);
	expect(initiateTransfer(ship, destination), `${ship.hostPlanetName} to ${target}`).toBe(true);
	ship.missionTransferStepId = ship.missionOrders[ship.missionOrderIndex].id;
	tickShipSimulation(ship, ship.transferTimeDays, state.simTime.days + ship.transferTimeDays);
	state.simTime.advanceDays(ship.transferTimeDays);
	completeTransferState(ship);
	completeMissionTransfer(ship, target);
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
	state.lostShips = [];
	state.asteroidBelts = [];
	state.notifications = [];
	state.shipIntents.clear();
	invalidateIntentsCache();
	state.timeSpeed = 1;
	resetColonyWarningState();
	state.shipDesigns.clear();
	state.engineDesigns.clear();
	state.researchedTechs.clear();
});

describe("shipyard commissioning and Continue", () => {
	it.each([
		["surveyor", "survey-nearest", "autonomous survey"],
		["tanker", "refuel-ship", "return reserve"],
		["freighter", "idle", "haul route or mission macro"],
		["custom", "idle", "standing orders"],
	] as const)("commissions the %s role with %s and preserves edited orders on load", (role, command, guidance) => {
		const { colony, draft } = makeYard();
		const design = createShipDesign({ ...draft, name: `New ${role}`, role });
		if (!design.ok) throw new Error("Role fixture design rejected");
		const build = addShipbuildProject(colony, design.value.id, `Ship ${role}`);
		if (!build) throw new Error("Role fixture build rejected");
		build.progressBp = build.totalBp - 0.1;
		tickColony(colony, 1);
		const [ship] = commissionCompletedShipbuilds();
		expect(ship.commandTree.entries.at(-1)?.command).toBe(command);
		expect(ship.commandTree.entries[0]).toMatchObject({
			command: "return-to-base",
			condition: { type: "fuel-below", threshold: role === "surveyor" ? 35 : 20 },
		});
		if (role === "surveyor") {
			expect(ship.commandTree.entries.slice(1, 3)).toMatchObject([
				{ command: "overhaul", condition: { type: "hull-below", threshold: 60 } },
				{ command: "shore-leave", condition: { type: "morale-below", threshold: 50 } },
			]);
		}
		expect(state.notifications.find(({ type }) => type === "ship-built")).toMatchObject({
			shipName: ship.data.name,
			message: expect.stringContaining(guidance),
		});
		ship.commandTree.entries = [
			{
				id: "mine",
				command: "transfer-to",
				condition: { type: "always" },
				enabled: true,
				origin: "ship",
				target: "Mars",
			},
		];
		expect(saveState()).toBe(true);
		const saved = loadSavedState();
		if (!saved) throw new Error("Missing save");
		makeWorld();
		restoreColonyState(saved);
		recreateSavedShips(saved);
		expect(findShip(ship.data.name)[0]?.commandTree).toEqual(ship.commandTree);
	});

	it("does not report idle factories while they are making flat-packs", () => {
		const { colony } = makeYard();
		const pack = addProductionProject(colony, "flat-mine", 2, 100);
		if (!pack) throw new Error("Could not queue production");
		tickColonies(0.1);
		expect(state.notifications.some(({ cause }) => cause === "idle factories")).toBe(false);
		pack.paused = true;
		tickColonies(0.1);
		expect(state.notifications.some(({ cause }) => cause === "idle factories")).toBe(true);
	});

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
		colony.installations.fuelRefinery = 0;
		build.progressBp = build.totalBp - 0.1;
		tickColony(colony, 1);
		const [ship] = commissionCompletedShipbuilds();
		expect(ship.designId).toBe(design.id);
		expect(ship.crew.count).toBe(design.crewRequired);
		expect(ship.fuelKg).toBe(1_287);
		expect(colony.stockpile.fuelKg).toBe(0);
		setShipDesignObsolete(design.id, false);
		expect(addShipbuildProject(other, design.id, build.shipName)).toBeNull();
	});

	it("commissions an ion ship after producing outpost packs, deploying on Luna and hauling ore home", () => {
		const { colony, draft, design: hauler, earth } = makeYard();
		addLuna(earth);
		setTransferHooks(visualCommitTransfer, () => {}, asteroidProxy);

		state.researchedTechs.add("ion-drive");
		const drive = createEngineDesign({
			name: "Ion Prototype",
			tierId: "ion-drive",
			sizeHS: 10,
			powerPct: 100,
		});
		if (!drive.ok) throw new Error("Ion drive rejected");
		const ion = createShipDesign({
			...draft,
			name: "Ion Freighter",
			engineDesignId: drive.value.id,
			engineCount: 2,
			components: [...draft.components, { componentId: "reactor-fission", count: 1 }],
		});
		if (!ion.ok) throw new Error("Ion ship rejected");
		const commonAndSpecial = computeShipResourceCost({
			...ion.value,
			engineDesign: drive.value,
			components: [{ componentId: "reactor-fusion", count: 2 }],
		});
		expect(commonAndSpecial).toMatchObject({ palladium: 40, heliate: 60 });
		const build = addShipbuildProject(colony, ion.value.id, "ISS Ion");
		const ship = createShip({
			name: "Frontier Freighter",
			designId: hauler.id,
			hostPlanetName: "Earth",
		});
		if (!build || !ship) throw new Error("Failed to start yard and logistics");
		expect(build.resourceCost.palladium).toBe(40);
		expect(planDeployOutpost(ship, "Earth", "Luna")).toBe(true);
		runCargoOrder(ship); // Already at Earth.
		runCargoOrder(ship); // No kits in stock yet.
		runCargoOrder(ship);
		expect(ship.missionOrderIndex).toBe(1);
		expect(ship.missionOrders[1].holdReason).toBe("Waiting for Outpost Kit at Earth");
		expect(
			state.notifications.filter(
				({ shipName, cause }) =>
					shipName === ship.data.name && cause === "Waiting for Outpost Kit at Earth",
			),
		).toHaveLength(1);
		expect(ship.cargoHold).toEqual({});
		expect(addProductionProject(colony, "flat-outpost-kit", 1, 100)).not.toBeNull();
		expect(addProductionProject(colony, "flat-mine", 1, 100)).not.toBeNull();
		for (let day = 0; day < 30; day++) tickColonies(1);
		expect(colony.stockpile.flatPacked).toMatchObject({ "flat-outpost-kit": 1, "flat-mine": 1 });
		expect(build.progressBp).toBe(0);
		for (let i = 0; i < 6; i++) runCargoOrder(ship);
		expect(hasMissionOrders(ship)).toBe(false);
		expect(ship.hostPlanetName).toBe("Earth");
		expect(ship.cargoHold).toEqual({});

		const outpost = state.colonies.get("Luna");
		expect(outpost).toMatchObject({ population: 0, installations: { storage: 1, automatedMine: 1 } });
		expect(hasStockpile("Luna")).toBe(true);
		expect(canRefuel("Luna")).toBe(false);
		expect(canGrantShoreLeave("Luna")).toBe(false);
		expect(canService("Luna")).toBe(false);
		expect(planHaulLoop(ship, "Earth", "Luna")).toBe(true);
		runCargoOrder(ship); // Depart to Luna before its first mining tick.
		runCargoOrder(ship); // Empty ore stock waits.
		expect(ship.missionOrderIndex).toBe(1);
		expect(getNearestColonyForShip(ship)[0]?.data.name).toBe("Earth");
		expect(getNearestColonyForShip(ship, canService)[0]?.data.name).toBe("Earth");
		expect(getNearestColonyForShip(ship, canGrantShoreLeave)[0]?.data.name).toBe("Earth");

		tickColonies(20);
		expect(outpost?.stockpile.resources.palladium).toBeCloseTo(140);
		for (let i = 0; i < 4; i++) runCargoOrder(ship);
		expect(ship.missionOrderIndex).toBe(0);
		expect(ship.hostPlanetName).toBe("Earth");
		expect(colony.stockpile.resources.palladium).toBe(140);
		expect(colony.flow?.palladium).toBeCloseTo(140 / 30);
		const deliveryLimited: MineralProject = {
			totalBp: 100,
			progressBp: 0,
			consumed: {},
			resourceCost: { palladium: 1000 },
		};
		expect(getMineralBottleneck(colony, deliveryLimited, 100)).toContain("0.47 / 100 BP/day");
		expect(getMineralBottleneck(colony, deliveryLimited, 100)).toContain("inflow 4.67/d");
		tickColony(colony, 1);
		expect(colony.flow?.palladium).toBeCloseTo(140 / 30);
		state.simTime.advanceDays(30);
		tickColony(colony, 1);
		expect(colony.flow?.palladium).toBeUndefined();
		expect(outpost?.stockpile.resources.palladium).toBe(0);
		tickColonies(1);
		expect(build.progressBp).toBeGreaterThan(0);
		expect(colony.stockpile.resources.palladium).toBeLessThan(140);
		tickColonies(400);
		expect(commissionCompletedShipbuilds()[0]?.designId).toBe(ion.value.id);
		expect(colony.stockpile.resources.palladium).toBeCloseTo(100, 9);
	});

	it("recreates a commissioned ship mid-transfer from v12 with progress and unique next IDs", () => {
		const { colony, draft, design, earth, mars } = makeYard();
		const build = addShipbuildProject(colony, design.id, "Survey Hauler");
		if (!build) throw new Error("Yard fixture project rejected");
		tickColony(colony, 400);
		const [ship] = commissionCompletedShipbuilds();
		const queued = addShipbuildProject(colony, design.id, "Queued Hauler");
		const blocked = addShipbuildProject(colony, design.id, "Blocked Hauler");
		if (!queued || !blocked) throw new Error("Could not queue yard fixtures");
		queued.paused = true;
		queued.progressBp = 3;
		queued.consumed = { iron: 30, copper: 3 };
		blocked.progressBp = blocked.totalBp;
		colony.installations.hydroponics = 2;
		colony.massDriverResource = "palladium";
		colony.flow = { palladium: 7 };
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
		if (!saved) throw new Error("v12 save was unreadable");
		expect(saved.version).toBe(12);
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
		expect(restoredColony.installations.hydroponics).toBe(2);
		expect(restoredColony.massDriverResource).toBe("palladium");
		expect(restoredColony.flow).toBeUndefined();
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

	it("migrates v11 unpaid build ledgers with earned BP, saved identities and coverage intact", () => {
		const { colony, design, earth } = makeYard();
		const ship = createShip({ name: "Veteran", hostPlanetName: "Earth", designId: design.id });
		const build = addShipbuildProject(colony, design.id, "Legacy build");
		const industry = addConstructionProject("Earth", "storage", 1, 50);
		const packs = addProductionProject(colony, "flat-mine", 1, 50);
		const fleet = createFleet("Veteran Fleet");
		if (!ship || !build || !industry || !packs || !fleet) throw new Error("v11 fixtures missing");
		const [officer] = state.officers.values();
		const [governor] = state.administrators.values();
		expect(addFleetShip(fleet, ship)).toBe(true);
		expect(assignCaptain(ship, officer.id)).toBe(true);
		expect(assignAdministrator("Earth", governor.id)).toBe(true);
		state.researchedTechs.add("survey-automation");
		earth.survey = {
			surveyLevel: 1,
			deposits: [
				{ resourceId: "iron", quantity: 120, mined: 12, minSurveyLevel: 1, accessibility: 0.8 },
			],
		};
		build.progressBp = build.totalBp;
		industry.progressBp = 20;
		packs.progressBp = 40;
		industry.paused = packs.paused = true;
		colony.stockpile.supplies = 500_002_500;
		colony.stockpile.resources = Object.fromEntries(
			Object.entries(build.resourceCost).map(([id, qty]) => [id, qty / 2]),
		);
		expect(saveState()).toBe(true);
		const saved = loadSavedState();
		if (!saved) throw new Error("fixture save failed");
		const legacyIndustry = <T extends MineralProject>({
			consumed: _spent,
			resourceCost: _bill,
			totalBp: _bp,
			...rest
		}: T) => rest;
		localStorage.setItem(
			"solar-sim-state",
			JSON.stringify({
				...saved,
				version: 11,
				colonies: saved.colonies?.map(
					({
						installations: { hydroponics: _hydro, ...installations },
						massDriverResource: _ore,
						...colony
					}) => ({
						...colony,
						installations,
						constructionProjects: colony.constructionProjects.map(legacyIndustry),
						productionProjects: colony.productionProjects.map(legacyIndustry),
						shipbuildProjects: colony.shipbuildProjects.map(({ consumed: _spent, ...rest }) => rest),
					}),
				),
			}),
		);
		const migrated = loadSavedState();
		if (!migrated) throw new Error("v11 migration failed");
		expect(migrated).toMatchObject({ version: 12, researchedTechs: ["survey-automation"] });
		const world = makeWorld();
		restoreColonyState(migrated);
		restoreSurveyState(migrated);
		recreateSavedShips(migrated);
		expect(world.earth.survey).toEqual(earth.survey);
		expect(findShip("Veteran")[0]).toMatchObject({
			id: ship.id,
			designId: design.id,
			captainId: officer.id,
			fleetId: fleet.id,
		});
		expect(state.fleets.get(fleet.id)).toEqual(fleet);
		expect(state.administrators.get(governor.id)).toEqual(governor);

		const restored = state.colonies.get("Earth");
		const legacyBuild = restored?.shipbuildProjects[0];
		if (!restored || !legacyBuild) throw new Error("Missing migrated build");
		expect(restored.stockpile.supplies).toBeCloseTo(102_500);
		expect(restored.constructionProjects[0]).toMatchObject({
			progressBp: 20,
			totalBp: 60,
			consumed: {},
			resourceCost: { iron: 150, aluminum: 50 },
		});
		expect(restored.productionProjects[0]).toMatchObject({
			progressBp: 40,
			totalBp: 100,
			consumed: {},
			resourceCost: { iron: 300 },
		});
		expect(legacyBuild.consumed).toEqual({});
		restored.installations.mine = 0;
		tickColony(restored, 1);
		expect(legacyBuild.progressBp).toBe(build.totalBp);
		expect(commissionCompletedShipbuilds()).toHaveLength(0);
		for (const [id, qty] of Object.entries(build.resourceCost)) {
			expect(legacyBuild.consumed[id]).toBeCloseTo(qty / 2);
			expect(restored.stockpile.resources[id]).toBeCloseTo(0);
			restored.stockpile.resources[id] = qty / 2;
		}
		tickColony(restored, 1);
		expect(commissionCompletedShipbuilds()[0]?.data.name).toBe("Legacy build");
		for (const [id, qty] of Object.entries(build.resourceCost)) {
			expect(legacyBuild.consumed[id]).toBeCloseTo(qty);
			expect(restored.stockpile.resources[id]).toBeCloseTo(0);
		}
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

	it("round-trips v12 academy tracks, named captains, administrators and passengers with unique next IDs", () => {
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
		if (!saved) throw new Error("v12 save was unreadable");
		expect(saved.version).toBe(12);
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

describe("Wave A2 incidents and burn modes", () => {
	it.each([
		{ name: "Severe", hull: 58, remaining: 46, severity: "warning", paused: false },
		{ name: "Critical", hull: 30, remaining: 18, severity: "critical", paused: true },
	])("alerts on $name malfunctions, pausing only below 25% hull", ({
		name,
		hull,
		remaining,
		severity,
		paused,
	}) => {
		makeWorld();
		const ship = addLegacyShip(name);
		commitTransferSim(ship, 5, "Mars");
		ship.maintenance.age = 29_999;
		ship.maintenance.supplies = 0;
		ship.maintenance.hullIntegrity = hull;
		state.simTime.advanceDays(1);
		tickShipSimulation(ship, 1, state.simTime.days);
		expect(ship.maintenance.hullIntegrity).toBe(remaining);
		expect(state.notifications).toMatchObject([
			{
				type: "malfunction",
				shipName: name,
				severity,
				cause: "maintenance supply exhaustion",
				message: expect.stringContaining(`12.0 hull damage, ${remaining}.0% hull`),
			},
		]);
		expect(state.timeSpeed).toBe(paused ? 0 : 1);
	});

	it.each([
		{ mode: "foreground", finish: completeTransfer },
		{ mode: "background", finish: completeTransferState },
	])("loses a ship before a due $mode arrival, saves the obituary, and cannot unload", ({
		finish,
	}) => {
		const { fleet, lead, escort, colony, design } = makeFleet();
		const marsColony = { ...structuredClone(colony), bodyName: "Mars" };
		state.colonies.set("Mars", marsColony);
		const captain = getCaptainCandidates(escort)[0];
		expect(assignCaptain(escort, captain.id)).toBe(true);
		state.shipDesigns.set("incident-berths", {
			...design,
			id: "incident-berths",
			crewCapacity: 60,
			crewRequired: 5,
		});
		escort.designId = "incident-berths";
		const passenger = getScientistsAtColony("Earth")[0];
		expect(boardPersonnel(passenger.id, escort, "Mars")).toBe(true);
		escort.cargoHold.iron = 500;
		const originalIron = marsColony.stockpile.resources.iron;
		escort.missionOrders = [
			{ id: "to-mars", type: "transfer-to", target: "Mars" },
			{ id: "unload", type: "unload-cargo", itemId: "iron", quantity: 500 },
		];
		fleet.waitForDetached = true;
		const order = addTestTransfer(fleet);
		tickFleets(0);
		expect(recordArrival(lead, order.id, "Mars")).toBe(true);
		commitTransferSim(escort, 1, "Mars");
		escort.missionTransferStepId = "to-mars";
		publishIntent(escort.data.name, {
			type: "transferring",
			destination: "Mars",
			shipName: escort.data.name,
		});

		const arrival = vi.fn((ship: ShipEntry, body: string) => {
			completeMissionTransfer(ship, body);
			tickMissionOrders(ship, 30);
		});
		setOnTransferComplete(arrival);
		escort.maintenance.age = 29_999;
		escort.maintenance.supplies = 0;
		escort.maintenance.hullIntegrity = 1;
		state.simTime.advanceDays(1);
		tickShipSimulation(escort, 1, state.simTime.days);
		finish(escort);
		tickShipSimulation(escort, 1, state.simTime.days);
		tickMissionOrders(escort, 30);
		tickFleets(0);
		expect(arrival).not.toHaveBeenCalled();
		expect(escort).toMatchObject({
			status: "lost",
			transferTarget: null,
			pendingTransfer: null,
			missionOrderIndex: 0,
			fleetId: null,
		});
		expect(marsColony.stockpile.resources.iron).toBe(originalIron);
		expect(fleet.shipNames).toEqual(["Lead"]);
		expect(fleet.orderIndex).toBe(1);
		expect(state.shipIntents.has("Escort")).toBe(false);
		expect(state.notifications.filter(({ type }) => type === "ship-destroyed")).toMatchObject([
			{
				shipName: "Escort",
				severity: "critical",
				message: expect.stringContaining(captain.name),
			},
		]);
		expect(state.lostShips).toMatchObject([
			{
				shipName: "Escort",
				status: "lost",
				captainName: captain.name,
				passengerNames: [passenger.name],
				location: "Earth → Mars",
				cause: "maintenance supply exhaustion",
			},
		]);
		expect(captain).toMatchObject({ deceased: true, assignment: null, colonyBodyName: null });
		expect(passenger).toMatchObject({ deceased: true, colonyBodyName: null });
		expect(saveState()).toBe(true);
		const saved = loadSavedState();
		if (!saved) throw new Error("Missing save");
		expect(saved.version).toBe(12);
		expect(saved.ships.map(({ name }) => name)).not.toContain("Escort");
		restoreColonyState(saved);
		expect(state.lostShips).toEqual(saved.lostShips);
		expect(state.officers.get(captain.id)?.serviceRecord).toEqual([
			{ day: 1, event: "Died at Earth → Mars", shipName: "Escort" },
		]);
		expect(state.scientists.get(passenger.id)?.serviceRecord).toEqual(
			state.officers.get(captain.id)?.serviceRecord,
		);
		expect(getCaptainCandidates(lead).map(({ id }) => id)).not.toContain(captain.id);
		setOnTransferComplete(() => {});
	});

	it("keeps a colony derelict visible in the save, releases survivors, and freezes its orders", () => {
		const { lead, escort } = makeFleet();
		const captain = getCaptainCandidates(escort)[0];
		expect(assignCaptain(escort, captain.id)).toBe(true);
		captain.serviceRecord = Array.from({ length: 20 }, (_, day) => ({
			day,
			event: "Previous service",
		}));
		escort.maintenance.hullIntegrity = 0;
		tickShipSimulation(escort, 1, 1);
		tickShipSimulation(escort, 10, 11);
		setImmediateCommand(escort, "refuel");
		expect(escort).toMatchObject({ status: "derelict", immediateCommand: null, fleetId: null });
		expect(escort.maintenance.totalAge).toBe(0);
		expect(captain).toMatchObject({ colonyBodyName: "Earth", assignment: null });
		expect(captain.deceased).toBeFalsy();
		expect(captain.serviceRecord).toHaveLength(20);
		expect(captain.serviceRecord[0].day).toBe(1);
		expect(captain.serviceRecord.at(-1)).toMatchObject({
			event: "Rescued at Earth",
			shipName: "Escort",
		});
		expect(getCaptainCandidates(lead)).toContain(captain);
		expect(state.notifications.filter(({ type }) => type === "ship-destroyed")).toHaveLength(1);
		expect(saveState()).toBe(true);
		const saved = loadSavedState();
		if (!saved) throw new Error("Missing save");
		makeWorld();
		restoreColonyState(saved);
		recreateSavedShips(saved);
		expect(findShip("Escort")[0]?.status).toBe("derelict");
		expect(state.lostShips[0]).toMatchObject({
			shipName: "Escort",
			location: "Earth",
			status: "derelict",
		});
	});

	it("accelerates affordable sprints but counts extra wear only above cruise and only in flight", () => {
		const { mars } = makeWorld();
		for (const [name, mode] of [
			["Cruiser", "cruise"],
			["Sprinter", "sprint"],
			["Throttled", "sprint"],
		] as const) {
			const ship = createShip({ name, hostPlanetName: "Earth", fuelCapacityKg: 2000 });
			if (!ship) throw new Error("Missing test ship");
			ship.burnMode = mode;
		}
		const [cruise] = findShip("Cruiser");
		const [sprint] = findShip("Sprinter");
		const [throttled] = findShip("Throttled");
		if (!cruise || !sprint || !throttled) throw new Error("Missing burn fixtures");
		expect(initiateTransfer(cruise, mars)).toBe(true);
		expect(initiateTransfer(sprint, mars)).toBe(true);
		expect(sprint.transferTimeDays).toBeLessThan(cruise.transferTimeDays);
		expect(sprint.transferAccelG).toBeCloseTo((cruise.transferAccelG ?? 0) * 1.5);
		throttled.fuelKg = cruise.transferFuelTotal * 0.99;
		expect(initiateTransfer(throttled, mars)).toBe(true);
		expect(throttled.transferAccelG).toBeLessThan(cruise.transferAccelG ?? 0);
		expect(throttled.transferFuelTotal).toBeLessThanOrEqual(throttled.fuelKg);
		// Changing the toggle does not change an active leg's planned acceleration.
		sprint.burnMode = "cruise";
		const dt = sprint.transferTimeDays + 1;
		state.simTime.advanceDays(dt);
		for (const ship of [cruise, sprint, throttled]) tickShipSimulation(ship, dt, state.simTime.days);
		expect(getHullWearAge(sprint)).toBeCloseTo(sprint.transferTimeDays * 1.6);
		expect(getHullWearAge(cruise)).toBeCloseTo(Math.min(dt, cruise.transferTimeDays));
		expect(getHullWearAge(throttled)).toBeCloseTo(Math.min(dt, throttled.transferTimeDays));
		expect(saveState()).toBe(true);
		const saved = loadSavedState();
		if (!saved) throw new Error("Missing save");
		makeWorld();
		recreateSavedShips(saved);
		expect(findShip("Throttled")[0]).toMatchObject({
			burnMode: "sprint",
			transferAccelG: throttled.transferAccelG,
		});
	});
});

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

function dispatchCurrentFleetLeg(ship: ShipEntry): void {
	const directive = getFleetDirective(ship);
	if (!directive) throw new Error("Expected active fleet directive");
	dispatchFleetOrder(ship, directive);
}

describe("Persistent fleet orders", () => {
	it("fans out to distinct unclaimed targets on solo fuel and requires both ships to regroup", () => {
		const { fleet, lead, escort, mars, earth } = makeFleet();
		const [commodore, captainA, captainB] = state.officers.values();
		expect(assignFleetCaptain(fleet, commodore.id)).toBe(true);
		expect(assignCaptain(lead, captainA.id)).toBe(true);
		expect(assignCaptain(escort, captainB.id)).toBe(true);
		fleet.surveyDoctrine = "fan-out";
		earth.survey = { surveyLevel: 3, deposits: [] };
		mars.survey = { surveyLevel: 3, deposits: [] };
		const targets = ["Phobos", "Deimos", "Claimed rock"].map((name, i): PlanetEntry => {
			const moon = {
				...mars,
				data: { ...mars.data, name, type: "Moon" as const },
				mesh: new THREE.Mesh(),
				isMoon: true,
				parentMesh: mars.mesh,
				survey: { surveyLevel: 0, deposits: [] },
			};
			moon.mesh.position.x = DIST_SCALE * Math.sqrt(mars.data.distance) + (i - 2) * 0.1;
			return moon;
		});
		mars.mesh.position.x = DIST_SCALE * Math.sqrt(mars.data.distance);
		state.bodyMeshes.push(...targets);
		rebuildEntityMaps();
		publishIntent("Other surveyor", {
			type: "surveying",
			target: "Claimed rock",
			shipName: "Other surveyor",
		});
		const step = addFleetOrder(fleet, { type: "survey", target: "Mars" });
		if (!step) throw new Error("Missing fan-out survey");
		tickFleets(0);
		expect(new Set(Object.values(fleet.fanOutSurveys ?? {}).map(({ target }) => target))).toEqual(
			new Set(["Phobos", "Deimos"]),
		);
		expect(getClaimedTargets("Other surveyor")).toEqual(new Set(["Phobos", "Deimos"]));

		for (const ship of [lead, escort]) {
			const name = getFleetDirective(ship)?.target ?? "";
			const target = targets.find(({ data }) => data.name === name);
			if (!target) throw new Error("Missing assigned survey body");
			const solo = estimateShipLeg(ship, target);
			const together = estimateShipLeg(ship, target, undefined, ship.fuelKg, true);
			dispatchCurrentFleetLeg(ship);
			expect(ship.transferTarget).toBe(name);
			expect(ship.transferFuelTotal).toBeCloseTo(solo?.totalFuelKg ?? 0);
			expect(ship.transferFuelTotal).toBeGreaterThan(together?.totalFuelKg ?? Infinity);
			expect(startFleetSurveyOnArrival(ship, completeTransferSim(ship))).toBe(true);
			expect(ship.action.target).toBe(name);
			completeFleetSurveyLeg(ship, step.id);
			ship.action = { type: null, commandId: null, startTime: 0, duration: 0, progress: 0 };
		}
		tickFleets(0);
		expect(fleet.orderIndex).toBe(0);
		for (const [ship, orderIndex] of [
			[lead, 0],
			[escort, 1],
		] as const) {
			dispatchCurrentFleetLeg(ship);
			expect(ship.transferTarget).toBe("Mars");
			expect(startFleetSurveyOnArrival(ship, completeTransferSim(ship))).toBe(false);
			tickFleets(0);
			expect(fleet.orderIndex).toBe(orderIndex);
		}
		expect(fleet.fanOutSurveys).toBeUndefined();
		expect(saveState()).toBe(true);
		restoreColonyState(loadSavedState());
		expect(state.fleets.get(fleet.id)?.surveyDoctrine).toBe("fan-out");
	});

	it("sends both surveyors to the same target in Stay Together mode with coordinated fuel", () => {
		const { fleet, lead, escort, mars } = makeFleet();
		const [commodore] = state.officers.values();
		expect(assignFleetCaptain(fleet, commodore.id)).toBe(true);
		expect(fleet.surveyDoctrine).toBe("together");
		expect(addFleetOrder(fleet, { type: "survey", target: "Mars" })).not.toBeNull();
		tickFleets(0);
		for (const ship of [lead, escort]) {
			const solo = estimateShipLeg(ship, mars);
			const coordinated = estimateShipLeg(ship, mars, undefined, ship.fuelKg, true);
			dispatchCurrentFleetLeg(ship);
			expect(ship.transferTarget).toBe("Mars");
			expect(ship.transferFuelTotal).toBeCloseTo(coordinated?.totalFuelKg ?? 0);
			expect(ship.transferFuelTotal).toBeLessThan(solo?.totalFuelKg ?? 0);
		}
	});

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
		expect(fleet.shipNames).toEqual(["Lead"]);
		expect(fleet.detachedShips).toEqual([]);
		expect(fleet.diversionReasons.Escort).toBeUndefined();
		expect(escort.fleetId).toBeNull();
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

	it("round-trips v12 governor policy, jobs and a mid-order fleet barrier with unique next IDs", () => {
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
		if (!saved) throw new Error("Missing v12 save");
		expect(saved.version).toBe(12);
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

function waveShip(name: string, draft: ShipDesignDraft, hostPlanetName = "Earth") {
	const result = createShipDesign({ ...draft, name });
	if (!result.ok) throw new Error(result.issues.map(({ message }) => message).join("; "));
	const ship = createShip({ name, designId: result.value.id, hostPlanetName });
	if (!ship) throw new Error("Failed to launch test ship");
	return ship;
}

function slots(...ids: string[]) {
	return ids.map((componentId) => ({ componentId, count: 1 }));
}

function waveYard() {
	const yard = makeYard();
	state.researchedTechs = new Set(RESEARCH_DEFS.map(({ id }) => id));
	return yard;
}

describe("Final audit frontier operations", () => {
	it("rejects a Fan-Out survey when cryo boil-off during the scan makes regrouping unaffordable", () => {
		const { draft, earth, mars } = waveYard();
		const ship = waveShip("Cryo Scout", {
			...draft,
			role: "surveyor",
			components: slots(
				"bridge-standard",
				"crew-small",
				"reactor-fission",
				"fuel-cryo",
				"sensor-basic",
			),
		});
		ship.fuelKg = ship.fuelCapacityKg;
		earth.survey = { surveyLevel: 3, deposits: [] };
		const fleet = createFleet("Cryo sortie");
		if (!fleet || !addFleetShip(fleet, ship)) throw new Error("Scout could not join fleet");
		fleet.surveyDoctrine = "fan-out";
		expect(addFleetOrder(fleet, { type: "survey", target: "Earth" })).not.toBeNull();
		const originalMultiplier = state.surveyMultiplier;
		try {
			state.surveyMultiplier = 1;
			const daysPerMultiplier = getSurveyDuration(mars.data.mass, ship, 1, getSurveySpeedMultiplier());
			state.surveyMultiplier = 900 / daysPerMultiplier;
			expect(estimateShipLeg(ship, mars)).not.toBeNull();
			const check = preflightFleetOrder(fleet);
			expect(check.blockingShips).toEqual([
				{
					shipName: ship.data.name,
					reason: "Insufficient fuel for survey and rendezvous",
				},
			]);
			tickFleets(0);
			expect(fleet.activeOrderId).toBeNull();

			const snapshot = ship.designStats;
			const profile = snapshot?.operationalProfile;
			if (!snapshot || !profile) throw new Error("Scout is missing its fitted profile");
			ship.designStats = { ...snapshot, operationalProfile: { ...profile, boilOffPctPerDay: 0 } };
			const nonCryo = preflightFleetOrder(fleet);
			expect(nonCryo.blockingShips).toEqual([]);
			expect(nonCryo.fanOutSurveys?.[ship.data.name]?.target).toBe("Mars");
			expect(nonCryo.etaDays).toBeGreaterThan(900);
			state.simTime.advanceDays(1);
			tickFleets(0);
			state.surveyMultiplier = 1; // The live ETA includes the scan and return, not just the flight.
			dispatchCurrentFleetLeg(ship);
			const flightDays = ship.transferTimeDays;
			expect(flightDays).toBeGreaterThan(0);
			const timeUntilScanned =
				flightDays + getSurveyDuration(mars.data.mass, ship, 1, getSurveySpeedMultiplier());
			expect(preflightFleetOrder(fleet).etaDays).toBeGreaterThan(timeUntilScanned);
		} finally {
			state.surveyMultiplier = originalMultiplier;
		}
	});

	it("deploys a produced Habitat Pod to open staffed industry and academy training", () => {
		const { colony: earth, design, earth: earthBody } = makeYard();
		const luna = addLuna(earthBody);
		const outpost = foundOutpost(luna);
		if (!outpost) throw new Error("Outpost was not founded");
		expect(addConstructionProject("Luna", "academy", 1, 100)).toBeNull();
		expect(getBestSites("Research").find(({ name }) => name === "Luna")?.needsHabitatPod).toBe(true);
		expect(addProductionProject(earth, "flat-habitat-pod", 1, 100)).not.toBeNull();
		tickColony(earth, 30);
		expect(earth.stockpile.flatPacked["flat-habitat-pod"]).toBe(1);
		const ship = createShip({
			name: "Settler Freighter",
			designId: design.id,
			hostPlanetName: "Earth",
		});
		if (!ship) throw new Error("Freighter was not created");
		ship.missionOrders = [
			{ id: "load", type: "load-cargo", itemId: "flat-habitat-pod", targetBodyName: "Earth" },
			{ id: "transfer", type: "transfer-to", target: "Luna" },
			{
				id: "deploy",
				type: "unload-cargo",
				itemId: "flat-habitat-pod",
				deploy: true,
				targetBodyName: "Luna",
			},
		];
		tickMissionOrders(ship, 4);
		runCargoOrder(ship);
		tickMissionOrders(ship, 4);
		expect(ship.cargoHold).toEqual({});
		expect(outpost).toMatchObject({ name: "Luna Colony", population: 250_000 });
		const { runway } = computeColonySupplies(
			outpost,
			state.supplyMultiplier,
			getColonyEnvironment(outpost),
		);
		expect(runway).toBeCloseTo(30);
		expect(getBestSites("Research").find(({ name }) => name === "Luna")?.needsHabitatPod).toBe(false);
		for (const id of ["academy", "research-lab", "repair-yard", "fuel-refinery", "shipyard"] as const)
			expect(addConstructionProject("Luna", id, 1, 100)).not.toBeNull();
		outpost.stockpile.resources = { iron: 1000, copper: 1000 };
		tickColony(outpost, 300);
		expect(outpost.installations.academy).toBe(1);
		expect(getAcademyTraining(outpost).daysRemaining).not.toBeNull();
	});

	it("returns to the exact Luna station after an Earth diversion interrupts deployment", () => {
		const { earth, colony, design } = makeYard();
		const luna = addLuna(earth);
		const ship = createShip({
			name: "Diverted Freighter",
			designId: design.id,
			hostPlanetName: "Earth",
		});
		if (!ship) throw new Error("Freighter was not created");
		colony.stockpile.flatPacked = { "flat-outpost-kit": 1, "flat-mine": 1 };
		expect(planDeployOutpost(ship, "Earth", "Luna")).toBe(true);
		for (let i = 0; i < 4; i++) runCargoOrder(ship);
		expect(ship.hostPlanetName).toBe(luna.data.name);
		expect(ship.missionOrders[ship.missionOrderIndex]).toMatchObject({
			deploy: true,
			targetBodyName: "Luna",
		});
		expect(initiateTransfer(ship, earth)).toBe(true);
		expect(completeTransferSim(ship)).toBe("Earth");
		completeMissionTransfer(ship, "Earth");
		tickMissionOrders(ship, 3);
		expect(ship.cargoHold).toEqual({ "flat-outpost-kit": 1, "flat-mine": 1 });
		expect(colony.stockpile.flatPacked["flat-outpost-kit"]).toBe(0);
		expect(getMissionTransferTarget(ship)).toBe("Luna");
		runCargoOrder(ship);
		expect(getMissionTransferTarget(ship)).toBeNull();
		expect(ship.missionOrderIndex).toBe(4);
		runCargoOrder(ship);
		expect(state.colonies.get("Luna")?.population).toBe(0);
		expect(ship.cargoHold["flat-outpost-kit"]).toBeUndefined();
	});

	it("stocks an unmanned depot with fuel but only boards personnel for populated ports", () => {
		const { earth, design } = makeYard();
		const luna = addLuna(earth);
		const outpost = foundOutpost(luna);
		if (!outpost) throw new Error("Outpost was not founded");
		const ship = createShip({ name: "Depot Tender", designId: design.id, hostPlanetName: "Earth" });
		if (!ship) throw new Error("Tender was not created");
		const [scientist] = getScientistsAtColony("Earth");
		expect(getPersonnelDestinations("Earth")).toEqual([]);
		expect(boardPersonnel(scientist.id, ship, "Luna")).toBe(false);

		const earthFuel = state.colonies.get("Earth")?.stockpile.fuelKg ?? 0;
		ship.missionOrders = [
			{ id: "load", type: "load-cargo", itemId: "fuel", quantity: 750, targetBodyName: "Earth" },
			{ id: "transfer", type: "transfer-to", target: "Luna" },
			{ id: "unload", type: "unload-cargo", itemId: "fuel", targetBodyName: "Luna" },
		];
		outpost.installations.fuelDepot = 1;
		runCargoOrder(ship);
		expect(state.colonies.get("Earth")?.stockpile.fuelKg).toBe(earthFuel - 750);
		runCargoOrder(ship);
		runCargoOrder(ship);
		expect(outpost.stockpile.fuelKg).toBe(750);
		expect(outpost.stockpile.resources.fuel).toBeUndefined();
		expect(canRefuel("Luna")).toBe(true);
		scientist.colonyBodyName = "Luna"; // Personnel left by an older save.
		expect(boardPersonnel(scientist.id, ship, "Earth")).toBe(true);
	});

	it("rejects a surveyed procedural sub-Neptune even below the old radius cut-off", () => {
		const { earth } = makeWorld();
		const data = generateSystem(3).bodies.find(
			({ _category, radius }) => _category === "subNeptune" && radius < 15_000,
		);
		if (!data) throw new Error("Seed 3 did not preserve its sub-Neptune");
		expect(canPlanOutpost({ ...earth, data, survey: { surveyLevel: 1, deposits: [] } })).toBe(false);
	});

	it("starts a procedural colony with materials and 120 local days of supplies", () => {
		const { mars } = makeWorld();
		state.bodyMeshes = [mars];
		rebuildEntityMaps();
		seedStartingColonies();
		const colony = state.colonies.get("Mars");
		if (!colony) throw new Error("Fallback colony was not seeded");
		expect(colony.stockpile.resources).toMatchObject({ iron: 3000, copper: 1000 });
		expect(
			computeColonySupplies(colony, state.supplyMultiplier, getColonyEnvironment(colony)).runway,
		).toBeCloseTo(120);
	});
});

describe("Wave C operational systems", () => {
	it("caps pulse sprints for standard quarters, but lets crash couches use more thrust", () => {
		const { draft, mars } = waveYard();
		const engineSpec = { tierId: "nuclear-pulse", powerPct: 150, sizeHS: 50 };
		const parts = slots("bridge-standard", "reactor-fusion", "fuel-standard");
		const standard = waveShip("Standard", {
			...draft,
			engineSpec,
			components: [...parts, ...slots("crew-standard")],
		});
		const couches = waveShip("Couches", {
			...draft,
			engineSpec,
			components: [...parts, ...slots("crew-crash-couches")],
		});
		standard.burnMode = "sprint";
		couches.burnMode = "sprint";
		expect(estimateShipLeg(standard, mars)?.accelG).toBe(0.25);
		expect(estimateShipLeg(couches, mars)?.accelG).toBeGreaterThan(0.25);
		expect(resolveOperationalProfile(couches)?.effectiveCrewGCap).toBe(0.6);
	});

	it("uses the compensator's 2g cap on a heavy plasma ship but leaves AI ships uncapped", () => {
		const { colony, draft, mars } = waveYard();
		const engineSpec = { tierId: "plasma-drive", powerPct: 150, sizeHS: 50 };
		const reactor = { componentId: "reactor-fusion", count: 3 };
		const crewed = waveShip("Compensated", {
			...draft,
			engineSpec,
			components: [
				...slots("bridge-standard", "crew-standard", "fuel-small", "inertial-compensator"),
				reactor,
			],
		});
		const ai = waveShip("Autonomous", {
			...draft,
			engineSpec,
			components: [...slots("autonomous-ai-core", "fuel-small", "crew-small"), reactor],
		});
		expect(estimateShipLeg(crewed, mars)?.accelG).toBe(2);
		expect(estimateShipLeg(ai, mars)?.accelG).toBeCloseTo(ai.designStats?.accelG ?? 0);
		expect(ai.designStats?.accelG).toBeGreaterThan(2);
		expect(ai.crew).toMatchObject({ count: 0, deploymentLimit: 0 });
		expect(getCaptainCandidates(ai)).toEqual([]);
		ai.crew.morale = 25;
		ai.maintenance.hullIntegrity = 70;
		tickShipSimulation(ai, 1, 600);
		expect(ai.crew.morale).toBe(25);
		expect(ai.maintenance.hullIntegrity).toBe(70);
		expect(checkCondition({ type: "morale-below", threshold: 50 }, ai)).toBe(false);
		state.colonies.set("Mars", { ...colony, bodyName: "Mars" });
		const [passenger] = getScientistsAtColony("Earth");
		expect(boardPersonnel(passenger.id, ai, "Mars")).toBe(true);
		expect(estimateShipLeg(ai, mars)?.accelG).toBe(0.2);
		expect(initiateTransfer(ai, mars)).toBe(true);
		expect(ai.transferAccelG).toBe(0.2);
	});

	it("doubles the named captain's survey skill with a neural copilot, but not the depth", () => {
		const { draft } = waveYard();
		const ship = waveShip("Copilot", {
			...draft,
			components: slots(
				"bridge-standard",
				"crew-small",
				"fuel-small",
				"sensor-neural-copilot",
				"reactor-fusion",
			),
		});
		const captain = getCaptainCandidates(ship)[0];
		if (!captain) throw new Error("Missing captain");
		captain.skills.survey = 0.25;
		state.surveyMultiplier = 1;
		expect(getSurveyDuration(EARTH_MASS_KG, ship, 2)).toBe(Math.ceil(120 / 1.2));
		expect(assignCaptain(ship, captain.id)).toBe(true);
		expect(getSurveyDuration(EARTH_MASS_KG, ship, 2)).toBe(Math.ceil(120 / (1.2 * 1.5)));
		expect(resolveShipSurveyProfile(ship).level).toBe(2);
	});

	it("locks Three Laws caution and skills without replacing non-bridge crew", () => {
		const { draft } = waveYard();
		const ship = waveShip("Positronic", {
			...draft,
			components: slots("bridge-positronic", "reactor-compact", "crew-small", "fuel-small"),
		});
		expect(ship.crew.count).toBe(2);
		expect(getCaptainCandidates(ship)).toEqual([]);
		ship.crew.morale = 10;
		expect(resolveCommander(ship)).toMatchObject({
			caution: 1,
			skills: { navigation: 0.15, survey: 0.15, engineering: 0.15, leadership: 0.15 },
		});
		expect(shipUsesCrewMorale(ship)).toBe(true);
		expect(checkCondition({ type: "morale-below", threshold: 30 }, ship)).toBe(true);
	});

	it("mends hull while holding under power, consumes fuel and cannot reset the wear ceiling", () => {
		const { draft } = waveYard();
		const ship = waveShip(
			"Self-repair",
			{
				...draft,
				hullMaterial: "carbon-composite",
				components: slots("autonomous-ai-core", "reactor-fusion", "fuel-small", "nanomatrix-skin"),
			},
			"Mars",
		);
		ship.action.type = "idle";
		ship.maintenance.totalAge = 3650;
		ship.maintenance.hullIntegrity = 75;
		const fuelBefore = ship.fuelKg;
		tickShipSimulation(ship, 20, 20);
		expect(ship.maintenance.hullIntegrity).toBeCloseTo(getShipHullCeiling(ship));
		expect(getShipHullCeiling(ship)).toBeLessThan(80);
		expect(ship.maintenance.totalAge).toBe(3670);
		expect(ship.maintenance.lastRefitAge).toBe(0);
		expect(ship.fuelKg).toBeLessThan(fuelBefore - (25 + 6) * 20);
	});

	it("pauses deployment during hibernation and loses cryogenic fuel even at a yard", () => {
		const { draft, colony, mars } = waveYard();
		const ship = waveShip("Sleeper", {
			...draft,
			components: slots(
				"bridge-standard",
				"crew-small",
				"reactor-fusion",
				"fuel-cryo",
				"hibernation-bay",
			),
		});
		colony.stockpile.fuelKg = 0;
		const fuelBefore = ship.fuelKg;
		tickShipSimulation(ship, 1, 1);
		expect(ship.fuelKg).toBeCloseTo(fuelBefore * Math.exp(-0.0003));
		expect(ship.crew.deploymentLimit).toBe(112.5);
		expect(resolveOperationalProfile(ship)?.transitMalfunctionMultiplier).toBe(1.3);
		commitTransferSim(ship, 250, mars.data.name);
		tickShipSimulation(ship, 200, 200);
		expect(ship.crew.hibernationDaysSaved).toBe(200);
		expect(ship.crew.morale).toBe(100);
	});
});

function startSpecialist(colony: ColonyState) {
	const scientist = getScientistsAtColony(colony.bodyName)[0];
	if (!scientist) throw new Error("Missing specialist");
	colony.installations.lab = 4;
	scientist.adminCap = 4;
	scientist.primaryCategory = "industry";
	const result = queueResearchProjectForScientist(scientist.id, "mining-drills", 4);
	const project = state.researchProjects.get("mining-drills");
	if (!result.ok || !project) throw new Error("Could not activate research");
	return { scientist, project };
}

describe("Wave C research and Save v12", () => {
	it.each([
		11, 12,
	])("recomputes deployment when a v%i save lacks an operational snapshot", (version) => {
		const { draft } = waveYard();
		const ship = waveShip("Recycler", {
			...draft,
			components: slots(
				"bridge-standard",
				"reactor-compact",
				"crew-standard",
				"fuel-small",
				"closed-loop-recycler",
			),
		});
		expect(ship.crew.deploymentLimit).toBe(675);
		expect(saveState()).toBe(true);
		const saved = loadSavedState();
		if (!saved) throw new Error("Save not found");
		saved.version = version;
		saved.shipDesigns = saved.shipDesigns?.map((design) => ({
			...design,
			hullMaterial: undefined,
			operationalProfile: undefined,
		}));
		saved.ships = saved.ships.map((entry) => ({
			...entry,
			stats: entry.stats && { ...entry.stats, operationalProfile: undefined },
			crew: { ...entry.crew, deploymentLimit: 180 },
		}));
		localStorage.setItem("solar-sim-state", JSON.stringify(saved));
		const migrated = loadSavedState();
		if (!migrated) throw new Error("Migration rejected");
		makeWorld();
		restoreColonyState(migrated);
		recreateSavedShips(migrated);
		const [restored] = findShip(ship.data.name);
		expect(restored?.crew.deploymentLimit).toBe(675);
		expect(state.shipDesigns.get(ship.designId ?? "")?.hullMaterial).toBe("steel");
	});

	it("boosts a four-lab specialist but not a one-lab scientist or a secondary field", () => {
		const { colony } = makeYard();
		const { scientist, project } = startSpecialist(colony);
		expect(setResearchAiAssisted(project.techId, true)).toBe(false);
		state.researchedTechs.add("basic-automation");
		const normal = computeProjectRpPerDay(colony, project, scientist);
		expect(normal).toBeGreaterThan(0);
		expect(setResearchAiAssisted(project.techId, true)).toBe(true);
		expect(computeProjectRpPerDay(colony, project, scientist)).toBeCloseTo((normal / 4) * 5.25);
		scientist.primaryCategory = "biology";
		expect(computeProjectRpPerDay(colony, project, scientist)).toBe(
			computeProjectRpPerDay(colony, project, scientist, false),
		);
		scientist.primaryCategory = "industry";
		expect(setScientistLabs(scientist.id, 1)).toBe(true);
		expect(computeProjectRpPerDay(colony, project, scientist)).toBeCloseTo(normal / 4);
	});

	it("round-trips a commissioned unmanned Terminus design and an AI-assisted project", () => {
		const { colony, draft } = makeYard();
		const { project } = startSpecialist(colony);
		for (const id of ["ship-ai", "miniaturization", "basic-automation", "terraforming"])
			state.researchedTechs.add(id);
		expect(setResearchAiAssisted(project.techId, true)).toBe(true);
		colony.stockpile.resources.palladium = 1_000;
		colony.stockpile.resources.nemorin = 1_000;
		const design = createShipDesign({
			...draft,
			hullMaterial: "terminus-miniaturized",
			components: [
				...slots("autonomous-ai-core", "fuel-small"),
				{ componentId: "reactor-fission", count: 2 },
			],
		});
		if (!design.ok) throw new Error("Unmanned design rejected");
		const build = addShipbuildProject(colony, design.value.id, "Terminus courier");
		if (!build) throw new Error("Build rejected");
		build.progressBp = build.totalBp - 0.1;
		tickColony(colony, 1);
		const [ship] = commissionCompletedShipbuilds();
		expect(ship.crew.count).toBe(0);
		expect(ship.designStats?.operationalProfile).toEqual(design.value.operationalProfile);
		expect(saveState()).toBe(true);
		const saved = loadSavedState();
		if (!saved) throw new Error("Save not found");
		expect(saved.version).toBe(12);
		makeWorld();
		restoreColonyState(saved);
		recreateSavedShips(saved);
		const [restored] = findShip(ship.data.name);
		expect(restored?.crew).toMatchObject({ count: 0, deploymentLimit: 0 });
		expect(state.shipDesigns.get(design.value.id)?.hullMaterial).toBe("terminus-miniaturized");
		expect(restored?.designStats?.operationalProfile).toEqual(design.value.operationalProfile);
		expect(Object.isFrozen(restored?.designStats?.operationalProfile)).toBe(true);
		expect(state.researchProjects.get(project.techId)?.aiAssisted).toBe(true);
		expect(state.researchedTechs.has("terraforming")).toBe(true);
	});
});
