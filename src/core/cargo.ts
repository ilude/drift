// Cargo hold management and mission order execution.
// Ships with cargo capacity carry items between colonies following sequential mission steps.

import { getResourceDef, RESOURCES } from "../data/resources";
import type { ColonyState, MissionStep, ShipEntry } from "../types";
import { assembleFlatPack, canPlanOutpost, foundOutpost, recordFreightDelivery } from "./colonies";
import { getProductionDef } from "./colony-economy";
import { findBody } from "./entities";
import { addCoalescedNotification } from "./notifications";
import { state } from "./state";

// Loading/unloading rate: 1000 kg per sim-day
const CARGO_TRANSFER_RATE_KG_PER_DAY = 1000;
export const OUTPOST_CARGO_KG = itemWeightKg("flat-outpost-kit") + itemWeightKg("flat-mine");

export function getCargoWeightKg(ship: ShipEntry): number {
	let weight = 0;
	for (const [itemId, qty] of Object.entries(ship.cargoHold)) {
		weight += qty * itemWeightKg(itemId);
	}
	return weight;
}

export function getCargoCapacityKg(ship: ShipEntry): number {
	const design = ship.designId ? state.shipDesigns.get(ship.designId) : undefined;
	return ship.designStats?.cargoCapacityKg ?? design?.cargoCapacityKg ?? 0;
}

function itemWeightKg(itemId: string): number {
	return getProductionDef(itemId)?.massKg ?? 1;
}

function getColonyStock(colony: ColonyState, itemId: string): number {
	if (itemId === "supplies") return colony.stockpile.supplies;
	if (itemId === "fuel") return colony.stockpile.fuelKg;
	const stock = itemId.startsWith("flat-")
		? colony.stockpile.flatPacked
		: colony.stockpile.resources;
	return stock[itemId] ?? 0;
}

function setColonyStock(colony: ColonyState, itemId: string, value: number): void {
	if (itemId === "supplies") colony.stockpile.supplies = value;
	else if (itemId === "fuel") colony.stockpile.fuelKg = value;
	else if (itemId.startsWith("flat-")) colony.stockpile.flatPacked[itemId] = value;
	else colony.stockpile.resources[itemId] = value;
}

function changeHold(ship: ShipEntry, itemId: string, delta: number): void {
	const next = (ship.cargoHold[itemId] ?? 0) + delta;
	if (next > 0) ship.cargoHold[itemId] = next;
	else delete ship.cargoHold[itemId];
}

function advanceStep(ship: ShipEntry): void {
	ship.cargoTransfer = undefined;
	ship.missionOrderIndex++;
	if (ship.missionOrderIndex >= ship.missionOrders.length) {
		// Past the end with no repeat — stay at end (idle)
		ship.missionOrderIndex = ship.missionOrders.length;
	}
}

function cargoProgress(ship: ShipEntry, step: MissionStep) {
	if (ship.cargoTransfer?.stepId !== step.id) {
		ship.cargoTransfer = { stepId: step.id, carryKg: 0, movedUnits: 0, elapsedDays: 0 };
	}
	return ship.cargoTransfer;
}

function station(ship: ShipEntry): string {
	return ship.stationTarget ?? ship.hostPlanetName;
}

export function cargoItemName(id: string): string {
	if (id === "*raw") return "All raw minerals";
	if (id === "fuel") return "Fuel";
	if (id === "supplies") return "Colony supplies";
	return getProductionDef(id)?.name ?? getResourceDef(id)?.name ?? id;
}

function holdForStock(ship: ShipEntry, colony: ColonyState, step: MissionStep, id: string): void {
	const reason = `Waiting for ${cargoItemName(id)} at ${colony.bodyName}`;
	if (id === "flat-outpost-kit" && step.holdReason !== reason)
		addCoalescedNotification("info", `${ship.data.name}: ${reason}`, {
			shipName: ship.data.name,
			cause: reason,
		});
	step.holdReason = reason;
}

function tickOutpostKit(ship: ShipEntry, step: MissionStep, days: number): void {
	const id = "flat-outpost-kit";
	const name = station(ship);
	const [body] = findBody(name);
	if (!(ship.cargoHold[id] > 0) || state.colonies.has(name) || !body || !canPlanOutpost(body)) {
		const reason = state.colonies.has(name)
			? "already founded"
			: "a kit and a surveyed solid body are required";
		step.holdReason = `Outpost deployment skipped at ${name}: ${reason}.`;
		addCoalescedNotification("mission-complete", step.holdReason, { shipName: ship.data.name });
		advanceStep(ship);
		return;
	}
	delete step.holdReason;
	const progress = cargoProgress(ship, step);
	progress.carryKg += CARGO_TRANSFER_RATE_KG_PER_DAY * days;
	if (progress.carryKg + 1e-9 < itemWeightKg(id)) return;
	if (foundOutpost(body)) {
		ship.hostPlanetName = name;
		ship.stationTarget = null;
		changeHold(ship, id, -1);
		advanceStep(ship);
	}
}

function moveCargo(
	ship: ShipEntry,
	colony: ColonyState,
	step: MissionStep,
	itemId: string,
	limit: number,
): number {
	const progress = cargoProgress(ship, step);
	const unitKg = itemWeightKg(itemId);
	const moved = Math.min(limit, Math.floor((progress.carryKg + 1e-9) / unitKg));
	if (moved <= 0) return 0;
	const loading = step.type === "load-cargo";
	const delta = loading ? moved : -moved;
	changeHold(ship, itemId, delta);
	setColonyStock(colony, itemId, getColonyStock(colony, itemId) - delta);
	if (!loading && step.deploy) {
		for (let i = 0; i < moved; i++) assembleFlatPack(colony, itemId);
	}
	if (!loading && getResourceDef(itemId)?.minable) recordFreightDelivery(colony, itemId, moved);
	progress.movedUnits += moved;
	progress.carryKg = Math.max(0, progress.carryKg - moved * unitKg);
	return moved;
}

function cargoUnits(ship: ShipEntry, colony: ColonyState, loading: boolean, id: string): number {
	if (!loading) return Math.floor(ship.cargoHold[id] ?? 0);
	const freeKg = Math.max(0, getCargoCapacityKg(ship) - getCargoWeightKg(ship));
	return Math.floor(Math.min(getColonyStock(colony, id), freeKg / itemWeightKg(id)));
}

function tickRawCargo(
	ship: ShipEntry,
	colony: ColonyState,
	step: MissionStep,
	loading: boolean,
): void {
	const progress = cargoProgress(ship, step);
	for (const { id } of RESOURCES) {
		const moved = moveCargo(ship, colony, step, id, cargoUnits(ship, colony, loading, id));
		if (moved && progress.carryKg < 1) break;
	}
	const available = cargoAvailable(ship, colony, "*raw", loading);
	const full = loading && getCargoCapacityKg(ship) - getCargoWeightKg(ship) < 1;
	delete step.holdReason;
	if (available) return;
	if (loading && step.minLoadKg && !full && !haulLoadReady(step, progress)) {
		step.holdReason = `Waiting for minerals at ${colony.bodyName} (${progress.movedUnits}/${step.minLoadKg} kg loaded)`;
		return;
	}
	advanceStep(ship);
}

function haulLoadReady(
	step: MissionStep,
	progress: NonNullable<ShipEntry["cargoTransfer"]>,
): boolean {
	return (
		progress.movedUnits >= (step.minLoadKg ?? 0) ||
		(progress.movedUnits > 0 && progress.elapsedDays >= (step.maxWaitDays ?? Infinity))
	);
}

/** Cargo moves in whole units, retaining fractional handling time only while moving an item. */
function tickCargoStep(ship: ShipEntry, step: MissionStep, simDt: number): void {
	if (ship.shipState !== "orbiting" || getMissionTransferTarget(ship)) return;
	const itemId = step.itemId;
	if (!itemId) {
		advanceStep(ship);
		return;
	}
	const loading = step.type === "load-cargo";
	if (itemId === "flat-outpost-kit" && !loading && step.deploy) {
		tickOutpostKit(ship, step, simDt);
		return;
	}
	const colony = state.colonies.get(station(ship));
	if (!colony) {
		step.holdReason = `No colony stockpile at ${station(ship)}`;
		return;
	}
	const progress = cargoProgress(ship, step);
	progress.elapsedDays += simDt;
	progress.carryKg += CARGO_TRANSFER_RATE_KG_PER_DAY * simDt;
	if (itemId === "*raw") {
		tickRawCargo(ship, colony, step, loading);
	} else {
		tickSingleCargo(ship, colony, step, itemId, loading);
	}
	if (ship.cargoTransfer === progress && !cargoAvailable(ship, colony, itemId, loading))
		progress.carryKg = 0;
}

function cargoAvailable(
	ship: ShipEntry,
	colony: ColonyState,
	id: string,
	loading: boolean,
): boolean {
	return id === "*raw"
		? RESOURCES.some((resource) => cargoUnits(ship, colony, loading, resource.id) > 0)
		: cargoUnits(ship, colony, loading, id) > 0;
}

function tickSingleCargo(
	ship: ShipEntry,
	colony: ColonyState,
	step: MissionStep,
	id: string,
	loading: boolean,
): void {
	const progress = cargoProgress(ship, step);
	const available = cargoUnits(ship, colony, loading, id);
	const requested = step.quantity != null && step.quantity > 0 ? Math.ceil(step.quantity) : Infinity;
	const limit = Math.min(available, requested - progress.movedUnits);
	const moved = moveCargo(ship, colony, step, id, limit);
	if (loading && id.startsWith("flat-")) {
		if (progress.movedUnits >= requested || (requested === Infinity && moved > 0 && moved >= limit)) {
			delete step.holdReason;
			advanceStep(ship);
		} else reportPackLoadHold(ship, colony, step, id);
		return;
	}
	step.holdReason =
		step.deploy && !progress.movedUnits && !available
			? `No ${cargoItemName(id)} aboard to deploy`
			: undefined;
	if (moved >= limit) advanceStep(ship);
}

function reportPackLoadHold(
	ship: ShipEntry,
	colony: ColonyState,
	step: MissionStep,
	id: string,
): void {
	if (getCargoCapacityKg(ship) - getCargoWeightKg(ship) < itemWeightKg(id)) {
		step.holdReason = `No space for ${cargoItemName(id)}`;
	} else if (getColonyStock(colony, id) < 1) holdForStock(ship, colony, step, id);
	else delete step.holdReason;
}

/** Cargo without an explicit station may come from an older save. Infer its preceding leg. */
function cargoStation(ship: ShipEntry, step: MissionStep): string | undefined {
	if (step.targetBodyName) return step.targetBodyName;
	for (let i = ship.missionOrderIndex - 1; i >= 0; i--) {
		const prior = ship.missionOrders[i];
		if (prior.type === "transfer-to") return prior.target;
	}
	return undefined;
}

/** The active step may require travel, including a cargo step interrupted by a diversion. */
export function missionStepStation(ship: ShipEntry, step: MissionStep): string | undefined {
	if (step.type === "transfer-to") return step.target;
	if (step.type === "load-cargo" || step.type === "unload-cargo") return cargoStation(ship, step);
	return undefined;
}

export function getMissionTransferTarget(ship: ShipEntry): string | null {
	const step = ship.missionOrders[ship.missionOrderIndex];
	const target = step && missionStepStation(ship, step);
	return target && target !== station(ship) ? target : null;
}

/** Advance past a transfer-to step (called after arrival or when already at target). */
export function advanceMissionTransferStep(ship: ShipEntry): void {
	if (ship.missionOrders.length === 0) return;
	if (ship.missionOrderIndex >= ship.missionOrders.length) return;
	const step = ship.missionOrders[ship.missionOrderIndex];
	if (step.type === "transfer-to") {
		delete step.holdReason;
		advanceStep(ship);
	}
}

/** Only the exact mission step that launched this leg can claim the arrival. */
export function completeMissionTransfer(ship: ShipEntry, arrivalTarget: string): void {
	if (ship.status || ship.maintenance.hullIntegrity <= 0) return;
	const stepId = ship.missionTransferStepId;
	ship.missionTransferStepId = null;
	const step = ship.missionOrders[ship.missionOrderIndex];
	if (stepId && step?.id === stepId && missionStepStation(ship, step) === arrivalTarget) {
		advanceMissionTransferStep(ship);
	}
}

function installMission(ship: ShipEntry, orders: Omit<MissionStep, "id">[]): boolean {
	if (ship.status || ship.maintenance.hullIntegrity <= 0 || hasMissionOrders(ship)) return false;
	ship.missionOrders = orders.map((order) => ({
		...order,
		id: `mstep-${++state.idCounters.command}`,
	}));
	ship.missionOrderIndex = 0;
	ship.cargoTransfer = undefined;
	return true;
}

export function planDeployOutpost(ship: ShipEntry, home: string, frontier: string): boolean {
	const [body] = findBody(frontier);
	if (
		!state.colonies.has(home) ||
		state.colonies.has(frontier) ||
		!body ||
		!canPlanOutpost(body) ||
		getCargoCapacityKg(ship) - getCargoWeightKg(ship) < OUTPOST_CARGO_KG
	)
		return false;
	return installMission(ship, [
		{ type: "transfer-to", target: home },
		{ type: "load-cargo", targetBodyName: home, itemId: "flat-outpost-kit", quantity: 1 },
		{ type: "load-cargo", targetBodyName: home, itemId: "flat-mine", quantity: 1 },
		{ type: "transfer-to", target: frontier },
		{ type: "unload-cargo", targetBodyName: frontier, itemId: "flat-outpost-kit", deploy: true },
		{
			type: "unload-cargo",
			targetBodyName: frontier,
			itemId: "flat-mine",
			quantity: 1,
			deploy: true,
		},
		{ type: "transfer-to", target: home },
	]);
}

export function planHaulLoop(ship: ShipEntry, home: string, frontier: string): boolean {
	if (
		state.colonies.get(frontier)?.population !== 0 ||
		!state.colonies.has(home) ||
		home === frontier ||
		getCargoCapacityKg(ship) - getCargoWeightKg(ship) < 1
	)
		return false;
	return installMission(ship, [
		{ type: "transfer-to", target: frontier },
		{
			type: "load-cargo",
			targetBodyName: frontier,
			itemId: "*raw",
			minLoadKg: Math.max(1, Math.min(500, Math.ceil(getCargoCapacityKg(ship) * 0.25))),
			maxWaitDays: 7,
		},
		{ type: "transfer-to", target: home },
		{ type: "unload-cargo", targetBodyName: home, itemId: "*raw" },
		{ type: "repeat" },
	]);
}

/** Returns true if ship has active mission orders to execute. */
export function hasMissionOrders(ship: ShipEntry): boolean {
	return ship.missionOrders.length > 0 && ship.missionOrderIndex < ship.missionOrders.length;
}

/**
 * Tick the current mission step for a ship.
 * Called each frame from the ship tick loop. Transfer-to steps are handled externally
 * (main.ts calls getMissionTransferTarget + initiateTransfer). This function handles
 * load/unload/repeat steps only.
 */
export function tickMissionOrders(ship: ShipEntry, simDt: number): void {
	if (ship.status || ship.maintenance.hullIntegrity <= 0 || !hasMissionOrders(ship)) return;

	const step = ship.missionOrders[ship.missionOrderIndex];
	switch (step.type) {
		case "load-cargo":
		case "unload-cargo":
			tickCargoStep(ship, step, simDt);
			break;
		case "transfer-to":
			// If already at target, advance. Transfer initiation handled by main.ts.
			if (step.target === station(ship)) advanceMissionTransferStep(ship);
			break;
		case "repeat":
			ship.cargoTransfer = undefined;
			ship.missionOrderIndex = 0;
			break;
	}
}
