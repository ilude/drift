import { hasEmpireEffect } from "../data/research";
import { getResourceDef } from "../data/resources";
import { getWeather, isInFlareZone, LIGHT_SHIELDING_HP, weatherWindows } from "../math/hazards";
import { computeSiteProfile, getHarshTraining, isSolidSite } from "../math/site";
import {
	type AdministratorState,
	type ColonyState,
	isPlanetEntry,
	type PlanetEntry,
	type ShipEntry,
	type SurveyState,
} from "../types";
import { type ColonyEnvironment, getColonyDailySupplyDrain } from "./colony-economy";
import { findBody, findByMesh, listRouteBodyNames, resolveEntity } from "./entities";
import { getGovernor, mitigateSiteSurcharge } from "./governor";
import { resolveCommander, resolveShipArmor } from "./ship-utils";
import { MASTER_SEED, state } from "./state";

type Profile = ReturnType<typeof computeSiteProfile>;
const profiles = new WeakMap<
	PlanetEntry,
	{ parent: PlanetEntry | null; luminosity: number; key: number; profile: Profile }
>();

export function getSiteProfile(body: PlanetEntry, hasHeavyShielding = false): Profile {
	const found = body.parentMesh && findByMesh(body.parentMesh);
	const parent = found && isPlanetEntry(found) ? found : null;
	const { systemLuminosity: luminosity, researchedTechs: techs } = state;
	const isHomeworld = body.data.name === state.homeworldBodyName;
	const sheltered = isSheltered(body.data.name);
	const key =
		32 * Number(sheltered) +
		16 * Number(isHomeworld) +
		Number(hasHeavyShielding) +
		2 * Number(techs.has("fusion-power")) +
		4 * Number(techs.has("genetic-medicine")) +
		8 * Number(techs.has("closed-cycle-life-support"));
	const cached = profiles.get(body);
	if (cached && cached.parent === parent && cached.luminosity === luminosity && cached.key === key)
		return cached.profile;
	const profile = computeSiteProfile(
		body.data,
		parent?.data,
		luminosity,
		techs,
		hasHeavyShielding,
		isHomeworld,
		sheltered,
	);
	profiles.set(body, { parent, luminosity, key, profile });
	return profile;
}

export function getSiteProfileAt(bodyName: string, hasHeavyShielding = false) {
	const [body] = findBody(bodyName);
	return body && isPlanetEntry(body) && body.data.type !== "Star"
		? getSiteProfile(body, hasHeavyShielding)
		: undefined;
}

export function getSystemSeed(): number {
	return state.discoveredSystems.get(state.currentSystemKey)?.seed ?? MASTER_SEED;
}

export function isSheltered(bodyName: string): boolean {
	return state.frontier.findUnlocks?.includes(`sheltered:${bodyName}`) ?? false;
}

function stellarDistanceAt(bodyName: string): number {
	const [entity] = resolveEntity(bodyName);
	const primary = entity?.bodyEntry?.orbitalParent ?? entity?.bodyEntry;
	// Warn for an orbit that can enter the flare zone, even when currently near apoapsis.
	const eccentricity = primary && "e" in primary.data ? primary.data.e : 0;
	return primary ? primary.data.distance * (1 - eccentricity) : (entity?.distance ?? 0);
}

export function isSiteInFlareZone(bodyName: string): boolean {
	return isInFlareZone(stellarDistanceAt(bodyName), state.systemLuminosity);
}

export function getSiteWeather(bodyName: string, day = state.simTime.days) {
	const site = getSiteProfileAt(bodyName);
	return getWeather(
		getSystemSeed(),
		day,
		state.systemLuminosity,
		state.frontier.findUnlocks?.includes("flare-almanac") ?? false,
		{
			distanceAU: stellarDistanceAt(bodyName),
			radiationBelt: site?.radiationBelt ?? false,
		},
	);
}

export function getDepartureWeatherHold(
	ship: ShipEntry,
	bodyName: string | undefined,
): string | null {
	if (
		!bodyName ||
		bodyName === (ship.stationTarget ?? ship.hostPlanetName) ||
		resolveCommander(ship).caution < 0.5 ||
		resolveShipArmor(ship) >= LIGHT_SHIELDING_HP
	)
		return null;
	return getSiteWeather(bodyName).flare?.active
		? "Holding departure for an active solar flare"
		: null;
}

/** Split a work interval at real weather boundaries, independent of frame size. */
export function* siteWorkIntervals(
	bodyName: string,
	from: number,
	to: number,
	protectedWork: boolean,
) {
	if (to <= from) return;
	if (!protectedWork && !isSheltered(bodyName) && isSiteInFlareZone(bodyName)) {
		for (const { start, end } of weatherWindows(getSystemSeed(), from, to, "flare")) {
			if (start > from) yield { days: start - from, open: true };
			const until = Math.min(end, to);
			if (until > Math.max(from, start)) yield { days: until - Math.max(from, start), open: false };
			from = until;
		}
	}
	if (to > from) yield { days: to - from, open: true };
}

export function getBaseHabitability(body: PlanetEntry, site = getSiteProfile(body)): number {
	if (body.data.name === state.homeworldBodyName) return 1;
	if (!isSolidSite(body.data)) return body.data._category === "subNeptune" ? 0.25 : 0;
	switch (body.data.type) {
		case "Moon":
		case "Dwarf Planet":
			return 0.35;
		case "Centaur":
			return 0.2;
		case "Planet":
			return site.surfaceGravityG < 0.5 ? 0.65 : 0.7;
		default:
			return 0.25;
	}
}

export function getColonyHabitability(
	colony: ColonyState,
	site = getSiteProfileAt(colony.bodyName),
): number {
	if (colony.bodyName === state.homeworldBodyName) return 1;
	// Keep the stored baseline, including old saves, independent of tech-dependent site effects.
	const base =
		site && colony.habitability === 0.7 && site.surfaceGravityG < 0.5 ? 0.65 : colony.habitability;
	const effect = hasEmpireEffect(state.researchedTechs, "xenobiology");
	const [body] = effect ? findBody(colony.bodyName) : [null];
	const eligible = body?.data.type === "Moon" || body?.data.type === "Dwarf Planet";
	return Math.min(
		1,
		base * (site?.multipliers.habitability ?? 1) + (eligible ? (effect?.habitability ?? 0) : 0),
	);
}

export function getColonyEnvironment(
	colony: ColonyState,
	site = getSiteProfileAt(colony.bodyName),
	governor: AdministratorState | null | undefined = getGovernor(colony, state),
): ColonyEnvironment {
	return {
		isHomeworld: colony.bodyName === state.homeworldBodyName,
		habitability: getColonyHabitability(colony, site),
		supplyUpkeep: mitigateSiteSurcharge(
			site?.multipliers.supplyUpkeep ?? 1,
			governor?.skills.logistics,
			governor?.traits.includes("Hardened"),
		),
	};
}

export function getConstructionBpMultiplier(
	colony: ColonyState,
	governor: AdministratorState | null | undefined = getGovernor(colony, state),
): number {
	return mitigateSiteSurcharge(
		getSiteProfileAt(colony.bodyName)?.multipliers.constructionBp ?? 1,
		governor?.skills.construction,
		governor?.traits.includes("Hardened"),
	);
}

export function describeGovernorSiteImpact(
	colony: ColonyState,
	governor: AdministratorState | null,
): string {
	const before = getColonyEnvironment(colony);
	const after = getColonyEnvironment(colony, undefined, governor);
	const bpBefore = getConstructionBpMultiplier(colony);
	const bpAfter = getConstructionBpMultiplier(colony, governor);
	const delta = Math.round(
		getColonyDailySupplyDrain(colony, state.supplyMultiplier, after) -
			getColonyDailySupplyDrain(colony, state.supplyMultiplier, before),
	);
	const changes: string[] = [];
	const mult = (value = 1) => `${Number(value.toFixed(2))}×`;
	if (delta)
		changes.push(
			`upkeep ${mult(before.supplyUpkeep)} → ${mult(after.supplyUpkeep)} (${delta > 0 ? "+" : ""}${delta.toLocaleString()}/d)`,
		);
	if (bpAfter !== bpBefore) changes.push(`new builds ${mult(bpBefore)} → ${mult(bpAfter)} BP`);
	return changes.join("; ");
}

export const SITE_USES = ["Shipyard", "Refinery", "Mining", "Research", "Elite Academy"] as const;
type SiteUse = (typeof SITE_USES)[number];

function compareMining(survey: SurveyState, profile: Profile) {
	const deposits = survey.deposits.filter(
		(deposit) =>
			deposit.minSurveyLevel <= survey.surveyLevel &&
			deposit.quantity > deposit.mined &&
			getResourceDef(deposit.resourceId)?.minable,
	);
	return {
		score:
			profile.multipliers.mining * deposits.reduce((sum, deposit) => sum + deposit.accessibility, 0),
		reason: !deposits.length
			? "No revealed deposits left"
			: profile.denseCore
				? "Dense core boosts extraction"
				: "Accessible deposits revealed by survey",
	};
}

function compareSite(
	body: PlanetEntry,
	survey: SurveyState,
	profile: Profile,
	use: SiteUse,
): { score: number; reason: string } {
	const m = profile.multipliers;
	switch (use) {
		case "Shipyard":
			return {
				score: m.shipyard,
				reason: profile.heavyGravity ? "Heavy gravity slows lift" : `${profile.well} gravity well`,
			};
		case "Refinery":
			return {
				score: m.industry,
				reason:
					m.industry > 1
						? `${profile.solar} sunlight accelerates refining`
						: m.industry < 1
							? "Weak sunlight slows refining"
							: "Standard refinery output",
			};
		case "Mining":
			return compareMining(survey, profile);
		case "Research":
			return {
				score: m.research,
				reason:
					profile.thermal === "Cryo"
						? "Thriving cold-site sensor and research work"
						: "Standard lab output",
			};
		case "Elite Academy": {
			const { skill } = getHarshTraining(getBaseHabitability(body, profile) * m.habitability);
			return {
				score: skill,
				reason: skill ? "Hardened graduates; slower training" : "Comfortable, high-volume training",
			};
		}
	}
}

export function getBestSites(use: SiteUse) {
	return listRouteBodyNames()
		.flatMap((name) => {
			const [body] = findBody(name);
			if (!body || !isPlanetEntry(body) || !isSolidSite(body.data) || !body.survey?.surveyLevel)
				return [];
			return [
				{
					name,
					needsHabitatPod: use !== "Mining" && !(state.colonies.get(name)?.population ?? 0),
					...compareSite(body, body.survey, getSiteProfile(body), use),
				},
			];
		})
		.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}
