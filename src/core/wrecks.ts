import { computeShipSalvage } from "../math/ship-design-calc";
import type { ShipEntry } from "../types";
import { entityPositionAU } from "./entities";
import { addNotification } from "./notifications";
import {
	createRelicPilot,
	disembarkArrivingPersonnel,
	findPerson,
	getDeadheadBerths,
	recordService,
} from "./personnel";
import { resolveOperationalProfile } from "./ship-utils";
import { state } from "./state";

export interface WreckState {
	id: string;
	name: string;
	bodyName: string;
	source: "ship" | "contact";
	salvage: Record<string, number>;
	strandedPersonIds: string[];
	rescueDeadlineDay: number | null;
	decayEndDay: number;
	createdDay: number;
}

function addWreck(wreck: WreckState): WreckState {
	state.frontier.wrecks ??= [];
	state.frontier.wrecks.push(wreck);
	return wreck;
}

export function createShipWreck(ship: ShipEntry, bodyName: string, day: number): WreckState {
	const design = state.shipDesigns.get(ship.designId ?? "");
	const engineDesign = state.engineDesigns.get(design?.engineDesignId ?? "");
	const { supplies, maxSupplies } = ship.maintenance;
	const supplyFraction = Math.min(1, Math.max(0, supplies / (maxSupplies || 1)));
	const hibernationDays = resolveOperationalProfile(ship)?.hibernation ? 60 : 0;
	return addWreck({
		id: `wreck:${ship.id ?? ship.data.name}`,
		name: `${ship.data.name} wreck`,
		bodyName,
		source: "ship",
		salvage: computeShipSalvage(
			{ ...design, engineDesign, dryMassKg: ship.dryMassKg },
			ship.cargoHold,
		),
		strandedPersonIds: [],
		rescueDeadlineDay: day + 15 + 30 * supplyFraction + hibernationDays,
		createdDay: day,
		decayEndDay: day + 180,
	});
}

export function createBeaconWreck(bodyName: string, day: number, hasPilot: boolean): WreckState {
	const pilot = hasPilot ? createRelicPilot(bodyName) : undefined;
	return addWreck({
		id: `contact:silent-beacon:${bodyName}`,
		name: "Silent Beacon derelict",
		bodyName,
		source: "contact",
		salvage: { iron: 600, aluminum: 300, copper: 150, palladium: 20 },
		strandedPersonIds: pilot ? [pilot.id] : [],
		rescueDeadlineDay: pilot ? day + 180 : null,
		createdDay: day,
		decayEndDay: day + 180,
	});
}

export function wrecksAt(bodyName: string): WreckState[] {
	return state.frontier.wrecks?.filter((wreck) => wreck.bodyName === bodyName) ?? [];
}

export function nearestRescuePort(
	bodyName: string,
	day = state.simTime.days,
	eligible: (bodyName: string) => boolean = () => true,
): string | undefined {
	const origin = entityPositionAU(bodyName, day);
	return [...state.colonies.values()]
		.filter((colony) => colony.population > 0 && eligible(colony.bodyName))
		.flatMap(({ bodyName: port }) => {
			if (port === bodyName) return [{ port, distance: 0 }];
			const position = entityPositionAU(port, day);
			return origin && position
				? [
						{
							port,
							distance: Math.hypot(position.x - origin.x, position.y - origin.y, position.z - origin.z),
						},
					]
				: [];
		})
		.sort((a, b) => a.distance - b.distance || a.port.localeCompare(b.port))[0]?.port;
}

export function wreckHasSurvivors(wreck: WreckState, day = state.simTime.days): boolean {
	return (
		wreck.createdDay <= day &&
		wreck.rescueDeadlineDay !== null &&
		day < wreck.rescueDeadlineDay &&
		wreck.strandedPersonIds.length > 0
	);
}

function boardFromWreck(ship: ShipEntry, wreck: WreckState, port: string, free: number): number {
	let boarded = 0;
	while (boarded < free && wreck.strandedPersonIds.length) {
		const personId = wreck.strandedPersonIds.shift();
		if (!personId) break;
		const person = findPerson(personId);
		if (!person?.stranded || person.deceased) continue;
		ship.passengers.push({ personId, destinationBodyName: port, rescuedFrom: wreck.name });
		boarded++;
	}
	if (!wreck.strandedPersonIds.length) wreck.rescueDeadlineDay = null;
	return boarded;
}

/** Board sequentially from the shared roster. An arrival never reserves or copies a survivor. */
export function boardWreckSurvivors(ship: ShipEntry, day = state.simTime.days): number {
	if (ship.status || ship.shipState !== "orbiting" || ship.maintenance.hullIntegrity <= 0) return 0;
	const location = ship.stationTarget ?? ship.hostPlanetName;
	const wrecks = wrecksAt(location).filter((wreck) => wreckHasSurvivors(wreck, day));
	const free = Math.floor(getDeadheadBerths(ship));
	if (!wrecks.length || free <= 0) return 0;
	const port = nearestRescuePort(location, day);
	if (!port) return 0;
	let boarded = 0;
	for (const wreck of wrecks) boarded += boardFromWreck(ship, wreck, port, free - boarded);
	if (boarded)
		addNotification(
			"info",
			`${ship.data.name}: ${boarded} wreck survivor(s) aboard, bound for ${port}.`,
			{ shipName: ship.data.name },
		);
	return boarded;
}

export function handleWreckPickup(ship: ShipEntry, day = state.simTime.days): void {
	if (boardWreckSurvivors(ship, day))
		disembarkArrivingPersonnel(ship, ship.stationTarget ?? ship.hostPlanetName);
}

export function decayWreckSalvage(fromDay: number, day: number): void {
	for (const wreck of state.frontier.wrecks ?? []) {
		const from = Math.max(fromDay, wreck.createdDay);
		if (day <= from) continue;
		const remaining = wreck.decayEndDay - from;
		const fraction = remaining > 0 ? Math.max(0, (wreck.decayEndDay - day) / remaining) : 0;
		for (const id of Object.keys(wreck.salvage)) wreck.salvage[id] *= fraction;
	}
}

function expireRescue(wreck: WreckState, day: number): void {
	const deadline = wreck.rescueDeadlineDay;
	if (deadline === null || day < deadline) return;
	const names: string[] = [];
	for (const id of wreck.strandedPersonIds) {
		const person = findPerson(id);
		if (!person?.stranded || person.deceased) continue;
		delete person.stranded;
		person.deceased = true;
		recordService(person, `Died awaiting rescue from ${wreck.name}`, undefined, deadline);
		names.push(person.name);
	}
	wreck.strandedPersonIds = [];
	wreck.rescueDeadlineDay = null;
	if (names.length)
		addNotification(
			"info",
			`${wreck.name} at ${wreck.bodyName}: rescue deadline passed. Lost ${names.join(", ")}.`,
			{ bodyName: wreck.bodyName, severity: "critical" },
		);
}

/** Run after arrivals; an arrival within a large tick can still beat the deadline. */
export function settleWrecks(day: number): void {
	const wrecks = state.frontier.wrecks;
	if (!wrecks?.length) return;
	for (const wreck of wrecks) expireRescue(wreck, day);
	state.frontier.wrecks = wrecks.filter(
		(wreck) =>
			wreck.strandedPersonIds.length || Object.values(wreck.salvage).some((amount) => amount > 0),
	);
}
