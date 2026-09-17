import {
	DIST_SCALE,
	inclinedPosition,
	keplerRadius,
	meanToTrue,
	orbitToWorld,
} from "../math/orbit";
import {
	brachistochroneDeltaVKm,
	computeTotalFuelCost,
	findAffordableAccelG,
	G_ACCEL,
} from "../math/ship-physics";
import { bodyAUFromPosition, physicalDistanceKm, physicalPositionAU } from "../math/transfer";
import type { BodyEntry, ShipEntry, Vector3Like } from "../types";
import { isCometEntry, isShipEntry } from "../types";
import { findAsteroidEntity, findBody, findByMesh } from "./entities";
import { resolveShipPhysics } from "./ship-utils";
import { gameLog, state } from "./state";

// Station-keeping drift speed (~1 rotation/year, visual only)
const SHIP_LOCAL_SPEED = (Math.PI * 2) / 365;

// --- Visual commit hook (set by rendering layer at startup) ---

type VisualCommitFn = (
	entry: ShipEntry,
	targetEntry: BodyEntry,
	gameDays: number,
	targetName: string,
	targetPosition?: Vector3Like,
) => void;

type StatusFn = (msg: string) => void;

type AsteroidProxyFn = (
	asteroid: import("../types").AsteroidInfo,
	beltEntry: import("../types").AsteroidBeltEntry,
) => BodyEntry;

let _visualCommit: VisualCommitFn | null = null;
let _showStatus: StatusFn | null = null;
let _asteroidProxy: AsteroidProxyFn | null = null;

export function setTransferHooks(
	commit: VisualCommitFn,
	showStatus: StatusFn,
	proxy: AsteroidProxyFn,
): void {
	_visualCommit = commit;
	_showStatus = showStatus;
	_asteroidProxy = proxy;
}

/** Convert a rendered world position back to an AU position without using visual scale. */
function physicalPositionFromWorld(position: Vector3Like): ReturnType<typeof physicalPositionAU> {
	const worldRadius = Math.hypot(position.x, position.y, position.z);
	if (worldRadius === 0) return { xAU: 0, yAU: 0, zAU: 0 };
	const radiusAU = (worldRadius / DIST_SCALE) ** 2;
	return physicalPositionAU(
		radiusAU,
		Math.atan2(position.z, position.x),
		Math.asin(Math.max(-1, Math.min(1, position.y / worldRadius))),
	);
}

/** Return the physical AU position represented by an entity at a future time. */
function physicalPositionAt(
	entry: BodyEntry,
	daysFromNow = 0,
): ReturnType<typeof physicalPositionAU> {
	if (isShipEntry(entry)) return physicalPositionFromWorld(entry.mesh.position);
	if (entry.asteroidOrbit) {
		const orbit = entry.asteroidOrbit;
		const angle = orbit.angle + orbit.speed * daysFromNow;
		const radiusAU = (orbit.radiusWorld / DIST_SCALE) ** 2;
		const position = inclinedPosition(
			Math.cos(angle) * radiusAU,
			Math.sin(angle) * radiusAU,
			orbit.cosNode,
			orbit.sinNode,
			orbit.cosInc,
			orbit.sinInc,
		);
		return { xAU: position.x, yAU: position.y, zAU: position.z };
	}
	if (isCometEntry(entry)) {
		const theta = meanToTrue(entry.angle + entry.speed * daysFromNow, entry.data.e);
		const radiusAU = keplerRadius(entry.data.a, entry.data.e, theta);
		const rotated = orbitToWorld(
			radiusAU * Math.cos(theta),
			radiusAU * Math.sin(theta),
			entry.data.incRad,
			entry.data.nodeRad,
			entry.data.periRad,
		);
		return { xAU: rotated.x, yAU: rotated.y, zAU: rotated.z };
	}

	if (entry.isMoon && entry.parentMesh) {
		const parent = findByMesh(entry.parentMesh);
		if (parent) {
			const parentPosition = physicalPositionAt(parent, daysFromNow);
			const eccentricity = (entry.data as { e?: number }).e ?? 0;
			const theta = meanToTrue(entry.angle + entry.speed * daysFromNow, eccentricity);
			const radiusAU = keplerRadius(entry.data.distance, eccentricity, theta);
			return {
				xAU: parentPosition.xAU + radiusAU * Math.cos(theta),
				yAU: parentPosition.yAU,
				zAU: parentPosition.zAU + radiusAU * Math.sin(theta),
			};
		}
	}

	if (entry.data.distance > 0 && entry.angle !== undefined) {
		const eccentricity = (entry.data as { e?: number }).e ?? 0;
		const theta = meanToTrue(entry.angle + entry.speed * daysFromNow, eccentricity);
		return physicalPositionAU(keplerRadius(entry.data.distance, eccentricity, theta), theta);
	}

	return physicalPositionFromWorld(entry.mesh.position);
}

/** Physical straight-line distance, optionally predicting the second body forward. */
export function physicalDistanceBetween(a: BodyEntry, b: BodyEntry, daysFromNow = 0): number {
	return physicalDistanceKm(physicalPositionAt(a), physicalPositionAt(b, daysFromNow));
}

function worldPositionFromPhysical(position: ReturnType<typeof physicalPositionAU>): Vector3Like {
	const radiusAU = Math.hypot(position.xAU, position.yAU, position.zAU);
	if (radiusAU === 0) return { x: 0, y: 0, z: 0 };
	const worldRadius = Math.sqrt(radiusAU) * DIST_SCALE;
	const scale = worldRadius / radiusAU;
	return {
		x: position.xAU * scale,
		y: position.yAU * scale,
		z: position.zAU * scale,
	};
}

/** Resolve the host body a ship is orbiting (planet or asteroid). */
function resolveHost(hostName: string): BodyEntry | undefined {
	const [hostBody, hostBodyFound] = findBody(hostName);
	if (hostBodyFound) return hostBody;
	const [hit, hitFound] = findAsteroidEntity(hostName);
	if (hitFound && _asteroidProxy) return _asteroidProxy(hit.asteroid, hit.beltEntry);
	return undefined;
}

/** Try to throttle acceleration to fit fuel budget. Returns null if impossible. */
function tryThrottle(
	entry: ShipEntry,
	distKm: number,
	maxAccelG: number,
	ispS: number,
	dryMassKg: number,
	opMult: number,
	fuelMod: number,
): { totalFuelKg: number; transferDays: number; accelG: number } | null {
	const throttled = findAffordableAccelG(
		distKm,
		ispS,
		dryMassKg,
		entry.fuelCapacityKg,
		maxAccelG,
		entry.fuelKg,
		opMult,
		fuelMod,
	);
	if (!throttled) return null;
	return throttled;
}

/**
 * Set sim-layer transfer fields on a ship entry.
 * Called by the rendering layer's commitTransfer before writing spline knots.
 */
export function commitTransferSim(entry: ShipEntry, gameDays: number, targetName: string): void {
	entry.transferStartTime = state.simTime.days;
	entry.transferTimeDays = gameDays;
	// Preserve original timing for UI display (not reset by re-spline)
	if (entry.shipState !== "transferring") {
		entry.transferDisplayStart = state.simTime.days;
		entry.transferDisplayDays = gameDays;
	}
	entry.transferTarget = targetName;
	entry.shipState = "transferring";
	entry.pendingTransfer = null;
	entry.stationTarget = null;
}

/**
 * Complete a transfer at the sim level: update ship state fields to orbiting.
 * Does not touch mesh position or trail geometry — call this before visual cleanup.
 */
export function completeTransferSim(entry: ShipEntry): void {
	const transferTarget = entry.transferTarget ?? "";
	const [target, targetFound] = findBody(transferTarget);

	entry.shipState = "orbiting";
	if (targetFound && target.isMoon && target.parentMesh) {
		const parent = findByMesh(target.parentMesh);
		entry.hostPlanetName = parent ? parent.data.name : transferTarget;
	} else {
		entry.hostPlanetName = transferTarget;
	}
	entry.transferTarget = null;
	entry.transferFuelTotal = 0;
	entry.pendingTransfer = null;
	entry.speed = SHIP_LOCAL_SPEED;
	entry.angle = 0;

	if (targetFound) {
		entry.data.distance = target.data.distance || entry.data.distance;
		entry.orbitA = entry.data.distance;
	} else {
		const [hit, hitFound] = findAsteroidEntity(transferTarget);
		if (hitFound) {
			entry.data.distance = hit.asteroid.au;
			entry.orbitA = hit.asteroid.au;
		}
	}
}

/** Pure calculation: proportionally adjust fuel budget for remaining transfer time. */
export function computeAdjustedFuelBudget(
	currentBudget: number,
	totalDays: number,
	remainingDays: number,
): number {
	if (totalDays <= 0) return 0;
	return currentBudget * (remainingDays / totalDays);
}

/**
 * Adjust a transfer's remaining fuel budget without changing its authoritative
 * departure time or arrival duration. Kept for callers that used the old
 * re-spline hook; active transfers now keep their planned endpoint fixed.
 */
export function adjustTransferBudget(entry: ShipEntry, remainingDays: number): void {
	entry.transferFuelTotal = computeAdjustedFuelBudget(
		entry.transferFuelTotal,
		entry.transferTimeDays,
		remainingDays,
	);
}

export interface TransferPreview {
	fuelKg: number;
	transferDays: number;
	deltaVKmS: number;
	accelG: number;
	targetPosition: Vector3Like;
}

interface TransferPlan extends TransferPreview {
	cost: ReturnType<typeof computeTotalFuelCost>;
}

interface InterceptionEvaluation {
	cost: ReturnType<typeof computeTotalFuelCost>;
	accelG: number;
	distanceKm: number;
	targetPosition: ReturnType<typeof physicalPositionAU>;
	durationDays: number;
	residualDays: number;
}

type InterceptionEvaluator = (durationDays: number) => InterceptionEvaluation | null;

// 100 years bounds numerical work while covering practical game transfers;
// anything beyond it remains rejected as having no feasible plan.
const MAX_INTERCEPTION_DAYS = 365.25 * 100;
const BRACKET_WINDOW_SAMPLES = 16;
const MAX_BRACKET_WINDOWS = 32;
const BISECTION_ITERATIONS = 48;

function costForDistance(
	entry: ShipEntry,
	distKm: number,
	physics: ReturnType<typeof resolveShipPhysics>,
	opMult: number,
): { cost: ReturnType<typeof computeTotalFuelCost>; accelG: number } | null {
	const cost = computeTotalFuelCost(
		distKm,
		physics.accelG,
		physics.ispS,
		physics.dryMassKg,
		entry.fuelCapacityKg,
		opMult,
		physics.fuelMod,
	);
	if (cost.totalFuelKg <= entry.fuelKg) return { cost, accelG: physics.accelG };
	const throttled = tryThrottle(
		entry,
		distKm,
		physics.accelG,
		physics.ispS,
		physics.dryMassKg,
		opMult,
		physics.fuelMod,
	);
	return throttled
		? {
				cost: computeTotalFuelCost(
					distKm,
					throttled.accelG,
					physics.ispS,
					physics.dryMassKg,
					entry.fuelCapacityKg,
					opMult,
					physics.fuelMod,
				),
				accelG: throttled.accelG,
			}
		: null;
}

function evaluateInterceptionAt(
	durationDays: number,
	entry: ShipEntry,
	hostPosition: ReturnType<typeof physicalPositionAU>,
	target: BodyEntry,
	physics: ReturnType<typeof resolveShipPhysics>,
	opMult: number,
): InterceptionEvaluation | null {
	const targetPosition = physicalPositionAt(target, durationDays);
	const distance = physicalDistanceKm(hostPosition, targetPosition);
	const result = costForDistance(entry, distance, physics, opMult);
	return result
		? {
				cost: result.cost,
				accelG: result.accelG,
				distanceKm: distance,
				targetPosition,
				durationDays,
				residualDays: result.cost.transferDays - durationDays,
			}
		: null;
}

/** Find feasible evaluations on opposite sides of a duration root. */
function findInterceptionBracket(
	evaluate: InterceptionEvaluator,
	initial: InterceptionEvaluation,
): [InterceptionEvaluation, InterceptionEvaluation] | null {
	let lower = initial;
	let durationDays = 0;
	let stepDays = Math.max(initial.cost.transferDays / BRACKET_WINDOW_SAMPLES, 1e-6);

	// Expanding windows catch fast coorbiters without making the search unbounded.
	for (let window = 0; window < MAX_BRACKET_WINDOWS; window++) {
		for (let sample = 0; sample < BRACKET_WINDOW_SAMPLES; sample++) {
			durationDays = Math.min(MAX_INTERCEPTION_DAYS, durationDays + stepDays);
			const candidate = evaluate(durationDays);
			if (candidate && candidate.residualDays <= 0) return [lower, candidate];
			if (candidate) lower = candidate;
			if (durationDays >= MAX_INTERCEPTION_DAYS) return null;
		}
		stepDays *= 2;
	}
	return null;
}

/** Bisect a feasible interception bracket until its duration residual is tiny. */
function bisectInterceptionBracket(
	evaluate: InterceptionEvaluator,
	initialLower: InterceptionEvaluation,
	initialUpper: InterceptionEvaluation,
): InterceptionEvaluation | null {
	let lower = initialLower;
	let upper = initialUpper;
	for (let iteration = 0; iteration < BISECTION_ITERATIONS; iteration++) {
		const midpoint = (lower.durationDays + upper.durationDays) / 2;
		const candidate = evaluate(midpoint);
		if (!candidate) return null;
		if (candidate.residualDays > 0) lower = candidate;
		else upper = candidate;
	}
	return upper;
}

/**
 * Solve h(t) = transferDays(distanceAtTargetTime(t)) - t with a bounded
 * bracket search and bisection. The duration bound prevents a pathological
 * orbit from making transfer initiation an unbounded operation.
 */
function computeInterceptionPlan(
	entry: ShipEntry,
	host: BodyEntry,
	target: BodyEntry,
	physics: ReturnType<typeof resolveShipPhysics>,
	opMult: number,
): TransferPlan | null {
	const hostPosition = physicalPositionAt(host);
	if (physicalDistanceKm(hostPosition, physicalPositionAt(target)) < 1) return null;
	const evaluate: InterceptionEvaluator = (durationDays) =>
		evaluateInterceptionAt(durationDays, entry, hostPosition, target, physics, opMult);
	const initial = evaluate(0);
	if (!initial || initial.cost.transferDays <= 0) return null;
	const bracket = findInterceptionBracket(evaluate, initial);
	if (!bracket) return null;
	const solved = bisectInterceptionBracket(evaluate, bracket[0], bracket[1]);
	if (!solved) return null;
	return {
		cost: solved.cost,
		fuelKg: solved.cost.totalFuelKg,
		transferDays: solved.durationDays,
		deltaVKmS: brachistochroneDeltaVKm(solved.distanceKm, solved.accelG * G_ACCEL),
		accelG: solved.accelG,
		targetPosition: worldPositionFromPhysical(solved.targetPosition),
	};
}

/** Side-effect-free authoritative transfer estimate used by command previews. */
export function previewTransfer(entry: ShipEntry, targetEntry: BodyEntry): TransferPreview | null {
	if (!entry.isShip || entry.shipState === "transferring") return null;
	const host = resolveHost(entry.hostPlanetName);
	if (!host) return null;
	const plan = computeInterceptionPlan(
		entry,
		host,
		targetEntry,
		resolveShipPhysics(entry),
		state.fuelBurnMultiplier,
	);
	if (!plan) return null;
	return {
		fuelKg: plan.fuelKg,
		transferDays: plan.transferDays,
		deltaVKmS: plan.deltaVKmS,
		accelG: plan.accelG,
		targetPosition: plan.targetPosition,
	};
}

/**
 * Initiate a transfer from a ship to a target body.
 * Computes one physical interception plan for duration, displacement, and fuel.
 * If full acceleration is unaffordable, the commander throttles down automatically.
 * Returns false if the transfer is impossible at any acceleration.
 */
export function initiateTransfer(
	entry: ShipEntry,
	targetEntry: BodyEntry,
	showUI = false,
): boolean {
	if (!entry.isShip || entry.shipState === "transferring") return false;

	const host = resolveHost(entry.hostPlanetName);
	if (!host) return false;

	const physics = resolveShipPhysics(entry);
	const costPlan = computeInterceptionPlan(
		entry,
		host,
		targetEntry,
		physics,
		state.fuelBurnMultiplier,
	);
	if (!costPlan) {
		if (showUI && _showStatus) _showStatus("Insufficient fuel for transfer at any acceleration");
		return false;
	}
	if (costPlan.accelG < physics.accelG) {
		gameLog(
			`[transfer] ${entry.data.name}: throttled ${physics.accelG.toFixed(3)}G → ${costPlan.accelG.toFixed(3)}G (fuel: ${costPlan.fuelKg.toFixed(0)}kg, ${costPlan.transferDays.toFixed(1)}d)`,
		);
	}

	entry.transferFuelTotal = costPlan.cost.totalFuelKg;

	const r1 = host.data.distance || bodyAUFromPosition(host);
	const r2 = targetEntry.data.distance || bodyAUFromPosition(targetEntry);
	entry.orbitA = (r1 + r2) / 2;

	if (_visualCommit) {
		_visualCommit(
			entry,
			targetEntry,
			costPlan.transferDays,
			targetEntry.data.name,
			costPlan.targetPosition,
		);
	}
	return true;
}
