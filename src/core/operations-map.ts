import { getResourceDef } from "../data/resources";
import { flareZoneRadiusAU, getWeather } from "../math/hazards";
import type { ColonyState, FrontierState, MissionStep, ShipEntry } from "../types";
import { isPlanetEntry } from "../types";
import { getRecoverableSalvageUnits, hasMissionOrders, missionStepStation } from "./cargo";
import {
	COLONY_STAFFING_WARNING_RATIO,
	COLONY_SUPPLY_WARNING_DAYS,
	computeColonyWorkforce,
	getColonyBuildPointsPerDay,
	getLimitingMineral,
	getShipbuildBpPerDay,
	industryAllocationPct,
} from "./colonies";
import { computeColonySupplies } from "./colony-economy";
import { getPendingCrisis } from "./crises";
import { listShips } from "./entities";
import { findPerson } from "./personnel";
import { getColonyEnvironment, getSiteProfile, getSystemSeed } from "./site-profiles";
import { state } from "./state";
import { estimateShipLeg, resolveTransferBody } from "./transfers";
import { wreckHasSurvivors } from "./wrecks";

export const MAX_OPERATION_LEGS = 16;
export const ROUTE_COLORS = { healthy: "#3fb6a8", stalled: "#e0a030", urgent: "#e05050" } as const;
export const CONTACT_COLORS = {
	anomaly: "#a78bfa",
	distress: "#ef4444",
	salvage: "#f59e0b",
} as const;

type RouteStatus = keyof typeof ROUTE_COLORS;
export type ContactKind = keyof typeof CONTACT_COLORS;

export interface OperationLeg {
	shipName: string;
	targetName: string;
	status: RouteStatus;
}

export interface ContactPing {
	bodyName: string;
	kind: ContactKind;
	count: number;
	counts: Record<ContactKind, number>;
	rescueDeadlineDay?: number;
}

export function getOperationContacts(
	frontier: FrontierState,
	day: number,
	isLivingStranded: (id: string) => boolean,
): Map<string, ContactPing> {
	const contacts = new Map<string, ContactPing>();
	function add(bodyName: string, kind: ContactKind, deadline?: number) {
		let ping = contacts.get(bodyName);
		if (!ping) {
			ping = { bodyName, kind, count: 0, counts: { distress: 0, anomaly: 0, salvage: 0 } };
			contacts.set(bodyName, ping);
		}
		ping.count++;
		ping.counts[kind]++;
		ping.kind = ping.counts.distress ? "distress" : ping.counts.anomaly ? "anomaly" : "salvage";
		if (deadline !== undefined)
			ping.rescueDeadlineDay = Math.min(deadline, ping.rescueDeadlineDay ?? Infinity);
	}

	for (const { bodyName, status } of frontier.anomalies ?? []) {
		if (status !== "hidden" && status !== "resolved") add(bodyName, "anomaly");
	}
	for (const wreck of frontier.wrecks ?? []) {
		if (wreck.createdDay > day) continue;
		if (
			wreck.rescueDeadlineDay !== null &&
			wreckHasSurvivors(wreck, day) &&
			wreck.strandedPersonIds.some(isLivingStranded)
		) {
			add(wreck.bodyName, "distress", wreck.rescueDeadlineDay);
		} else if (
			Object.entries(wreck.salvage).some(([id, units]) => getRecoverableSalvageUnits(id, units) > 0)
		) {
			add(wreck.bodyName, "salvage");
		}
	}
	return contacts;
}

function isFieldDelivery(
	ship: ShipEntry,
	step: MissionStep,
	fieldSites: ReadonlySet<string>,
	deliveryIndex: number,
): boolean {
	if (step.type !== "unload-cargo" || !step.targetBodyName || !fieldSites.has(step.targetBodyName))
		return false;
	if (step.itemId === "supplies" || step.itemId === "flat-habitat-pod") return true;
	return (
		step.itemId === "*all" &&
		((ship.cargoHold.supplies ?? 0) > 0 ||
			ship.missionOrders.some(
				(order, i) =>
					i >= ship.missionOrderIndex &&
					i < deliveryIndex &&
					order.type === "load-cargo" &&
					order.itemId === "supplies",
			))
	);
}

function isOperationMission(ship: ShipEntry, fieldSites: ReadonlySet<string>): boolean {
	const orders = ship.missionOrders;
	return (
		orders.some(
			(step) => step.deploy || step.rescueReturn || step.wreckId || step.itemId === "*salvage",
		) ||
		(orders.some((step) => step.type === "repeat") &&
			orders.some(({ type }) => type === "load-cargo" || type === "unload-cargo")) ||
		orders.some(
			(step, index) =>
				index >= ship.missionOrderIndex && isFieldDelivery(ship, step, fieldSites, index),
		)
	);
}

function nextOperationTarget(ship: ShipEntry, step: MissionStep): string | undefined {
	const station = ship.stationTarget ?? ship.hostPlanetName;
	const target = missionStepStation(ship, step);
	if (target && target !== station) return target;
	// During local loading (or a hold), show the next leg, not a line back to the same body.
	const orders = ship.missionOrders;
	let i = ship.missionOrderIndex + Number(step.type !== "repeat");
	for (let examined = 0; i < orders.length && examined < orders.length; examined++) {
		const next = orders[i++];
		if (next.type === "repeat") i = 0;
		else {
			const destination =
				next.type === "transfer-to" ? missionStepStation(ship, next) : next.targetBodyName;
			if (destination && destination !== station) return destination;
		}
	}
	return undefined;
}

function departureQuote(ship: ShipEntry, targetName: string) {
	if (ship.fuelKg <= 0) return null;
	const origin = resolveTransferBody(ship.stationTarget ?? ship.hostPlanetName);
	const target = resolveTransferBody(targetName);
	return origin && target ? estimateShipLeg(ship, target, origin) : undefined;
}

function isUrgentRescue(
	ship: ShipEntry,
	step: MissionStep,
	deadline: number | undefined,
	day: number,
	eta?: number,
): boolean {
	if (
		deadline === undefined ||
		step.type !== "transfer-to" ||
		step.rescueReturn ||
		!ship.missionOrders[ship.missionOrderIndex + 1]?.rescueReturn
	)
		return false;
	const remaining = deadline - day;
	return remaining < 10 || (eta !== undefined && eta > remaining);
}

function hasOperationHold(ship: ShipEntry, step: MissionStep): boolean {
	const wait = ship.cargoTransfer;
	return (
		!!step.holdReason ||
		(wait?.stepId === step.id && wait.elapsedDays >= (step.maxWaitDays ?? Infinity)) ||
		getPendingCrisis(ship)?.id === "reactor-scram"
	);
}

function operationLeg(
	ship: ShipEntry,
	contacts: ReadonlyMap<string, ContactPing>,
	day: number,
): OperationLeg | undefined {
	const step = ship.missionOrders[ship.missionOrderIndex];
	const inFlight = ship.shipState === "transferring";
	const missionFlight = inFlight && ship.missionTransferStepId === step.id;
	const targetName = (missionFlight && ship.transferTarget) || nextOperationTarget(ship, step);
	if (!targetName) return undefined;

	const quote =
		!inFlight && missionStepStation(ship, step) === targetName
			? departureQuote(ship, targetName)
			: undefined;
	const eta = missionFlight
		? Math.max(0, ship.transferStartTime + ship.transferTimeDays - day)
		: quote?.transferDays;
	const urgent = isUrgentRescue(ship, step, contacts.get(targetName)?.rescueDeadlineDay, day, eta);
	const stalled = (inFlight && !missionFlight) || quote === null || hasOperationHold(ship, step);
	return {
		shipName: ship.data.name,
		targetName,
		status: urgent ? "urgent" : stalled ? "stalled" : "healthy",
	};
}

const ROUTE_PRIORITY: Record<RouteStatus, number> = { healthy: 0, stalled: 1, urgent: 2 };

export function getOperationRoutes(
	ships: readonly ShipEntry[],
	contacts: ReadonlyMap<string, ContactPing>,
	fieldSites: ReadonlySet<string>,
	day: number,
): OperationLeg[] {
	const legs: OperationLeg[] = [];
	for (const ship of ships) {
		if (
			ship.status ||
			ship.maintenance.hullIntegrity <= 0 ||
			!hasMissionOrders(ship) ||
			!isOperationMission(ship, fieldSites)
		)
			continue;
		const leg = operationLeg(ship, contacts, day);
		if (leg) legs.push(leg);
	}
	legs.sort((a, b) => ROUTE_PRIORITY[b.status] - ROUTE_PRIORITY[a.status]);
	if (legs.length > MAX_OPERATION_LEGS) legs.length = MAX_OPERATION_LEGS;
	return legs;
}

export interface OperationHazards {
	flare: { radiusAU: number; active: boolean } | undefined;
	radiation: { bodyName: string; active: boolean }[];
}

export function getOperationHazards({
	seed,
	day,
	luminosity,
	hasFlareAlmanac,
	radiationMoons,
	selectedBodyName,
	shipTargets,
}: {
	seed: number;
	day: number;
	luminosity: number;
	hasFlareAlmanac: boolean;
	radiationMoons: Iterable<string>;
	selectedBodyName?: string;
	shipTargets: ReadonlySet<string>;
}): OperationHazards {
	const radiusAU = flareZoneRadiusAU(luminosity);
	// Weather windows are system-wide; this representative site is inside the flare boundary.
	const weather = getWeather(seed, day, luminosity, hasFlareAlmanac, {
		distanceAU: radiusAU / 2,
		radiationBelt: true,
	});
	const active = weather.radiation?.active ?? false;
	const radiation: OperationHazards["radiation"] = [];
	for (const bodyName of radiationMoons) {
		if (active || bodyName === selectedBodyName || shipTargets.has(bodyName))
			radiation.push({ bodyName, active });
	}
	return {
		flare: weather.flare ? { radiusAU, active: weather.flare.active } : undefined,
		radiation,
	};
}

function mineralBadge(id: string): string {
	return `Needs ${getResourceDef(id)?.symbol ?? "Ore"}`;
}

export function getColonyBottleneckBadge(colony: ColonyState): string | null {
	const { runway } = computeColonySupplies(
		colony,
		state.supplyMultiplier,
		getColonyEnvironment(colony),
	);
	if (runway < COLONY_SUPPLY_WARNING_DAYS) return `Supplies ${Math.floor(runway)}d`;

	const stock = colony.stockpile.resources;
	const bp = getColonyBuildPointsPerDay(colony);
	for (const project of [...colony.constructionProjects, ...colony.productionProjects]) {
		if (project.paused) continue;
		const id = getLimitingMineral(
			project,
			stock,
			(bp * industryAllocationPct(colony, project)) / 100,
		);
		if (id) return mineralBadge(id);
	}
	const shipbuild = colony.shipbuildProjects.find((project) => !project.paused);
	const id = shipbuild && getLimitingMineral(shipbuild, stock, getShipbuildBpPerDay(colony));
	if (id) return mineralBadge(id);
	if (colony.installations.fuelDepot > 0 && colony.stockpile.fuelKg <= 0) return "No Fuel";
	return computeColonyWorkforce(colony).staffingRatio < COLONY_STAFFING_WARNING_RATIO
		? "Low Staff"
		: null;
}

function readOperationHazards(ships: readonly ShipEntry[], day: number): OperationHazards {
	const shipTargets = new Set<string>();
	for (const ship of ships) {
		if (ship.status === "lost") continue;
		const target =
			ship.shipState === "transferring"
				? ship.transferTarget
				: (ship.stationTarget ?? ship.hostPlanetName);
		if (target) shipTargets.add(target);
	}
	const radiationMoons: string[] = [];
	for (const body of state.bodyMeshes) {
		if (body.isMoon && isPlanetEntry(body) && getSiteProfile(body).radiationBelt)
			radiationMoons.push(body.data.name);
	}
	return getOperationHazards({
		seed: getSystemSeed(),
		day,
		luminosity: state.systemLuminosity,
		hasFlareAlmanac: state.frontier.findUnlocks?.includes("flare-almanac") ?? false,
		radiationMoons,
		selectedBodyName: state.selectedBody?.data.name,
		shipTargets,
	});
}

export function readOperationsMap() {
	const day = state.simTime.days;
	const ships = listShips();
	const contacts = getOperationContacts(state.frontier, day, (id) => {
		const person = findPerson(id);
		return !!person?.stranded && !person.deceased;
	});
	const fieldSites = new Set<string>();
	for (const anomaly of state.frontier.anomalies ?? []) {
		if (anomaly.status === "expedition") fieldSites.add(anomaly.bodyName);
	}
	return {
		contacts,
		routes: getOperationRoutes(ships, contacts, fieldSites, day),
		hazards: readOperationHazards(ships, day),
	};
}
