import { hasEmpireEffect } from "../data/research";

const G = 6.6743e-11;
const STANDARD_GRAVITY = 9.80665;
const EARTH_RADIUS_KM = 6371;

type SiteBody = {
	name: string;
	distance: number;
	radius: number;
	mass: number;
	type?: string;
	_category?: string;
	moons?: readonly Pick<SiteBody, "name" | "distance">[];
};

type SolarBand = "Blazing" | "Solar-Rich" | "Normal" | "Dim";
type WellBand = "Negligible" | "Shallow" | "Moderate" | "Deep";
type ThermalBand = "Hothouse" | "Scorched" | "Cryo" | "Cold" | "Temperate";

function clampSiteMultiplier(value: number): number {
	return Math.min(2, Math.max(0.5, value));
}

function solarBand(flux: number): SolarBand {
	if (flux >= 3) return "Blazing";
	if (flux >= 1.5) return "Solar-Rich";
	return flux < 0.15 ? "Dim" : "Normal";
}

function wellBand(speed: number): WellBand {
	if (speed < 1) return "Negligible";
	if (speed < 3) return "Shallow";
	return speed <= 8 ? "Moderate" : "Deep";
}

export function isSolidSite(body: SiteBody): boolean {
	if (body.type === "Star") return false;
	return body._category ? body._category === "rocky" : body.radius <= 15_000;
}

function thermalBand(body: SiteBody, flux: number, temp: number): ThermalBand {
	if (isSolidSite(body) && body.radius >= 0.8 * EARTH_RADIUS_KM && flux > 1.1) return "Hothouse";
	if (temp > 400) return "Scorched";
	if (temp < 130) return "Cryo";
	return temp < 200 ? "Cold" : "Temperate";
}

function isInRadiationBelt(body: SiteBody, parent?: SiteBody | null): boolean {
	if (!parent?.moons) return false;
	const gasGiant = parent._category ? parent._category === "gasGiant" : parent.radius > 30_000;
	if (!gasGiant || !parent.moons.some((moon) => moon.name === body.name)) return false;
	return parent.moons.filter((moon) => moon.distance < body.distance).length < 2;
}

const LIFT = { Negligible: 1.3, Shallow: 1.25, Moderate: 1.1, Deep: 1 };
const LAUNCH = { Negligible: 4, Shallow: 3, Moderate: 2, Deep: 1 };
const UPKEEP = { Hothouse: 2, Scorched: 1.5, Cold: 1.25, Cryo: 1.25, Temperate: 1 };
const BUILD = { Hothouse: 1.5, Scorched: 1.25, Cold: 1, Cryo: 1, Temperate: 1 };
const INDUSTRY = { Blazing: 1.4, "Solar-Rich": 1.25, Normal: 1, Dim: 0.8 };

/** Radii are km, masses kg; moon-local distance is never used as a stellar orbit. */
export function computeSiteProfile(
	body: SiteBody,
	parentBody: SiteBody | null | undefined,
	starLuminosity: number,
	researchedTechs?: ReadonlySet<string>,
	hasHeavyShielding = false,
	isHomeworld = false,
	sheltered = false,
) {
	const luminosity = Math.max(0, starLuminosity);
	const orbit = (parentBody ?? body).distance;
	const radiusM = Math.max(1, body.radius * 1000);
	const gm = G * body.mass;
	const insolation = orbit > 0 ? luminosity / orbit ** 2 : 0;
	const equilibriumTempK = 278 * insolation ** 0.25;
	const surfaceGravityG = gm / radiusM ** 2 / STANDARD_GRAVITY;
	const escapeVelocityKmS = Math.sqrt((2 * gm) / radiusM) / 1000;
	const densityGcm3 = body.mass / ((4 / 3) * Math.PI * radiusM ** 3) / 1000;
	const solar = solarBand(insolation);
	const well = wellBand(escapeVelocityKmS);
	const thermal = isHomeworld ? "Temperate" : thermalBand(body, insolation, equilibriumTempK);
	const heavyGravity = surfaceGravityG > 1.3;
	const denseCore = densityGcm3 > 5;
	const radiationBelt = isInRadiationBelt(body, parentBody);
	const bands = { solar, well, thermal, heavyGravity, denseCore, radiationBelt };
	// Established homeworld infrastructure performs at the same baseline as Earth.
	const industrialBands = isHomeworld
		? ({ ...bands, solar: "Normal", well: "Deep", heavyGravity: false } as const)
		: bands;
	const multipliers = siteMultipliers(
		industrialBands,
		isHomeworld || sheltered,
		researchedTechs,
		hasHeavyShielding,
	);
	return {
		distanceAU: orbit,
		sheltered,
		insolation,
		equilibriumTempK,
		surfaceGravityG,
		escapeVelocityKmS,
		densityGcm3,
		snowLineAU: 2.7 * Math.sqrt(luminosity),
		...bands,
		multipliers,
		tags: siteTags(industrialBands, multipliers, isHomeworld, sheltered),
	};
}

function siteMultipliers(
	{ solar, well, thermal, heavyGravity, denseCore, radiationBelt }: SiteBands,
	waiveHabitabilityPenalties: boolean,
	researchedTechs: ReadonlySet<string> | undefined,
	hasHeavyShielding: boolean,
) {
	const microGravity =
		well === "Negligible" &&
		!hasEmpireEffect(researchedTechs, "genetic-medicine")?.microgravityWaiver;
	const closedCycle =
		hasEmpireEffect(researchedTechs, "closed-cycle-life-support")?.supplySurcharge ?? 1;
	return {
		industry: clampSiteMultiplier(
			solar === "Dim" && hasEmpireEffect(researchedTechs, "fusion-power")?.dimIndustryWaiver
				? 1
				: INDUSTRY[solar],
		),
		shipyard: clampSiteMultiplier(LIFT[well] * (heavyGravity ? 0.75 : 1)),
		massDriver: clampSiteMultiplier(LAUNCH[well] * (heavyGravity ? 0.5 : 1)),
		habitability: clampSiteMultiplier(
			waiveHabitabilityPenalties ? 1 : (microGravity ? 0.8 : 1) * (radiationBelt ? 0.7 : 1),
		),
		supplyUpkeep: clampSiteMultiplier(1 + (UPKEEP[thermal] - 1) * closedCycle),
		constructionBp: clampSiteMultiplier(BUILD[thermal]),
		research: clampSiteMultiplier(thermal === "Cryo" ? 1.25 : 1),
		mining: clampSiteMultiplier(denseCore ? 1.2 : 1),
		dockedMorale: clampSiteMultiplier(radiationBelt && !hasHeavyShielding ? 0.5 : 1),
	};
}

type SiteProfile = ReturnType<typeof computeSiteProfile>;
type SiteBands = {
	solar: SolarBand;
	well: WellBand;
	thermal: ThermalBand;
	heavyGravity: boolean;
	denseCore: boolean;
	radiationBelt: boolean;
};
type SiteMultipliers = ReturnType<typeof siteMultipliers>;
type Tag = { label: string; effect: string };
type RankedTag = Tag & { impact: number };
const percent = (mult: number) => `${Math.round(Math.abs(mult - 1) * 100)}%`;
const TEMPERATE = {
	impact: 0,
	label: "Temperate",
	effect: "Normal habitat upkeep; favors biology specialists.",
};
const DENSE = {
	impact: 0.2,
	label: "Dense Core",
	effect: "Faster extraction from revealed deposits.",
};
const DEEP = { impact: 0, label: "Deep Well", effect: "Standard lift and export rates." };

function thermalTag(thermal: ThermalBand, m: SiteMultipliers): RankedTag {
	if (thermal === "Temperate") return TEMPERATE;
	const effects = [`+${percent(m.supplyUpkeep)} habitat upkeep`];
	if (m.research > 1) effects.unshift(`+${percent(m.research)} cold-site research`);
	if (m.constructionBp > 1) effects.push(`+${percent(m.constructionBp)} construction BP`);
	return {
		impact: Math.max(m.supplyUpkeep - 1, m.constructionBp - 1, m.research - 1),
		label: thermal,
		effect: `${effects.join("; ")}.`,
	};
}

function gravityTag(
	{ well, heavyGravity, radiationBelt }: SiteBands,
	m: SiteMultipliers,
): RankedTag {
	if (heavyGravity)
		return {
			impact: 0.5,
			label: "Heavy Gravity",
			effect: "Harder shipyard lift and mass-driver launches.",
		};
	if (well === "Deep") return DEEP;
	const micro = well === "Negligible" && m.habitability < (radiationBelt ? 0.7 : 1);
	return {
		impact: m.shipyard - 1 + (m.massDriver - 1) / 4,
		label: `${well} Well`,
		effect: `+${percent(m.shipyard)} shipyard lift; ${m.massDriver}× mass-driver export${micro ? "; microgravity limits settlement" : ""}.`,
	};
}

function siteTags(
	bands: SiteBands,
	m: SiteMultipliers,
	isHomeworld: boolean,
	sheltered: boolean,
): Tag[] {
	const { solar, thermal, denseCore, radiationBelt } = bands;
	const tags: RankedTag[] = [thermalTag(thermal, m), gravityTag(bands, m)];
	if (sheltered)
		tags.push({
			impact: 2,
			label: "Sheltered",
			effect:
				"Waives microgravity and radiation habitability penalties; protects docked ships and fieldwork from flares.",
		});
	if (denseCore) tags.push(DENSE);
	if (radiationBelt)
		tags.push({
			impact: 0.65,
			label: "Radiation Belt",
			effect: sheltered
				? "Unshielded ships recover morale half as fast."
				: "Lower habitability; unshielded ships recover morale half as fast.",
		});
	if (solar !== "Normal")
		tags.push({
			impact: Math.abs(m.industry - 1),
			label: solar,
			effect:
				m.industry === 1
					? "Fusion offsets weak sunlight."
					: `${m.industry < 1 ? "−" : "+"}${percent(m.industry)} industry and refining.`,
		});
	if (!isHomeworld) tags.sort((a, b) => b.impact - a.impact);
	return tags.slice(0, 3).map(({ label, effect }) => ({ label, effect }));
}

/** Existing survey techs are the sensor domain; accept either category label. */
export function isCryoResearch(category: string): boolean {
	return category === "research" || category === "sensors" || category === "survey";
}

export function hasSiteFieldSynergy(site: SiteProfile, category: string): boolean {
	return (
		(site.thermal === "Cryo" && isCryoResearch(category)) ||
		((site.solar === "Blazing" || site.solar === "Solar-Rich") && category === "industry") ||
		((site.well === "Shallow" || site.well === "Negligible") && category === "propulsion") ||
		(site.thermal === "Temperate" && category === "biology")
	);
}

export function getHarshTraining(habitability: number) {
	const harsh = habitability < 0.7;
	const severity = 1 - Math.max(0, Math.min(0.7, habitability)) / 0.7;
	return {
		rate: harsh ? 0.85 - 0.2 * severity : 1,
		skill: harsh ? 0.06 + 0.04 * severity : 0,
		extraSuppliesPerAcademy: harsh ? 25 * (0.5 + severity / 2) : 0,
	};
}
