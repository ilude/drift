import { fuelAfterStation } from "../math/ship-physics";
import type { CommandResult, FleetOrderStep, FleetState, ShipEntry } from "../types";
import { canGrantShoreLeave, getSurveySpeedMultiplier } from "./colonies";
import { findShip, listRouteBodyNames, resolveEntity } from "./entities";
import { clearIntent, getClaimedTargets, publishIntent } from "./intents";
import { addCoalescedNotification } from "./notifications";
import {
	canReassignCommand,
	getPersonnelPort,
	recordPersonnelHistory,
	releaseCommandForReassignment,
	updateCaptainLocation,
} from "./personnel";
import {
	getShipFleet,
	getStationFuelUse,
	getSurveyDuration,
	resolveAssignedCaptain,
	resolveFleetCaptain,
	resolveShipSensorLevel,
} from "./ship-utils";
import { getDepartureWeatherHold } from "./site-profiles";
import { state } from "./state";
import {
	estimateShipLeg,
	estimateShipRoundTrip,
	initiateTransfer,
	resolveTransferBody,
} from "./transfers";

const MAX_SURVEY_LEVEL = 3;
const PREFLIGHT_RETRY_DAYS = 0.5;
const blockedUntil = new WeakMap<FleetState, { orderId: string; day: number }>();

export function createFleet(name: string): FleetState | null {
	const label = name.trim();
	if (
		!label ||
		[...state.fleets.values()].some((fleet) => fleet.name.toLowerCase() === label.toLowerCase())
	)
		return null;
	const fleet: FleetState = {
		id: `fleet-${state.idCounters.fleet++}`,
		name: label,
		shipNames: [],
		flagshipName: null,
		captainId: null,
		orders: [],
		orderIndex: 0,
		activeOrderId: null,
		participatingShips: [],
		detachedShips: [],
		diversionReasons: {},
		waitForDetached: false,
		paused: false,
		holdDaysRemaining: null,
		surveyLevel: null,
		surveyDoctrine: "together",
	};
	state.fleets.set(fleet.id, fleet);
	return fleet;
}

export function addFleetShip(fleet: FleetState, ship: ShipEntry): boolean {
	if (
		state.fleets.get(fleet.id) !== fleet ||
		ship.fleetId ||
		getShipFleet(ship) ||
		[...state.fleets.values()].some((entry) => entry.shipNames.includes(ship.data.name)) ||
		ship.maintenance.hullIntegrity <= 0
	)
		return false;
	ship.fleetId = fleet.id;
	ship.fleetCompletedOrderId = null;
	fleet.shipNames.push(ship.data.name);
	fleet.flagshipName ??= ship.data.name;
	return true;
}

export function setFleetFlagship(fleet: FleetState, name: string): boolean {
	if (!fleet.shipNames.includes(name)) return false;
	fleet.flagshipName = name;
	return true;
}

export function removeFleetShip(fleet: FleetState, name: string, destroyed = false): boolean {
	if (!fleet.shipNames.includes(name)) return false;
	const [ship] = findShip(name);
	if (ship?.fleetId === fleet.id) {
		ship.fleetId = null;
		ship.fleetCompletedOrderId = null;
	}
	fleet.shipNames = fleet.shipNames.filter((member) => member !== name);
	fleet.participatingShips = fleet.participatingShips.filter((member) => member !== name);
	fleet.detachedShips = fleet.detachedShips.filter((member) => member !== name);
	delete fleet.diversionReasons[name];
	if (fleet.fanOutSurveys) delete fleet.fanOutSurveys[name];
	if (fleet.flagshipName === name) fleet.flagshipName = fleet.shipNames[0] ?? null;
	if (fleet.participatingShips.length === 0 && !destroyed) fleet.activeOrderId = null;
	if (fleet.shipNames.length === 0) assignFleetCaptain(fleet, null);
	return true;
}

export function disbandFleet(fleet: FleetState): void {
	for (const name of fleet.shipNames) removeFleetShip(fleet, name);
	assignFleetCaptain(fleet, null);
	state.fleets.delete(fleet.id);
}

function getFleetAppointmentPort(fleet: FleetState): string | null {
	const [ship] = fleet.flagshipName ? findShip(fleet.flagshipName) : [null];
	return ship && getPersonnelPort(ship);
}

export function getFleetCaptainCandidates(fleet: FleetState, allowReassignment = false) {
	const port = getFleetAppointmentPort(fleet);
	if (!port) return [];
	return [...state.officers.values()]
		.filter(
			(person) =>
				!person.deceased &&
				person.rank === "commodore" &&
				person.colonyBodyName === port &&
				(!person.assignment ||
					(allowReassignment && person.id !== fleet.captainId && canReassignCommand(person, port))),
		)
		.sort((a, b) => b.skills.leadership - a.skills.leadership || a.id.localeCompare(b.id));
}

/** The commodore has an exclusive fleet command from their colony of appointment. */
export function assignFleetCaptain(
	fleet: FleetState,
	officerId: string | null,
	allowReassignment = false,
): boolean {
	if (state.fleets.get(fleet.id) !== fleet) return false;
	const previous = resolveFleetCaptain(fleet);
	if (fleet.captainId === officerId) return officerId === null || !!previous;
	const next = getFleetCaptainCandidates(fleet, allowReassignment).find(
		(person) => person.id === officerId,
	);
	if (officerId !== null && !next) return false;
	if (next?.assignment) {
		const port = getFleetAppointmentPort(fleet);
		if (!port || !releaseCommandForReassignment(next, port)) return false;
	}
	if (previous) {
		previous.assignment = null;
		recordPersonnelHistory(previous, `Relieved of command of ${fleet.name}`);
	}
	fleet.captainId = next?.id ?? null;
	if (next) {
		next.assignment = { kind: "fleet", fleetId: fleet.id };
		recordPersonnelHistory(next, `Assigned to command ${fleet.name}`);
	}
	return true;
}

type NewFleetOrder =
	| Omit<Extract<FleetOrderStep, { type: "hold" }>, "id">
	| Omit<Extract<FleetOrderStep, { target: string }>, "id">;

export function fleetOrderProblem(
	order: NewFleetOrder,
	doctrine: FleetState["surveyDoctrine"] = "together",
): string | null {
	if (order.type === "hold") {
		return order.days !== null && (!Number.isFinite(order.days) || order.days <= 0)
			? "Enter a positive number of hold days or leave it blank."
			: null;
	}
	if (!resolveTransferBody(order.target)) return "Choose a valid target body.";
	if (order.type === "survey" && doctrine === "together") {
		const survey = resolveEntity(order.target)[0]?.survey;
		if (!survey) return "That body cannot be surveyed.";
		if (survey.surveyLevel >= MAX_SURVEY_LEVEL) return `${order.target} is already fully surveyed.`;
	}
	return null;
}

export function addFleetOrder(fleet: FleetState, order: NewFleetOrder): FleetOrderStep | null {
	if (fleetOrderProblem(order, fleet.surveyDoctrine)) return null;
	const step = { ...order, id: `fleet-order-${state.idCounters["fleet-order"]++}` };
	fleet.orders.push(step);
	return step;
}

export function removeFleetOrder(fleet: FleetState, id: string): boolean {
	const index = fleet.orders.findIndex((step) => step.id === id);
	if (index < 0 || index < fleet.orderIndex || fleet.activeOrderId === id) return false;
	fleet.orders.splice(index, 1);
	return true;
}

function shipReady(ship: ShipEntry): boolean {
	return (
		ship.maintenance.hullIntegrity > 0 &&
		ship.shipState === "orbiting" &&
		(!ship.action.type || ship.action.type === "idle")
	);
}

export function currentFleetOrder(fleet: FleetState): FleetOrderStep | undefined {
	return fleet.orders[fleet.orderIndex];
}

function activeStep(fleet: FleetState): FleetOrderStep | undefined {
	const step = currentFleetOrder(fleet);
	return step?.id === fleet.activeOrderId ? step : undefined;
}

interface FleetPreflight {
	participatingShips: string[];
	blockingShips: { shipName: string; reason: string }[];
	skippedShips: string[];
	etaDays: number | null;
	regroupEtaUnknown?: boolean;
	surveyLevel: number | null;
	fanOutSurveys?: FleetState["fanOutSurveys"];
}

type MemberPlan = { etaDays: number } | { reason: string };

function estimateSurveyDays(ship: ShipEntry, step: FleetOrderStep, level: number | null): number {
	if (step.type !== "survey" || !level) return 0;
	const [entity] = resolveEntity(step.target);
	return entity ? getSurveyDuration(entity.mass, ship, level, getSurveySpeedMultiplier()) : 0;
}

function planJourney(
	ship: ShipEntry,
	step: FleetOrderStep,
	surveyLevel: number | null,
	fleetLeg = true,
): MemberPlan {
	if (step.type === "hold") return { etaDays: step.days ?? 0 };
	const target = resolveTransferBody(step.target);
	if (!target) return { reason: "Target is unavailable" };
	if ((ship.stationTarget ?? ship.hostPlanetName) === step.target)
		return { etaDays: estimateSurveyDays(ship, step, surveyLevel) };
	const hold = getDepartureWeatherHold(ship, step.target);
	if (hold) return { reason: hold };
	const leg = estimateShipLeg(ship, target, undefined, ship.fuelKg, fleetLeg);
	return leg
		? { etaDays: leg.transferDays + estimateSurveyDays(ship, step, surveyLevel) }
		: { reason: "Insufficient fuel or no valid route" };
}

function planMember(
	ship: ShipEntry | null,
	step: FleetOrderStep,
	surveyLevel: number | null,
): MemberPlan {
	if (!ship || ship.maintenance.hullIntegrity <= 0) return { reason: "Ship is unavailable" };
	if (!shipReady(ship) || ship.immediateCommand?.enabled) return { reason: "Ship is busy" };
	if (step.type === "survey" && !surveyLevel) return { reason: "Target cannot be surveyed" };
	if (surveyLevel && resolveShipSensorLevel(ship) < surveyLevel)
		return { reason: "No survey sensor for the required depth" };
	return planJourney(ship, step, surveyLevel);
}

function getSurveyLevel(step: FleetOrderStep): number | null {
	if (step.type !== "survey") return null;
	const [target] = resolveEntity(step.target);
	return target?.survey ? Math.min(MAX_SURVEY_LEVEL, target.survey.surveyLevel + 1) : null;
}

function inProgressEta(ship: ShipEntry, step: FleetOrderStep, level: number | null): number | null {
	if (ship.action.commandId !== step.id || ship.maintenance.hullIntegrity <= 0 || shipReady(ship))
		return null;
	if (ship.shipState === "transferring")
		return (
			ship.transferStartTime +
			ship.transferTimeDays -
			state.simTime.days +
			estimateSurveyDays(ship, step, level)
		);
	return ship.action.startTime + ship.action.duration - state.simTime.days;
}

function preflightMember(
	result: FleetPreflight,
	shipName: string,
	step: FleetOrderStep,
	isActive: boolean,
): void {
	const [ship] = findShip(shipName);
	const level = result.surveyLevel;
	if (
		!isActive &&
		ship &&
		ship.maintenance.hullIntegrity > 0 &&
		level &&
		resolveShipSensorLevel(ship) < level
	) {
		result.skippedShips.push(shipName);
		return;
	}
	result.participatingShips.push(shipName);
	if (isActive && ship?.fleetCompletedOrderId === step.id) return;
	const remaining = isActive && ship ? inProgressEta(ship, step, level) : null;
	const plan = remaining === null ? planMember(ship, step, level) : { etaDays: remaining };
	if ("reason" in plan) result.blockingShips.push({ shipName, reason: plan.reason });
	else result.etaDays = Math.max(result.etaDays ?? 0, plan.etaDays);
}

function finalizePreflight(
	result: FleetPreflight,
	fleet: FleetState,
	step: FleetOrderStep,
	isActive: boolean,
): void {
	if (!result.participatingShips.length) {
		for (const name of result.skippedShips)
			result.blockingShips.push({
				shipName: name,
				reason: result.fanOutSurveys
					? "Requires a survey-capable ship with a captain or surveyor design"
					: "No survey sensor for the required depth",
			});
	}
	if (result.blockingShips.length || (step.type === "hold" && step.days === null))
		result.etaDays = null;
	else if (step.type === "hold" && isActive) result.etaDays = fleet.holdDaysRemaining;
}

type SurveyStep = Extract<FleetOrderStep, { target: string }>;
type FanOutSurveys = NonNullable<FleetState["fanOutSurveys"]>;
type FanOutSurvey = FanOutSurveys[string];

function fanOutCandidates(rendezvous: string) {
	const [anchor] = resolveEntity(rendezvous);
	if (!anchor) return [];
	return listRouteBodyNames(true)
		.flatMap((name) => {
			const [entity] = resolveEntity(name);
			if (!entity?.survey || entity.survey.surveyLevel >= MAX_SURVEY_LEVEL) return [];
			const { x, y, z } = entity.position;
			return [
				{
					name,
					level: entity.survey.surveyLevel + 1,
					distance: Math.hypot(x - anchor.position.x, y - anchor.position.y, z - anchor.position.z),
				},
			];
		})
		.sort((a, b) => a.level - b.level || a.distance - b.distance || a.name.localeCompare(b.name));
}

function planFanOutJourney(ship: ShipEntry, step: SurveyStep, survey?: FanOutSurvey) {
	const regroup = { ...step, type: "transfer" } as const;
	if (!survey || survey.surveyed) {
		const plan = planJourney(ship, regroup, null, false);
		return "reason" in plan ? plan : { ...plan, fuelBudget: ship.fuelKg };
	}
	const target = resolveTransferBody(survey.target);
	const rendezvous = resolveTransferBody(step.target);
	if (!target || !rendezvous) return { reason: "Survey target or rendezvous is unavailable" };
	const hold = getDepartureWeatherHold(ship, survey.target);
	if (hold) return { reason: hold };
	const scan = { ...step, type: "survey", target: survey.target } as const;
	const surveyDays = estimateSurveyDays(ship, scan, survey.level);
	const use = getStationFuelUse(ship, surveyDays, canGrantShoreLeave(survey.target), true);
	const trip = estimateShipRoundTrip(ship, target, rendezvous, ship.fuelKg, use);
	if (trip) {
		return {
			etaDays: trip.outbound.transferDays + surveyDays + trip.returnLeg.transferDays,
			fuelBudget: trip.outboundBudgetKg,
		};
	}
	return { reason: "Insufficient fuel for survey and rendezvous" };
}

function canFanOut(ship: ShipEntry): boolean {
	if (!resolveShipSensorLevel(ship)) return false;
	// Legacy ships already act as surface surveyors. Other fitted ships need a named captain.
	return (
		!ship.designId ||
		state.shipDesigns.get(ship.designId)?.role === "surveyor" ||
		!!resolveAssignedCaptain(ship)
	);
}

function preflightFanOutMember(
	result: FleetPreflight,
	shipName: string,
	step: SurveyStep,
	surveys: FanOutSurveys,
	candidates: ReturnType<typeof fanOutCandidates>,
	isActive: boolean,
): void {
	const [ship] = findShip(shipName);
	if (!isActive && ship && !canFanOut(ship)) {
		result.skippedShips.push(shipName);
		return;
	}
	result.participatingShips.push(shipName);
	if (isActive && ship?.fleetCompletedOrderId === step.id) return;
	if (!ship || ship.maintenance.hullIntegrity <= 0) {
		result.blockingShips.push({ shipName, reason: "Ship is unavailable" });
		return;
	}
	const eta = isActive ? fanOutInProgressEta(ship, step, surveys[shipName]) : null;
	if (eta?.regroupEtaUnknown) result.regroupEtaUnknown = true;
	const plan = eta ?? planReadyFanOutMember(ship, step, surveys, candidates, isActive);
	if ("reason" in plan) result.blockingShips.push({ shipName, reason: plan.reason });
	else result.etaDays = Math.max(result.etaDays ?? 0, plan.etaDays);
}

function fanOutInProgressEta(
	ship: ShipEntry,
	step: SurveyStep,
	survey?: FanOutSurvey,
): { etaDays: number; regroupEtaUnknown?: boolean } | null {
	if (!survey || survey.surveyed) {
		const etaDays = inProgressEta(ship, { ...step, type: "transfer" }, null);
		return etaDays === null ? null : { etaDays };
	}
	const scan = { ...step, target: survey.target };
	const eta = inProgressEta(ship, scan, survey.level);
	if (eta === null) return null;
	if (survey.target === step.target) return { etaDays: eta };
	return estimateActiveRegroup(ship, scan, step.target, survey.level, eta);
}

function estimateActiveRegroup(
	ship: ShipEntry,
	scan: SurveyStep,
	regroupAt: string,
	level: number,
	eta: number,
) {
	const target = resolveTransferBody(scan.target);
	const rendezvous = resolveTransferBody(regroupAt);
	const enRoute = ship.shipState === "transferring";
	const scanDays = Math.max(0, enRoute ? estimateSurveyDays(ship, scan, level) : eta);
	const pendingBurn =
		enRoute && ship.transferTimeDays > 0
			? (ship.transferFuelTotal * Math.max(0, eta - scanDays)) / ship.transferTimeDays
			: 0;
	const use = getStationFuelUse(ship, scanDays, canGrantShoreLeave(scan.target), true);
	const afterScan = fuelAfterStation(Math.max(0, ship.fuelKg - pendingBurn), use);
	const regroup = target && rendezvous && estimateShipLeg(ship, rendezvous, target, afterScan);
	return regroup
		? { etaDays: eta + regroup.transferDays }
		: { etaDays: eta, regroupEtaUnknown: true };
}

function preflightFanOut(
	result: FleetPreflight,
	fleet: FleetState,
	step: SurveyStep,
	names: string[],
	isActive: boolean,
) {
	const surveys: FanOutSurveys = (isActive && fleet.fanOutSurveys) || Object.create(null);
	result.fanOutSurveys = surveys;
	const candidates = isActive ? [] : fanOutCandidates(step.target);
	for (const name of names) preflightFanOutMember(result, name, step, surveys, candidates, isActive);
}

function planReadyFanOutMember(
	ship: ShipEntry,
	step: SurveyStep,
	surveys: FanOutSurveys,
	candidates: ReturnType<typeof fanOutCandidates>,
	isActive: boolean,
): MemberPlan {
	if (!shipReady(ship) || ship.immediateCommand?.enabled) return { reason: "Ship is busy" };
	if (isActive) return planFanOutJourney(ship, step, surveys[ship.data.name]);
	const claimed = getClaimedTargets(ship.data.name);
	const assigned = new Set(Object.values(surveys).map((survey) => survey.target));
	const level = resolveShipSensorLevel(ship);
	let failure: MemberPlan | undefined;
	for (const candidate of candidates) {
		if (candidate.level > level || claimed.has(candidate.name) || assigned.has(candidate.name))
			continue;
		const survey = { target: candidate.name, level: candidate.level };
		const plan = planFanOutJourney(ship, step, survey);
		if ("reason" in plan) {
			failure ??= plan;
			continue;
		}
		surveys[ship.data.name] = survey;
		return plan;
	}
	return failure ?? planFanOutJourney(ship, step);
}

/** No side effects. All proposed participants must pass before the step opens. */
export function preflightFleetOrder(
	fleet: FleetState,
	step = currentFleetOrder(fleet),
): FleetPreflight {
	const isActive = !!step && step.id === fleet.activeOrderId;
	const surveyLevel = step ? (isActive ? fleet.surveyLevel : getSurveyLevel(step)) : null;
	const result: FleetPreflight = {
		participatingShips: [],
		blockingShips: [],
		skippedShips: [],
		etaDays: null,
		surveyLevel,
	};
	if (!step) return result;
	const names = preflightParticipants(result, fleet, isActive);
	const fanOut = isActive ? !!fleet.fanOutSurveys : fleet.surveyDoctrine === "fan-out";
	if (step.type === "survey" && fanOut) preflightFanOut(result, fleet, step, names, isActive);
	else for (const name of names) preflightMember(result, name, step, isActive);
	finalizePreflight(result, fleet, step, isActive);
	return result;
}

function preflightParticipants(result: FleetPreflight, fleet: FleetState, isActive: boolean) {
	const names = isActive ? fleet.participatingShips : fleet.shipNames;
	return names.filter((name) => {
		if (!fleet.detachedShips.includes(name)) return true;
		if (fleet.waitForDetached && !isDestroyedFleetMember(name))
			result.blockingShips.push({ shipName: name, reason: "Waiting for detached ship to rejoin" });
		return false;
	});
}

export function detachFleetShip(fleet: FleetState, name: string): boolean {
	if (!fleet.shipNames.includes(name) || fleet.detachedShips.includes(name)) return false;
	fleet.detachedShips.push(name);
	const [ship] = findShip(name);
	if (ship) ship.fleetCompletedOrderId = null;
	return true;
}

/** Safety suspends the barrier; a player can then resume with or without the detached ship. */
export function suspendFleetShip(ship: ShipEntry, safety: boolean, reason: string): void {
	const fleet = getShipFleet(ship);
	const name = ship.data.name;
	if (!fleet || !getFleetDirective(ship) || !detachFleetShip(fleet, name)) return;
	fleet.diversionReasons = { ...fleet.diversionReasons, [name]: reason };
	if (!safety || !fleet.activeOrderId) return;
	fleet.paused = true;
	addCoalescedNotification(
		"fleet-diverted",
		`${fleet.name} paused: ${name} diverted for ${reason}`,
		{ shipName: name, cause: reason },
	);
}

function isDestroyedFleetMember(name: string): boolean {
	const [ship] = findShip(name);
	return !!ship && ship.maintenance.hullIntegrity <= 0;
}

function detachDestroyedMembers(fleet: FleetState): void {
	for (const name of fleet.shipNames) {
		if (!isDestroyedFleetMember(name) || fleet.diversionReasons[name] === "Hull destroyed") continue;
		detachFleetShip(fleet, name);
		fleet.diversionReasons = { ...fleet.diversionReasons, [name]: "Hull destroyed" };
	}
}

export function rejoinFleetShip(fleet: FleetState, name: string): boolean {
	const [ship] = findShip(name);
	if (!ship || !fleet.detachedShips.includes(name) || !shipReady(ship)) return false;
	const step = activeStep(fleet);
	fleet.detachedShips = fleet.detachedShips.filter((member) => member !== name);
	if (
		step &&
		fleet.participatingShips.includes(name) &&
		"reason" in
			(fleet.fanOutSurveys && step.type === "survey"
				? planFanOutJourney(ship, step, fleet.fanOutSurveys[name])
				: planMember(ship, step, fleet.surveyLevel))
	) {
		fleet.detachedShips.push(name);
		return false;
	}
	delete fleet.diversionReasons[name];
	blockedUntil.delete(fleet);
	return true;
}

export function resumeFleet(fleet: FleetState): void {
	if (activeStep(fleet)?.type === "hold" && fleet.holdDaysRemaining === null)
		fleet.holdDaysRemaining = 0;
	fleet.paused = false;
	blockedUntil.delete(fleet);
}

/** Only an event for the order currently bound to this participant can satisfy the barrier. */
export function completeFleetShipOrder(
	ship: ShipEntry,
	orderId: string,
	type: FleetOrderStep["type"],
): boolean {
	const fleet = getShipFleet(ship);
	const step = fleet && activeStep(fleet);
	if (
		!fleet ||
		step?.id !== orderId ||
		step.type !== type ||
		!fleet.participatingShips.includes(ship.data.name) ||
		fleet.detachedShips.includes(ship.data.name) ||
		ship.maintenance.hullIntegrity <= 0
	)
		return false;
	ship.fleetCompletedOrderId = orderId;
	return true;
}

/** Bind arrival to the participant and order that launched the transfer, not its host planet. */
function fleetArrival(ship: ShipEntry, targetBodyName: string): FleetState | undefined {
	const fleet = getShipFleet(ship);
	const step = fleet && activeStep(fleet);
	if (
		!fleet ||
		!step ||
		step.type === "hold" ||
		getFleetDirectiveTarget(fleet, ship, step) !== targetBodyName ||
		ship.action.type !== "transfer-to" ||
		ship.action.target !== targetBodyName ||
		ship.action.commandId !== step.id ||
		!fleet.participatingShips.includes(ship.data.name) ||
		fleet.detachedShips.includes(ship.data.name) ||
		ship.maintenance.hullIntegrity <= 0
	)
		return;
	return fleet;
}

export function completeFleetTransfer(ship: ShipEntry, targetBodyName: string): boolean {
	const fleet = fleetArrival(ship, targetBodyName);
	const step = fleet && activeStep(fleet);
	if (step?.type !== "transfer") return false;
	retainFleetLocation(ship, targetBodyName);
	return completeFleetShipOrder(ship, step.id, "transfer");
}

function retainFleetLocation(ship: ShipEntry, target: string): void {
	if (ship.hostPlanetName === target) return;
	ship.stationTarget = target;
	updateCaptainLocation(ship);
}

function getFleetDirectiveTarget(fleet: FleetState, ship: ShipEntry, step: SurveyStep): string {
	const survey = fleet.fanOutSurveys?.[ship.data.name];
	return step.type === "survey" && survey && !survey.surveyed ? survey.target : step.target;
}

export function completeFleetSurveyLeg(ship: ShipEntry, id: string): void {
	const fleet = getShipFleet(ship);
	const survey = fleet?.fanOutSurveys?.[ship.data.name];
	if (survey && fleet?.activeOrderId === id && !fleet.detachedShips.includes(ship.data.name)) {
		survey.surveyed = true;
		clearIntent(ship.data.name);
	} else completeFleetShipOrder(ship, id, "survey");
}

export function startFleetSurveyOnArrival(ship: ShipEntry, targetBodyName: string): boolean {
	const fleet = fleetArrival(ship, targetBodyName);
	const step = fleet && activeStep(fleet);
	if (!fleet || step?.type !== "survey") return false;
	retainFleetLocation(ship, targetBodyName);
	const survey = fleet.fanOutSurveys?.[ship.data.name];
	if (fleet.fanOutSurveys && (!survey || survey.surveyed)) {
		completeFleetShipOrder(ship, step.id, "survey");
		clearIntent(ship.data.name);
		return false;
	}
	return startFleetSurvey(ship, step.id, targetBodyName, survey?.level ?? fleet.surveyLevel);
}

export function startFleetSurvey(
	ship: ShipEntry,
	id: string,
	target: string,
	level: number | null,
): boolean {
	const [entity] = resolveEntity(target);
	if (!level || !entity?.survey || resolveShipSensorLevel(ship) < level) return false;
	if (entity.survey.surveyLevel >= level) {
		completeFleetSurveyLeg(ship, id);
		return false;
	}
	ship.action = {
		type: "survey-nearest",
		commandId: id,
		target,
		startTime: state.simTime.days,
		duration: getSurveyDuration(entity.mass, ship, level, getSurveySpeedMultiplier()),
		progress: 0,
		surveyLevel: level,
	};
	publishIntent(ship.data.name, { type: "surveying", target, shipName: ship.data.name });
	return true;
}

export function getFleetDirective(ship: ShipEntry): CommandResult | null {
	const fleet = getShipFleet(ship);
	if (
		!fleet ||
		fleet.detachedShips.includes(ship.data.name) ||
		(!fleet.paused && !currentFleetOrder(fleet))
	)
		return null;
	const step = activeStep(fleet);
	if (
		!step ||
		fleet.paused ||
		step.type === "hold" ||
		!fleet.participatingShips.includes(ship.data.name) ||
		ship.fleetCompletedOrderId === step.id
	)
		return { action: "idle" };
	const target = getFleetDirectiveTarget(fleet, ship, step);
	const survey = fleet.fanOutSurveys?.[ship.data.name];
	const regrouping = step.type === "survey" && fleet.fanOutSurveys && (!survey || survey.surveyed);
	return { action: regrouping ? "transfer" : step.type, target };
}

/** Dispatch an already-approved directive; safety arbitration happens before entering here. */
export function dispatchFleetOrder(ship: ShipEntry, command: CommandResult): void {
	const fleet = getShipFleet(ship);
	const step = fleet && activeStep(fleet);
	const targetName = command.target;
	if (!fleet || !step || step.type === "hold" || !targetName || command.action === "idle") return;
	const solo = step.type === "survey" && !!fleet.fanOutSurveys;
	const survey = fleet.fanOutSurveys?.[ship.data.name];
	if ((ship.stationTarget ?? ship.hostPlanetName) === targetName) {
		runFleetOrderAtStation(ship, fleet, step, command.action, targetName);
		return;
	}
	const plan = solo ? planFanOutJourney(ship, step, survey) : { fuelBudget: ship.fuelKg };
	if ("reason" in plan) return;
	const target = resolveTransferBody(targetName);
	if (!target || !initiateTransfer(ship, target, false, plan.fuelBudget, !solo)) return;
	ship.action = {
		type: "transfer-to",
		commandId: step.id,
		target: targetName,
		startTime: 0,
		duration: 0,
		progress: 0,
	};
	publishIntent(ship.data.name, {
		type: "transferring",
		destination: targetName,
		shipName: ship.data.name,
	});
}

function runFleetOrderAtStation(
	ship: ShipEntry,
	fleet: FleetState,
	step: SurveyStep,
	action: CommandResult["action"],
	target: string,
): void {
	if (action === "survey") {
		startFleetSurvey(
			ship,
			step.id,
			target,
			fleet.fanOutSurveys?.[ship.data.name]?.level ?? fleet.surveyLevel,
		);
		return;
	}
	completeFleetShipOrder(ship, step.id, step.type);
	if (fleet.fanOutSurveys) clearIntent(ship.data.name);
}

function tickFleetHold(
	fleet: FleetState,
	simDtDays: number,
	step: FleetOrderStep,
	participants: ShipEntry[],
): void {
	if (
		step.type !== "hold" ||
		fleet.holdDaysRemaining === null ||
		!participants.length ||
		!participants.every(shipReady)
	)
		return;
	fleet.holdDaysRemaining = Math.max(0, fleet.holdDaysRemaining - simDtDays);
	if (fleet.holdDaysRemaining === 0) {
		for (const ship of participants) completeFleetShipOrder(ship, step.id, "hold");
	}
}

/** Retry blocked simulation checks on a half-day cadence. UI previews stay independent. */
export function readyFleetPreflight(
	fleet: FleetState,
	step = currentFleetOrder(fleet),
): FleetPreflight | null {
	if (!step) return null;
	const blocked = blockedUntil.get(fleet);
	const day = state.simTime.days;
	if (blocked?.orderId === step.id && day < blocked.day) return null;
	const plan = preflightFleetOrder(fleet, step);
	if (plan.blockingShips.length || !plan.participatingShips.length) {
		blockedUntil.set(fleet, { orderId: step.id, day: day + PREFLIGHT_RETRY_DAYS });
		return null;
	}
	blockedUntil.delete(fleet);
	return plan;
}

function openFleetOrder(fleet: FleetState, step: FleetOrderStep): void {
	const plan = readyFleetPreflight(fleet, step);
	if (!plan) return;
	fleet.activeOrderId = step.id;
	fleet.participatingShips = plan.participatingShips;
	fleet.holdDaysRemaining = step.type === "hold" ? step.days : null;
	fleet.surveyLevel = plan.surveyLevel;
	fleet.fanOutSurveys = plan.fanOutSurveys;
	for (const [name, survey] of Object.entries(fleet.fanOutSurveys ?? {})) {
		const [ship] = findShip(name);
		if (ship) ship.surveyPlan = null;
		publishIntent(name, { type: "survey-plan", targets: [survey.target], shipName: name });
	}
}

function tickFleet(fleet: FleetState, simDtDays: number): void {
	detachDestroyedMembers(fleet);
	const step = currentFleetOrder(fleet);
	if (fleet.paused || !step) return;
	if (!fleet.activeOrderId) {
		openFleetOrder(fleet, step);
		return;
	}
	if (
		fleet.waitForDetached &&
		fleet.participatingShips.some(
			(name) => fleet.detachedShips.includes(name) && !isDestroyedFleetMember(name),
		)
	)
		return;
	const names = fleet.participatingShips.filter((name) => !fleet.detachedShips.includes(name));
	const members = names.flatMap((name) => {
		const [ship] = findShip(name);
		return ship ? [ship] : [];
	});
	const allDestroyed = fleet.participatingShips.every(isDestroyedFleetMember);
	if ((!names.length && !allDestroyed) || members.length !== names.length) return;
	tickFleetHold(fleet, simDtDays, step, members);
	if (!members.every((ship) => ship.fleetCompletedOrderId === fleet.activeOrderId)) return;
	fleet.orderIndex++;
	fleet.activeOrderId = null;
	fleet.participatingShips = [];
	fleet.holdDaysRemaining = null;
	fleet.surveyLevel = null;
	fleet.fanOutSurveys = undefined;
}

export function getFleetDispatchCandidates(fleet: FleetState): ShipEntry[] {
	const step = activeStep(fleet);
	if (fleet.paused || !step || step.type === "hold") return [];
	return fleet.participatingShips.flatMap((name) => {
		const [ship] = findShip(name);
		return ship &&
			shipReady(ship) &&
			getFleetDirective(ship)?.action !== "idle" &&
			!fleet.detachedShips.includes(name)
			? [ship]
			: [];
	});
}

export function tickFleets(simDtDays: number): void {
	for (const fleet of state.fleets.values()) tickFleet(fleet, simDtDays);
}
