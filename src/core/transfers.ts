import {
	burnAcceleration,
	planRoundTrip,
	planTransferLeg,
	type stationFuelUse,
} from "../math/ship-physics";
import { bodyAUFromPosition, distanceKmBetween } from "../math/transfer";
import type { BodyEntry, ShipEntry } from "../types";
import { missionStepStation } from "./cargo";
import { findAsteroidEntity, findBody, findByMesh } from "./entities";
import { disembarkArrivingPersonnel, updateCaptainLocation } from "./personnel";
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

function resolveTransferPhysics(ship: ShipEntry, fleetLeg = false) {
	const physics = resolveShipPhysics(ship, fleetLeg);
	return { ...physics, accelG: burnAcceleration(physics.accelG, ship.burnMode) };
}

/** Resolve the host body a ship is orbiting (planet or asteroid). */
export function resolveTransferBody(hostName: string): BodyEntry | undefined {
	const [hostBody, hostBodyFound] = findBody(hostName);
	if (hostBodyFound && !hostBody.isShip && hostBody.data.type !== "Star") return hostBody;
	const [hit, hitFound] = findAsteroidEntity(hostName);
	if (hitFound && _asteroidProxy) return _asteroidProxy(hit.asteroid, hit.beltEntry);
	return undefined;
}

export function estimateShipLeg(
	ship: ShipEntry,
	target: BodyEntry,
	origin = resolveTransferBody(ship.stationTarget ?? ship.hostPlanetName),
	fuelKg = ship.fuelKg,
	fleetLeg = false,
	fuelBudgetKg = fuelKg,
) {
	if (!origin) return null;
	const distanceKm = distanceKmBetween(origin, target);
	return planTransferLeg(
		distanceKm,
		{
			...resolveTransferPhysics(ship, fleetLeg),
			fuelKg,
			fuelCapacityKg: ship.fuelCapacityKg,
		},
		state.fuelBurnMultiplier,
		fuelBudgetKg,
	);
}

export function estimateShipRoundTrip(
	ship: ShipEntry,
	target: BodyEntry,
	returnTo: BodyEntry,
	fuelKg = ship.fuelKg,
	stationUse?: ReturnType<typeof stationFuelUse>,
) {
	const host = resolveTransferBody(ship.stationTarget ?? ship.hostPlanetName);
	if (!host) return null;
	return planRoundTrip(
		distanceKmBetween(host, target),
		distanceKmBetween(target, returnTo),
		{
			...resolveTransferPhysics(ship),
			fuelKg,
			fuelCapacityKg: ship.fuelCapacityKg,
		},
		state.fuelBurnMultiplier,
		stationUse,
	);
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
		entry.transferOrigin = entry.stationTarget ?? entry.hostPlanetName;
		entry.transferDisplayStart = state.simTime.days;
		entry.transferDisplayDays = gameDays;
	}
	entry.transferTarget = targetName;
	entry.shipState = "transferring";
	entry.pendingTransfer = null;
	entry.stationTarget = null;
	updateCaptainLocation(entry);
}

/**
 * Complete a transfer at the sim level: update ship state fields to orbiting.
 * Does not touch mesh position or trail geometry — call this before visual cleanup.
 */
function arrivalTarget(entry: ShipEntry): string | null {
	return entry.status || entry.maintenance.hullIntegrity <= 0 || entry.shipState !== "transferring"
		? null
		: entry.transferTarget;
}

export function completeTransferSim(entry: ShipEntry): string {
	const transferTarget = arrivalTarget(entry);
	if (!transferTarget) return "";
	const [target, targetFound] = findBody(transferTarget);

	entry.shipState = "orbiting";
	// A cargo mission must stay at its exact moon destination even before a colony exists.
	const mission = entry.missionOrders?.[entry.missionOrderIndex];
	const missionArrival =
		mission &&
		mission.id === entry.missionTransferStepId &&
		missionStepStation(entry, mission) === transferTarget;
	if (
		targetFound &&
		target.isMoon &&
		target.parentMesh &&
		!missionArrival &&
		!state.colonies.has(transferTarget)
	) {
		const parent = findByMesh(target.parentMesh);
		entry.hostPlanetName = parent ? parent.data.name : transferTarget;
		// A flyby or survey at a non-colony moon is not a visit to the parent colony.
		if (parent && state.colonies.has(parent.data.name)) entry.stationTarget = transferTarget;
	} else {
		entry.hostPlanetName = transferTarget;
	}
	disembarkArrivingPersonnel(entry, transferTarget);
	entry.transferTarget = null;
	entry.transferOrigin = undefined;
	entry.transferFuelTotal = 0;
	entry.transferAccelG = undefined;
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
	return transferTarget;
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
 * Adjust transfer fuel budget and timing after a mid-transfer re-spline.
 * Proportionally reduces fuel budget for the remaining portion of the transfer.
 */
export function adjustTransferBudget(entry: ShipEntry, remainingDays: number): void {
	entry.transferFuelTotal = computeAdjustedFuelBudget(
		entry.transferFuelTotal,
		entry.transferTimeDays,
		remainingDays,
	);
	entry.transferStartTime = state.simTime.days;
	entry.transferTimeDays = remainingDays;
}

/**
 * Initiate a transfer from a ship to a target body.
 * Computes fuel cost using the additive model (rocket equation + operational burn).
 * If full acceleration is unaffordable, the commander throttles down automatically.
 * Returns false if the transfer is impossible at any acceleration.
 */
export function initiateTransfer(
	entry: ShipEntry,
	targetEntry: BodyEntry,
	showUI = false,
	fuelBudgetKg = entry.fuelKg,
	fleetLeg = false,
): boolean {
	if (
		!entry.isShip ||
		entry.status ||
		entry.maintenance.hullIntegrity <= 0 ||
		entry.shipState === "transferring"
	)
		return false;

	const host = resolveTransferBody(entry.stationTarget ?? entry.hostPlanetName);
	if (!host) return false;

	if (distanceKmBetween(host, targetEntry) < 1) return false;
	const cost = estimateShipLeg(
		entry,
		targetEntry,
		host,
		entry.fuelKg,
		fleetLeg,
		Math.min(entry.fuelKg, fuelBudgetKg),
	);
	if (!cost) {
		if (showUI) _showStatus?.("Insufficient fuel for transfer at any acceleration");
		return false;
	}
	const maxAccelG = resolveTransferPhysics(entry).accelG;
	if (cost.accelG < maxAccelG) {
		gameLog(
			`[transfer] ${entry.data.name}: throttled ${maxAccelG.toFixed(3)}G → ${cost.accelG.toFixed(3)}G`,
		);
	}

	entry.transferFuelTotal = cost.totalFuelKg;
	entry.transferAccelG = cost.accelG;
	entry.missionTransferStepId = null;

	const r1 = host.data.distance || bodyAUFromPosition(host);
	const r2 = targetEntry.data.distance || bodyAUFromPosition(targetEntry);
	entry.orbitA = (r1 + r2) / 2;

	if (_visualCommit) {
		_visualCommit(entry, targetEntry, cost.transferDays, targetEntry.data.name);
	} else {
		commitTransferSim(entry, cost.transferDays, targetEntry.data.name);
	}
	return true;
}
