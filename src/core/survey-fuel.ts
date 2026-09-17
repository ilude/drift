import { checkTransferKm } from "../math/ship-physics";
import type { BodyEntry, PlanetEntry, ShipEntry } from "../types";
import { resolveShipPhysics } from "./ship-utils";
import { physicalDistanceBetween } from "./transfers";

/** Check whether a ship can reach a survey target and then its nearest colony. */
export function canAffordSurveyRoundTrip(
	ship: ShipEntry,
	host: BodyEntry | undefined,
	target: BodyEntry,
	colony: PlanetEntry | undefined,
): boolean {
	if (!host || !colony) return false;

	const physics = resolveShipPhysics(ship);
	const leg1 = checkTransferKm(physicalDistanceBetween(host, target), physics);
	if (!leg1.feasible) return false;

	const leg2 = checkTransferKm(physicalDistanceBetween(target, colony), {
		...physics,
		fuelKg: ship.fuelKg - (leg1.fuelUsedKg ?? 0),
	});
	return leg2.feasible;
}
