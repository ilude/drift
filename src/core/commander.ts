// Commander: the human judgment layer on top of mechanical standing orders.
// The command tree (commands.ts) is the "dumb computer" — it evaluates rules top-to-bottom.
// The commander interprets those rules, applying experience and judgment to override them
// when the situation calls for it. The result is passed to the ship's crew to execute.

import { burnAcceleration, quoteTransferLeg } from "../math/ship-physics";
import { distanceKmBetween } from "../math/transfer";
import type { CommandCondition, CommandResult, Result, ShipEntry } from "../types";
import { isSurveyable } from "../types";
import { getMissionTransferTarget } from "./cargo";
import {
	canGrantShoreLeave,
	canRefuel,
	colonyOffersService,
	getNearestColonyForShip,
} from "./colonies";
import {
	checkCondition,
	commandToResult,
	evaluateCommandTree,
	getShipHullCeiling,
	isExecutableOrder,
} from "./commands";
import { findBody } from "./entities";
import { getFleetDirective } from "./fleets";
import { isTankerInboundFor } from "./intents";
import { recordOfficerService, recordPersonnelHistory } from "./personnel";
import { err, ok } from "./result";
import {
	resolveAssignedCaptain,
	resolveCommander,
	resolveShipPhysics,
	resolveShipSensorLevel,
	shipUsesCrewMorale,
} from "./ship-utils";
import { getDepartureWeatherHold } from "./site-profiles";
import { state } from "./state";
import { computeSurveyPlan } from "./survey-planner";

export function isAtColony(ship: ShipEntry): boolean {
	return (
		ship.shipState === "orbiting" && canGrantShoreLeave(ship.stationTarget ?? ship.hostPlanetName)
	);
}

// --- Judgment constants ---

const PREEMPTIVE_BUFFER = 0.3;

/** Safety margin for fuel planning: low-caution commanders cut it close, high-caution want more buffer. */
export function computeSafetyMargin(caution: number): number {
	return 1.3 + 0.7 * Math.max(0, Math.min(1, caution));
}
const MALFUNCTION_LEARNING_RATE = 0.08;
const EMERGENCY_RETURN_LEARNING_RATE = 0.05;
const JUDGMENT_CAP = 0.9;

// Critical thresholds below which no commander would defer maintenance
const CRITICAL_HULL = 10;
const CRITICAL_FUEL_PCT = 5;
const CRITICAL_SUPPLIES = 5;

// --- Judgment helpers ---

function checkConditionWithThreshold(
	type: Exclude<CommandCondition["type"], "always">,
	threshold: number,
	ship: ShipEntry,
): boolean {
	switch (type) {
		case "fuel-below":
			return (ship.fuelKg / ship.fuelCapacityKg) * 100 < threshold;
		case "morale-below":
			return shipUsesCrewMorale(ship) && ship.crew.morale < threshold;
		case "hull-below":
			return ship.maintenance.hullIntegrity < threshold;
		case "supplies-below":
			return (ship.maintenance.supplies / ship.maintenance.maxSupplies) * 100 < threshold;
	}
}

// --- Scored decision system ---

interface ScoredAction {
	action: CommandResult;
	score: number;
	safety?: boolean;
}

// --- Judgment overrides ---

// "Service before departing colony" — raise maintenance thresholds when about to leave,
// so the ship tops off proactively instead of discovering the problem mid-mission.
export function checkPreemptiveService(
	ship: ShipEntry,
	pendingResult: CommandResult,
): CommandResult | null {
	// Only intercept departure actions
	if (pendingResult.action !== "survey" && pendingResult.action !== "transfer") {
		return null;
	}
	// Only applies when at a colony (where servicing is possible)
	if (ship.shipState !== "orbiting") {
		return null;
	}

	const j = resolveCommander(ship).caution;

	for (const entry of ship.commandTree.entries) {
		if (!isExecutableOrder(ship, entry)) continue;
		const cond = entry.condition;
		const result = commandToResult(entry.command, entry.target);
		if (
			cond.type === "always" ||
			!colonyOffersService(ship.stationTarget ?? ship.hostPlanetName, result?.action)
		)
			continue;

		// Raise threshold based on commander caution
		let effective = cond.threshold + (100 - cond.threshold) * j * PREEMPTIVE_BUFFER;
		// Cap hull threshold at hull ceiling — can't demand more than the ship can achieve
		if (cond.type === "hull-below") {
			const ceiling = getShipHullCeiling(ship);
			effective = Math.min(effective, ceiling);
		}
		if (checkConditionWithThreshold(cond.type, effective, ship)) {
			return result;
		}
	}
	return null;
}

function getConditionMetrics(
	ship: ShipEntry,
	type: Exclude<CommandCondition["type"], "always">,
): { current: number; critical: number } {
	switch (type) {
		case "fuel-below":
			return { current: (ship.fuelKg / ship.fuelCapacityKg) * 100, critical: CRITICAL_FUEL_PCT };
		case "hull-below":
			return { current: ship.maintenance.hullIntegrity, critical: CRITICAL_HULL };
		case "supplies-below":
			return {
				current: (ship.maintenance.supplies / ship.maintenance.maxSupplies) * 100,
				critical: CRITICAL_SUPPLIES,
			};
		case "morale-below":
			// Morale is never critical enough to abort a survey -- crew can tough it out
			return { current: ship.crew.morale, critical: 5 };
	}
}

function isMaintenanceAction(action: CommandResult["action"] | undefined): boolean {
	return (
		action === "refuel" ||
		action === "overhaul" ||
		action === "major-refit" ||
		action === "shore-leave"
	);
}

// "Hold for inbound tanker" — if a tanker has been dispatched to refuel this ship,
// hold orbit instead of departing. The tanker's intent is cleared when it finishes.
export function checkHoldForTanker(ship: ShipEntry, result: CommandResult): CommandResult | null {
	// Only intercept departure actions (survey or transfer)
	if (result.action !== "survey" && result.action !== "transfer") return null;
	if (isTankerInboundFor(ship.data.name)) return { action: "idle" };
	return null;
}

export function checkHoldForFlare(ship: ShipEntry, result: CommandResult): CommandResult | null {
	if (result.action !== "survey" && result.action !== "transfer") return null;
	return getDepartureWeatherHold(ship, result.target)
		? { action: "idle", holdReason: "solar-flare" }
		: null;
}

function hasUnsurvedWorkAtHost(hostName: string, maxSurveyLevel: number): boolean {
	const [host, hostFound] = findBody(hostName);
	if (!hostFound) return false;
	if (isSurveyable(host) && host.survey.surveyLevel < maxSurveyLevel) return true;
	return host.moons?.some((m) => isSurveyable(m) && m.survey.surveyLevel < maxSurveyLevel) ?? false;
}

// "Finish the job before heading home" — defer maintenance when already at an unsurveyed
// body (or one with unsurveyed moons), if the commander judges it safe enough to finish first.
function checkDeferMaintenance(
	ship: ShipEntry,
	pendingResult: CommandResult,
): CommandResult | null {
	// Only intercept maintenance actions
	if (!isMaintenanceAction(pendingResult.action)) return null;
	// Only applies while orbiting (not mid-transfer)
	if (ship.shipState !== "orbiting") return null;
	// Only applies at non-colony locations (at a colony, just do the maintenance)
	if (colonyOffersService(ship.stationTarget ?? ship.hostPlanetName, pendingResult.action))
		return null;
	const maxLevel = resolveShipSensorLevel(ship);
	if (!hasUnsurvedWorkAtHost(ship.hostPlanetName, maxLevel)) return null;

	const j = resolveCommander(ship).initiative;
	// Low-initiative commanders don't defer -- they follow orders literally
	if (j < 0.2) return null;

	for (const entry of ship.commandTree.entries) {
		if (!isExecutableOrder(ship, entry)) continue;
		const cond = entry.condition;
		if (cond.type === "always") continue;

		if (!checkCondition(cond, ship)) continue;

		// This condition fired -- would the commander defer it?
		const { current, critical } = getConditionMetrics(ship, cond.type);

		// Commander's personal floor: interpolate from threshold down toward critical
		const personalFloor = critical + (cond.threshold - critical) * (1 - j);
		if (current < personalFloor) {
			// Too risky even for this commander -- don't defer
			return null;
		}
	}

	// All firing conditions are above the commander's personal floor -- defer and survey
	return { action: "survey" };
}

// "Keep surveying while fuel allows" — when the command tree says refuel but the ship
// has enough fuel to return home, continue surveying nearby targets instead of heading
// back immediately. The commander estimates return fuel cost and only triggers return
// when fuel is genuinely needed for the trip home.
function estimateReturnFuelKg(ship: ShipEntry): number | null {
	const [colony, colonyFound] = getNearestColonyForShip(ship);
	if (!colonyFound) return null;
	const [host, hostFound] = findBody(ship.hostPlanetName);
	if (!hostFound) return null;
	const distKm = distanceKmBetween(host, colony);
	if (distKm < 1) return 0;
	const physics = resolveShipPhysics(ship);
	const cost = quoteTransferLeg(
		distKm,
		{
			...physics,
			accelG: burnAcceleration(physics.accelG, ship.burnMode),
			fuelCapacityKg: ship.fuelCapacityKg,
		},
		state.fuelBurnMultiplier,
	);
	return cost.totalFuelKg;
}

/** Pure decision: should this ship defer refueling based on fuel margin? */
export function shouldDeferRefueling(
	currentFuel: number,
	returnCostEstimate: number,
	caution: number,
): boolean {
	const margin = computeSafetyMargin(caution);
	return currentFuel > returnCostEstimate * margin;
}

/** Pure scoring: compute how confident we are about deferring refueling. */
export function computeRefuelDeferralScore(
	fuelAvailable: number,
	returnCostEstimate: number,
	safetyMargin: number,
): number {
	if (returnCostEstimate === 0) return 0.6;
	const fuelMargin = fuelAvailable / (returnCostEstimate * safetyMargin);
	return 0.5 + 0.35 * Math.min(1, fuelMargin - 1);
}

function checkDeferRefuel(ship: ShipEntry, pendingResult: CommandResult): CommandResult | null {
	if (pendingResult.action !== "refuel") return null;
	if (ship.shipState !== "orbiting") return null;
	if (canRefuel(ship.stationTarget ?? ship.hostPlanetName)) return null;

	if (resolveCommander(ship).initiative < 0.2) return null;

	const returnCost = estimateReturnFuelKg(ship);
	if (returnCost == null) return null;

	if (!shouldDeferRefueling(ship.fuelKg, returnCost, resolveCommander(ship).caution)) return null;

	const maxLevel = resolveShipSensorLevel(ship);
	if (!hasUnsurvedWorkAtHost(ship.hostPlanetName, maxLevel)) return null;

	return { action: "survey" };
}

// --- Score wrappers ---

function scorePreemptiveService(ship: ShipEntry, base: CommandResult): ScoredAction | null {
	const action = checkPreemptiveService(ship, base);
	if (!action) return null;
	return { action, score: 0.7, safety: true };
}

function scoreHoldForTanker(ship: ShipEntry, base: CommandResult): ScoredAction | null {
	const action = checkHoldForTanker(ship, base);
	if (!action) return null;
	return { action, score: 0.85, safety: true };
}

function scoreDeferRefuel(ship: ShipEntry, base: CommandResult): ScoredAction | null {
	const action = checkDeferRefuel(ship, base);
	if (!action) return null;
	const returnCost = estimateReturnFuelKg(ship);
	if (returnCost == null) return { action, score: 0.6 };
	const margin = computeSafetyMargin(resolveCommander(ship).caution);
	const score = computeRefuelDeferralScore(ship.fuelKg, returnCost, margin);
	return { action, score };
}

function scoreDeferMaintenance(ship: ShipEntry, base: CommandResult): ScoredAction | null {
	const action = checkDeferMaintenance(ship, base);
	if (!action) return null;
	return { action, score: 0.6 };
}

function scoreDecision(ship: ShipEntry, result: CommandResult): ScoredAction {
	const hold = checkHoldForFlare(ship, result);
	if (hold) return { action: hold, score: 0.85, safety: true };
	const candidates: ScoredAction[] = [{ action: result, score: 0.5 }];
	for (const scorer of [
		scorePreemptiveService,
		scoreHoldForTanker,
		scoreDeferRefuel,
		scoreDeferMaintenance,
	]) {
		const scored = scorer(ship, result);
		if (scored) candidates.push(scored);
	}
	return candidates.reduce((a, b) => (a.score >= b.score ? a : b));
}

type Directive =
	| { source: "physical" }
	| { source: "mission" }
	| { source: "fleet"; command: CommandResult }
	| { source: "immediate" | "safety" | "standing"; command: CommandResult };

interface DirectiveOrders {
	safety?: CommandResult | null;
	fleet?: CommandResult | null;
	standing?: CommandResult | null;
}

/** Resolve priority without mutating commands, missions, or the ship. */
export function resolveShipDirective(ship: ShipEntry, orders: DirectiveOrders): Directive {
	if (
		ship.shipState !== "orbiting" ||
		(ship.action.type && ship.action.type !== "idle") ||
		ship.maintenance.hullIntegrity <= 0
	)
		return { source: "physical" };
	const immediate = ship.immediateCommand;
	if (immediate && isExecutableOrder(ship, immediate)) {
		const command = commandToResult(immediate.command, immediate.target);
		const hold = checkHoldForFlare(ship, command);
		return hold ? { source: "safety", command: hold } : { source: "immediate", command };
	}
	if (orders.safety) return { source: "safety", command: orders.safety };
	const fleet = orders.fleet ?? getFleetDirective(ship);
	if (fleet) return { source: "fleet", command: fleet };
	if (ship.missionOrders[ship.missionOrderIndex]) return { source: "mission" };
	return { source: "standing", command: orders.standing ?? { action: "idle" } };
}

export function getCommanderOrders(ship: ShipEntry): DirectiveOrders {
	const [standing] = evaluateCommandTree(ship, false);
	const fleet = getFleetDirective(ship);
	const step = ship.missionOrders[ship.missionOrderIndex];
	if (!step && !fleet) {
		if (!standing) return {};
		const decision = scoreDecision(ship, standing);
		return decision.safety ? { safety: decision.action, standing } : { standing: decision.action };
	}

	// Conditional service orders represent explicit safety thresholds; an
	// unconditional service/transfer standing order is not a safety override.
	const safetyEntry = ship.commandTree.entries.find(
		(entry) =>
			isExecutableOrder(ship, entry) &&
			entry.condition.type !== "always" &&
			isMaintenanceAction(commandToResult(entry.command, entry.target)?.action) &&
			checkCondition(entry.condition, ship),
	);
	if (safetyEntry) {
		const service = scoreDecision(
			ship,
			commandToResult(safetyEntry.command, safetyEntry.target),
		).action;
		if (isMaintenanceAction(service.action)) return { safety: service, standing, fleet };
	}
	const missionTarget = getMissionTransferTarget(ship);
	const departure: CommandResult | null =
		fleet ?? (missionTarget ? { action: "transfer", target: missionTarget } : null);
	return {
		safety:
			departure && (checkHoldForTanker(ship, departure) ?? checkPreemptiveService(ship, departure)),
		fleet,
		standing,
	};
}

export function commanderDecide(ship: ShipEntry): Result<CommandResult> {
	const [result, found] = evaluateCommandTree(ship);
	if (!found) return err();
	const immediate = ship.immediateCommand;
	const best =
		immediate && isExecutableOrder(ship, immediate)
			? (checkHoldForFlare(ship, result) ?? result)
			: scoreDecision(ship, result).action;
	prepareCommanderAction(ship, best);
	return ok(best);
}

export function prepareCommanderAction(ship: ShipEntry, command: CommandResult): void {
	if (command.action === "survey" && isAtColony(ship) && !ship.surveyPlan) {
		ship.surveyPlan = computeSurveyPlan(ship);
	}
}

// --- Learning ---

function learnCaution(ship: ShipEntry, rate: number, event: string): void {
	const captain = resolveAssignedCaptain(ship);
	if (!captain) return;
	captain.caution = Math.max(
		captain.caution,
		Math.min(JUDGMENT_CAP, captain.caution + rate * (1 - captain.caution)),
	);
	recordPersonnelHistory(captain, event);
}

export function learnFromMalfunction(ship: ShipEntry): void {
	learnCaution(ship, MALFUNCTION_LEARNING_RATE, `Malfunction aboard ${ship.data.name}`);
}

export function learnFromEmergencyReturn(ship: ShipEntry): void {
	learnCaution(ship, EMERGENCY_RETURN_LEARNING_RATE, `Emergency return aboard ${ship.data.name}`);
}

export function incrementExperience(ship: ShipEntry): void {
	const captain = resolveAssignedCaptain(ship);
	if (captain) recordOfficerService(captain);
}
