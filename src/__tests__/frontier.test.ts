// @vitest-environment jsdom
import * as THREE from "three";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initializeHomeworld } from "../core/bootstrap";
import {
	assembleFlatPack,
	foundOutpost,
	queueResearchProjectForScientist,
	rebuildProjectIndex,
	tickColonies,
} from "../core/colonies";
import { computeColonySupplies } from "../core/colony-economy";
import { checkHoldForFlare, resolveShipDirective } from "../core/commander";
import { evaluateCommandTree, setImmediateCommand, tickShipSimulation } from "../core/commands";
import { createShipDesign, getPresetDraft } from "../core/designs";
import { findPlanet, findShip, listRouteBodyNames, rebuildEntityMaps } from "../core/entities";
import {
	advanceScanAction,
	anomalyAt,
	applySurfaceSurvey,
	completeInvestigation,
	discoverAnomaly,
	initializeFrontier,
	startFieldExpedition,
	startInvestigation,
} from "../core/frontier";
import { GameClock } from "../core/game-clock";
import { resolveNotificationTarget } from "../core/notifications";
import { assignAdministrator, assignCaptain } from "../core/personnel";
import { getColonyEnvironment, getSiteProfileAt, getSiteWeather } from "../core/site-profiles";
import {
	loadSavedState,
	restoreColonyState,
	restoreSurveyState,
	saveState,
	state,
} from "../core/state";
import { bodyEpochAngle, seededRandom } from "../core/utils";
import { ANOMALIES, anomalyRoll, placeAnomalies } from "../data/anomalies";
import { findComponent } from "../data/components";
import { getSolSystem } from "../data/sol-data";
import { generateSystem } from "../data/system-generator";
import { getWeather, weatherOverlap, weatherWindows } from "../math/hazards";
import { orbitSpeed, scaleDist } from "../math/orbit";
import { evaluateDesign } from "../math/ship-design-calc";
import { computeSiteProfile } from "../math/site";
import { distanceKmBetween } from "../math/transfer";
import { createTrail } from "../rendering/bodies";
import { createShip, recreateSavedShips } from "../rendering/ship-transfer";
import type { AnomalyId, BodyData, PlanetEntry, SavedStateData, ShipEntry } from "../types";
import { isSurveyable } from "../types";
import { renderFrontierCard, siteWeatherLines } from "../ui/frontier-panel";

vi.mock("../rendering/scene", () => ({
	scene: { add: vi.fn(), remove: vi.fn() },
	labelContainer: { appendChild: vi.fn() },
	trailGroups: { add: vi.fn() },
	cometGroup: { add: vi.fn() },
}));

const sol = getSolSystem();
const SAVE_KEY = "solar-sim-state";

function planet(data: BodyData, parent?: PlanetEntry): PlanetEntry {
	const mesh = new THREE.Mesh();
	mesh.position.set(
		scaleDist(parent?.data.distance ?? data.distance),
		0,
		parent ? data.distance : 0,
	);
	return {
		data,
		mesh,
		parentMesh: parent?.mesh ?? null,
		orbitalParent: parent,
		selRing: mesh,
		orbitLine: null,
		orbitRadius: mesh.position.x,
		labelDiv: document.createElement("div"),
		trail: createTrail(data.color, 1),
		angle: 0,
		speed: 0,
		moons: [],
		isMoon: !!parent,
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

function registerSol(seed: number | null = null) {
	state.currentSystemKey = seed === null ? "sol" : `test-${seed}`;
	state.discoveredSystems.clear();
	state.discoveredSystems.set(state.currentSystemKey, { name: sol.name, seed, systemData: sol });
	state.systemLuminosity = sol.luminosity;
	state.bodyMeshes = sol.bodies.flatMap((data) => {
		const body = planet(data);
		body.moons = data.moons.map((moon) => planet({ ...moon, type: "Moon", moons: [] }, body));
		return [body, ...body.moons];
	});
	state.asteroidBelts = [];
	rebuildEntityMaps();
}

function expectBeaconContact(seed: number, bodyName: string, wreck: boolean): void {
	const contact = state.frontier.wrecks?.[0];
	if (!wreck) {
		expect(contact).toBeUndefined();
		return;
	}
	expect(contact).toMatchObject({ source: "contact", bodyName, salvage: { iron: 600 } });
	if (anomalyRoll(seed, `${bodyName}:beacon-pilot`) < 0.65) {
		expect(contact?.rescueDeadlineDay).toBeCloseTo(185);
		expect(state.officers.get(contact?.strandedPersonIds[0] ?? "")).toMatchObject({
			name: "Relic Pilot",
			stranded: true,
			colonyBodyName: null,
		});
	}
}

function start(seed: number | null = null) {
	registerSol(seed);
	initializeHomeworld(sol.homeworldBodyName);
	state.notifications = [];
	state.surveyedCount = 1;
	initializeFrontier(sol);
}

function findAnomaly(id: AnomalyId) {
	const anomaly = state.frontier.anomalies?.find((candidate) => candidate.id === id);
	if (!anomaly) throw new Error(`Missing ${id}`);
	return anomaly;
}

function survey(name: string, level = 1) {
	const [body] = findPlanet(name);
	if (!isSurveyable(body)) throw new Error(`Missing body: ${name}`);
	applySurfaceSurvey(body);
	body.survey.surveyLevel = level;
	discoverAnomaly(body);
	return body;
}

function discover(id: AnomalyId) {
	const anomaly = findAnomaly(id);
	return { anomaly, body: survey(anomaly.bodyName, ANOMALIES[id].revealLevel) };
}

function shipAt(bodyName: string, name = "Survey ship", armorHp = 0): ShipEntry {
	const design = [...state.shipDesigns.values()].find(({ role }) => role === "surveyor");
	if (!design) throw new Error("Missing Surveyor design");
	const ship = createShip({ name, hostPlanetName: bodyName, designId: design.id });
	if (!ship?.designStats) throw new Error("Missing ship");
	ship.designStats.armorHp = armorHp;
	return ship;
}

function staffSite(body: PlanetEntry, populate = true) {
	const colony = foundOutpost(body);
	if (!colony) throw new Error("Missing outpost");
	if (populate) {
		colony.stockpile.flatPacked["flat-habitat-pod"] = 1;
		expect(assembleFlatPack(colony, "flat-habitat-pod")).toBe(true);
	}
	return colony;
}

function localScientist(bodyName: string) {
	const scientist = [...state.scientists.values()][0];
	if (!scientist) throw new Error("Missing Scientist");
	scientist.colonyBodyName = bodyName;
	return scientist;
}

function appointCaptain(ship: ShipEntry, caution: number, surveySkill = 0) {
	const captain = [...state.officers.values()].find((officer) => !officer.assignment);
	if (!captain) throw new Error("Missing Captain");
	captain.colonyBodyName = ship.stationTarget ?? ship.hostPlanetName;
	captain.caution = caution;
	captain.skills.survey = surveySkill;
	expect(assignCaptain(ship, captain.id)).toBe(true);
	return captain;
}

function tick(days: number, ship?: ShipEntry) {
	state.simTime.advanceDays(days);
	tickColonies(days);
	if (!ship) return;
	tickShipSimulation(ship, days, state.simTime.days);
	if (ship.action.type !== "investigate") return;
	const finishedDay = advanceScanAction(ship, days, state.simTime.days);
	if (finishedDay !== undefined) completeInvestigation(ship, finishedDay);
}

function restore(saved: SavedStateData) {
	registerSol();
	state.simTime = new GameClock(saved.simTime);
	restoreColonyState(saved);
	rebuildProjectIndex();
	restoreSurveyState(saved);
	recreateSavedShips(saved);
	initializeFrontier(sol);
}

function currentSave(): SavedStateData {
	expect(saveState()).toBe(true);
	const saved = loadSavedState();
	if (!saved) throw new Error("Missing save");
	return saved;
}

beforeEach(() => {
	const store = new Map<string, string>();
	vi.stubGlobal("localStorage", {
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => store.set(key, value),
	});
	state.personnelRngDraws = 0;
	state.backgroundSim = false;
	state.depotQuality = 1;
	state.surveyMultiplier = 1;
	state.supplyMultiplier = 1;
	state.masterRng = seededRandom(42);
	state.shipIntents.clear();
	start();
});

describe("frontier placements and investigations", () => {
	it("places a signature on Sol's Luna and each generated stepping stone, plus two outer leads", () => {
		const samples = [
			{ seed: 42, system: sol },
			...[...Array(160).keys(), -1048576, 2147483647, 73921].map((seed) => ({
				seed,
				system: generateSystem(seed),
			})),
		];
		for (const { seed, system } of samples) {
			const finds = placeAnomalies(system, seed);
			expect(finds, `seed ${seed}`).toEqual(placeAnomalies(system, seed));
			expect(finds.length, `seed ${seed}`).toBeGreaterThanOrEqual(4);
			expect(finds.length).toBeLessThanOrEqual(6);
			expect(new Set(finds.map(({ bodyName }) => bodyName)).size).toBe(finds.length);
			const { bodyName } = finds[0];
			expect(finds[0]).toMatchObject({ id: "sealed-lava-tube", status: "signature" });
			const home = system.bodies.find((body) => body.name === system.homeworldBodyName);
			expect(home?.moons.some((moon) => moon.name === bodyName)).toBe(true);
			expect(system === sol ? bodyName : system.frontierSeams?.[bodyName]?.resourceId).toBe(
				system === sol ? "Luna" : "palladium",
			);
			const outer = finds
				.slice(1)
				.filter((find) =>
					system.bodies.some(
						(body) =>
							(body.name === find.bodyName || body.moons.some((moon) => moon.name === find.bodyName)) &&
							body.distance > 2.7 * Math.sqrt(system.luminosity),
					),
				);
			expect(outer.length, `seed ${seed}`).toBeGreaterThanOrEqual(2);
		}
		expect(Object.values(ANOMALIES).map(({ reward }) => reward.kind)).toEqual([
			"shelter",
			"shallow-seam",
			"propulsion-insight",
			"beacon-contact-or-surveys",
			"component",
			"almanac",
		]);
	});

	it("displays the unidentified signature at day zero, then announces the find with a body link", () => {
		const card = document.createElement("div");
		renderFrontierCard(card, "Luna");
		expect(card.textContent).toContain("Observatory signature");
		expect(card.textContent).not.toContain("Sealed Lava Tube");
		survey("Luna");
		renderFrontierCard(card, "Luna");
		expect(card.textContent).toContain("Sealed Lava Tube");
		expect(card.textContent).toContain("Habitat Pod");
		const notice = state.notifications.at(-1);
		expect(notice?.message).toBe("Sealed Lava Tube discovered at Luna.");
		expect(notice && resolveNotificationTarget(notice)?.name).toBe("Luna");
		const vent = findAnomaly("sunward-vent-field");
		survey(vent.bodyName, 1);
		expect(vent.status).toBe("hidden");
		survey(vent.bodyName, 2);
		expect(vent.status).toBe("discovered");
	});

	it("queues an orbital investigation from the body card and claims its shallow seam once", () => {
		const { anomaly, body } = discover("cryovolcanic-plume");
		const ship = shipAt(anomaly.bodyName);
		const card = document.createElement("div");
		renderFrontierCard(card, anomaly.bodyName);
		const order = card.querySelector("button");
		expect(order?.textContent).toContain("Investigate Cryovolcanic Plume");
		order?.click();
		expect(evaluateCommandTree(ship)).toEqual([
			{ action: "investigate", target: anomaly.bodyName },
			true,
		]);
		expect(startInvestigation(ship, ship.immediateCommand?.target)).toBe(true);
		expect(ship.action.duration).toBe(15);
		tick(5, ship);
		renderFrontierCard(card, anomaly.bodyName, ship);
		expect(card.querySelector("progress")?.value).toBe(33);
		tick(10, ship);
		expect(anomaly).toMatchObject({ status: "resolved", resolvedDay: 15 });
		expect(body.survey.surveyLevel).toBe(1);
		const seam = body.survey.deposits.at(-1);
		expect(["nemorin", "heliate"]).toContain(seam?.resourceId);
		expect(seam).toMatchObject({ minSurveyLevel: 1, accessibility: 0.55 });
		const deposits = body.survey.deposits.length;
		completeInvestigation(ship, 16);
		expect(body.survey.deposits).toHaveLength(deposits);
		expect(startInvestigation(ship, anomaly.bodyName)).toBe(false);
	});

	it("unlocks a buildable Ribbon-Tuned Sensor only after a shielded orbital investigation", () => {
		const { anomaly } = discover("magnetospheric-ribbon");
		const light = shipAt(anomaly.bodyName, "Light", 20);
		const heavy = shipAt(anomaly.bodyName, "Heavy", 30);
		const draft = getPresetDraft("surveyor");
		draft.components = draft.components.map((slot) =>
			slot.componentId === "sensor-basic" ? { ...slot, componentId: "sensor-ribbon" } : slot,
		);
		const input = { ...draft, engineDesign: state.engineDesigns.values().next().value };
		expect(evaluateDesign(input, state.researchedTechs).issues).toContainEqual(
			expect.objectContaining({ code: "locked-component" }),
		);
		expect(createShipDesign(draft).ok).toBe(false);
		expect(startInvestigation(light)).toBe(false);
		expect(startInvestigation(heavy)).toBe(true);
		expect(startInvestigation(shipAt(anomaly.bodyName, "Second heavy", 30))).toBe(false);
		tick(20, heavy);
		expect(state.frontier.findUnlocks).toContain("sensor-ribbon");
		expect(findComponent("sensor-ribbon")).toMatchObject({
			surveyLevel: 2,
			surveySpeed: 1.5,
			powerDrawMW: 4,
			prerequisiteTech: null,
		});
		const report = evaluateDesign(
			input,
			state.researchedTechs,
			undefined,
			state.frontier.findUnlocks,
		);
		expect(report.issues.filter(({ severity }) => severity === "block")).toEqual([]);
		expect(createShipDesign(draft).ok).toBe(true);
	});

	it.each([true, false])("resolves a seeded beacon: wreck contact = %s", (wreck) => {
		const seed = [...Array(100).keys()].find((seed) => {
			const beacon = placeAnomalies(sol, seed).find(({ id }) => id === "silent-beacon");
			return !!beacon && anomalyRoll(seed, `${beacon.bodyName}:beacon-outcome`) < 0.5 === wreck;
		});
		if (seed === undefined) throw new Error("Missing beacon outcome seed");
		start(seed);
		const { anomaly, body } = discover("silent-beacon");
		for (const entry of state.bodyMeshes)
			entry.angle = bodyEpochAngle(entry.data.name) + orbitSpeed(entry.data.period) * 5;
		const nearest = listRouteBodyNames()
			.flatMap((name) => {
				const [target] = findPlanet(name);
				return isSurveyable(target) && target.survey.surveyLevel === 0
					? [{ target, distance: distanceKmBetween(body, target) }]
					: [];
			})
			.sort((a, b) => a.distance - b.distance || a.target.data.name.localeCompare(b.target.data.name))
			.slice(0, 3);
		// A background tick may leave every display angle stale.
		for (const entry of state.bodyMeshes) entry.angle = 0;
		const ship = shipAt(anomaly.bodyName);
		expect(startInvestigation(ship)).toBe(true);
		tick(5, ship);
		expect(state.frontier.beaconWreckBodyName).toBe(wreck ? anomaly.bodyName : undefined);
		expectBeaconContact(seed, anomaly.bodyName, wreck);
		for (const { target } of nearest) expect(target.survey.surveyLevel).toBe(wreck ? 0 : 1);
		expect(state.surveyedCount).toBe(wreck ? 2 : 5);
	});
});

describe("field expeditions", () => {
	it("needs a pod and idle local scientist, consumes supplies, pauses and resumes, and claims shelter once", () => {
		const { anomaly, body } = discover("sealed-lava-tube");
		const colony = staffSite(body, false);
		const scientist = localScientist(colony.bodyName);
		expect(startFieldExpedition(colony.bodyName)).toBe(false);
		colony.stockpile.flatPacked["flat-habitat-pod"] = 1;
		expect(assembleFlatPack(colony, "flat-habitat-pod")).toBe(true);
		colony.installations.lab = 1;
		expect(queueResearchProjectForScientist(scientist.id, "survey-automation", 1).ok).toBe(true);
		expect(startFieldExpedition(colony.bodyName)).toBe(false);
		scientist.colonyBodyName = "Earth";
		expect(startFieldExpedition(colony.bodyName)).toBe(false);
		const fieldScientist = [...state.scientists.values()][1];
		fieldScientist.colonyBodyName = colony.bodyName;
		const card = document.createElement("div");
		renderFrontierCard(card, colony.bodyName);
		expect(card.querySelector("button")?.textContent).toContain("Start Field Expedition");
		card.querySelector("button")?.click();
		expect(anomaly.scientistId).toBe(fieldScientist.id);
		expect(queueResearchProjectForScientist(fieldScientist.id, "compact-fission", 1).ok).toBe(false);
		const { net } = computeColonySupplies(colony, 1, getColonyEnvironment(colony));
		colony.stockpile.supplies = 2 * (20 - net);
		tick(4);
		expect(anomaly.progress).toBeCloseTo(2);
		expect(colony.stockpile.supplies).toBe(0);
		tick(1);
		expect(anomaly.progress).toBeCloseTo(2);
		colony.stockpile.supplies = 500_000;
		fieldScientist.colonyBodyName = null;
		tick(3);
		expect(anomaly.progress).toBeCloseTo(2);
		fieldScientist.colonyBodyName = colony.bodyName;
		const before = colony.stockpile.supplies;
		tick(20);
		expect(before - colony.stockpile.supplies).toBeCloseTo(18 * 20 - 20 * net);
		expect(anomaly).toMatchObject({ status: "resolved", resolvedDay: 26, progress: 20 });
		expect(getSiteProfileAt("Luna")?.sheltered).toBe(true);
		expect(startFieldExpedition(colony.bodyName)).toBe(false);
		tick(3);
		expect(state.frontier.findUnlocks).toEqual(["sheltered:Luna"]);
		expect(
			state.notifications.filter(({ message }) => message.includes("Sealed Lava Tube resolved")),
		).toHaveLength(1);
	});

	it("shelter removes both microgravity and radiation habitability effects without removing the belt", () => {
		const tiny = { name: "Tiny moon", radius: 100, mass: 1e18, distance: 0.01 };
		const giant = { name: "Gas giant", radius: 50_000, mass: 1e26, distance: 5, moons: [tiny] };
		expect(computeSiteProfile(tiny, giant, 1).multipliers.habitability).toBeCloseTo(0.56);
		const protectedSite = computeSiteProfile(tiny, giant, 1, undefined, false, false, true);
		expect(protectedSite).toMatchObject({
			sheltered: true,
			radiationBelt: true,
			multipliers: { habitability: 1 },
		});
	});

	it("banks the gravimetry data into actual research and awards the scientist's trait", () => {
		const { anomaly, body } = discover("anomalous-gravimetry");
		const colony = staffSite(body);
		colony.stockpile.supplies = 500_000;
		const scientist = localScientist(colony.bodyName);
		expect(startFieldExpedition(colony.bodyName)).toBe(true);
		tick(30);
		expect(anomaly.status).toBe("resolved");
		expect(scientist.traits).toContain("Gravimetrist");
		expect(state.researchProjects.get("radioisotope-power")?.progressRp).toBe(72);
		colony.installations.lab = 1;
		expect(queueResearchProjectForScientist(scientist.id, "radioisotope-power", 1).ok).toBe(true);
		expect(state.researchProjects.get("radioisotope-power")).toMatchObject({
			progressRp: 72,
			leadScientistId: scientist.id,
		});
	});
});

describe("site weather", () => {
	const inner = { distanceAU: 0.4, radiationBelt: false };
	const belt = { distanceAU: 5.2, radiationBelt: true };
	const flare = [...weatherWindows(42, 0, 300, "flare")][0];
	const radiation = [...weatherWindows(42, 0, 100, "radiation")][0];

	it("schedules deterministic flare and radiation windows with the correct bands and forecasts", () => {
		const flares = [...weatherWindows(42, 0, 5000, "flare")];
		expect(flares).toEqual([...weatherWindows(42, 0, 5000, "flare")]);
		expect(flares).not.toEqual([...weatherWindows(43, 0, 5000, "flare")]);
		for (const [i, window] of flares.entries()) {
			expect(window.end - window.start).toBe(8);
			if (i > 0) expect(window.start - flares[i - 1].start).toBeGreaterThanOrEqual(90);
			if (i > 0) expect(window.start - flares[i - 1].start).toBeLessThanOrEqual(180);
		}
		expect(getWeather(42, flare.start - 11, 1, false, inner).flare).toBeUndefined();
		expect(getWeather(42, flare.start - 10, 1, false, inner).flare).toMatchObject({
			active: false,
			...flare,
		});
		expect(getWeather(42, flare.start - 30, 1, true, inner).flare).toMatchObject({
			active: false,
			...flare,
		});
		expect(getWeather(42, flare.start - 31, 1, true, inner).flare).toBeUndefined();
		expect(getWeather(42, flare.start, 1, false, inner).flare?.active).toBe(true);
		expect(getWeather(42, flare.start, 0.1, false, inner).flare).toBeUndefined();
		expect(getWeather(42, flare.end, 1, false, inner).flare).toBeUndefined();
		expect(radiation.end - radiation.start).toBe(3);
		expect(getWeather(42, radiation.start - 6, 1, false, belt).radiation).toBeUndefined();
		expect(getWeather(42, radiation.start - 5, 1, false, belt).radiation).toMatchObject({
			active: false,
			...radiation,
		});
		expect(getWeather(42, radiation.start, 1, false, belt).radiation?.active).toBe(true);
		expect(getWeather(42, radiation.start, 1, false, inner).radiation).toBeUndefined();
		expect(weatherOverlap(42, flare.start - 1, flare.end + 1, "flare")).toBe(8);
	});

	it("holds cautious departures, but allows bold, light-shielded, and local orders", () => {
		state.simTime = new GameClock(flare.start);
		const ship = shipAt("Earth");
		const captain = appointCaptain(ship, 0.5);
		const order = { action: "transfer", target: "Mercury" } as const;
		expect(checkHoldForFlare(ship, order)).toEqual({ action: "idle", holdReason: "solar-flare" });
		setImmediateCommand(ship, "transfer-to", "Mercury");
		expect(resolveShipDirective(ship, {})).toMatchObject({ source: "safety" });
		expect(ship.immediateCommand?.target).toBe("Mercury");
		expect(checkHoldForFlare(ship, { ...order, target: "Earth" })).toBeNull();
		captain.caution = 0.49;
		expect(checkHoldForFlare(ship, order)).toBeNull();
		captain.caution = 0.9;
		if (!ship.designStats) throw new Error("Missing stats");
		ship.designStats.armorHp = 10;
		expect(checkHoldForFlare(ship, order)).toBeNull();
	});

	it("pauses exposed scans across the exact flare window and grants the Almanac and captain trait", () => {
		const { anomaly, body } = discover("sunward-vent-field");
		staffSite(body);
		state.simTime = new GameClock(flare.start - 2);
		const ship = shipAt(anomaly.bodyName);
		const captain = appointCaptain(ship, 0.7, 0.25);
		expect(startInvestigation(ship)).toBe(true);
		expect(ship.action.duration).toBe(12);
		tick(7, ship);
		expect(ship.action.progress).toBeCloseTo(2 / 12);
		expect(siteWeatherLines(anomaly.bodyName)[0]).toContain("Solar Flare active");
		tick(13, ship);
		expect(anomaly.resolvedDay).toBe(flare.end + 10);
		expect(captain.traits).toContain("Sunward");
		expect(state.frontier.findUnlocks).toContain("flare-almanac");
		state.simTime = new GameClock(flare.start - 20);
		expect(getSiteWeather(anomaly.bodyName).flare?.start).toBe(flare.start);
		expect(siteWeatherLines(anomaly.bodyName)).toContain(
			"☀ Solar Flare Watch: starts in 20d (8d window)",
		);
	});

	it("allows light-shielded and sheltered scans, and allows governors to shield fieldwork", () => {
		state.simTime = new GameClock(flare.start);
		const { anomaly, body } = discover("anomalous-gravimetry");
		const light = shipAt(anomaly.bodyName, "Light", 10);
		const exposed = shipAt(anomaly.bodyName, "Exposed");
		for (const ship of [light, exposed]) {
			ship.action = {
				type: "survey-nearest",
				target: anomaly.bodyName,
				commandId: null,
				duration: 10,
				startTime: flare.start,
				progress: 0,
			};
			advanceScanAction(ship, 3, flare.start + 3);
		}
		expect(light.action.progress).toBeCloseTo(0.3);
		expect(exposed.action.progress).toBe(0);
		state.frontier.findUnlocks = [`sheltered:${anomaly.bodyName}`];
		advanceScanAction(exposed, 3, flare.start + 6);
		expect(exposed.action.progress).toBeCloseTo(0.3);
		state.frontier.findUnlocks = [];
		const colony = staffSite(body);
		localScientist(colony.bodyName);
		expect(startFieldExpedition(colony.bodyName)).toBe(true);
		tick(2);
		expect(anomaly.progress).toBe(0);
		const governor = [...state.administrators.values()][0];
		governor.colonyBodyName = colony.bodyName;
		governor.assignment = null;
		expect(assignAdministrator(colony.bodyName, governor.id)).toBe(true);
		tick(2);
		expect(anomaly.progress).toBeCloseTo(2);
	});

	it("accumulates dose while dwelling, increases exposure during a spike and decays away from belts", () => {
		const light = shipAt("Io", "Light", 20);
		const heavy = shipAt("Io", "Heavy", 30);
		state.simTime = new GameClock(radiation.end + 1);
		for (const ship of [light, heavy]) tickShipSimulation(ship, 5, state.simTime.days);
		expect(light.radiationDoseDays).toBe(8);
		expect(heavy.radiationDoseDays).toBe(0);
		light.hostPlanetName = "Earth";
		tick(4, light);
		expect(light.radiationDoseDays).toBe(7);
	});
});

describe("save v13 and cadence", () => {
	it("restores a v12 survey's discovery state but never grants rewards on migration", () => {
		survey("Luna");
		const vent = findAnomaly("sunward-vent-field");
		const { bodyName } = vent;
		survey(bodyName, 1);
		const migrated = currentSave();
		migrated.version = 12;
		delete migrated.frontier;
		localStorage.setItem(SAVE_KEY, JSON.stringify(migrated));
		const loaded = loadSavedState();
		if (!loaded) throw new Error("v12 did not load");
		expect(loaded.version).toBe(13);
		state.notifications = [];
		restore(loaded);
		expect(anomalyAt("Luna")).toMatchObject({ status: "discovered", progress: 0 });
		expect(anomalyAt(bodyName)?.status).toBe("hidden");
		expect(state.frontier.findUnlocks ?? []).toEqual([]);
		expect(state.notifications).toEqual([]);
	});

	it("round-trips both work modes and gives foreground and background cadences the same outcome", () => {
		const { anomaly: field, body } = discover("sealed-lava-tube");
		const colony = staffSite(body);
		colony.stockpile.supplies = 500_000;
		const scientist = localScientist(colony.bodyName);
		expect(startFieldExpedition(colony.bodyName)).toBe(true);
		const { anomaly: orbital } = discover("cryovolcanic-plume");
		const ship = shipAt(orbital.bodyName);
		state.frontier.findUnlocks = ["flare-almanac"];
		expect(startInvestigation(ship)).toBe(true);
		tick(4, ship);
		const saved = currentSave();
		expect(saved.frontier?.anomalies?.find((find) => find.id === field.id)).toMatchObject({
			status: "expedition",
			scientistId: scientist.id,
			progress: 4,
		});
		expect(saved.ships[0]).toMatchObject({
			action: { type: "investigate", target: orbital.bodyName },
			radiationDoseDays: 4,
		});
		const finish = (backgroundSim: boolean, step: number) => {
			restore(saved);
			state.backgroundSim = backgroundSim;
			const [restoredShip] = findShip(ship.data.name);
			if (!restoredShip) throw new Error("Missing restored ship");
			expect(restoredShip.action).toEqual(saved.ships[0].action);
			expect(restoredShip.radiationDoseDays).toBe(4);
			for (let elapsed = 0; elapsed < 20; elapsed += step) tick(step, restoredShip);
			return {
				frontier: structuredClone(state.frontier),
				supplies: state.colonies.get(colony.bodyName)?.stockpile.supplies,
			};
		};
		const foreground = finish(false, 0.25);
		const background = finish(true, 5);
		expect(foreground.frontier).toEqual(background.frontier);
		expect(foreground.supplies).toBeCloseTo(background.supplies ?? 0);
		expect(background.frontier.findUnlocks).toEqual(["flare-almanac", "sheltered:Luna"]);
		expect(anomalyAt(field.bodyName)?.resolvedDay).toBe(20);
		expect(anomalyAt(orbital.bodyName)?.resolvedDay).toBe(15);
	});
});
