// @vitest-environment jsdom
import fc from "fast-check";
import * as THREE from "three";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initializeHomeworld } from "../core/bootstrap";
import { getCargoWeightKg, planHaulLoop, tickMissionOrders } from "../core/cargo";
import {
	addShipbuildProject,
	assembleFlatPack,
	canPlanOutpost,
	computeColonyWorkforce,
	foundOutpost,
	getProductionDef,
	getShipbuildBpPerDay,
	HOMEWORLD_FUEL_FLOOR_KG,
	previewShipbuild,
	resetColonyWarningState,
	tickColony,
} from "../core/colonies";
import { computeColonySupplies, INSTALLATION_WORKERS } from "../core/colony-economy";
import { createShipDesign, getPresetDraft, previewShipDesign } from "../core/designs";
import { findBody, findShip, rebuildEntityMaps } from "../core/entities";
import { initializeFrontier, tickCharterMilestones } from "../core/frontier";
import { clearNotifications } from "../core/notifications";
import { getColonyEnvironment, getSiteProfile } from "../core/site-profiles";
import {
	loadSavedState,
	needsLegacyStartBackfill,
	restoreColonyState,
	restoreSurveyState,
	saveState,
	state,
} from "../core/state";
import { computeSurveyPlan } from "../core/survey-planner";
import { estimateShipLeg, initiateTransfer, setTransferHooks } from "../core/transfers";
import { seededRandom } from "../core/utils";
import { generateDeposits, generateEarthDeposits } from "../data/resources";
import { getSolSystem } from "../data/sol-data";
import { generateSystem, pickHomeworld } from "../data/system-generator";
import { scaleDist } from "../math/orbit";
import { isSolidSite } from "../math/site";
import { distanceKmBetween, oppositionDistanceKm } from "../math/transfer";
import { createTrail } from "../rendering/bodies";
import { placeFleetDemo } from "../rendering/fleet-demo";
import { updatePositions } from "../rendering/rendering";
import {
	asteroidProxy,
	commissionCompletedShipbuilds,
	createShip,
	recreateSavedShips,
	visualCommitTransfer,
} from "../rendering/ship-transfer";
import {
	type BodyData,
	isPlanetEntry,
	isShipEntry,
	type PlanetEntry,
	type SystemData,
} from "../types";
import { refreshColonyShipyard, renderColonyPanel } from "../ui/colony-panel";
import { refreshSaveControl } from "../ui/save-controls";

vi.mock("../rendering/scene", () => ({
	scene: { add: vi.fn(), remove: vi.fn() },
	labelContainer: { appendChild: vi.fn() },
	trailGroups: { add: vi.fn() },
	cometGroup: { add: vi.fn() },
	ZOOM_BASE: 100,
}));

function planet(data: BodyData, orbitalParent?: PlanetEntry): PlanetEntry {
	const mesh = new THREE.Mesh();
	mesh.position.x = scaleDist(data.distance);
	return {
		data,
		mesh,
		orbitalParent,
		parentMesh: orbitalParent?.mesh ?? null,
		selRing: mesh,
		orbitLine: null,
		orbitRadius: mesh.position.x,
		labelDiv: document.createElement("div"),
		trail: createTrail(data.color, 1),
		angle: 0,
		speed: 0,
		moons: [],
		isMoon: !!orbitalParent,
		screenSize: 1,
		geomLevels: null,
		lodLevel: 0,
		planetRing: null,
		cloudMesh: null,
		baseSize: 1,
		realisticSize: 1,
		survey: data.type === "Star" ? undefined : { surveyLevel: 0, deposits: [] },
	};
}

function registerWorld(system: SystemData, seed: number | null = null) {
	state.currentSystemKey = seed === null ? "sol" : `seed-${seed}`;
	state.discoveredSystems.set(state.currentSystemKey, {
		name: system.name,
		seed,
		systemData: system,
	});
	state.systemLuminosity = system.luminosity;
	state.bodyMeshes = system.bodies.flatMap((data) => {
		const primary = planet(data);
		primary.moons = data.moons.map((moon) => planet({ ...moon, type: "Moon", moons: [] }, primary));
		return [primary, ...primary.moons];
	});
	state.asteroidBelts = [];
	rebuildEntityMaps();
}

function getPlanet(name: string): PlanetEntry {
	const [body] = findBody(name);
	if (!body || !isPlanetEntry(body)) throw new Error(`No planet fixture named ${name}`);
	return body;
}

function startProgram(system = getSolSystem(), seed: number | null = null) {
	registerWorld(system, seed);
	const name = system.homeworldBodyName;
	initializeHomeworld(name);
	const colony = state.colonies.get(name);
	if (!colony) throw new Error(`Missing homeworld colony on ${name}`);
	return { colony, home: getPlanet(name) };
}

function makeDesign(id: string) {
	const result = createShipDesign(getPresetDraft(id));
	if (!result.ok) throw new Error(JSON.stringify(result.issues));
	return result.value;
}

function ships() {
	return state.bodyMeshes.filter(isShipEntry);
}

beforeEach(() => {
	state.masterRng = seededRandom(42);
	state.discoveredSystems.clear();
	state.shipIntents.clear();
	state.supplyMultiplier = 1;
	state.fuelBurnMultiplier = 1;
	state.surveyMultiplier = 1;
	resetColonyWarningState();
	clearNotifications();
	document.body.innerHTML = '<div id="colony-opening"></div><div id="info-colony-section"></div>';
	const store = new Map<string, string>();
	vi.stubGlobal("localStorage", {
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => store.set(key, value),
	});
});

function expectBootstrap(system: SystemData, seed: number | null) {
	const { colony, home } = startProgram(system, seed);
	expect(state.timeSpeed).toBe(0);
	expect(state.simTime.days).toBe(0);
	expect(ships()).toHaveLength(0);
	expect([...state.colonies.keys()]).toEqual([home.data.name]);
	expect(home.survey).toEqual({ surveyLevel: 3, deposits: generateEarthDeposits() });
	const gates = new Set(["palladium", "caritene", "heliate", "nemorin"]);
	expect(
		home.survey?.deposits.filter((deposit) => deposit.quantity > 0 && gates.has(deposit.resourceId)),
	).toEqual([]);
	expect(getSiteProfile(home)).toMatchObject({
		thermal: "Temperate",
		multipliers: { habitability: 1 },
	});
	expect(computeColonyWorkforce(colony)).toMatchObject({ habitability: 1, staffingRatio: 1 });
	expect(colony.installations).toMatchObject({ shipyard: 3, fuelRefinery: 1, hydroponics: 1 });
	expect(getShipbuildBpPerDay(colony)).toBeCloseTo(3.3);
	expect(computeColonySupplies(colony, 1, getColonyEnvironment(colony)).runway).toBeCloseTo(
		102_500 / 425,
	);
	expect(state.researchedTechs.has("basic-hydroponics")).toBe(false);
	expect(state.scientists.size).toBe(5);
	for (const scientist of state.scientists.values()) {
		expect(scientist).toMatchObject({ colonyBodyName: colony.bodyName, assignedLabs: 0 });
	}
	const officers = [...state.officers.values()];
	expect(officers.map(({ traits }) => traits)).toEqual([
		["Cautious", "Veteran"],
		["Bold", "Pathfinder"],
		["Cautious", "Mechanic"],
	]);
	expect(officers[0].rank).toBe("commodore");
	for (const person of [...officers, ...state.administrators.values()]) {
		expect(person).toMatchObject({ colonyBodyName: colony.bodyName, assignment: null });
	}
	expect(state.administrators.size).toBe(1);
	return { colony, home };
}

function expectFrontierSeams(system: SystemData, seed: number, home: PlanetEntry) {
	const seams = Object.entries(system.frontierSeams ?? {});
	expect(seams).toHaveLength(4);
	for (const [name, seam] of seams) {
		const body = getPlanet(name);
		expect(body).not.toBe(home);
		expect(
			generateDeposits(seed, name, body.data.type, body.data.radius, { frontierSeam: seam }),
		).toContainEqual(seam);
		body.survey = { surveyLevel: seam.minSurveyLevel, deposits: [seam] };
		expect(canPlanOutpost(body)).toBe(true);
	}
	const byMineral = new Map(
		seams.map(([name, seam]) => [seam.resourceId, { body: getPlanet(name), seam }]),
	);
	const palladium = byMineral.get("palladium");
	if (!palladium) throw new Error("No Palladium seam");
	expect(palladium.body.orbitalParent).toBe(home);
	expect(palladium.seam).toMatchObject({ minSurveyLevel: 1, accessibility: 0.7 });
	expect(oppositionDistanceKm(home, palladium.body)).toBeLessThanOrEqual(1_000_000);
	expect(byMineral.get("caritene")).toMatchObject({
		seam: { minSurveyLevel: 2 },
		body: { data: { type: "Planet" } },
	});
	expect(byMineral.get("heliate")).toMatchObject({
		seam: { minSurveyLevel: 2 },
		body: { data: { type: "Dwarf Planet" } },
	});
	const nemorin = byMineral.get("nemorin");
	if (!nemorin?.body.orbitalParent) throw new Error("No outer cryomoon");
	expect(nemorin.seam.minSurveyLevel).toBe(3);
	expect(nemorin.body.orbitalParent.data.distance).toBeGreaterThan(home.data.distance);
	expect(getSiteProfile(nemorin.body).thermal).toBe("Cryo");
}

describe("Bootstrap Homeworld", () => {
	it("protects the campaign slot and Charter in Fleet Demo and clones the tanker orders", () => {
		startProgram();
		state.simTime.setDays(7);
		expect(saveState()).toBe(true);
		const campaign = localStorage.getItem("solar-sim-state");
		const { colony } = startProgram();
		placeFleetDemo();
		expect(state.isSandboxDemo).toBe(true);
		document.body.insertAdjacentHTML("beforeend", '<button id="btn-save">Save</button>');
		const saveButton = document.querySelector<HTMLButtonElement>("#btn-save");
		refreshSaveControl();
		expect(saveButton?.disabled).toBe(true);
		expect(saveButton?.textContent).toBe("Sandbox mode (campaign save protected)");
		const [sheetz] = findShip("ISS Sheetz");
		const [wawa] = findShip("ISS Wawa");
		if (!sheetz || !wawa) throw new Error("Missing demo tankers");
		sheetz.commandTree.entries[0].enabled = false;
		const condition = sheetz.commandTree.entries[0].condition;
		if (condition.type === "fuel-below") condition.threshold = 5;
		expect(wawa.commandTree.entries[0]).toMatchObject({
			enabled: true,
			condition: { threshold: 30 },
		});
		colony.stockpile.resources.palladium = 100;
		tickCharterMilestones();
		expect(state.frontier.milestones).toBeUndefined();
		expect(saveState()).toBe(false);
		expect(localStorage.getItem("solar-sim-state")).toBe(campaign);
		const saved = loadSavedState();
		if (!saved) throw new Error("Missing campaign save");
		restoreColonyState(saved);
		refreshSaveControl();
		expect(saveButton?.disabled).toBe(false);
		expect(saved.simTime).toBe(7);
	});

	it("starts Sol with an operational homeworld, the launch inventory and all four off-world seams", () => {
		const { colony } = expectBootstrap(getSolSystem(), null);
		expect(colony.stockpile).toEqual({
			fuelKg: 60_000,
			supplies: 102_500,
			resources: { iron: 15_000, aluminum: 8_000, copper: 4_000, silicon: 3_000, methane: 10_000 },
			flatPacked: {
				"flat-outpost-kit": 1,
				"flat-mine": 1,
				"flat-habitat-pod": 1,
				"flat-fuel-depot": 1,
			},
		});
		expect(colony.installations).toMatchObject({
			constructionFactory: 4,
			repairYard: 4,
			fuelDepot: 4,
			mine: 2,
			lab: 4,
			school: 1,
			academy: 1,
			storage: 6,
		});
		for (const [name, resourceId, minSurveyLevel] of [
			["Luna", "palladium", 1],
			["Mars", "caritene", 2],
			["Ceres", "heliate", 2],
			["Europa", "nemorin", 3],
		] as const) {
			const { data } = getPlanet(name);
			expect(generateDeposits(42, name, data.type, data.radius, { isSol: true })).toContainEqual(
				expect.objectContaining({ resourceId, minSurveyLevel }),
			);
		}
	});

	it("starts 40 generated seeds with the same economy, reachable geology and no fuel subsidy during refining", () => {
		fc.assert(
			fc.property(fc.integer({ min: 1, max: 2_147_483_646 }), (seed) => {
				const system = generateSystem(seed);
				const { colony, home } = expectBootstrap(system, seed);
				const repeated = generateSystem(seed);
				expect(repeated.homeworldBodyName).toBe(home.data.name);
				expect(repeated.frontierSeams).toEqual(system.frontierSeams);
				expect(isSolidSite(home.data)).toBe(true);
				expectFrontierSeams(system, seed, home);

				colony.installations.mine = 0;
				colony.stockpile.fuelKg = 0;
				const methane = colony.stockpile.resources.methane;
				tickColony(colony, 1);
				expect(colony.stockpile.fuelKg).toBeGreaterThan(0);
				expect(colony.stockpile.fuelKg).toBeCloseTo(
					(methane - colony.stockpile.resources.methane) * 200,
				);
				expect(colony.stockpile.supplies).toBe(102_075);
			}),
			{ numRuns: 40, seed: 43420 },
		);
	});

	it("prefers habitable rocky worlds with a local moon and breaks temperature ties stably", () => {
		const { home } = startProgram();
		const alpha = { ...home.data, name: "Alpha", moons: [] };
		const beta = { ...alpha, name: "Beta" };
		const hot = { ...home.data, name: "Hot", distance: 0.2 };
		expect(pickHomeworld([hot, beta, alpha], 1)).toBe(alpha);
		expect(pickHomeworld([alpha, home.data, beta], 1)).toBe(home.data);
	});

	it("trickles fuel up to the floor without methane or a refinery, but does not top up a running refinery", () => {
		const { colony } = startProgram();
		colony.installations.mine = 0;
		colony.stockpile.fuelKg = HOMEWORLD_FUEL_FLOOR_KG - 300;
		colony.stockpile.resources.methane = 0;
		tickColony(colony, 0.1);
		expect(colony.stockpile.fuelKg).toBe(HOMEWORLD_FUEL_FLOOR_KG - 200);
		tickColony(colony, 1);
		expect(colony.stockpile.fuelKg).toBe(HOMEWORLD_FUEL_FLOOR_KG);
		colony.stockpile.fuelKg = 60_000;
		tickColony(colony, 1);
		expect(colony.stockpile.fuelKg).toBe(60_000);
		colony.installations.fuelRefinery = 0;
		colony.stockpile.resources.methane = 100;
		colony.stockpile.fuelKg = 0;
		tickColony(colony, 1);
		expect(colony.stockpile.fuelKg).toBe(1000);
	});
});

describe("Opening fork", () => {
	it("validates both builds with 68 vs 128 BP and distinct cargo, maintenance and endurance", () => {
		const { colony } = startProgram();
		const hopper = makeDesign("local-hopper");
		const surveyor = makeDesign("system-surveyor");
		expect(hopper).toMatchObject({
			dryMassKg: 3400,
			fuelCapacityKg: 25_000,
			cargoCapacityKg: 10_000,
		});
		expect(surveyor).toMatchObject({ dryMassKg: 6400, fuelCapacityKg: 50_000, cargoCapacityKg: 0 });
		expect(hopper.components).not.toContainEqual({ componentId: "maint-basic", count: 1 });
		expect(surveyor.components).toContainEqual({ componentId: "maint-basic", count: 1 });
		const local = previewShipbuild(colony, hopper);
		const system = previewShipbuild(colony, surveyor);
		expect(local.totalBp).toBe(68);
		expect(system.totalBp).toBe(128);
		if (local.finishDays === null || system.finishDays === null)
			throw new Error("Yard has no materials");
		expect(Math.ceil(local.finishDays)).toBe(21);
		expect(Math.ceil(system.finishDays)).toBe(39);
		expect(system.finishDays / local.finishDays).toBeCloseTo(128 / 68);
		const route = { origin: "Earth", destination: "Europa" };
		const localRoute = previewShipDesign(getPresetDraft("local-hopper"), undefined, route);
		const systemRoute = previewShipDesign(getPresetDraft("system-surveyor"), undefined, route);
		expect(localRoute.deploymentDays).toBe(90);
		expect(localRoute.missionWarnings.length).toBeGreaterThan(0);
		expect(systemRoute.deploymentDays).toBe(180);
		expect(systemRoute.missionWarnings).toEqual([]);
	});

	it.each([
		["local-hopper", 21, 68],
		["system-surveyor", 39, 128],
	] as const)("queues %s from the opening card and commissions it on time", (id, days, bp) => {
		const { colony, home } = startProgram();
		renderColonyPanel(home);
		const button = document.querySelector<HTMLButtonElement>(`[data-opening-preset="${id}"]`);
		expect(button?.textContent).toContain(`~${days}d`);
		button?.click();
		expect(colony.shipbuildProjects[0]).toMatchObject({ totalBp: bp });
		expect(document.querySelector("[aria-label='Program handoff']")?.textContent).toContain(
			`queued (~${days}d) · Press Play to advance`,
		);
		tickColony(colony, days - 1);
		expect(commissionCompletedShipbuilds()).toEqual([]);
		tickColony(colony, 1);
		expect(commissionCompletedShipbuilds()).toHaveLength(1);
		refreshColonyShipyard(home.data.name);
		expect(document.querySelector("[aria-label='Program handoff']")?.textContent).toContain(
			"commissioned",
		);
		expect(document.getElementById("colony-shipyard")?.textContent).toContain("Shipyard");
	});
});

describe("Luna foothold", () => {
	it("uses physical Earth–Luna distances in live quotes, opposition previews and survey plans regardless of mesh scale", () => {
		const { home } = startProgram();
		const luna = getPlanet("Luna");
		const design = makeDesign("local-hopper");
		const ship = createShip({ name: "Test Hopper", designId: design.id, hostPlanetName: "Earth" });
		if (!ship) throw new Error("Missing hopper");
		const quote = estimateShipLeg(ship, luna);
		const draft = getPresetDraft("local-hopper");
		const route = { origin: "Earth", destination: "Luna" };
		const preview = previewShipDesign(draft, undefined, route);
		const plan = computeSurveyPlan(ship);
		expect(distanceKmBetween(home, luna)).toBeGreaterThan(360_000);
		expect(distanceKmBetween(home, luna)).toBeLessThan(365_000);
		expect(oppositionDistanceKm(home, luna)).toBeGreaterThan(400_000);
		expect(oppositionDistanceKm(home, luna)).toBeLessThan(410_000);
		expect(preview.routeCheck?.opposition.returnLeg).toBeTruthy();
		expect(plan?.targets[0]).toBe("Luna");
		luna.mesh.position.copy(home.mesh.position); // collapsed by the render LOD
		ship.mesh.position.set(0, 0, 0);
		expect(estimateShipLeg(ship, luna)).toEqual(quote);
		expect(previewShipDesign(draft, undefined, route)).toEqual(preview);
		expect(computeSurveyPlan(ship)).toEqual(plan);
		// Real foreground flight update: a collapsed moon must not count as an early arrival.
		updatePositions(0, 1e6, true);
		setTransferHooks(visualCommitTransfer, () => {}, asteroidProxy);
		expect(initiateTransfer(ship, luna)).toBe(true);
		expect(ship.transferTimeDays).toBe(quote?.transferDays);
		state.simTime.advanceDays(0.05);
		updatePositions(0, 1e6, true);
		expect(ship.mesh.position.distanceTo(luna.mesh.position)).toBeLessThan(1.5);
		expect(ship.shipState).toBe("transferring");
	});

	it("supports a staffed flat-pack shipyard and supply and ore runs to populated Luna", () => {
		const { colony: earth } = startProgram();
		const moon = getPlanet("Luna");
		moon.survey = {
			surveyLevel: 1,
			deposits: generateDeposits(42, "Luna", "Moon", moon.data.radius, { isSol: true }),
		};
		const luna = foundOutpost(moon);
		if (!luna) throw new Error("Missing Luna outpost");
		luna.stockpile.flatPacked = { "flat-habitat-pod": 1, "flat-shipyard": 1, "flat-mine": 1 };
		expect(getProductionDef("flat-shipyard")).toMatchObject({
			bpCost: 180,
			massKg: 2000,
			installation: "shipyard",
			resourceCost: { iron: 1000, copper: 300, aluminum: 200, silicon: 100 },
		});
		for (const pack of Object.keys(luna.stockpile.flatPacked))
			expect(assembleFlatPack(luna, pack)).toBe(true);
		expect(luna.population).toBe(250_000);
		expect(computeColonyWorkforce(luna).availableWorkers).toBe(39_375);
		expect(computeColonyWorkforce(luna).availableWorkers).toBeGreaterThan(
			INSTALLATION_WORKERS.shipyard,
		);
		expect(getShipbuildBpPerDay(luna)).toBeGreaterThan(0);
		const design = makeDesign("local-hopper");
		const ship = createShip({ name: "Lunar Freight", designId: design.id, hostPlanetName: "Earth" });
		if (!ship) throw new Error("Missing lunar freighter");
		ship.missionOrders = [
			{
				id: "supply",
				type: "load-cargo",
				itemId: "supplies",
				quantity: 25_000,
				targetBodyName: "Earth",
			},
		];
		tickMissionOrders(ship, 5);
		expect(ship.cargoHold).toEqual({ supplies: 25_000 });
		expect(getCargoWeightKg(ship)).toBe(5000);
		expect(earth.stockpile.supplies).toBe(77_500);
		ship.hostPlanetName = "Luna";
		ship.missionOrders.push({
			id: "deliver",
			type: "unload-cargo",
			itemId: "supplies",
			targetBodyName: "Luna",
		});
		const supply = luna.stockpile.supplies;
		tickMissionOrders(ship, 5);
		expect(luna.stockpile.supplies - supply).toBeCloseTo(25_000);
		expect(planHaulLoop(ship, "Earth", "Luna")).toBe(true);
		luna.stockpile.resources.palladium = 500;
		tickMissionOrders(ship, 1); // already at Luna
		tickMissionOrders(ship, 1);
		expect(ship.cargoHold).toEqual({ palladium: 500 });
	});
});

describe("Fleet Demo and v13 saves", () => {
	it.each([
		0, 8,
	])("migrates a v12 Sol save with %i ships without changing player state", (shipCount) => {
		const system = getSolSystem();
		const { colony } = startProgram(system);
		if (shipCount) {
			placeFleetDemo();
			state.isSandboxDemo = false; // Construct a legacy save with the original campaign fleet.
		}
		expect(ships()).toHaveLength(shipCount);
		if (shipCount) {
			const hullNames = ships().map((ship) => state.shipDesigns.get(ship.designId ?? "")?.name);
			expect(hullNames).toEqual([...Array(6).fill("Explorer"), "Tanker", "Tanker"]);
		}
		colony.installations.shipyard = 1;
		colony.stockpile.supplies = 4321;
		const design = makeDesign("local-hopper");
		const project = addShipbuildProject(colony, design.id, "Legacy queue");
		if (!project) throw new Error("Fixture queue failed");
		project.progressBp = 45;
		expect(saveState()).toBe(true);
		const saved = loadSavedState();
		if (!saved) throw new Error("Fixture save failed");
		const { homeworldBodyName: _homeworld, frontier: _frontier, ...previous } = saved;
		const legacy = { ...previous, version: 12 };
		localStorage.setItem("solar-sim-state", JSON.stringify(legacy));
		const migrated = loadSavedState();
		if (!migrated) throw new Error("Migration failed");
		expect(migrated).toEqual({
			...legacy,
			version: 13,
			homeworldBodyName: "Earth",
			frontier: { wrecks: [] },
		});
		expect(needsLegacyStartBackfill(migrated)).toBe(false);
		registerWorld(system);
		restoreColonyState(migrated);
		restoreSurveyState(migrated);
		recreateSavedShips(migrated);
		expect(ships().map((ship) => ship.id)).toEqual(saved.ships.map((ship) => ship.id));
		expect(state.colonies.get("Earth")).toMatchObject({
			installations: { shipyard: 1 },
			stockpile: { supplies: 4321 },
			shipbuildProjects: [{ progressBp: 45 }],
		});
		expect([...state.officers.keys()]).toEqual(saved.officers?.map((officer) => officer.id));
	});

	it("restores v12 generated discoveries and seams around the saved homeworld without losing mining", () => {
		const seed = 301;
		const original = generateSystem(seed);
		const legacyHome = original.bodies.find(
			(body) =>
				body.type === "Planet" && body.name !== original.homeworldBodyName && isSolidSite(body),
		);
		if (!legacyHome) throw new Error("Missing legacy homeworld candidate");
		const regenerated = generateSystem(seed, legacyHome.name);
		registerWorld(regenerated, seed);
		initializeHomeworld(legacyHome.name);
		const seams = Object.entries(regenerated.frontierSeams ?? {});
		const local = seams.find(([, seam]) => seam.resourceId === "palladium");
		const rocky = seams.find(([, seam]) => seam.resourceId === "caritene");
		if (!local || !rocky) throw new Error("Missing legacy seam targets");
		const localBody = getPlanet(local[0]);
		const rockyBody = getPlanet(rocky[0]);
		expect(localBody.orbitalParent?.data.name).toBe(legacyHome.name);
		const mined = { ...rocky[1], quantity: 100, mined: 15 };
		localBody.survey = { surveyLevel: 1, deposits: [] };
		rockyBody.survey = { surveyLevel: 2, deposits: [mined] };
		expect(saveState()).toBe(true);
		const saved = loadSavedState();
		if (!saved) throw new Error("Missing generated save fixture");
		localStorage.setItem(
			"solar-sim-state",
			JSON.stringify({
				...saved,
				version: 12,
				homeworldBodyName: undefined,
				frontier: undefined,
			}),
		);
		const migrated = loadSavedState();
		if (!migrated) throw new Error("Missing migrated save");
		restoreColonyState(migrated);
		restoreSurveyState(migrated);
		initializeFrontier(regenerated);
		expect(migrated.homeworldBodyName).toBe(legacyHome.name);
		expect(state.frontier.anomalies?.find(({ id }) => id === "sealed-lava-tube")).toMatchObject({
			bodyName: local[0],
			status: "discovered",
		});
		expect(localBody.survey.deposits).toContainEqual(local[1]);
		expect(rockyBody.survey.deposits).toEqual([{ ...rocky[1], mined: 15 }]);
	});

	it("round-trips a generated Bootstrap save's homeworld and frontier state with zero ships", () => {
		const seed = 301;
		const system = generateSystem(seed);
		const { colony, home } = startProgram(system, seed);
		state.frontier = {
			anomalies: [],
			wrecks: [],
			milestones: { "first-foothold": 3 },
			findUnlocks: [],
		};
		expect(saveState()).toBe(true);
		const saved = loadSavedState();
		if (!saved) throw new Error("Missing v13 save");
		expect(saved).toMatchObject({
			version: 13,
			ships: [],
			homeworldBodyName: home.data.name,
			frontier: state.frontier,
		});
		startProgram();
		placeFleetDemo();
		registerWorld(system, seed);
		restoreColonyState(saved);
		restoreSurveyState(saved);
		recreateSavedShips(saved);
		expect(ships()).toEqual([]);
		expect(state.homeworldBodyName).toBe(home.data.name);
		expect(state.frontier).toEqual(saved.frontier);
		expect(state.colonies.get(home.data.name)?.stockpile).toEqual(colony.stockpile);
	});
});
