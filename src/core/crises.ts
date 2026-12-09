import { anomalyRoll } from "../data/anomalies";
import { flareZoneRadiusAU, LIGHT_SHIELDING_HP, weatherWindows } from "../math/hazards";
import type { OfficerSkills, ShipEntry } from "../types";
import { entityPositionAU } from "./entities";
import { clearIntent } from "./intents";
import { addNotification } from "./notifications";
import { grantTrait, recordService } from "./personnel";
import { resolveAssignedCaptain, resolveShipArmor } from "./ship-utils";
import { getSiteProfileAt, getSystemSeed, isSheltered, isSiteInFlareZone } from "./site-profiles";
import { state } from "./state";
import { nearestRescuePort } from "./wrecks";

export type CrisisId =
	| "reactor-scram"
	| "radiation-exposure"
	| "anomaly-breach"
	| "caught-in-flare";
type Choice = "safe" | "push";
export const RADIATION_MORALE_HIT = 15;

export interface PendingCrisis {
	id: CrisisId;
	shipId: string;
	captainId: string;
	seedKey: string;
	roll: number;
	pushOdds: number;
	expiresDay: number;
	target?: string;
}

export const CRISES = {
	"reactor-scram": {
		name: "Reactor scram",
		safe: "Limp in",
		push: "Hot restart",
		skill: "engineering",
	},
	"radiation-exposure": {
		name: "Radiation exposure",
		safe: "Abort scan & pull back",
		push: "Finish pass",
		skill: "leadership",
	},
	"anomaly-breach": {
		name: "Anomaly breach",
		safe: "Step back",
		push: "Probe lock",
		skill: "survey",
	},
	"caught-in-flare": {
		name: "Caught in a flare",
		safe: "Shelter burn",
		push: "Ride it out",
		skill: "navigation",
	},
} satisfies Record<
	CrisisId,
	{ name: string; safe: string; push: string; skill: keyof OfficerSkills }
>;

export function getPendingCrisis(ship: ShipEntry): PendingCrisis | undefined {
	return state.frontier.pendingCrises?.find((crisis) => crisis.shipId === ship.id);
}

export function triggerCrisis(
	ship: ShipEntry,
	id: CrisisId,
	day: number,
	eventKey: number | string = Math.floor(day),
): boolean {
	if (
		ship.status ||
		ship.maintenance.hullIntegrity <= 0 ||
		getPendingCrisis(ship) ||
		day - (ship.lastCrisisDay ?? -Infinity) < 180 ||
		day - (state.frontier.lastSystemCrisisDay ?? -Infinity) < 60
	)
		return false;
	const captain = resolveAssignedCaptain(ship);
	if (!captain) return false;
	const seedKey = `${state.currentSystemKey}:${ship.id}:${captain.id}:${id}:${eventKey}`;
	const survival =
		(id === "radiation-exposure" || id === "caught-in-flare") && captain.traits.includes("Survivor");
	const sunward = id === "caught-in-flare" && captain.traits.includes("Sunward");
	const pushOdds = Math.min(
		0.95,
		0.35 + captain.skills[CRISES[id].skill] + 0.15 * Number(survival) + 0.15 * Number(sunward),
	);
	state.frontier.pendingCrises ??= [];
	state.frontier.pendingCrises.push({
		id,
		shipId: ship.id,
		captainId: captain.id,
		seedKey,
		roll: anomalyRoll(getSystemSeed(), seedKey),
		pushOdds,
		expiresDay: day + 2,
		target: ship.action.target,
	});
	ship.lastCrisisDay = day;
	state.frontier.lastSystemCrisisDay = day;
	addNotification(
		"crisis",
		`${ship.data.name}: ${CRISES[id].name}. ${captain.name} awaits a decision (2 days).`,
		{ shipName: ship.data.name },
	);
	return true;
}

export function clearShipCrisis(ship: ShipEntry): void {
	const crises = state.frontier.pendingCrises;
	if (crises) state.frontier.pendingCrises = crises.filter(({ shipId }) => shipId !== ship.id);
}

function resolveReactor(ship: ShipEntry, safe: boolean, success: boolean, day: number): string {
	ship.transferArrivalNotBeforeDay = day;
	if (safe) {
		const duration = ship.transferTimeDays;
		const delay = (ship.transferDisplayDays || duration) * 0.2;
		const remaining = Math.max(0, duration - Math.max(0, day - ship.transferStartTime));
		const hold = Math.max(0, day - (ship.transferStartTime + duration));
		ship.transferTimeDays += delay + hold;
		ship.transferDisplayDays = (ship.transferDisplayDays || duration) + delay + hold;
		if (ship.visualDurationDays !== undefined) ship.visualDurationDays += delay + hold;
		if (duration > 0)
			ship.transferFuelTotal *= (remaining / duration) * (ship.transferTimeDays / (remaining + delay));
		return "transit duration increased 20%";
	}
	if (success) return "reactor restarted; normal ETA";
	ship.maintenance.hullIntegrity = Math.max(0, ship.maintenance.hullIntegrity - 12);
	return "restart failed; lost 12 hull";
}

function isScan(ship: ShipEntry) {
	return ship.action.type === "survey-nearest" || ship.action.type === "investigate";
}

function retreatFromScan(ship: ShipEntry): void {
	const { type, target, progress, surveyLevel } = ship.action;
	if ((type === "survey-nearest" || type === "investigate") && target) {
		ship.interruptedScan = { type, target, progress, surveyLevel };
		ship.action = { type: "idle", commandId: null, startTime: 0, duration: 0, progress: 0 };
		ship.surveyPlan = null;
		clearIntent(ship.data.name);
	}
}

export function resumeInterruptedScan(ship: ShipEntry): void {
	const scan = ship.interruptedScan;
	const action = ship.action;
	if (
		scan?.type !== action.type ||
		scan.target !== action.target ||
		scan.surveyLevel !== action.surveyLevel
	)
		return;
	action.progress = scan.progress;
	delete ship.interruptedScan;
}

function resolveRadiation(ship: ShipEntry, safe: boolean, success: boolean, day: number): string {
	if (safe) {
		retreatFromScan(ship);
		const station = ship.stationTarget ?? ship.hostPlanetName;
		const port = nearestRescuePort(station, day, (name) => !getSiteProfileAt(name)?.radiationBelt);
		if (port && port !== station) {
			ship.immediateCommand = {
				id: "crisis-withdrawal",
				command: "transfer-to",
				condition: { type: "always" },
				target: port,
				enabled: true,
				origin: "ship",
			};
		}
		return "aborted pass; partial scan retained";
	}
	if (success) {
		if (isScan(ship)) ship.action.progress = 1;
		return "radiation pass survived";
	}
	ship.crew.morale = Math.max(0, ship.crew.morale - RADIATION_MORALE_HIT);
	ship.crew.radiationMoraleUntilDay = day + 30;
	return "exposure; captain grounded for 30 days and morale fell";
}

function applyCrisisOutcome(
	ship: ShipEntry,
	crisis: PendingCrisis,
	safe: boolean,
	success: boolean,
	day: number,
): string {
	switch (crisis.id) {
		case "reactor-scram":
			return resolveReactor(ship, safe, success, day);
		case "radiation-exposure":
			return resolveRadiation(ship, safe, success, day);
		case "anomaly-breach":
			if (ship.action.type !== "investigate" || ship.action.target !== crisis.target)
				return "investigation already ended";
			if (safe) {
				ship.action.progress = Math.max(0, ship.action.progress - 0.35);
				return "withdrew; lost 35% investigation progress";
			}
			if (success) {
				ship.action.progress = 1;
				return "probe locked; investigation complete";
			}
			ship.action.stalledUntilDay = day + 5;
			return "probe failed; investigation stalled for five days";
		case "caught-in-flare":
			if (safe) {
				ship.fuelKg *= 0.9;
				return "sheltered; spent 10% of fuel reserve";
			}
			if (success) return "rode out the flare; fuel conserved";
			ship.maintenance.hullIntegrity = Math.max(0, ship.maintenance.hullIntegrity - 10);
			return "flare damage; lost 10 hull";
	}
}

function resolve(ship: ShipEntry, crisis: PendingCrisis, choice: Choice, day: number): void {
	clearShipCrisis(ship);
	const captain = state.officers.get(crisis.captainId);
	if (!captain || captain.deceased || ship.status) return;
	const safe = choice === "safe";
	const success = !safe && crisis.roll < crisis.pushOdds;
	const outcome = applyCrisisOutcome(ship, crisis, safe, success, day);
	if (success && crisis.id === "reactor-scram") grantTrait(captain, "Steady");
	if (success && crisis.id === "anomaly-breach") grantTrait(captain, "Pathfinder");
	if (!safe && !success && crisis.id === "radiation-exposure") captain.groundedUntilDay = day + 30;
	const def = CRISES[crisis.id];
	recordService(captain, `${def.name}: ${def[choice]}; ${outcome}`, ship.data.name, day);
	addNotification("crisis", `${ship.data.name}: ${def[choice]}; ${outcome}.`, {
		shipName: ship.data.name,
		cause: "outcome",
	});
}

export function chooseCrisis(ship: ShipEntry, choice: Choice): boolean {
	const crisis = getPendingCrisis(ship);
	const day = state.simTime.days;
	if (!crisis || day >= crisis.expiresDay) return false;
	resolve(ship, crisis, choice, day);
	return true;
}

export function tickPendingCrisis(ship: ShipEntry, day: number): void {
	const crisis = getPendingCrisis(ship);
	if (!crisis || day < crisis.expiresDay) return;
	const captain = state.officers.get(crisis.captainId);
	resolve(ship, crisis, (captain?.caution ?? 1) >= 0.5 ? "safe" : "push", crisis.expiresDay);
}

export function crisisDelaysScan(ship: ShipEntry): boolean {
	const id = getPendingCrisis(ship)?.id;
	return id === "anomaly-breach" || id === "radiation-exposure";
}

/** Test the physical transfer chord, not the display spline in compressed coordinates. */
export function transitEntersFlare(ship: ShipEntry, from: number, to: number): boolean {
	const duration = ship.physicalDurationDays ?? ship.transferDisplayDays ?? ship.transferTimeDays;
	const start = ship.physicalStartTime ?? ship.transferDisplayStart ?? ship.transferStartTime;
	const originName = ship.physicalOriginBodyName ?? ship.transferOrigin;
	const origin = originName && entityPositionAU(originName, start);
	const destination = ship.transferTarget && entityPositionAU(ship.transferTarget, start + duration);
	if (!origin || !destination || duration <= 0) return false;
	const x = destination.x - origin.x;
	const y = (destination.y ?? 0) - (origin.y ?? 0);
	const z = destination.z - origin.z;
	const dot = x * origin.x + y * (origin.y ?? 0) + z * origin.z;
	const lengthSquared = x * x + y * y + z * z;
	const first = Math.max(0, (from - start) / duration);
	const last = Math.min(1, (to - start) / duration);
	if (last < first) return false;
	const nearest = Math.max(first, Math.min(last, lengthSquared ? -dot / lengthSquared : 0));
	const radius = Math.hypot(
		origin.x + x * nearest,
		(origin.y ?? 0) + y * nearest,
		origin.z + z * nearest,
	);
	return radius <= flareZoneRadiusAU(state.systemLuminosity);
}

export function tickFlareCrisis(ship: ShipEntry, from: number, to: number, day: number): void {
	if (
		resolveShipArmor(ship) >= LIGHT_SHIELDING_HP ||
		getPendingCrisis(ship) ||
		!resolveAssignedCaptain(ship)
	)
		return;
	const station = ship.stationTarget ?? ship.hostPlanetName;
	for (const window of weatherWindows(getSystemSeed(), from, to, "flare")) {
		const start = Math.max(from, window.start);
		const end = Math.min(to, window.end);
		const exposed =
			ship.shipState === "transferring"
				? transitEntersFlare(ship, start, end)
				: !isSheltered(station) && isSiteInFlareZone(station);
		if (exposed && triggerCrisis(ship, "caught-in-flare", day, window.cycle)) break;
	}
}
