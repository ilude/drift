import { moonSemimajorAxisAU } from "../math/orbit";
import { computeSiteProfile, isSolidSite } from "../math/site";
import type { AnomalyId, AnomalyState, BodyData, MoonData, SystemData } from "../types";

export type AnomalyReward =
	| { kind: "shelter" }
	| { kind: "shallow-seam"; accessibility: 0.55 }
	| { kind: "propulsion-insight"; maxRp: 250; share: 0.4; trait: "Gravimetrist" }
	| { kind: "beacon-contact-or-surveys"; count: 3 }
	| { kind: "component"; id: "sensor-ribbon" }
	| { kind: "almanac"; id: "flare-almanac"; trait: "Sunward" };

type Resolution =
	| { method: "field"; days: number }
	| { method: "orbital"; days: number }
	| { method: "either"; days: number; orbitalArmor: number };

type Candidate = {
	body: BodyData | MoonData;
	parent: BodyData | null;
	site: ReturnType<typeof computeSiteProfile>;
	outer: boolean;
};

type Archetype = {
	name: string;
	description: string;
	revealLevel: 1 | 2;
	resolution: Resolution;
	reward: AnomalyReward;
	matches: (candidate: Candidate) => boolean;
};

export const ANOMALIES: Record<AnomalyId, Archetype> = {
	"sealed-lava-tube": {
		name: "Sealed Lava Tube",
		description: "A skylight opens into intact lava galleries deep beneath the surface.",
		revealLevel: 1,
		resolution: { method: "field", days: 20 },
		reward: { kind: "shelter" },
		matches: ({ body, site }) =>
			isSolidSite(body) && (site.well === "Shallow" || site.well === "Negligible"),
	},
	"cryovolcanic-plume": {
		name: "Cryovolcanic Plume",
		description: "A jet of ice grains carries traces of buried exotic minerals.",
		revealLevel: 1,
		resolution: { method: "orbital", days: 15 },
		reward: { kind: "shallow-seam", accessibility: 0.55 },
		matches: ({ body, parent, site }) =>
			site.thermal === "Cryo" && (!!parent || ("type" in body && body.type === "Dwarf Planet")),
	},
	"anomalous-gravimetry": {
		name: "Anomalous Gravimetry",
		description: "Unusual gravity readings trace a dense buried structure.",
		revealLevel: 2,
		resolution: { method: "field", days: 30 },
		reward: { kind: "propulsion-insight", maxRp: 250, share: 0.4, trait: "Gravimetrist" },
		matches: ({ body, site }) =>
			isSolidSite(body) && site.denseCore && (site.well === "Moderate" || site.well === "Deep"),
	},
	"silent-beacon": {
		name: "Silent Beacon",
		description: "A narrowband signal repeats a fragment of an old navigation message.",
		revealLevel: 1,
		resolution: { method: "orbital", days: 5 },
		reward: { kind: "beacon-contact-or-surveys", count: 3 },
		matches: ({ outer }) => outer,
	},
	"magnetospheric-ribbon": {
		name: "Magnetospheric Ribbon",
		description:
			"Charged particles form a persistent ribbon around a moon inside its parent's radiation belt.",
		revealLevel: 1,
		resolution: { method: "either", days: 20, orbitalArmor: 30 },
		reward: { kind: "component", id: "sensor-ribbon" },
		matches: ({ site }) => site.radiationBelt,
	},
	"sunward-vent-field": {
		name: "Sunward Vent Field",
		description: "Vents on a hot surface record a distinct trace of each stellar outburst.",
		revealLevel: 2,
		resolution: { method: "orbital", days: 15 },
		reward: { kind: "almanac", id: "flare-almanac", trait: "Sunward" },
		matches: ({ body, site }) =>
			isSolidSite(body) &&
			(site.solar === "Blazing" || site.thermal === "Scorched" || site.thermal === "Hothouse"),
	},
};

export function anomalyRoll(seed: number, key: string): number {
	let hash = seed ^ 2166136261;
	for (const char of key) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
	return (hash >>> 0) / 2 ** 32;
}

function anomalySites(system: SystemData, homeworld: string): Candidate[] {
	const siteOf = (body: BodyData | MoonData, parent: BodyData | null) => {
		const site = computeSiteProfile(body, parent, system.luminosity);
		return { body, parent, site, outer: (parent ?? body).distance > site.snowLineAU };
	};
	return system.bodies.flatMap((body) => {
		const moons = body.moons.map((moon) => siteOf(moon, body));
		return body.type === "Star" || body.name === homeworld ? moons : [siteOf(body, null), ...moons];
	});
}

function distanceFromHome(candidate: Candidate, home: BodyData) {
	const { body, parent } = candidate;
	return parent?.name === home.name
		? moonSemimajorAxisAU(body.period, body.mass + parent.mass)
		: Math.abs((parent ?? body).distance - home.distance);
}

/** Reserve the guaranteed lead and two outer finds before placing the other niches. */
export function placeAnomalies(
	system: SystemData,
	seed: number,
	homeworld = system.homeworldBodyName,
): AnomalyState[] {
	const sites = anomalySites(system, homeworld);
	const results: AnomalyState[] = [];
	const usedBodies = new Set<string>();
	const place = (id: AnomalyId, candidate?: Candidate) => {
		if (!candidate) return;
		const bodyName = candidate.body.name;
		usedBodies.add(bodyName);
		results.push({
			id,
			bodyName,
			status: id === "sealed-lava-tube" ? "signature" : "hidden",
			progress: 0,
		});
	};
	const home = system.bodies.find((body) => body.name === homeworld);
	const lead = sites.filter(ANOMALIES["sealed-lava-tube"].matches);
	const steppingStone = lead.find(
		({ body, parent }) =>
			parent?.name === homeworld && system.frontierSeams?.[body.name]?.resourceId === "palladium",
	);
	place(
		"sealed-lava-tube",
		steppingStone ??
			(home && lead.sort((a, b) => distanceFromHome(a, home) - distanceFromHome(b, home))[0]),
	);

	const pick = (id: AnomalyId, preferOuter: boolean) => {
		const score = ({ body, site }: Candidate) =>
			anomalyRoll(
				seed,
				`${id}:${body.name}:${site.thermal}:${site.well}:${site.solar}:${site.radiationBelt}`,
			);
		return sites
			.filter((site) => !usedBodies.has(site.body.name) && ANOMALIES[id].matches(site))
			.sort(
				(a, b) =>
					Number(preferOuter && b.outer) - Number(preferOuter && a.outer) ||
					score(a) - score(b) ||
					a.body.name.localeCompare(b.body.name),
			)[0];
	};
	// Place restrictive niches before the beacon, which can use any remaining outer body.
	place("cryovolcanic-plume", pick("cryovolcanic-plume", true));
	place("magnetospheric-ribbon", pick("magnetospheric-ribbon", false));
	place("anomalous-gravimetry", pick("anomalous-gravimetry", false));
	place("sunward-vent-field", pick("sunward-vent-field", false));
	place("silent-beacon", pick("silent-beacon", true));
	return results;
}
