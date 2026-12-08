import { computeComponentOperations } from "../math/ship-design-calc";
import { ENGINE_TYPES } from "../math/ship-physics";
import type {
	AppState,
	Commander,
	FleetState,
	OfficerSkills,
	OfficerState,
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

export function resolveAssignedCaptain(
	ship: ShipEntry,
	game: Pick<AppState, "officers"> = state,
): OfficerState | undefined {
	const officer = ship.captainId ? game.officers.get(ship.captainId) : undefined;
	return officer?.assignment?.kind === "ship" && officer.assignment.shipName === ship.data.name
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
	return officer?.rank === "commodore" &&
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

export function resolveShipPhysics(ship: ShipEntry, fleetLeg = false): ShipPhysicsState {
	const navigationMod = 1 - resolveCommander(ship).skills.navigation;
	const fleet = fleetLeg ? joinedFleet(ship, state) : undefined;
	const opBurnFactor = fleet ? 1 - getFleetCoordination(fleet) : 1;
	const design = ship.designId ? state.shipDesigns.get(ship.designId) : undefined;
	if (design) {
		const engineDesign = state.engineDesigns.get(design.engineDesignId);
		return {
			fuelKg: ship.fuelKg,
			dryMassKg: ship.dryMassKg,
			accelG: ship.designStats?.accelG ?? design.accelG,
			ispS: ship.designStats?.ispS ?? design.ispS,
			fuelMod: (engineDesign?.fuelMod ?? 1) * navigationMod,
			opBurnKgPerDay: computeComponentOperations(design.components).reactorFuelKgPerDay,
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
	const design = state.shipDesigns.get(ship.designId);
	return design ? computeComponentOperations(design.components).survey : { level: 0, speedMult: 1 };
}

export function resolveShipSensorLevel(ship: ShipEntry): number {
	return resolveShipSurveyProfile(ship).level;
}

export const EARTH_MASS_KG = 5.972e24;

/** Body mass, scan depth, condition, and survey modifiers determine days on station. */
export function getSurveyDuration(
	mass: number,
	ship: ShipEntry,
	targetLevel: number,
	empireDurationMult = 1,
): number {
	const minMass = 1e10;
	const logRatio = Math.log10(Math.max(mass, minMass) / minMass);
	const maxLog = Math.log10(EARTH_MASS_KG / minMass);
	const base = Math.max(1, Math.round(1 + (logRatio / maxLog) * 39));
	const morale = Math.max(10, ship.crew.morale) / 100;
	const hull = Math.max(10, ship.maintenance.hullIntegrity) / 100;
	const levelMultiplier = 3 ** (targetLevel - 1);
	const { speedMult } = resolveShipSurveyProfile(ship);
	const captainSpeedMult = 1 + resolveCommander(ship).skills.survey;
	return Math.max(
		1,
		Math.ceil(
			(base * levelMultiplier * state.surveyMultiplier * empireDurationMult) /
				(morale * hull * speedMult * captainSpeedMult),
		),
	);
}
