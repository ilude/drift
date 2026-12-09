import { crewDeploymentDays } from "../data/research";
import { deriveOperationalProfile, getPassengerGCap } from "../math/ship-design-calc";
import { ENGINE_TYPES, stationFuelUse } from "../math/ship-physics";
import type {
	AppState,
	Commander,
	FleetState,
	OfficerSkills,
	OfficerState,
	OperationalProfile,
	ShipEntry,
	ShipPhysicsState,
} from "../types";
import { state } from "./state";

const ACTING_COMMANDER: Readonly<Commander> & { skills: Readonly<OfficerSkills> } = Object.freeze({
	caution: 0.3,
	initiative: 0.3,
	experience: 0,
	skills: Object.freeze({ navigation: 0, survey: 0, engineering: 0, leadership: 0 }),
});

const POSITRONIC_COMMANDER = Object.freeze({
	caution: 1,
	initiative: 0.15,
	experience: 0,
	skills: Object.freeze({ navigation: 0.15, survey: 0.15, engineering: 0.15, leadership: 0.15 }),
});

export function resolveOperationalProfile(ship: ShipEntry): OperationalProfile | undefined {
	const snapshot = ship.designStats?.operationalProfile;
	if (snapshot) return snapshot;
	const design = state.shipDesigns.get(ship.designId ?? "");
	return (
		design &&
		(design.operationalProfile ??
			deriveOperationalProfile(design, state.engineDesigns.get(design.engineDesignId)))
	);
}

export function shipUsesCrewMorale(ship: ShipEntry): boolean {
	return ship.crew.count !== 0;
}

export function resolveCrewDeploymentLimit(ship: ShipEntry): number {
	return crewDeploymentDays(
		ship.crew.count,
		resolveOperationalProfile(ship)?.deploymentDays ?? 180,
		state.researchedTechs,
	);
}

export function getCrewDaysAway(ship: ShipEntry, time: number): number {
	return Math.max(0, time - ship.crew.lastShoreLeave - (ship.crew.hibernationDaysSaved ?? 0));
}

export function resolveAssignedCaptain(
	ship: ShipEntry,
	game: Pick<AppState, "officers"> = state,
): OfficerState | undefined {
	if (ship.crew.count === 0 || resolveOperationalProfile(ship)?.positronicBridge) return undefined;
	const officer = ship.captainId ? game.officers.get(ship.captainId) : undefined;
	return !officer?.deceased &&
		!officer?.stranded &&
		(officer?.groundedUntilDay ?? 0) <= state.simTime.days &&
		officer?.assignment?.kind === "ship" &&
		officer.assignment.shipName === ship.data.name
		? officer
		: undefined;
}

export function getShipFleet(
	ship: ShipEntry,
	game: Pick<AppState, "fleets"> = state,
): FleetState | undefined {
	const fleet = game.fleets.get(ship.fleetId ?? "");
	return fleet?.shipNames.includes(ship.data.name) ? fleet : undefined;
}

export function resolveFleetCaptain(
	fleet: FleetState,
	game: Pick<AppState, "officers"> = state,
): OfficerState | undefined {
	const officer = game.officers.get(fleet.captainId ?? "");
	return !officer?.deceased &&
		officer?.rank === "commodore" &&
		officer.assignment?.kind === "fleet" &&
		officer.assignment.fleetId === fleet.id
		? officer
		: undefined;
}

export function getFleetAura(
	fleet: FleetState,
	game: Pick<AppState, "officers"> = state,
): OfficerSkills {
	const skills = resolveFleetCaptain(fleet, game)?.skills;
	const share = (skill = 0) => Math.max(0, skill) * 0.5;
	return {
		navigation: share(skills?.navigation),
		survey: share(skills?.survey),
		engineering: share(skills?.engineering),
		leadership: share(skills?.leadership),
	};
}

export function getFleetCoordination(fleet: FleetState): number {
	return Math.min(0.1, getFleetAura(fleet).leadership * 0.4);
}

function joinedFleet(ship: ShipEntry, game: Pick<AppState, "fleets">) {
	const fleet = getShipFleet(ship, game);
	return fleet?.detachedShips.includes(ship.data.name) ? undefined : fleet;
}

export function resolveCommander(
	ship: ShipEntry,
	game: Pick<AppState, "officers"> & Partial<Pick<AppState, "fleets">> = state,
) {
	if (resolveOperationalProfile(ship)?.positronicBridge) return POSITRONIC_COMMANDER;
	if (ship.crew.count === 0) return ACTING_COMMANDER;
	const captain = resolveAssignedCaptain(ship, game) ?? ACTING_COMMANDER;
	const fleet = game.fleets && joinedFleet(ship, { fleets: game.fleets });
	if (!fleet?.captainId) return captain;
	const aura = getFleetAura(fleet, game);
	const combined = (skill: keyof OfficerSkills) =>
		Math.min(0.5, captain.skills[skill] + aura[skill]);
	return {
		...captain,
		skills: {
			navigation: combined("navigation"),
			survey: combined("survey"),
			engineering: combined("engineering"),
			leadership: combined("leadership"),
		},
	};
}

export function getStationFuelUse(
	ship: ShipEntry,
	days: number,
	atColony: boolean,
	active: boolean,
) {
	const profile = resolveOperationalProfile(ship);
	const plantBurn = (profile?.reactorFuelKgPerDay ?? 0) / Math.max(0.01, state.fuelBurnMultiplier);
	const stationBurn = (active ? 0.001 : 0.0005) * ship.fuelCapacityKg;
	return stationFuelUse(
		days,
		profile?.boilOffPctPerDay ?? 0,
		atColony ? 0 : stationBurn + plantBurn,
	);
}

function transferGCap(ship: ShipEntry, profile?: OperationalProfile): number | undefined {
	if (ship.crew.count !== 0) return profile?.effectiveCrewGCap ?? undefined;
	if (!ship.passengers?.length) return undefined;
	const design = state.shipDesigns.get(ship.designId ?? "");
	return getPassengerGCap(design?.components ?? [], ship.passengers.length);
}

export function resolveShipPhysics(ship: ShipEntry, fleetLeg = false): ShipPhysicsState {
	const navigationMod = 1 - resolveCommander(ship).skills.navigation;
	const fleet = fleetLeg ? joinedFleet(ship, state) : undefined;
	const opBurnFactor = fleet ? 1 - getFleetCoordination(fleet) : 1;
	const design = ship.designId ? state.shipDesigns.get(ship.designId) : undefined;
	const profile = resolveOperationalProfile(ship);
	if (design || ship.designStats) {
		const engineDesign = design && state.engineDesigns.get(design.engineDesignId);
		const stats = ship.designStats ?? design;
		return {
			fuelKg: ship.fuelKg,
			dryMassKg: ship.dryMassKg,
			accelG: stats?.accelG ?? 0,
			ispS: stats?.ispS ?? 0,
			fuelMod: (engineDesign?.fuelMod ?? 1) * navigationMod,
			opBurnKgPerDay: profile?.reactorFuelKgPerDay ?? 0,
			crewGCap: transferGCap(ship, profile),
			boilOffPctPerDay: profile?.boilOffPctPerDay,
			navFuelBonus: profile?.navFuelBonus,
			...(opBurnFactor !== 1 && { opBurnFactor }),
		};
	}
	const engine = ENGINE_TYPES.find((e) => e.id === ship.engineId) ?? ENGINE_TYPES[0];
	return {
		fuelKg: ship.fuelKg,
		dryMassKg: ship.dryMassKg,
		accelG: engine.accelG,
		ispS: engine.ispS,
		fuelMod: navigationMod,
		...(opBurnFactor !== 1 && { opBurnFactor }),
	};
}

export function resolveShipSurveyProfile(ship: ShipEntry): { level: number; speedMult: number } {
	if (!ship.designId) return { level: 1, speedMult: 1 };
	const profile = resolveOperationalProfile(ship);
	return { level: profile?.surveyLevel ?? 0, speedMult: profile?.sensorSpeedBonus ?? 1 };
}

export function resolveShipSensorLevel(ship: ShipEntry): number {
	return resolveShipSurveyProfile(ship).level;
}

export function resolveShipArmor(ship: ShipEntry): number {
	return ship.designStats?.armorHp ?? state.shipDesigns.get(ship.designId ?? "")?.armorHp ?? 0;
}

export const EARTH_MASS_KG = 5.972e24;

export function getBaseSurveyDays(mass: number): number {
	const minMass = 1e10;
	const logRatio = Math.log10(Math.max(mass, minMass) / minMass);
	const maxLog = Math.log10(EARTH_MASS_KG / minMass);
	return Math.max(1, Math.round(1 + (logRatio / maxLog) * 39));
}

/** Body mass, scan depth, condition, and survey modifiers determine days on station. */
export function getSurveyDuration(
	mass: number,
	ship: ShipEntry,
	targetLevel: number,
	empireDurationMult = 1,
): number {
	return scaleSurveyDays(getBaseSurveyDays(mass) * 3 ** (targetLevel - 1), ship, empireDurationMult);
}

/** Shared rate for regular surveys and fixed nominal anomaly investigations. */
export function scaleSurveyDays(
	nominalDays: number,
	ship: ShipEntry,
	empireDurationMult = 1,
): number {
	const morale = shipUsesCrewMorale(ship) ? Math.max(10, ship.crew.morale) / 100 : 1;
	const hull = Math.max(10, ship.maintenance.hullIntegrity) / 100;
	const { speedMult } = resolveShipSurveyProfile(ship);
	const copilotSkill = resolveOperationalProfile(ship)?.neuralCopilot
		? (resolveAssignedCaptain(ship)?.skills.survey ?? 0)
		: 0;
	const captainSpeedMult = 1 + resolveCommander(ship).skills.survey + copilotSkill;
	return Math.max(
		1,
		Math.ceil(
			(nominalDays * state.surveyMultiplier * empireDurationMult) /
				(morale * hull * speedMult * captainSpeedMult),
		),
	);
}
