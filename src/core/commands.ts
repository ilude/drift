// Standing orders: the mechanical command tree and ship simulation tick.
// This is the "dumb computer" — it evaluates rules top-to-bottom without judgment.
// The commander (commander.ts) interprets these results and applies judgment overrides.

import { burnAcceleration, fuelAfterStation, planTransferLeg } from "../math/ship-physics";
import { distanceKmBetween } from "../math/transfer";
import type {
	BodyEntry,
	CommandCondition,
	CommandEntry,
	CommandResult,
	CommandType,
	Result,
	ShipEntry,
	SurveyCandidate,
} from "../types";
import { isShipEntry, isSurveyable } from "../types";
import {
	canGrantShoreLeave,
	canService,
	consumeColonyFuel,
	consumeColonySupplies,
	getNearestColonyForShip,
	getRefuelQualityForShip,
	getServiceQualityForShip,
	hasStockpile,
} from "./colonies";
import { isAtColony, learnFromMalfunction } from "./commander";
import { findBody, findShip } from "./entities";
import { removeFleetShip } from "./fleets";
import { clearIntent, getClaimedTargets, onIntentChange } from "./intents";
import { addCoalescedNotification, addNotification } from "./notifications";
import { recordShipLossPersonnel } from "./personnel";
import { err, ok } from "./result";
import {
	getCrewDaysAway,
	getShipFleet,
	getStationFuelUse,
	resolveAssignedCaptain,
	resolveCommander,
	resolveCrewDeploymentLimit,
	resolveOperationalProfile,
	resolveShipPhysics,
	resolveShipSensorLevel,
	shipUsesCrewMorale,
} from "./ship-utils";
import { getSiteProfileAt } from "./site-profiles";
import { state } from "./state";
import { estimateShipLeg } from "./transfers";
import { seededRandom } from "./utils";

export function checkCondition(condition: CommandCondition, ship: ShipEntry): boolean {
	switch (condition.type) {
		case "always":
			return true;
		case "fuel-below":
			return (ship.fuelKg / ship.fuelCapacityKg) * 100 < condition.threshold;
		case "morale-below":
			return shipUsesCrewMorale(ship) && ship.crew.morale < condition.threshold;
		case "hull-below":
			return ship.maintenance.hullIntegrity < condition.threshold;
		case "supplies-below":
			return (ship.maintenance.supplies / ship.maintenance.maxSupplies) * 100 < condition.threshold;
	}
}

export function commandToResult(
	command: ShipEntry["commandTree"]["entries"][number]["command"],
	target?: string,
): CommandResult {
	switch (command) {
		case "survey-nearest":
			return { action: "survey" };
		case "transfer-to":
			return { action: "transfer", target };
		case "refuel":
			return { action: "refuel" };
		case "shore-leave":
			return { action: "shore-leave" };
		case "overhaul":
			return { action: "overhaul" };
		case "major-refit":
			return { action: "major-refit" };
		case "refuel-ship":
			return { action: "refuel-ship" };
		case "return-to-base":
			return { action: "refuel" };
		case "load-cargo":
			return { action: "load-cargo" };
		case "unload-cargo":
			return { action: "unload-cargo" };
		case "idle":
			return { action: "idle" };
	}
}

export function isExecutableOrder(ship: ShipEntry, entry: CommandEntry): boolean {
	return entry.enabled && (entry.command !== "shore-leave" || shipUsesCrewMorale(ship));
}

export function evaluateCommandTree(
	ship: ShipEntry,
	includeImmediate = true,
): Result<CommandResult> {
	if (includeImmediate && ship.immediateCommand && isExecutableOrder(ship, ship.immediateCommand)) {
		return ok(commandToResult(ship.immediateCommand.command, ship.immediateCommand.target));
	}

	for (const entry of ship.commandTree.entries) {
		if (!isExecutableOrder(ship, entry)) continue;
		if (checkCondition(entry.condition, ship)) {
			return ok(commandToResult(entry.command, entry.target));
		}
	}

	return err();
}

export function computeMorale(daysSinceLeave: number, deploymentLimit: number): number {
	if (daysSinceLeave <= deploymentLimit) return 100;
	const raw = 100 * (deploymentLimit / daysSinceLeave) ** 1.5;
	// Floor values below 1 to 0 -- morale bottoms out at extreme deployment lengths
	return raw < 1 ? 0 : raw;
}

// Malfunction check interval in days
const MALFUNCTION_INTERVAL = 30;

// Routine crew maintenance rate (per day, while idle + orbiting)
const ROUTINE_MAINT_RATE = 0.05; // 0.05% hull/day (~18%/year at full morale)

// Major refit base duration
export const REFIT_BASE_DAYS = 180; // 6-month base refit

// Gradual recovery rates (per day)
const MORALE_RECOVERY_PER_DAY = 2.5; // +2.5 morale/day during shore leave (~28 days from 30% to full)
const REFUEL_RATE_PER_DAY = 0.2; // 20% of capacity/day
export const HULL_REPAIR_PER_DAY = 2.5; // +2.5% hull/day during overhaul (~40 days from 0% to full)
export const SUPPLY_RESTOCK_PER_DAY = 2.5; // +2.5 supplies/day during overhaul
const SHORE_LEAVE_REPAIR_PER_DAY = 0.25; // +0.25% hull/day from repair crew during shore leave
const OVERHAUL_MORALE_PER_DAY = 0.5; // +0.5 morale/day during overhaul ("working from home", ~140 days from 30% to full)

// --- Hull ceiling: lifetime degradation ---
// Overhauls restore hull to ceiling and partially recover the ceiling itself.
// Major refit fully resets lastRefitAge (ceiling → 100%).
// 0 years since refit: 100%, 10y: 85%, 20y: 70%, 30y: 55%, floor: 30%
export const OVERHAUL_CEILING_RECOVERY = 0.4; // overhaul recovers 40% of the gap between lastRefitAge and totalAge
export function getHullWearAge(ship: ShipEntry): number {
	return (
		ship.maintenance.totalAge +
		(ship.maintenance.sprintWearDays ?? 0) -
		(ship.maintenance.hullWearSavedDays ?? 0)
	);
}

export function getShipHullCeiling(
	ship: ShipEntry,
	refitAge = ship.maintenance.lastRefitAge,
): number {
	return hullCeiling(
		getHullWearAge(ship),
		refitAge,
		resolveOperationalProfile(ship)?.wearMultiplier,
	);
}

export function hullCeiling(totalAge: number, lastRefitAge: number, wearMultiplier = 1): number {
	const yearsSinceRefit = (Math.max(0, totalAge - lastRefitAge) * wearMultiplier) / 365;
	return Math.max(30, 100 - yearsSinceRefit * 1.5);
}

// --- Bathtub curve malfunction model ---
// Phase 1 (0-90 days): infant mortality ~2.5% decaying to ~1%
// Phase 2 (90 days - 3 years): useful life, constant ~1%
// Phase 3 (3+ years): wear-out, quadratic acceleration
export function bathtubFailRate(
	daysSinceOverhaul: number,
	hullIntegrity: number,
	morale: number,
	experience: number,
	engineering = 0,
	riskMultiplier = 1,
): number {
	const years = daysSinceOverhaul / 365;

	let baseRate: number;
	if (years < 0.25) {
		// Phase 1: Infant mortality — elevated then decaying
		baseRate = 0.01 + 0.015 * (1 - years / 0.25);
	} else if (years < 3) {
		// Phase 2: Useful life — low constant rate
		baseRate = 0.01;
	} else {
		// Phase 3: Wear-out — quadratic acceleration
		const wearYears = years - 3;
		baseRate = 0.01 + 0.005 * wearYears * wearYears;
	}

	// Hull integrity: sqrt prevents death spiral (25% hull = 2x, not 4x)
	const integrityMultiplier = Math.sqrt(100 / Math.max(1, hullIntegrity));

	// Crew quality: morale and experience reduce failures
	const moraleFactor = 1 - (morale - 50) * 0.003;
	const expReduction = Math.min(0.2, experience * 0.005);
	const crewFactor = moraleFactor * (1 - expReduction);

	return Math.max(
		0,
		Math.min(1, baseRate * integrityMultiplier * crewFactor * (1 - engineering) * riskMultiplier),
	);
}

type SimRates = {
	moraleRate: number;
	overhaulMoraleRate: number;
	repairRate: number;
	repairCrewRate: number;
	refuelRate: number;
	supplyRate: number;
};

const _cachedRates: SimRates = {
	moraleRate: 0,
	overhaulMoraleRate: 0,
	repairRate: 0,
	repairCrewRate: 0,
	refuelRate: 0,
	supplyRate: 0,
};

function computeSimRates(ship: ShipEntry): SimRates {
	const dqRepair = getServiceQualityForShip(ship);
	const dqRefuel = getRefuelQualityForShip(ship);
	const armorHp =
		ship.designStats?.armorHp ?? state.shipDesigns.get(ship.designId ?? "")?.armorHp ?? 0;
	const moraleSite =
		ship.shipState === "orbiting" &&
		getSiteProfileAt(ship.stationTarget ?? ship.hostPlanetName, armorHp >= 30);
	const moraleQuality = dqRepair * (moraleSite ? moraleSite.multipliers.dockedMorale : 1);
	_cachedRates.moraleRate = (MORALE_RECOVERY_PER_DAY * moraleQuality) / state.moraleMultiplier;
	_cachedRates.overhaulMoraleRate =
		(OVERHAUL_MORALE_PER_DAY * moraleQuality) / state.moraleMultiplier;
	_cachedRates.repairRate = (HULL_REPAIR_PER_DAY * dqRepair) / state.repairMultiplier;
	_cachedRates.repairCrewRate = (SHORE_LEAVE_REPAIR_PER_DAY * dqRepair) / state.repairMultiplier;
	_cachedRates.refuelRate = (REFUEL_RATE_PER_DAY * dqRefuel) / state.refuelMultiplier;
	_cachedRates.supplyRate = (SUPPLY_RESTOCK_PER_DAY * dqRepair) / state.supplyMultiplier;
	return _cachedRates;
}

function tickMoraleDecay(
	ship: ShipEntry,
	simDt: number,
	simTime: number,
	atColony: boolean,
	isOrbiting: boolean,
	rates: SimRates,
): void {
	if (!shipUsesCrewMorale(ship)) return;
	ship.crew.deploymentLimit = resolveCrewDeploymentLimit(ship);
	if (!isOrbiting && resolveOperationalProfile(ship)?.hibernation) {
		ship.crew.hibernationDaysSaved = (ship.crew.hibernationDaysSaved ?? 0) + simDt;
		return;
	}
	const station = ship.stationTarget ?? ship.hostPlanetName;
	if (isOrbiting && ship.action.type === "shore-leave" && canGrantShoreLeave(station)) {
		ship.crew.morale = Math.min(100, ship.crew.morale + rates.moraleRate * simDt);
		ship.crew.lastShoreLeave = simTime;
		ship.crew.leadershipDaysSaved = 0;
		ship.crew.hibernationDaysSaved = 0;
		if (!canService(station)) return;
		// Repair crew works on hull during shore leave (capped at ceiling)
		const ceiling = getShipHullCeiling(ship);
		ship.maintenance.hullIntegrity = Math.min(
			ceiling,
			ship.maintenance.hullIntegrity + rates.repairCrewRate * simDt,
		);
	} else if (
		isOrbiting &&
		canService(station) &&
		(ship.action.type === "overhaul" || ship.action.type === "major-refit")
	) {
		// Crew recovers morale slowly during overhaul/refit ("working from home")
		ship.crew.morale = Math.min(100, ship.crew.morale + rates.overhaulMoraleRate * simDt);
		ship.crew.lastShoreLeave = simTime;
		ship.crew.leadershipDaysSaved = 0;
		ship.crew.hibernationDaysSaved = 0;
	} else if (atColony) {
		// Crew is at port -- deployment clock doesn't tick
		ship.crew.lastShoreLeave = simTime;
		ship.crew.leadershipDaysSaved = 0;
		ship.crew.hibernationDaysSaved = 0;
	} else {
		tickCrewDeployment(ship, simDt, simTime);
	}
}

function tickCrewDeployment(ship: ShipEntry, simDt: number, simTime: number): void {
	const daysSinceLeave = getCrewDaysAway(ship, simTime);
	const leadership = resolveCommander(ship).skills.leadership;
	const savedDays =
		(ship.crew.leadershipDaysSaved ?? 0) + Math.min(simDt, daysSinceLeave) * leadership;
	ship.crew.leadershipDaysSaved = savedDays;
	const endurance = resolveAssignedCaptain(ship)?.traits.includes("Hardened") ? 1.25 : 1;
	ship.crew.morale = computeMorale(
		(daysSinceLeave - savedDays) / endurance,
		ship.crew.deploymentLimit,
	);
}

function tickActionRecovery(
	ship: ShipEntry,
	simDt: number,
	isOrbiting: boolean,
	rates: SimRates,
): void {
	const station = ship.stationTarget ?? ship.hostPlanetName;
	if (isOrbiting && ship.action.type === "refuel") {
		const fuelPerFrame = rates.refuelRate * ship.fuelCapacityKg * simDt;
		const deliveredFuel = consumeColonyFuel(station, fuelPerFrame);
		ship.fuelKg = Math.min(ship.fuelCapacityKg, ship.fuelKg + deliveredFuel);
	}

	if (
		isOrbiting &&
		canService(station) &&
		(ship.action.type === "overhaul" || ship.action.type === "major-refit")
	) {
		// Major refit targets 100%; overhaul targets projected ceiling (after 40% gap recovery)
		let ceiling: number;
		if (ship.action.type === "major-refit") {
			ceiling = 100;
		} else {
			const gap = getHullWearAge(ship) - ship.maintenance.lastRefitAge;
			const dq = getServiceQualityForShip(ship);
			const projectedRefitAge = ship.maintenance.lastRefitAge + gap * OVERHAUL_CEILING_RECOVERY * dq;
			ceiling = getShipHullCeiling(ship, projectedRefitAge);
		}
		ship.maintenance.hullIntegrity = Math.min(
			ceiling,
			ship.maintenance.hullIntegrity + rates.repairRate * simDt,
		);
		const supplyDelivered = consumeColonySupplies(station, rates.supplyRate * simDt);
		ship.maintenance.supplies = Math.min(
			ship.maintenance.maxSupplies,
			ship.maintenance.supplies + supplyDelivered,
		);
	}
}

function tickColonyServices(
	ship: ShipEntry,
	simTime: number,
	simDt: number,
	atColony: boolean,
): void {
	if (!atColony) return;

	const dayNow = Math.floor(simTime);
	const dayPrev = Math.floor(simTime - simDt);
	// Cap at 30 iterations to prevent runaway loops at extreme time warp
	const daysCrossed = Math.min(dayNow - dayPrev, 30);
	if (daysCrossed <= 0) return;

	if (daysCrossed < dayNow - dayPrev) {
		deliverColonyFill(ship);
		return;
	}
	for (let day = dayPrev + 1; day <= dayNow; day++) {
		deliverColonyShuttle(ship);
	}
}

function deliverColonyShuttle(ship: ShipEntry): void {
	const station = ship.stationTarget ?? ship.hostPlanetName;
	if (ship.action.type !== "refuel") {
		const fuelNeeded = ship.fuelCapacityKg - ship.fuelKg;
		if (fuelNeeded > 0) {
			const fuelPerShuttle = Math.min(ship.fuelCapacityKg * 0.25, fuelNeeded);
			const deliveredFuel = consumeColonyFuel(station, fuelPerShuttle);
			ship.fuelKg = Math.min(ship.fuelCapacityKg, ship.fuelKg + deliveredFuel);
		}
	}
	if (ship.action.type !== "overhaul" && ship.action.type !== "major-refit") {
		const supplyNeeded = ship.maintenance.maxSupplies - ship.maintenance.supplies;
		if (supplyNeeded > 0) {
			const supplyPerShuttle = Math.min(Math.ceil(ship.maintenance.maxSupplies * 0.25), supplyNeeded);
			const deliveredSupplies = consumeColonySupplies(station, supplyPerShuttle);
			ship.maintenance.supplies = Math.min(
				ship.maintenance.maxSupplies,
				ship.maintenance.supplies + deliveredSupplies,
			);
		}
	}
}

function deliverColonyFill(ship: ShipEntry): void {
	const station = ship.stationTarget ?? ship.hostPlanetName;
	if (ship.action.type !== "refuel") {
		const deliveredFuel = consumeColonyFuel(station, ship.fuelCapacityKg - ship.fuelKg);
		ship.fuelKg = Math.min(ship.fuelCapacityKg, ship.fuelKg + deliveredFuel);
	}
	if (ship.action.type !== "overhaul" && ship.action.type !== "major-refit") {
		const deliveredSupplies = consumeColonySupplies(
			station,
			ship.maintenance.maxSupplies - ship.maintenance.supplies,
		);
		ship.maintenance.supplies = Math.min(
			ship.maintenance.maxSupplies,
			ship.maintenance.supplies + deliveredSupplies,
		);
	}
}

function tickMaintenanceAge(ship: ShipEntry, simDt: number, atColony: boolean): void {
	ship.maintenance.totalAge += simDt; // lifetime clock always ticks
	ship.maintenance.hullWearSavedDays =
		(ship.maintenance.hullWearSavedDays ?? 0) + simDt * resolveCommander(ship).skills.engineering;
	if (!atColony) {
		ship.maintenance.age += simDt; // deployment clock pauses at colony
	}
}

function tickFuelConsumption(ship: ShipEntry, simDt: number, atColony: boolean): void {
	if (ship.shipState === "orbiting") {
		const use = getStationFuelUse(
			ship,
			simDt,
			atColony || ship.action.type === "refuel",
			ship.action.type !== null,
		);
		ship.fuelKg = fuelAfterStation(ship.fuelKg, use);
	} else if (ship.transferTimeDays > 0) {
		// Transfer budgets include both engine burn and any cryo boil-off.
		const fuelPerDay = ship.transferFuelTotal / ship.transferTimeDays;
		ship.fuelKg = Math.max(0, ship.fuelKg - fuelPerDay * simDt);
	}
}

function malfunctionGuidance(hull: number): string {
	if (hull <= 0) return "Ship destroyed";
	if (hull < 25) return "Critical hull: service at the nearest port";
	if (hull < 50) return "Severe damage: plan an overhaul";
	return "Monitor hull and maintenance supplies";
}

function applyMalfunction(ship: ShipEntry, rng: () => number): void {
	const exhausted = ship.maintenance.supplies <= 0;
	const multiplier = resolveOperationalProfile(ship)?.malfDamageMultiplier ?? 1;
	const armor =
		ship.designStats?.armorHp ?? state.shipDesigns.get(ship.designId ?? "")?.armorHp ?? 0;
	const rawDamage = Math.max(1, (exhausted ? 12 : 3 + Math.floor(rng() * 10)) * multiplier);
	const damage = Math.min(
		ship.maintenance.hullIntegrity,
		rawDamage - Math.min(rawDamage - 1, armor / 10),
	);
	ship.maintenance.hullIntegrity -= damage;
	ship.maintenance.supplies = Math.max(0, ship.maintenance.supplies - damage);
	learnFromMalfunction(ship);
	const hull = ship.maintenance.hullIntegrity;
	const cause = exhausted ? "maintenance supply exhaustion" : "equipment failure";
	addCoalescedNotification(
		"malfunction",
		`${ship.data.name}: ${cause}; ${damage.toFixed(1)} hull damage, ${hull.toFixed(1)}% hull. ${malfunctionGuidance(hull)}.`,
		{
			shipName: ship.data.name,
			cause,
			severity: hull < 25 ? "critical" : "warning",
		},
	);
	if (hull <= 0) recordShipLoss(ship, cause);
}

function tickMalfunctionCheck(ship: ShipEntry, priorAge: number): void {
	if (ship.shipState !== "transferring") return;

	const profile = resolveOperationalProfile(ship);
	const risk = (profile?.malfunctionMultiplier ?? 1) * (profile?.transitMalfunctionMultiplier ?? 1);
	const checkIndex = Math.floor(ship.maintenance.age / MALFUNCTION_INTERVAL);
	const prevCheckIndex = Math.floor(priorAge / MALFUNCTION_INTERVAL);
	const commander = resolveCommander(ship);
	const nameHash = ship.data.name.split("").reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 0);
	// Fire once per 30-day interval crossed, even if multiple intervals skipped at high warp
	let currentCheck = prevCheckIndex;
	while (currentCheck < checkIndex && !ship.status) {
		currentCheck++;
		const intervalAge = currentCheck * MALFUNCTION_INTERVAL;
		const rng = seededRandom((nameHash ^ Math.floor(intervalAge)) >>> 0);
		const failChance = bathtubFailRate(
			ship.maintenance.age,
			ship.maintenance.hullIntegrity,
			shipUsesCrewMorale(ship) ? ship.crew.morale : 50,
			commander.experience,
			commander.skills.engineering,
			risk,
		);
		if (rng() < failChance) applyMalfunction(ship, rng);
	}
}

function tickRoutineMaintenance(ship: ShipEntry, simDt: number): void {
	if (ship.shipState !== "orbiting") return;
	const ceiling = getShipHullCeiling(ship);
	if (ship.crew.count !== 0 && ship.action.type === null) {
		const moraleFactor = shipUsesCrewMorale(ship) ? ship.crew.morale / 100 : 1;
		ship.maintenance.hullIntegrity = Math.min(
			ceiling,
			ship.maintenance.hullIntegrity + ROUTINE_MAINT_RATE * moraleFactor * simDt,
		);
	}
	tickNanomatrixRepair(ship, simDt, ceiling);
}

function tickNanomatrixRepair(ship: ShipEntry, simDt: number, ceiling: number): void {
	const profile = resolveOperationalProfile(ship);
	if (!profile?.selfRepairPctPerDay || !profile.hasRepairPower || ship.fuelKg <= 0) return;
	const fuelPerDay =
		Math.max(1, profile.reactorFuelKgPerDay) / Math.max(0.01, state.fuelBurnMultiplier);
	const rate = (profile.selfRepairPctPerDay * state.depotQuality) / state.repairMultiplier;
	const heal = Math.min(
		ceiling - ship.maintenance.hullIntegrity,
		rate * simDt,
		(ship.fuelKg * rate) / fuelPerDay,
	);
	if (heal <= 0) return;
	ship.maintenance.hullIntegrity += heal;
	ship.fuelKg -= (heal * fuelPerDay) / rate;
}

function recordShipLoss(ship: ShipEntry, cause: string): void {
	if (ship.status) return;
	const name = ship.data.name;
	const station = ship.stationTarget ?? ship.hostPlanetName;
	const inTransit = ship.shipState === "transferring";
	const location = inTransit
		? `${ship.transferOrigin ?? station} → ${ship.transferTarget ?? "unknown destination"}`
		: station;
	const rescuePort =
		!inTransit && (state.colonies.get(station)?.population ?? 0) > 0 ? station : null;
	const roster = recordShipLossPersonnel(ship, location, rescuePort);
	ship.status = inTransit ? "lost" : "derelict";
	ship.shipState = "orbiting";
	ship.maintenance.hullIntegrity = 0;
	ship.transferTarget = null;
	ship.transferOrigin = undefined;
	ship.pendingTransfer = null;
	ship.transferStartTime = 0;
	ship.transferTimeDays = 0;
	ship.transferDisplayStart = 0;
	ship.transferDisplayDays = 0;
	ship.transferFuelTotal = 0;
	ship.transferAccelG = undefined;
	ship.action = { type: null, commandId: null, startTime: 0, duration: 0, progress: 0 };
	ship.immediateCommand = null;
	ship.surveyPlan = null;
	ship.missionTransferStepId = null;
	ship.cargoTransfer = undefined;
	const fleet = getShipFleet(ship);
	if (fleet) removeFleetShip(fleet, name, true);
	clearIntent(name);
	state.lostShips.push({
		id: ship.id,
		shipName: name,
		designId: ship.designId,
		day: state.simTime.days,
		location,
		cause,
		status: ship.status,
		...roster,
	});
	addNotification(
		"ship-destroyed",
		`${name} ${inTransit ? "lost" : "derelict"} at ${location}: ${cause}. Commander: ${roster.captainName ?? "Acting crew"}.`,
		{ shipName: name, cause, severity: "critical" },
	);
}

/** An arrival/scan boundary can land partway through a large tick. Spend fuel and wear only until that boundary. */
function shipTickDays(ship: ShipEntry, simDt: number, simTime: number): number {
	const tickStart = simTime - simDt;
	if (ship.shipState === "transferring" && ship.transferTimeDays > 0) {
		const end = ship.transferStartTime + ship.transferTimeDays;
		return Math.max(0, Math.min(simDt, end - tickStart));
	}
	if (ship.action.type === "survey-nearest" && ship.action.duration > 0) {
		const end = ship.action.startTime + ship.action.duration;
		return Math.max(0, Math.min(simDt, end - tickStart));
	}
	return simDt;
}

export function tickShipSimulation(ship: ShipEntry, simDt: number, simTime: number): void {
	if (ship.status) return;
	if (ship.maintenance.hullIntegrity <= 0) {
		recordShipLoss(ship, "hull failure");
		return;
	}
	simDt = shipTickDays(ship, simDt, simTime);
	if (simDt <= 0) return;
	if (
		ship.shipState === "transferring" &&
		(ship.transferAccelG ?? 0) > resolveShipPhysics(ship).accelG
	) {
		ship.maintenance.sprintWearDays = (ship.maintenance.sprintWearDays ?? 0) + 0.6 * simDt;
	}
	const atColony = isAtColony(ship);
	const isOrbiting = ship.shipState === "orbiting";
	const rates = computeSimRates(ship);

	tickMoraleDecay(ship, simDt, simTime, atColony, isOrbiting, rates);
	tickActionRecovery(ship, simDt, isOrbiting, rates);
	tickColonyServices(
		ship,
		simTime,
		simDt,
		isOrbiting && hasStockpile(ship.stationTarget ?? ship.hostPlanetName),
	);
	const priorAge = ship.maintenance.age;
	tickMaintenanceAge(ship, simDt, atColony);
	tickFuelConsumption(ship, simDt, atColony);
	tickMalfunctionCheck(ship, priorAge);
	if (ship.maintenance.hullIntegrity > 0) tickRoutineMaintenance(ship, simDt);
}

// --- Fleet refueling ---
const FLEET_FUEL_THRESHOLD = 50; // ships below this % are candidates
export function tankerTransferRate(ship: ShipEntry): number {
	return 10_000 * (resolveOperationalProfile(ship)?.replenishmentMultiplier ?? 1);
}
const TANKER_RESERVE_FLOOR = 0.15; // keep 15% for return trip
const TANKER_TRIP_FACTOR = 2.5; // outbound, return and safety margin

export function tankerLegBudget(
	tanker: ShipEntry,
	reserveKg = tanker.fuelCapacityKg * TANKER_RESERVE_FLOOR,
): number {
	return (tanker.fuelKg - reserveKg) / TANKER_TRIP_FACTOR;
}

const _refuelTargetCache = new Map<string, { navigation: number; result: Result<string> }>();

/** Estimate round-trip fuel cost for tanker to reach a target ship and return. */
export function tankerRoundTripFuel(
	tanker: ShipEntry,
	tankerHost: BodyEntry,
	targetHost: BodyEntry,
	legBudgetKg = Number.POSITIVE_INFINITY,
): number {
	const distKm = distanceKmBetween(tankerHost, targetHost);
	if (distKm < 1) return 0;
	const physics = resolveShipPhysics(tanker);
	const leg = planTransferLeg(
		distKm,
		{
			...physics,
			accelG: burnAcceleration(physics.accelG, tanker.burnMode),
			fuelCapacityKg: tanker.fuelCapacityKg,
		},
		state.fuelBurnMultiplier,
		legBudgetKg,
	);
	return leg ? leg.totalFuelKg * TANKER_TRIP_FACTOR : Infinity;
}

/** Check if a tanker can afford the round trip to a candidate's host body. */
export function canAffordRoundTrip(
	tanker: ShipEntry,
	tankerHost: BodyEntry | undefined | null,
	targetHost: BodyEntry | undefined | null,
	reserveFloor: number,
): boolean {
	if (!tankerHost || !targetHost) return true;
	const tripFuel = tankerRoundTripFuel(
		tanker,
		tankerHost,
		targetHost,
		tankerLegBudget(tanker, reserveFloor),
	);
	return tripFuel + reserveFloor <= tanker.fuelKg;
}

/** Check if a ship is a valid refuel candidate for the given tanker. */
export function isRefuelCandidate(
	entry: BodyEntry,
	tankerName: string,
	claimed: Set<string>,
): entry is ShipEntry & BodyEntry {
	if (!isShipEntry(entry)) return false;
	if (entry.data.name === tankerName || entry.status || entry.maintenance.hullIntegrity <= 0)
		return false;
	if (entry.shipState === "transferring") return false;
	if (claimed.has(entry.data.name)) return false;
	const fuelPct = (entry.fuelKg / entry.fuelCapacityKg) * 100;
	return fuelPct < FLEET_FUEL_THRESHOLD;
}

export function selectNextRefuelTarget(tanker: ShipEntry): Result<string> {
	const shipName = tanker.data.name;
	const navigation = resolveCommander(tanker).skills.navigation;
	const cached = _refuelTargetCache.get(shipName);
	if (cached?.navigation === navigation) return cached.result;

	const claimed = getClaimedTargets(shipName);
	const [tankerHost] = findBody(tanker.hostPlanetName);
	const reserveFloor = tanker.fuelCapacityKg * TANKER_RESERVE_FLOOR;
	const candidates: { name: string; fuelPct: number }[] = [];

	// Pre-resolve host bodies O(n) once to avoid repeated findBody calls inside the loop
	const hostByShip = new Map<string, BodyEntry>();
	for (const entry of state.bodyMeshes) {
		if (!isShipEntry(entry)) continue;
		const [h, hf] = findBody(entry.hostPlanetName);
		if (hf) hostByShip.set(entry.data.name, h);
	}

	for (const entry of state.bodyMeshes) {
		if (!isRefuelCandidate(entry, shipName, claimed)) continue;
		if (
			!canAffordRoundTrip(tanker, tankerHost, hostByShip.get(entry.data.name) ?? null, reserveFloor)
		)
			continue;
		const fuelPct = (entry.fuelKg / entry.fuelCapacityKg) * 100;
		candidates.push({ name: entry.data.name, fuelPct });
	}

	const result =
		candidates.length === 0
			? err<string>()
			: ok(candidates.sort((a, b) => a.fuelPct - b.fuelPct)[0].name);
	_refuelTargetCache.set(shipName, { navigation, result });
	return result;
}

function tankerDeliveryReserve(ship: ShipEntry): number {
	const floor = ship.fuelCapacityKg * TANKER_RESERVE_FLOOR;
	const [port] = getNearestColonyForShip(ship);
	if (!port || port.data.name === (ship.stationTarget ?? ship.hostPlanetName)) return floor;
	const returnLeg = estimateShipLeg(ship, port, undefined, ship.fuelCapacityKg - floor);
	return floor + (returnLeg?.totalFuelKg ?? Infinity);
}

export function tickTankerTransfer(ship: ShipEntry, simDt: number): boolean {
	const [target, targetFound] = findShip(ship.action.target ?? undefined);
	if (
		!targetFound ||
		target.status ||
		target.maintenance.hullIntegrity <= 0 ||
		(target.stationTarget ?? target.hostPlanetName) !== (ship.stationTarget ?? ship.hostPlanetName) ||
		target.shipState !== "orbiting"
	) {
		return true; // abort -- target moved or departed
	}

	const available = Math.max(0, ship.fuelKg - tankerDeliveryReserve(ship));
	const targetDeficit = target.fuelCapacityKg - target.fuelKg;

	if (available <= 0 || targetDeficit <= 0) {
		return true; // done -- tanker dry or target full
	}

	const transferAmount = Math.min(available, targetDeficit, tankerTransferRate(ship) * simDt);
	ship.fuelKg -= transferAmount;
	target.fuelKg += transferAmount;
	return false;
}

const _surveyTargetCache = new Map<string, Result<string>>();

// Invalidate both caches whenever intents change (claimed targets affect selection results)
onIntentChange(() => {
	_surveyTargetCache.clear();
	_refuelTargetCache.clear();
});

export function invalidateSurveyTargetCache(): void {
	_surveyTargetCache.clear();
}

export function invalidateRefuelTargetCache(): void {
	_refuelTargetCache.clear();
}

export function collectBodyCandidates(
	sx: number,
	sz: number,
	claimed: Set<string>,
	maxSurveyLevel: number,
): SurveyCandidate[] {
	const out: SurveyCandidate[] = [];
	for (const body of state.bodyMeshes) {
		if (isShipEntry(body)) continue;
		if (!isSurveyable(body)) continue;
		if (body.survey.surveyLevel >= maxSurveyLevel) continue;
		if (claimed.has(body.data.name)) continue;
		const bx = body.mesh.position.x;
		const bz = body.mesh.position.z;
		const dx = bx - sx;
		const dz = bz - sz;
		out.push({ name: body.data.name, distSq: dx * dx + dz * dz, x: bx, z: bz });
	}
	return out;
}

export function collectAsteroidCandidates(
	sx: number,
	sz: number,
	claimed: Set<string>,
	maxSurveyLevel: number,
): SurveyCandidate[] {
	const out: SurveyCandidate[] = [];
	for (const beltEntry of state.asteroidBelts) {
		for (const asteroid of beltEntry.asteroids) {
			if (asteroid.survey.surveyLevel >= maxSurveyLevel) continue;
			if (claimed.has(asteroid.designation)) continue;
			const idx = asteroid.beltIndex ?? 0;
			const bx = beltEntry.positions[idx * 3];
			const bz = beltEntry.positions[idx * 3 + 2];
			const dx = bx - sx;
			const dz = bz - sz;
			out.push({ name: asteroid.designation, distSq: dx * dx + dz * dz, x: bx, z: bz });
		}
	}
	return out;
}

export function selectNextSurveyTarget(ship: ShipEntry): Result<string> {
	const shipName = ship.data.name;
	const maxLevel = resolveShipSensorLevel(ship);
	const cacheKey = `${shipName}:${maxLevel}`;
	if (_surveyTargetCache.has(cacheKey)) return _surveyTargetCache.get(cacheKey) as Result<string>;

	const sx = ship.mesh.position.x;
	const sz = ship.mesh.position.z;
	const claimed = getClaimedTargets(shipName);
	const candidates = [
		...collectBodyCandidates(sx, sz, claimed, maxLevel),
		...collectAsteroidCandidates(sx, sz, claimed, maxLevel),
	];

	const result =
		candidates.length === 0
			? err<string>()
			: ok(candidates.sort((a, b) => a.distSq - b.distSq)[0].name);
	_surveyTargetCache.set(cacheKey, result);
	return result;
}

export function getUnsurvevedMoonsOfHost(ship: ShipEntry): BodyEntry[] {
	const maxLevel = resolveShipSensorLevel(ship);
	const [host, found] = findBody(ship.hostPlanetName);
	if (!found) return [];
	return host.moons.filter((moon) => isSurveyable(moon) && moon.survey.surveyLevel < maxLevel);
}

// --- Command tree mutation helpers (called by UI layer) ---

export function reorderCommand(ship: ShipEntry, index: number, direction: "up" | "down"): void {
	const entries = ship.commandTree.entries;
	if (direction === "up" && index > 0) {
		const temp = entries[index - 1];
		entries[index - 1] = entries[index];
		entries[index] = temp;
	} else if (direction === "down" && index < entries.length - 1) {
		const temp = entries[index + 1];
		entries[index + 1] = entries[index];
		entries[index] = temp;
	}
}

export function toggleCommand(ship: ShipEntry, index: number): void {
	const entry = ship.commandTree.entries[index];
	if (entry) entry.enabled = !entry.enabled;
}

export function removeCommand(ship: ShipEntry, index: number): void {
	ship.commandTree.entries.splice(index, 1);
}

export function setCommandThreshold(ship: ShipEntry, index: number, value: number): void {
	const entry = ship.commandTree.entries[index];
	if (entry && "threshold" in entry.condition) {
		(entry.condition as { threshold: number }).threshold = value;
	}
}

export function addCommand(ship: ShipEntry, entry: CommandEntry): void {
	ship.commandTree.entries.push(entry);
}

export function setImmediateCommand(ship: ShipEntry, command: CommandType, target?: string): void {
	if (ship.status || ship.maintenance.hullIntegrity <= 0) return;
	ship.immediateCommand = {
		id: `imm-${++state.idCounters.command}`,
		command,
		condition: { type: "always" },
		target: target ?? undefined,
		enabled: true,
		origin: "ship",
	};
}
