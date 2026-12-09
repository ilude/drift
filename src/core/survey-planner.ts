import { AU_TO_KM, quoteTransferLeg } from "../math/ship-physics";
import { canonicalPositionAU } from "../math/transfer";
import type {
	ShipEntry,
	ShipPhysicsState,
	SurveyCandidate,
	SurveyPlan,
	Vector3Like,
} from "../types";
import { isSurveyable } from "../types";
import { getNearestColonyForShip } from "./colonies";
import { computeSafetyMargin } from "./commander";
import { collectSurveyCandidates, surveyOriginAU } from "./commands";
import { findBody } from "./entities";
import { clearIntent, getClaimedTargets, publishIntent } from "./intents";
import {
	getCrewDaysAway,
	resolveCommander,
	resolveCrewDeploymentLimit,
	resolveOperationalProfile,
	resolveShipPhysics,
	shipUsesCrewMorale,
} from "./ship-utils";
import { state } from "./state";

const AVG_SURVEY_DAYS = 10;
const THROTTLE_LEVELS = [1.0, 0.5, 0.25];
const MIN_PLAN_TARGETS = 2;
const CLAIM_LOOKAHEAD = 3;

/** Publish intent claiming only the next CLAIM_LOOKAHEAD targets from the plan. */
function publishPlanClaims(shipName: string, targets: string[]): void {
	if (targets.length === 0) {
		clearIntent(shipName);
		return;
	}
	publishIntent(shipName, {
		type: "survey-plan",
		targets: targets.slice(0, CLAIM_LOOKAHEAD),
		shipName,
	});
}

function separationSquared(a: Vector3Like, b: Vector3Like): number {
	return (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2;
}

function candidateDistKm(a: Vector3Like, b: Vector3Like): number {
	return Math.sqrt(separationSquared(a, b)) * AU_TO_KM;
}

/** Get the morale threshold from the ship's command tree (or default 30). */
function getMoraleThreshold(ship: ShipEntry): number {
	for (const entry of ship.commandTree.entries) {
		if (entry.enabled && entry.condition.type === "morale-below") {
			return entry.condition.threshold;
		}
	}
	return 30;
}

interface TourResult {
	targets: string[];
	totalDays: number;
}

/** Simulate a greedy nearest-neighbor tour at a given acceleration. */
function simulateTour(
	candidates: SurveyCandidate[],
	start: Vector3Like,
	colony: Vector3Like,
	accelG: number,
	fuelBudgetKg: number,
	daysBudget: number,
	physics: ShipPhysicsState & { fuelCapacityKg: number },
	hibernation: boolean,
	opMult: number,
): TourResult {
	const remaining = [...candidates];
	const targets: string[] = [];
	let current = start;
	let fuelUsed = 0;
	let daysUsed = 0;
	let awakeDays = 0;

	while (remaining.length > 0) {
		// Find nearest candidate to current position
		let bestIdx = 0;
		let bestDistSq = Number.POSITIVE_INFINITY;
		for (let i = 0; i < remaining.length; i++) {
			const d2 = separationSquared(remaining[i].position, current);
			if (d2 < bestDistSq) {
				bestDistSq = d2;
				bestIdx = i;
			}
		}

		const next = remaining[bestIdx];
		const hopDistKm = candidateDistKm(current, next.position);
		const remainingFuel = physics.fuelKg - fuelUsed;
		const hopCost = quoteTransferLeg(
			hopDistKm,
			{ ...physics, accelG, fuelKg: remainingFuel },
			opMult,
		);

		// Check return cost from this candidate
		const returnDistKm = candidateDistKm(next.position, colony);
		const returnCost = quoteTransferLeg(
			returnDistKm,
			{ ...physics, accelG, fuelKg: Math.max(0, remainingFuel - hopCost.totalFuelKg) },
			opMult,
		);

		const projectedFuel = fuelUsed + hopCost.totalFuelKg + returnCost.totalFuelKg;
		const projectedDays = awakeDays + (hibernation ? 0 : hopCost.transferDays) + AVG_SURVEY_DAYS;

		if (projectedFuel > fuelBudgetKg) break;
		if (projectedDays > daysBudget) break;

		targets.push(next.name);
		fuelUsed += hopCost.totalFuelKg;
		daysUsed += hopCost.transferDays + AVG_SURVEY_DAYS;
		awakeDays = projectedDays;
		current = next.position;
		remaining.splice(bestIdx, 1);
	}

	return { targets, totalDays: daysUsed };
}

/** Compute total tour distance for a sequence of candidate names. */
function tourDistance(names: string[], candidates: SurveyCandidate[]): number {
	const byName = new Map(candidates.map((c) => [c.name, c]));
	let total = 0;
	for (let i = 0; i + 1 < names.length; i++) {
		const a = byName.get(names[i]);
		const b = byName.get(names[i + 1]);
		if (a && b) total += candidateDistKm(a.position, b.position);
	}
	return total;
}

/** 2-opt local search: try reversing each sub-segment and keep improvements. */
function twoOptImprove(targets: string[], candidates: SurveyCandidate[]): string[] {
	let best = targets.slice();
	let improved = true;
	while (improved) {
		improved = false;
		for (let i = 1; i < best.length - 1; i++) {
			for (let j = i + 1; j < best.length; j++) {
				const candidate = [
					...best.slice(0, i),
					...best.slice(i, j + 1).reverse(),
					...best.slice(j + 1),
				];
				if (tourDistance(candidate, candidates) < tourDistance(best, candidates)) {
					best = candidate;
					improved = true;
				}
			}
		}
	}
	return best;
}

/** Pick the best tour from candidates across throttle levels. */
function selectBestTour(
	tours: Array<{ tour: TourResult; accelG: number }>,
): { targets: string[]; accelG: number } | null {
	let bestTour: TourResult | null = null;
	let bestAccelG = 0;
	for (const { tour, accelG } of tours) {
		if (
			!bestTour ||
			tour.targets.length > bestTour.targets.length ||
			(tour.targets.length === bestTour.targets.length && tour.totalDays < bestTour.totalDays)
		) {
			bestTour = tour;
			bestAccelG = accelG;
		}
	}
	if (!bestTour) return null;
	return { targets: bestTour.targets, accelG: bestAccelG };
}

/** Compute return fuel cost from the last plan target back to colony. */
function computeReturnFuelKg(
	targets: string[],
	candidates: SurveyCandidate[],
	colony: Vector3Like,
	accelG: number,
	physics: ShipPhysicsState & { fuelCapacityKg: number },
	opMult: number,
): number {
	if (targets.length === 0) return 0;
	const lastTarget = candidates.find((c) => c.name === targets[targets.length - 1]);
	if (!lastTarget) return 0;
	const returnDist = candidateDistKm(lastTarget.position, colony);
	const returnCost = quoteTransferLeg(returnDist, { ...physics, accelG }, opMult);
	return returnCost.totalFuelKg;
}

/**
 * Compute a survey mission plan for a ship departing a colony.
 * Returns null if fewer than 2 candidates or commander judgment too low.
 */
export function computeSurveyPlan(ship: ShipEntry): SurveyPlan | null {
	if (resolveCommander(ship).initiative < 0.15) return null;

	const candidates = collectSurveyCandidates(ship);
	if (candidates.length < MIN_PLAN_TARGETS) return null;

	const [colony, colonyFound] = getNearestColonyForShip(ship);
	if (!colonyFound) return null;
	const [colonyBody, colonyBodyFound] = findBody(colony.data.name);
	if (!colonyBodyFound) return null;

	const homePosition = canonicalPositionAU(colonyBody);
	const origin = surveyOriginAU(ship);

	const physics = resolveShipPhysics(ship);
	const opMult = state.fuelBurnMultiplier;
	// Safety margin: cautious commanders want larger margins
	const margin = computeSafetyMargin(resolveCommander(ship).caution); // 1.3x–2.0x

	// Days budget: time until morale drops to threshold
	const moraleThreshold = getMoraleThreshold(ship);
	const daysSinceLeave = getCrewDaysAway(ship, state.simTime.days);
	const daysBudget = shipUsesCrewMorale(ship)
		? estimateDaysBudget(daysSinceLeave, resolveCrewDeploymentLimit(ship), moraleThreshold)
		: Infinity;
	const hibernation = !!resolveOperationalProfile(ship)?.hibernation;

	const physicsParams = {
		...physics,
		fuelCapacityKg: ship.fuelCapacityKg,
	};

	const tours = THROTTLE_LEVELS.map((fraction) => {
		const accelG = Math.min(physics.accelG, physics.crewGCap ?? Infinity) * fraction;
		return {
			tour: simulateTour(
				candidates,
				origin,
				homePosition,
				accelG,
				ship.fuelKg / margin,
				daysBudget,
				physicsParams,
				hibernation,
				opMult,
			),
			accelG,
		};
	});

	const best = selectBestTour(tours);
	if (!best || best.targets.length < MIN_PLAN_TARGETS) return null;

	if (best.targets.length >= 4) {
		best.targets = twoOptImprove(best.targets, candidates);
	}

	const returnFuelKg = computeReturnFuelKg(
		best.targets,
		candidates,
		homePosition,
		best.accelG,
		physicsParams,
		opMult,
	);

	const plan: SurveyPlan = { targets: best.targets, accelG: best.accelG, returnFuelKg };

	// Publish flight plan intent claiming only the next CLAIM_LOOKAHEAD targets
	publishPlanClaims(ship.data.name, plan.targets);

	return plan;
}

/** Estimate days until morale drops to a threshold. */
function estimateDaysBudget(
	daysSinceLeave: number,
	deploymentLimit: number,
	moraleThreshold: number,
): number {
	// morale = 100 * (limit / daysSinceLeave)^1.5 when > limit
	// Solve for days where morale = threshold:
	// threshold = 100 * (limit / days)^1.5
	// days = limit / (threshold/100)^(2/3)
	if (moraleThreshold <= 0) return 365 * 10; // effectively unlimited
	const daysAtThreshold = deploymentLimit / (moraleThreshold / 100) ** (2 / 3);
	return Math.max(0, daysAtThreshold - daysSinceLeave);
}

/**
 * Pop the next valid target from the ship's survey plan.
 * Skips targets that are already surveyed or claimed by other ships.
 * Returns null (and clears the plan) when all targets are consumed.
 */
export function advanceSurveyPlan(ship: ShipEntry): string | null {
	if (!ship.surveyPlan) return null;

	const claimed = getClaimedTargets(ship.data.name);

	while (ship.surveyPlan.targets.length > 0) {
		const target = ship.surveyPlan.targets.shift();
		if (!target) break;

		// Skip if already surveyed
		const [body, bodyFound] = findBody(target);
		if (bodyFound && isSurveyable(body) && body.survey.surveyLevel > 0) continue;
		// Skip if claimed by another ship
		if (claimed.has(target)) continue;

		// Update the flight plan intent with remaining targets (lookahead window)
		publishPlanClaims(ship.data.name, ship.surveyPlan.targets);
		return target;
	}

	// Plan exhausted — try recomputing from current position
	ship.surveyPlan = null;
	const newPlan = computeSurveyPlan(ship);
	if (newPlan && newPlan.targets.length > 0) {
		ship.surveyPlan = newPlan;
		const target = ship.surveyPlan.targets.shift();
		if (target) {
			publishPlanClaims(ship.data.name, ship.surveyPlan.targets);
			return target;
		}
	}
	return null;
}

/** Clear a ship's survey plan and release claimed targets. */
export function clearSurveyPlan(ship: ShipEntry): void {
	if (!ship.surveyPlan) return;
	ship.surveyPlan = null;
	clearIntent(ship.data.name);
}
