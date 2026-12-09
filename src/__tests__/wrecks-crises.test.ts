// @vitest-environment jsdom
import * as THREE from "three";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initializeHomeworld } from "../core/bootstrap";
import { getCargoWeightKg, planRescue, planSalvage, tickMissionOrders } from "../core/cargo";
import { addProductionProject, foundOutpost, tickColony } from "../core/colonies";
import { tickShipSimulation } from "../core/commands";
import {
	chooseCrisis,
	getPendingCrisis,
	tickFlareCrisis,
	tickPendingCrisis,
	transitEntersFlare,
	triggerCrisis,
} from "../core/crises";
import {
	entityPositionAU,
	findPlanet,
	findShip,
	listRouteBodyNames,
	rebuildEntityMaps,
} from "../core/entities";
import {
	advanceScanAction,
	completeInvestigation,
	startInvestigation,
	tickCharterMilestones,
} from "../core/frontier";
import { GameClock } from "../core/game-clock";
import { assignCaptain, getCaptainCandidates } from "../core/personnel";
import { resolveAssignedCaptain } from "../core/ship-utils";
import { getSiteWeather } from "../core/site-profiles";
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
	isShipTransferDue,
	quoteWreckMission,
} from "../core/transfers";
import { seededRandom } from "../core/utils";
import {
	decayWreckSalvage,
	nearestRescuePort,
	settleWrecks,
	type WreckState,
} from "../core/wrecks";
import { anomalyRoll } from "../data/anomalies";
import { getSolSystem } from "../data/sol-data";
import { weatherWindows } from "../math/hazards";
import { scaleDist } from "../math/orbit";
import { createAsteroidBelts, createTrail } from "../rendering/bodies";
import { completeTransfer, createShip, recreateSavedShips } from "../rendering/ship-transfer";
import {
	type AnomalyId,
	type BodyData,
	isSurveyable,
	type PlanetEntry,
	type SavedStateData,
	type ShipEntry,
} from "../types";

import { clearWreckCard, renderWreckOrders } from "../ui/commands";

vi.mock("../rendering/scene", () => ({
	scene: { add: vi.fn(), remove: vi.fn() },
	labelContainer: { appendChild: vi.fn() },
	trailGroups: { add: vi.fn() },
}));

const sol = getSolSystem();
const SAVE_KEY = "solar-sim-state";

function planet(data: BodyData, parent?: PlanetEntry): PlanetEntry {
	const mesh = new THREE.Mesh();
	mesh.position.x = scaleDist(parent?.data.distance ?? data.distance);
	return {
		data,
		mesh,
		orbitalParent: parent,
		parentMesh: parent?.mesh ?? null,
		selRing: mesh,
		orbitLine: null,
		labelDiv: document.createElement("div"),
		trail: createTrail(data.color, 1),
		angle: 0,
		speed: 0,
		moons: [],
		isMoon: !!parent,
		orbitRadius: mesh.position.x,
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

function registerSol(): void {
	state.currentSystemKey = "sol";
	state.systemLuminosity = 1;
	state.discoveredSystems.clear();
	state.discoveredSystems.set("sol", { name: sol.name, seed: null, systemData: sol });
	state.bodyMeshes = sol.bodies.flatMap((data) => {
		const body = planet(data);
		body.moons = data.moons.map((moon) => planet({ ...moon, type: "Moon", moons: [] }, body));
		return [body, ...body.moons];
	});
	state.asteroidBelts = [];
	rebuildEntityMaps();
}

function makeBelt() {
	state.ASTEROID_BELTS = [
		{ name: "Test Belt", color: "#aaa", size: 1, minAU: 1, maxAU: 1, maxInc: 0, count: 2 },
	];
	const belt = createAsteroidBelts()[0];
	state.asteroidBelts = [belt];
	rebuildEntityMaps();
	return belt;
}

function requireValue<T>(value: T | null | undefined): T {
	if (value == null) throw new Error("Missing fixture");
	return value;
}

function shipAt(name: string, location = "Earth", berths = 1): ShipEntry {
	const base = requireValue([...state.shipDesigns.values()].find(({ role }) => role === "surveyor"));
	const design = {
		...base,
		id: `rescue-test-${berths}`,
		crewCapacity: base.crewRequired + berths,
		cargoCapacityKg: 1000,
	};
	state.shipDesigns.set(design.id, design);
	return requireValue(createShip({ name, hostPlanetName: location, designId: design.id }));
}

function captainFor(ship: ShipEntry, caution = 0.5) {
	const captain = requireValue(getCaptainCandidates(ship)[0]);
	expect(assignCaptain(ship, captain.id)).toBe(true);
	captain.caution = caution;
	return captain;
}

function scoutTo(ship: ShipEntry, destination: string, days = 1): void {
	commitTransferSim(ship, days, destination);
	state.simTime.advanceDays(days);
	expect(completeTransferSim(ship)).toBe(destination);
}

function currentSave(): SavedStateData {
	expect(saveState()).toBe(true);
	return requireValue(loadSavedState());
}

function restore(saved: SavedStateData): void {
	registerSol();
	state.simTime = new GameClock(saved.simTime);
	restoreColonyState(saved);
	restoreSurveyState(saved);
	recreateSavedShips(saved);
}

function fixtureWreck(salvage: Record<string, number>): WreckState {
	const wreck: WreckState = {
		id: "test-wreck",
		name: "Survey wreck",
		bodyName: "Mars",
		source: "ship",
		salvage,
		strandedPersonIds: [],
		rescueDeadlineDay: null,
		createdDay: 0,
		decayEndDay: 180,
	};
	state.frontier.wrecks = [wreck];
	return wreck;
}

function loseAtMars(includePassenger = false) {
	const ship = shipAt("Mistral");
	const captain = captainFor(ship);
	const passenger = requireValue([...state.scientists.values()][0]);
	if (includePassenger) {
		ship.passengers.push({ personId: passenger.id, destinationBodyName: "Earth" });
		passenger.colonyBodyName = null;
	}
	scoutTo(ship, "Mars");
	ship.cargoHold.iron = 75;
	ship.maintenance.hullIntegrity = 0;
	ship.maintenance.supplies = ship.maintenance.maxSupplies / 2;
	tickShipSimulation(ship, 0, state.simTime.days);
	const wreck = requireValue(state.frontier.wrecks?.[0]);
	return { ship, wreck, captain, passenger };
}

beforeEach(() => {
	const store = new Map<string, string>();
	vi.stubGlobal("localStorage", {
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => store.set(key, value),
	});
	state.personnelRngDraws = 0;
	state.masterRng = seededRandom(42);
	state.shipIntents.clear();
	state.notifications = [];
	state.depotQuality = 1;
	state.fuelBurnMultiplier = 1;
	registerSol();
	initializeHomeworld("Earth");
});

describe("derelict rescue", () => {
	it("chooses a populated port by physical distance from an asteroid, not moon display radii", () => {
		const belt = makeBelt();
		const asteroid = belt.asteroids[0];
		const luna = requireValue(findPlanet("Luna")[0]);
		const mars = requireValue(findPlanet("Mars")[0]);
		const moonPosition = requireValue(entityPositionAU("Luna", 0));
		asteroid.epochAngle = Math.atan2(moonPosition.z, moonPosition.x);
		asteroid.au = Math.hypot(moonPosition.x, moonPosition.z) + 0.001;
		const home = requireValue(state.colonies.get("Earth"));
		state.colonies.set("Luna", { ...home, bodyName: luna.data.name });
		state.colonies.set("Mars", { ...home, bodyName: mars.data.name });
		luna.mesh.position.set(9000, 0, 0);
		expect(nearestRescuePort(asteroid.designation, 0, (name) => name !== "Earth")).toBe("Luna");
	});

	it("only recommends rescue and salvage ships with enough fuel to reach the wreck and return", () => {
		const { wreck } = loseAtMars();
		const ship = shipAt("Round-trip Scout");
		const target = requireValue(findPlanet("Mars")[0]);
		wreck.rescueDeadlineDay = 180;
		const initial = 1_000_000;
		ship.fuelCapacityKg = initial;
		ship.fuelKg = initial;
		const outward = requireValue(estimateShipLeg(ship, target));
		ship.fuelKg = outward.totalFuelKg;
		expect(estimateShipLeg(ship, target)).not.toBeNull();
		expect(quoteWreckMission(ship, wreck, true)).toBeNull();
		expect(quoteWreckMission(ship, wreck, false)).toBeNull();
		const card = document.createElement("div");
		renderWreckOrders(card, "Mars");
		expect([...card.querySelectorAll("button")].map((button) => button.disabled)).toEqual([
			true,
			true,
		]);
		clearWreckCard(card);
		ship.fuelKg = initial;
		expect(quoteWreckMission(ship, wreck, true)?.port).toBe("Earth");
		expect(quoteWreckMission(ship, wreck, false)?.port).toBe("Earth");
		renderWreckOrders(card, "Mars");
		const buttons = [...card.querySelectorAll("button")];
		expect(buttons).toHaveLength(2);
		for (const button of buttons) {
			expect(button.disabled).toBe(false);
			expect(button.textContent).toMatch(/Round-trip Scout \(~\d+d\)/);
		}
	});

	it("boards only free berths and releases unique survivors on arrival at port", () => {
		const { captain, passenger, wreck, ship } = loseAtMars(true);
		expect(ship.status).toBe("derelict");
		expect(ship.cargoHold).toEqual({});
		expect(wreck).toMatchObject({
			bodyName: "Mars",
			source: "ship",
			rescueDeadlineDay: 31,
			decayEndDay: 181,
			strandedPersonIds: [passenger.id, captain.id],
		});
		expect(wreck.salvage.iron).toBeGreaterThan(75);
		expect(captain).toMatchObject({ stranded: true, assignment: null, colonyBodyName: null });
		const first = shipAt("Rescue One");
		const second = shipAt("Rescue Two");
		expect(getCaptainCandidates(first)).not.toContain(captain);
		expect(planRescue(first, wreck)).toBe(true);
		commitTransferSim(first, 1, "Mars");
		commitTransferSim(second, 1, "Mars");
		state.simTime.advanceDays(1);
		expect(completeTransferSim(first)).toBe("Mars");
		expect(first.passengers).toHaveLength(1);
		expect(wreck.strandedPersonIds).toEqual([captain.id]);
		expect(completeTransferSim(second)).toBe("Mars");
		expect(second.passengers).toHaveLength(1);
		tickShipSimulation(first, 0, state.simTime.days);
		expect(first.passengers[0].personId).toBe(passenger.id);
		expect(second.passengers[0].personId).toBe(captain.id);
		expect(wreck.strandedPersonIds).toEqual([]);
		expect(wreck.rescueDeadlineDay).toBeNull();
		expect(captain.stranded).toBe(true);
		scoutTo(second, "Earth");
		expect(second.passengers).toEqual([]);
		expect(captain.stranded).toBeUndefined();
		expect(getCaptainCandidates(second)).toContain(captain);
		expect(captain.traits).toContain("Survivor");
		expect(captain.serviceRecord?.at(-1)?.event).toBe("Rescued from Mistral wreck by Rescue Two");
	});

	it("honors the real arrival day over a large tick and never boards an expired survivor", () => {
		const { captain, passenger, wreck } = loseAtMars(true);
		const early = shipAt("Early");
		const late = shipAt("Late");
		commitTransferSim(early, 29, "Mars");
		commitTransferSim(late, 30, "Mars");
		state.simTime.setDays(40);
		// Process the losing arrival first to ensure tick order cannot expire an earlier arrival.
		completeTransferSim(late);
		completeTransferSim(early);
		settleWrecks(state.simTime.days);
		expect(late.passengers).toEqual([]);
		expect(early.passengers.map(({ personId }) => personId)).toEqual([passenger.id]);
		expect(passenger.deceased).toBeFalsy();
		expect(captain.deceased).toBe(true);
		expect(wreck.rescueDeadlineDay).toBeNull();
		expect(wreck.strandedPersonIds).toEqual([]);
		expect(
			state.notifications.some(({ message }) => message.includes("rescue deadline passed")),
		).toBe(true);
	});

	it("can create a derelict through a malfunction during a critical remote scan", () => {
		const ship = shipAt("A");
		const captain = captainFor(ship);
		captain.skills.engineering = 0;
		scoutTo(ship, "Mars");
		ship.maintenance = { ...ship.maintenance, age: 2999, hullIntegrity: 5, supplies: 0 };
		ship.action = {
			type: "survey-nearest",
			commandId: null,
			target: "Mars",
			startTime: 0,
			duration: 15,
			progress: 0,
		};
		state.simTime.setDays(3);
		tickShipSimulation(ship, 2, 3);
		expect(ship.status).toBe("derelict");
		expect(state.frontier.wrecks?.[0].strandedPersonIds).toEqual([captain.id]);
	});

	it("migrates a v12 derelict as salvage only, leaving the deceased dead", () => {
		const { captain, ship } = loseAtMars();
		captain.deceased = true;
		delete captain.stranded;
		ship.cargoHold.copper = 40;
		const save = currentSave();
		localStorage.setItem(SAVE_KEY, JSON.stringify({ ...save, version: 12, frontier: undefined }));
		const migrated = requireValue(loadSavedState());
		expect(migrated.version).toBe(13);
		expect(migrated.frontier?.wrecks?.[0]).toMatchObject({
			bodyName: "Mars",
			source: "ship",
			rescueDeadlineDay: null,
			strandedPersonIds: [],
		});
		expect(migrated.frontier?.wrecks?.[0].salvage.copper).toBeGreaterThan(40);
		expect(migrated.ships[0].cargoHold).toEqual({});
		expect(migrated.officers?.find(({ id }) => id === captain.id)?.deceased).toBe(true);
	});
});

describe("finite salvage", () => {
	it("loads at one tonne per day, caps the hold and never duplicates stock", () => {
		const wreck = fixtureWreck({ iron: 500 });
		const first = shipAt("Salvager", "Mars");
		requireValue(first.designStats).cargoCapacityKg = 300;
		expect(planSalvage(first, wreck)).toBe(true);
		tickMissionOrders(first, 0);
		tickMissionOrders(first, 0.2);
		expect(first.cargoHold.iron).toBe(200);
		tickMissionOrders(first, 1);
		expect(getCargoWeightKg(first)).toBe(300);
		expect(first.missionOrders[first.missionOrderIndex].target).toBe("Earth");
		const second = shipAt("Competitor", "Mars");
		second.missionOrders = [{ id: "salvage", type: "load-cargo", itemId: "iron" }];
		tickMissionOrders(second, 1);
		expect(second.cargoHold.iron).toBe(200);
		expect(wreck.salvage.iron).toBe(0);
		settleWrecks(0);
		expect(state.frontier.wrecks).toEqual([]);
	});

	it.each([0.5, 90, 180, 365])("decays linearly and disappears with %sd ticks", (cadence) => {
		const wreck = fixtureWreck({ iron: 900 });
		let day = 0;
		while (day < 90) {
			const next = Math.min(90, day + cadence);
			decayWreckSalvage(day, next);
			settleWrecks(next);
			day = next;
		}
		expect(wreck.salvage.iron).toBeCloseTo(450);
		while (day < 180) {
			decayWreckSalvage(day, day + cadence);
			day += cadence;
			settleWrecks(day);
		}
		expect(wreck.salvage.iron).toBe(0);
		expect(state.frontier.wrecks).toEqual([]);
	});
});

describe("officer crises", () => {
	it("pre-rolls the same result at day 20, 20.03, and 20.5", () => {
		const ship = shipAt("Fractional Scout");
		captainFor(ship);
		const outcomes = [20, 20.03, 20.5].map((day) => {
			state.frontier = {};
			delete ship.lastCrisisDay;
			state.simTime.setDays(day);
			expect(triggerCrisis(ship, "reactor-scram", day)).toBe(true);
			const { seedKey, roll } = requireValue(getPendingCrisis(ship));
			return { seedKey, roll };
		});
		expect(outcomes).toEqual([outcomes[0], outcomes[0], outcomes[0]]);
	});

	it("retries a suppressed belt exposure after cooldown without dipping below 20 dose-days", () => {
		const ship = shipAt("Cooldown Scout");
		captainFor(ship);
		scoutTo(ship, "Europa");
		ship.radiationDoseDays = 19;
		state.frontier.lastSystemCrisisDay = 0;
		state.simTime.setDays(20.03);
		tickShipSimulation(ship, 1.03, 20.03);
		expect(ship.radiationDoseDays).toBeGreaterThan(20);
		expect(getPendingCrisis(ship)).toBeUndefined();
		state.simTime.setDays(60.5);
		tickShipSimulation(ship, 0.5, 60.5);
		expect(getPendingCrisis(ship)).toMatchObject({ id: "radiation-exposure", expiresDay: 62.5 });
	});

	it("keeps the model in transit when a reactor scram blocks an elapsed arrival", () => {
		const ship = shipAt("Scram Scout");
		captainFor(ship);
		commitTransferSim(ship, 1, "Mars");
		state.simTime.setDays(1);
		expect(triggerCrisis(ship, "reactor-scram", 1)).toBe(true);
		ship.mesh.position.set(3, 4, 5);
		expect(isShipTransferDue(ship)).toBe(true);
		completeTransfer(ship);
		expect(ship.mesh.position.toArray()).toEqual([3, 4, 5]);
		expect(ship.shipState).toBe("transferring");
	});

	it("uses the physical asteroid-to-asteroid chord even after a visual re-spline", () => {
		const belt = makeBelt();
		const [origin, destination] = belt.asteroids;
		origin.epochAngle = Math.PI;
		destination.epochAngle = 0;
		origin.period = destination.period = 1e10;
		const ship = shipAt("Belt Transit");
		ship.stationTarget = origin.designation;
		commitTransferSim(ship, 20, destination.designation);
		expect(transitEntersFlare(ship, 8, 9)).toBe(true);
		expect(transitEntersFlare(ship, 0, 1)).toBe(false);
		ship.visualStartTime = 10;
		ship.visualDurationDays = 10;
		ship.transferTimeDays = 200; // The schedule can change without changing the physical chord.
		belt.positions.fill(500);
		expect(ship.physicalOriginBodyName).toBe(origin.designation);
		expect(ship.physicalStartTime).toBe(0);
		expect(ship.physicalDurationDays).toBe(20);
		expect(transitEntersFlare(ship, 8, 9)).toBe(true);
		expect(transitEntersFlare(ship, 0, 1)).toBe(false);
	});

	it("pauses for a live below-40 reactor scram and lengthens transit by 20%", () => {
		const ship = shipAt("A");
		const captain = captainFor(ship);
		captain.skills.engineering = 0;
		ship.maintenance = { ...ship.maintenance, age: 2999, hullIntegrity: 42, supplies: 0 };
		commitTransferSim(ship, 10, "Mars");
		state.timeSpeed = 1;
		state.simTime.setDays(2);
		tickShipSimulation(ship, 2, 2);
		expect(getPendingCrisis(ship)).toMatchObject({ id: "reactor-scram", expiresDay: 4 });
		expect(state.timeSpeed).toBe(0);
		expect(state.notifications.some(({ type }) => type === "crisis")).toBe(true);
		expect(chooseCrisis(ship, "safe")).toBe(true);
		expect(ship.transferTimeDays).toBe(12);
		expect(captain.serviceRecord?.at(-1)?.event).toContain("Limp in");
	});

	it("crosses the radiation threshold once, aborts the scan and retains partial work", () => {
		const ship = shipAt("Belt Scout");
		const captain = captainFor(ship);
		captain.traits.push("Survivor");
		scoutTo(ship, "Europa");
		ship.radiationDoseDays = 19.5;
		ship.action = {
			type: "survey-nearest",
			commandId: null,
			target: "Europa",
			surveyLevel: 2,
			startTime: 1,
			duration: 20,
			progress: 0.4,
		};
		state.simTime.setDays(2);
		tickShipSimulation(ship, 1, 2);
		const crisis = requireValue(getPendingCrisis(ship));
		expect(crisis.id).toBe("radiation-exposure");
		expect(crisis.pushOdds).toBeCloseTo(0.5 + captain.skills.leadership);
		expect(chooseCrisis(ship, "safe")).toBe(true);
		expect(ship.action.type).toBe("idle");
		expect(ship.interruptedScan).toMatchObject({ target: "Europa", surveyLevel: 2, progress: 0.4 });
		expect(ship.immediateCommand?.target).toBe("Earth");
	});

	it("grounds a failed radiation pass captain and preserves the crew morale hit", () => {
		const ship = shipAt("Radiation Scout");
		const captain = captainFor(ship);
		captain.skills.leadership = 0;
		scoutTo(ship, "Mars");
		const day = requireValue(
			Array.from({ length: 60 }, (_, index) => index + 1).find(
				(candidate) =>
					anomalyRoll(42, `sol:${ship.id}:${captain.id}:radiation-exposure:${candidate}`) >= 0.35,
			),
		);
		state.simTime.setDays(day);
		expect(triggerCrisis(ship, "radiation-exposure", day)).toBe(true);
		expect(chooseCrisis(ship, "push")).toBe(true);
		expect(resolveAssignedCaptain(ship)).toBeUndefined();
		expect(captain.groundedUntilDay).toBe(day + 30);
		state.simTime.advanceDays(1);
		tickShipSimulation(ship, 1, state.simTime.days);
		expect(ship.crew.morale).toBe(85);
		state.simTime.setDays(day + 30);
		expect(resolveAssignedCaptain(ship)).toBe(captain);
	});

	it("holds the completion of a level 2 investigation for its breach decision", () => {
		const ship = shipAt("Anomaly Scout");
		captainFor(ship);
		scoutTo(ship, "Europa");
		const body = requireValue(findPlanet("Europa")[0]);
		body.survey = { surveyLevel: 2, deposits: [] };
		state.frontier.anomalies = [
			{ id: "cryovolcanic-plume", bodyName: "Europa", status: "discovered", progress: 0 },
		];
		expect(startInvestigation(ship)).toBe(true);
		const duration = ship.action.duration;
		state.simTime.advanceDays(duration);
		expect(advanceScanAction(ship, duration, state.simTime.days)).toBeUndefined();
		expect(getPendingCrisis(ship)?.id).toBe("anomaly-breach");
		expect(chooseCrisis(ship, "safe")).toBe(true);
		expect(ship.action.progress).toBeCloseTo(0.65);
		state.simTime.advanceDays(duration);
		const completion = requireValue(advanceScanAction(ship, duration, state.simTime.days));
		completeInvestigation(ship, completion);
		expect(state.frontier.anomalies[0].status).toBe("resolved");
	});

	it("warns for the same eccentric orbit that can generate a flare crisis", () => {
		const ship = shipAt("Eccentric Scout");
		captainFor(ship);
		const mars = requireValue(findPlanet("Mars")[0]);
		mars.data = { ...mars.data, distance: 1, e: 0.3 };
		scoutTo(ship, "Mars");
		const flare = requireValue([...weatherWindows(42, 0, 180, "flare")][0]);
		expect(getSiteWeather("Mars", flare.start - 1).flare?.start).toBe(flare.start);
		const rolls = [0, 0.03, 0.5].map((step) => {
			const day = flare.start + step;
			state.frontier = {};
			delete ship.lastCrisisDay;
			state.simTime.setDays(day);
			tickFlareCrisis(ship, flare.start - 1, day, day);
			const crisis = requireValue(getPendingCrisis(ship));
			return crisis.roll;
		});
		expect(rolls).toEqual([rolls[0], rolls[0], rolls[0]]);
	});

	it("detects a flare on a transfer when the tick spans the whole weather window", () => {
		const ship = shipAt("Sunward Scout");
		captainFor(ship);
		const flare = requireValue([...weatherWindows(42, 0, 180, "flare")][0]);
		state.simTime.setDays(flare.start - 1);
		commitTransferSim(ship, 5, "Mercury");
		state.simTime.setDays(flare.end + 20);
		tickShipSimulation(ship, flare.end - flare.start + 21, state.simTime.days);
		expect(getPendingCrisis(ship)?.id).toBe("caught-in-flare");
	});

	it("enforces pending, per-ship and system cooldowns and auto-chooses from caution", () => {
		const safe = shipAt("Cautious");
		const bold = shipAt("Bold");
		const cautiousCaptain = captainFor(safe, 0.5);
		const boldCaptain = captainFor(bold, 0.49);
		cautiousCaptain.serviceRecord = Array.from({ length: 20 }, (_, day) => ({
			day,
			event: "Prior service",
		}));
		const fuel = safe.fuelKg;
		expect(triggerCrisis(safe, "caught-in-flare", 0)).toBe(true);
		expect(triggerCrisis(safe, "anomaly-breach", 180)).toBe(false);
		tickPendingCrisis(safe, 1.99);
		expect(safe.fuelKg).toBe(fuel);
		state.simTime.setDays(2);
		expect(chooseCrisis(safe, "push")).toBe(false);
		tickPendingCrisis(safe, 2);
		expect(safe.fuelKg).toBeCloseTo(fuel * 0.9);
		expect(cautiousCaptain.serviceRecord).toHaveLength(20);
		expect(cautiousCaptain.serviceRecord[0].day).toBe(1);
		expect(cautiousCaptain.serviceRecord.at(-1)).toMatchObject({
			day: 2,
			event: expect.stringContaining("Shelter burn"),
		});
		expect(triggerCrisis(bold, "caught-in-flare", 59.9)).toBe(false);
		expect(triggerCrisis(bold, "caught-in-flare", 60)).toBe(true);
		tickPendingCrisis(bold, 65);
		expect(boldCaptain.serviceRecord?.at(-1)).toMatchObject({
			day: 62,
			event: expect.stringContaining("Ride it out"),
		});
		expect(triggerCrisis(safe, "caught-in-flare", 179.9)).toBe(false);
		expect(triggerCrisis(safe, "caught-in-flare", 180)).toBe(true);
	});
});

describe("Frontier Charter and save v13", () => {
	it("debits locally mined methane when industry consumes it, so only imported stock remains", () => {
		const mars = requireValue(findPlanet("Mars")[0]);
		mars.survey = { surveyLevel: 1, deposits: [] };
		const colony = requireValue(foundOutpost(mars));
		colony.population = 1e6;
		colony.installations.constructionFactory = 1;
		colony.stockpile.resources = { iron: 1000, copper: 1000, methane: 500 };
		colony.localMethane = 5;
		expect(addProductionProject(colony, "flat-refinery", 1, 100)).toBeTruthy();
		tickColony(colony, 10);
		expect(colony.stockpile.resources.methane).toBeLessThan(495);
		expect(colony.localMethane).toBe(0);
		colony.installations.fuelRefinery = 1;
		tickColony(colony, 1);
		expect(state.frontier.milestones?.["self-fueling"]).toBeUndefined();
	});

	it("claims all four milestones once and permanently retires emergency homeworld fuel", () => {
		const home = requireValue(state.colonies.get("Earth"));
		const mars = requireValue(findPlanet("Mars")[0]);
		mars.survey = {
			surveyLevel: 1,
			deposits: [
				{ resourceId: "methane", quantity: 1000, accessibility: 1, mined: 0, minSurveyLevel: 1 },
			],
		};
		const colony = requireValue(foundOutpost(mars));
		const kits = home.stockpile.flatPacked["flat-outpost-kit"] ?? 0;
		const refineries = home.stockpile.flatPacked["flat-refinery"] ?? 0;
		const officers = state.officers.size;
		colony.stockpile.resources = { methane: 50, palladium: 25, heliate: 25 };
		home.stockpile.resources.caritene = 25;
		home.stockpile.resources.nemorin = 25;
		colony.population = 250_000;
		colony.installations.fuelRefinery = 1;
		state.simTime.setDays(9);
		tickColony(colony, 1);
		tickCharterMilestones();
		expect(state.frontier.milestones).toEqual({ "first-foothold": 9, "gate-metals": 9 });
		colony.installations.automatedMine = 1;
		state.simTime.setDays(10);
		tickColony(colony, 1);
		expect(state.frontier.milestones?.["self-fueling"]).toBe(10);
		for (const name of listRouteBodyNames()) {
			const [body] = findPlanet(name);
			if (isSurveyable(body) && name !== "Europa") body.survey.surveyLevel = 1;
		}
		const finds: AnomalyId[] = ["silent-beacon", "cryovolcanic-plume", "sealed-lava-tube"];
		state.frontier.anomalies = finds.map((id) => ({
			id,
			bodyName: "Mars",
			status: "resolved",
			progress: 1,
		}));
		tickCharterMilestones();
		expect(state.frontier.milestones?.["charted-system"]).toBeUndefined();
		const europa = requireValue(findPlanet("Europa")[0]);
		europa.survey = { surveyLevel: 1, deposits: [] };
		state.simTime.setDays(12);
		tickCharterMilestones();
		expect(state.frontier.milestones?.["charted-system"]).toBe(12);
		expect([...state.officers.values()].find(({ rank }) => rank === "commodore")).toMatchObject({
			colonyBodyName: "Earth",
			assignment: null,
		});
		colony.installations.fuelRefinery = 0;
		home.installations.fuelRefinery = 0;
		home.stockpile.fuelKg = 0;
		state.simTime.setDays(30);
		tickColony(home, 1);
		tickCharterMilestones();
		expect(home.stockpile.fuelKg).toBe(0);
		expect(home.stockpile.flatPacked["flat-outpost-kit"]).toBe(kits + 1);
		expect(state.officers.size).toBe(officers + 1);
		expect(home.stockpile.flatPacked["flat-refinery"]).toBe(refineries + 1);
		expect(state.researchProjects.get("ion-drive")).toMatchObject({ progressRp: 150, paused: true });
		expect(state.frontier.milestones).toEqual({
			"first-foothold": 9,
			"gate-metals": 9,
			"self-fueling": 10,
			"charted-system": 12,
		});
	});

	it("awards First Foothold for ore delivered before the mining outpost is staffed", () => {
		const ship = shipAt("Ore Hauler", "Mars");
		const mars = requireValue(findPlanet("Mars")[0]);
		mars.survey = { surveyLevel: 1, deposits: [] };
		const colony = requireValue(foundOutpost(mars));
		colony.stockpile.resources.iron = 20;
		ship.missionOrders = [
			{ id: "load", type: "load-cargo", itemId: "iron", targetBodyName: "Mars" },
			{ id: "unload", type: "unload-cargo", itemId: "iron", targetBodyName: "Earth" },
		];
		tickMissionOrders(ship, 1);
		expect(state.frontier.milestones?.["first-foothold"]).toBeUndefined();
		scoutTo(ship, "Earth");
		tickMissionOrders(ship, 1);
		expect(colony.population).toBe(0);
		expect(state.frontier.milestones?.["first-foothold"]).toBe(1);
	});

	it("round-trips an ongoing rescue, partial salvage and a pre-rolled crisis", () => {
		const { captain: survivor, passenger, wreck } = loseAtMars(true);
		const transport = shipAt("Transport");
		scoutTo(transport, "Mars");
		commitTransferSim(transport, 1, "Earth");
		const salvager = shipAt("Salvager", "Mars");
		salvager.missionOrders = [
			{ id: "salvage", type: "load-cargo", itemId: "iron", wreckId: wreck.id, quantity: 4 },
		];
		tickMissionOrders(salvager, 0.0015);
		const watch = shipAt("Watch");
		const captain = captainFor(watch);
		captain.traits.push("Gravimetrist", "Sunward", "Survivor");
		const day = state.simTime.days;
		expect(triggerCrisis(watch, "caught-in-flare", day)).toBe(true);
		const pending = requireValue(getPendingCrisis(watch));
		expect(pending.roll).toBe(anomalyRoll(42, pending.seedKey));
		const saved = currentSave();
		expect(saved.version).toBe(13);
		expect(chooseCrisis(watch, "push")).toBe(true);
		const expectedOutcome = captain.serviceRecord?.at(-1);
		const expectedHull = watch.maintenance.hullIntegrity;
		restore(saved);
		const restored = requireValue(findShip("Watch")[0]);
		const restoredCaptain = requireValue(state.officers.get(captain.id));
		expect(restoredCaptain.traits).toEqual(captain.traits);
		expect(getPendingCrisis(restored)).toEqual(pending);
		expect(restored.lastCrisisDay).toBe(day);
		expect(state.frontier.lastSystemCrisisDay).toBe(day);
		expect(chooseCrisis(restored, "push")).toBe(true);
		expect(restoredCaptain.serviceRecord?.at(-1)).toEqual(expectedOutcome);
		expect(restored.maintenance.hullIntegrity).toBe(expectedHull);
		expect(state.frontier.wrecks?.[0]).toEqual(wreck);
		const cargoShip = requireValue(findShip("Salvager")[0]);
		expect(cargoShip.cargoHold.iron).toBe(1);
		expect(cargoShip.cargoTransfer?.carryKg).toBeCloseTo(0.5);
		tickMissionOrders(cargoShip, 0.0025);
		expect(cargoShip.cargoHold.iron).toBe(4);
		const rescueShip = requireValue(findShip("Transport")[0]);
		expect(rescueShip.passengers[0]).toMatchObject({
			personId: passenger.id,
			rescuedFrom: wreck.name,
		});
		expect(state.officers.get(survivor.id)?.stranded).toBe(true);
		expect(state.scientists.get(passenger.id)?.stranded).toBe(true);
		state.simTime.advanceDays(1);
		completeTransferSim(rescueShip);
		expect(state.scientists.get(passenger.id)?.traits).toContain("Survivor");
	});
});
