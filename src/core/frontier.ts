import { ANOMALIES, anomalyRoll, placeAnomalies } from "../data/anomalies";
import { COMPONENT_DEFS, ENGINE_TIER_DEFS, HULL_MATERIALS } from "../data/components";
import { RESEARCH_DEFS } from "../data/research";
import { generateDeposits, getResourceDef } from "../data/resources";
import { LIGHT_SHIELDING_HP } from "../math/hazards";
import { orbitSpeed } from "../math/orbit";
import { distanceKmBetween } from "../math/transfer";
import type {
	AnomalyState,
	BodyEntry,
	CharterMilestone,
	ColonyState,
	FindUnlock,
	PersonnelState,
	ScientistState,
	ShipEntry,
	Surveyable,
	SystemData,
} from "../types";
import { isSurveyable } from "../types";
import { crisisDelaysScan, resumeInterruptedScan, triggerCrisis } from "./crises";
import { findBody, listRouteBodyNames, listShipsAtBody } from "./entities";
import { getGovernor } from "./governor";
import { addNotification } from "./notifications";
import { graduateCharterCommodore, recordPersonnelHistory } from "./personnel";
import {
	resolveAssignedCaptain,
	resolveShipArmor,
	resolveShipSensorLevel,
	scaleSurveyDays,
} from "./ship-utils";
import { getSiteWeather, getSystemSeed, isSheltered, siteWorkIntervals } from "./site-profiles";
import { state } from "./state";
import { bodyEpochAngle } from "./utils";
import { createBeaconWreck } from "./wrecks";

export const FIELD_SUPPLIES_PER_DAY = 20;
const GATE_MINERALS = ["palladium", "caritene", "heliate", "nemorin"];

export const CHARTER = {
	"first-foothold": {
		name: "First Foothold",
		goal: "Staff an off-world colony or deliver off-world ore home.",
		reward: "A packed Outpost Kit at the homeworld.",
	},
	"self-fueling": {
		name: "Self-Fueling",
		goal: "Refine locally mined methane at a staffed off-world refinery.",
		reward: "A packed Fuel Refinery at the homeworld; the emergency fuel reserve is retired.",
	},
	"gate-metals": {
		name: "Gate Metals",
		goal: "Stockpile 100 units of Palladium, Caritene, Heliate and Nemorin combined across colonies.",
		reward: "+150 RP banked toward the next unresearched gate-mineral technology.",
	},
	"charted-system": {
		name: "Charted System",
		goal:
			"Survey every planet and major moon (500 km radius or larger) to level 1 and resolve three anomalies.",
		reward: "A veteran Commodore candidate at the homeworld.",
	},
} satisfies Record<CharterMilestone, { name: string; goal: string; reward: string }>;

function claimMilestone(id: CharterMilestone): boolean {
	if (state.isSandboxDemo) return false;
	state.frontier.milestones ??= {};
	const milestones = state.frontier.milestones;
	if (milestones[id] !== undefined) return false;
	milestones[id] = state.simTime.days;
	return true;
}

function claimFirstFoothold(): void {
	const home = state.colonies.get(state.homeworldBodyName);
	if (!home || !claimMilestone("first-foothold")) return;
	const packs = home.stockpile.flatPacked;
	packs["flat-outpost-kit"] = (packs["flat-outpost-kit"] ?? 0) + 1;
}

export function recordOffworldOreDelivery(destinationBodyName: string): void {
	if (destinationBodyName === state.homeworldBodyName) claimFirstFoothold();
}

export function recordLocalRefining(colony: ColonyState, locallySourcedFuelKg: number): void {
	if (
		colony.bodyName !== state.homeworldBodyName &&
		colony.population > 0 &&
		locallySourcedFuelKg > 0 &&
		claimMilestone("self-fueling")
	) {
		const packs = state.colonies.get(state.homeworldBodyName)?.stockpile.flatPacked;
		if (packs) packs["flat-refinery"] = (packs["flat-refinery"] ?? 0) + 1;
	}
}

function meetsChartedSystem(): boolean {
	if ((state.frontier.anomalies?.filter((anomaly) => anomaly.status === "resolved").length ?? 0) < 3)
		return false;
	let planets = 0;
	for (const name of listRouteBodyNames()) {
		const [body] = findBody(name);
		if (!body) continue;
		if (body.data.type === "Planet") planets++;
		const required = body.data.type === "Planet" || (body.isMoon && body.data.radius >= 500);
		if (required && (!isSurveyable(body) || body.survey.surveyLevel < 1)) return false;
	}
	return planets > 0;
}

function checkGateMetals(colonies: ColonyState[], home: string): void {
	const total = colonies.reduce(
		(sum, { stockpile }) =>
			sum + GATE_MINERALS.reduce((subtotal, id) => subtotal + (stockpile.resources[id] ?? 0), 0),
		0,
	);
	if (total < 100 || !claimMilestone("gate-metals")) return;
	const technologies = new Set(["ion-drive"]);
	for (const item of [...ENGINE_TIER_DEFS, ...COMPONENT_DEFS, ...HULL_MATERIALS]) {
		if (item.prerequisiteTech && GATE_MINERALS.some((id) => (item.materials?.[id] ?? 0) > 0))
			technologies.add(item.prerequisiteTech);
	}
	const next = [...technologies].find((id) => !state.researchedTechs.has(id));
	const tech = RESEARCH_DEFS.find(({ id }) => id === next);
	if (tech) bankResearchRp(tech, home, 150, state.simTime.days);
}

export function tickCharterMilestones(): void {
	if (state.isSandboxDemo) return;
	const colonies = [...state.colonies.values()];
	const home = state.homeworldBodyName;
	const milestones = state.frontier.milestones;
	if (
		milestones?.["first-foothold"] === undefined &&
		colonies.some((colony) => colony.bodyName !== home && colony.population > 0)
	)
		claimFirstFoothold();
	if (milestones?.["gate-metals"] === undefined) checkGateMetals(colonies, home);
	if (
		milestones?.["charted-system"] === undefined &&
		state.colonies.has(home) &&
		meetsChartedSystem() &&
		claimMilestone("charted-system")
	)
		graduateCharterCommodore(home);
}

function reconcileFrontierSeams(system: SystemData, homeworld: string): void {
	for (const [name, seam] of Object.entries(system.frontierSeams ?? {})) {
		if (name === homeworld) continue;
		const [body] = findBody(name);
		if (!isSurveyable(body) || body.survey.surveyLevel <= 0) continue;
		const existing = body.survey.deposits.find((deposit) => deposit.resourceId === seam.resourceId);
		if (!existing) body.survey.deposits.push({ ...seam });
		else {
			existing.quantity = Math.max(existing.quantity, seam.quantity);
			existing.accessibility = Math.max(existing.accessibility, seam.accessibility);
			existing.minSurveyLevel = Math.min(existing.minSurveyLevel, seam.minSurveyLevel);
		}
	}
}

/** Run after surveys are restored. Older saves (including early v13) have no placements. */
export function initializeFrontier(system: SystemData, announce = false): void {
	const homeworld = state.homeworldBodyName;
	reconcileFrontierSeams(system, homeworld);
	state.frontier.anomalies ??= placeAnomalies(system, getSystemSeed(), homeworld);
	for (const anomaly of state.frontier.anomalies) {
		const [body] = findBody(anomaly.bodyName);
		if (isSurveyable(body)) discoverAnomaly(body, false);
		if (announce && anomaly.status === "signature")
			addNotification(
				"info",
				`Observatory detects an unidentified signature at ${anomaly.bodyName}. A level 1 survey can identify it.`,
				anomaly.bodyName,
			);
	}
}

export function anomalyAt(bodyName: string): AnomalyState | undefined {
	return state.frontier.anomalies?.find((find) => find.bodyName === bodyName);
}

export function discoverAnomaly(body: BodyEntry & Surveyable, notify = true): void {
	const anomaly = anomalyAt(body.data.name);
	if (!anomaly || (anomaly.status !== "hidden" && anomaly.status !== "signature")) return;
	const def = ANOMALIES[anomaly.id];
	if (body.survey.surveyLevel < def.revealLevel) return;
	anomaly.status = "discovered";
	if (notify)
		addNotification("info", `${def.name} discovered at ${anomaly.bodyName}.`, anomaly.bodyName);
}

export function applySurfaceSurvey(body: BodyEntry & Surveyable): void {
	if (body.survey.surveyLevel !== 0) return;
	const system = state.discoveredSystems.get(state.currentSystemKey)?.systemData;
	body.survey = {
		surveyLevel: 1,
		deposits: generateDeposits(getSystemSeed(), body.data.name, body.data.type, body.data.radius, {
			isSol: state.currentSystemKey === "sol",
			luminosity: state.systemLuminosity,
			distanceAU: body.data.distance,
			parentDistanceAU: body.orbitalParent?.data.distance,
			frontierSeam: system?.frontierSeams?.[body.data.name],
		}),
	};
	state.surveyedCount++;
}

function unlock(id: FindUnlock): void {
	state.frontier.findUnlocks ??= [];
	const finds = state.frontier.findUnlocks;
	if (!finds.includes(id)) finds.push(id);
}

function bankPropulsionRp(bodyName: string, maxRp: number, share: number, day: number): string {
	const eligible = RESEARCH_DEFS.filter(
		(tech) =>
			tech.category === "propulsion" &&
			!state.researchedTechs.has(tech.id) &&
			tech.prerequisites.every((id) => state.researchedTechs.has(id)),
	);
	const tech =
		eligible.find(({ id }) => state.researchProjects.get(id)?.leadScientistId) ?? eligible[0];
	if (!tech) return "No eligible propulsion technology remains.";
	return bankResearchRp(tech, bodyName, Math.min(maxRp, Math.floor(tech.rpCost * share)), day);
}

function bankResearchRp(
	tech: (typeof RESEARCH_DEFS)[number],
	bodyName: string,
	maxRp: number,
	day: number,
): string {
	const existing = state.researchProjects.get(tech.id);
	const rp = Math.min(maxRp, Math.max(0, tech.rpCost - (existing?.progressRp ?? 0)));
	if (existing) existing.progressRp += rp;
	else
		state.researchProjects.set(tech.id, {
			techId: tech.id,
			colonyBodyName: bodyName,
			leadScientistId: null,
			assignedLabs: 0,
			progressRp: rp,
			paused: true,
			queuedAt: day,
			startedAt: null,
			difficulty: tech.difficulty,
		});
	return `${Math.floor(rp)} RP banked toward ${tech.name}.`;
}

function resolveBeacon(bodyName: string, count: number, day: number): string {
	if (anomalyRoll(getSystemSeed(), `${bodyName}:beacon-outcome`) < 0.5) {
		state.frontier.beaconWreckBodyName = bodyName;
		const hasPilot = anomalyRoll(getSystemSeed(), `${bodyName}:beacon-pilot`) < 0.65;
		createBeaconWreck(bodyName, day, hasPilot);
		return `Derelict contact logged at ${bodyName}.${hasPilot ? " One Relic Pilot in stasis; rescue within 180 days." : ""}`;
	}
	const [origin] = findBody(bodyName);
	if (!origin) return "No bodies found in the beacon data.";
	// Background ticks need not move meshes or advance their display angles.
	const phaseAt = (body: BodyEntry) =>
		bodyEpochAngle(body.data.name) + orbitSpeed(body.data.period) * day;
	const targets = listRouteBodyNames()
		.flatMap((name) => {
			const [body] = findBody(name);
			return isSurveyable(body) && body.survey.surveyLevel === 0
				? [{ body, distance: distanceKmBetween(origin, body, phaseAt) }]
				: [];
		})
		.sort((a, b) => a.distance - b.distance || a.body.data.name.localeCompare(b.body.data.name))
		.slice(0, count);
	for (const { body } of targets) {
		applySurfaceSurvey(body);
		discoverAnomaly(body);
	}
	return targets.length
		? `Level 1 survey data recovered: ${targets.map(({ body }) => body.data.name).join(", ")}.`
		: "All nearby bodies already have survey data.";
}

function revealShallowSeam(bodyName: string, accessibility: number): string {
	const resourceId =
		anomalyRoll(getSystemSeed(), `${bodyName}:plume-seam`) < 0.5 ? "nemorin" : "heliate";
	const [body] = findBody(bodyName);
	if (isSurveyable(body)) {
		const seam = { resourceId, accessibility, quantity: 750, mined: 0, minSurveyLevel: 1 };
		body.survey = { ...body.survey, deposits: [...body.survey.deposits, seam] };
	}
	return `Level 1 ${getResourceDef(resourceId)?.name} seam (55% accessibility).`;
}

function awardTrait(person: PersonnelState | undefined, trait: string, bodyName: string): string {
	if (!person) return "";
	if (!person.traits.includes(trait)) person.traits.push(trait);
	recordPersonnelHistory(person, `Earned ${trait} at ${bodyName}`);
	return ` ${person.name} earned ${trait}.`;
}

function resolveFind(
	anomaly: AnomalyState,
	day: number,
	scientist?: ScientistState,
	ship?: ShipEntry,
): void {
	if (anomaly.status !== "discovered" && anomaly.status !== "expedition") return;
	anomaly.status = "resolved";
	anomaly.resolvedDay = day;
	const { bodyName } = anomaly;
	const def = ANOMALIES[anomaly.id];
	const reward = def.reward;
	switch (reward.kind) {
		case "shelter":
			unlock(`sheltered:${bodyName}`);
			anomaly.result =
				"Sheltered: no microgravity or radiation habitability penalty; protects fieldwork and docked ships from solar flares.";
			break;
		case "shallow-seam":
			anomaly.result = revealShallowSeam(bodyName, reward.accessibility);
			break;
		case "propulsion-insight":
			anomaly.result =
				bankPropulsionRp(bodyName, reward.maxRp, reward.share, day) +
				awardTrait(scientist, reward.trait, bodyName);
			break;
		case "beacon-contact-or-surveys":
			anomaly.result = resolveBeacon(bodyName, reward.count, day);
			break;
		case "component":
			unlock(reward.id);
			anomaly.result = "Ribbon-Tuned Sensor unlocked: level 2 depth, 1.5× scan speed, 4 MW draw.";
			break;
		case "almanac": {
			unlock(reward.id);
			const captain = ship && resolveAssignedCaptain(ship);
			anomaly.result =
				"Flare Almanac unlocked: 30-day solar flare forecasts." +
				awardTrait(captain, reward.trait, bodyName);
			break;
		}
	}
	addNotification("info", `${def.name} resolved at ${bodyName}. ${anomaly.result}`, bodyName);
}

export function orbitalInvestigator(anomaly: AnomalyState): ShipEntry | undefined {
	return listShipsAtBody(anomaly.bodyName).find(
		(ship) =>
			!ship.status && ship.action.type === "investigate" && ship.action.target === anomaly.bodyName,
	);
}

export function orbitalInvestigationTarget(
	ship: ShipEntry,
	target = ship.stationTarget ?? ship.hostPlanetName,
): AnomalyState | undefined {
	const anomaly = anomalyAt(target);
	if (
		!anomaly ||
		anomaly.status !== "discovered" ||
		ship.status ||
		ship.shipState !== "orbiting" ||
		ship.maintenance.hullIntegrity <= 0 ||
		(ship.action.type && ship.action.type !== "idle") ||
		target !== (ship.stationTarget ?? ship.hostPlanetName) ||
		!resolveShipSensorLevel(ship) ||
		orbitalInvestigator(anomaly)
	)
		return;
	const { resolution } = ANOMALIES[anomaly.id];
	if (
		resolution.method === "field" ||
		(resolution.method === "either" && resolveShipArmor(ship) < resolution.orbitalArmor)
	)
		return;
	return anomaly;
}

export function startInvestigation(
	ship: ShipEntry,
	bodyName?: string,
	empireDurationMult = 1,
): boolean {
	const anomaly = orbitalInvestigationTarget(ship, bodyName);
	if (!anomaly) return false;
	ship.action = {
		type: "investigate",
		commandId: "investigate",
		target: anomaly.bodyName,
		startTime: state.simTime.days,
		duration: scaleSurveyDays(ANOMALIES[anomaly.id].resolution.days, ship, empireDurationMult),
		progress: 0,
	};
	resumeInterruptedScan(ship);
	return true;
}

export function scanWork(ship: ShipEntry, simDt: number, day: number, goal = 1) {
	const { action } = ship;
	const tickStart = Math.max(day - simDt, action.startTime);
	const from = Math.max(tickStart, Math.min(day, action.stalledUntilDay ?? tickStart));
	const body = action.target ?? ship.stationTarget ?? ship.hostPlanetName;
	let remaining = action.duration * (goal - action.progress);
	let elapsed = from - tickStart;
	for (const interval of siteWorkIntervals(
		body,
		from,
		day,
		resolveShipArmor(ship) >= LIGHT_SHIELDING_HP,
	)) {
		if (interval.open) {
			const worked = Math.min(remaining, interval.days);
			remaining -= worked;
			elapsed += worked;
			if (remaining <= 1e-9) break;
		} else elapsed += interval.days;
	}
	return { remaining, elapsed, completedDay: tickStart + elapsed };
}

export function advanceScanAction(ship: ShipEntry, simDt: number, day: number): number | undefined {
	const action = ship.action;
	if (day < (action.stalledUntilDay ?? -Infinity)) return;
	const work = scanWork(ship, simDt, day);
	const progress = work.remaining <= 1e-9 ? 1 : 1 - work.remaining / action.duration;
	if (action.type === "investigate" && action.progress < 0.5 && progress >= 0.5) {
		const [body] = findBody(action.target ?? "");
		if (isSurveyable(body) && body.survey.surveyLevel >= 2) {
			const breachDay = scanWork(ship, simDt, day, 0.5).completedDay;
			triggerCrisis(ship, "anomaly-breach", day, `${action.target}:${Math.floor(breachDay + 1e-9)}`);
		}
	}
	action.progress = progress;
	if (progress >= 1 && !crisisDelaysScan(ship)) return work.completedDay;
	// Keep existing ETA and save/restore consumers aligned with the actual work done.
	action.startTime = day - action.progress * action.duration;
}

export function completeInvestigation(ship: ShipEntry, day: number): void {
	const anomaly = anomalyAt(ship.action.target ?? "");
	if (
		ship.action.type === "investigate" &&
		ship.action.progress >= 1 &&
		anomaly?.status === "discovered"
	) {
		resolveFind(anomaly, day, undefined, ship);
	}
}

export function isScientistFieldAssigned(scientistId: string): boolean {
	const bodyName = state.scientists.get(scientistId)?.colonyBodyName;
	return (
		!!bodyName &&
		state.frontier.anomalies?.some(
			(find) =>
				find.bodyName === bodyName && find.status === "expedition" && find.scientistId === scientistId,
		) === true
	);
}

function isLocalFieldScientist(
	scientist: ScientistState | undefined,
	bodyName: string,
): scientist is ScientistState {
	return (
		!!scientist &&
		!scientist.deceased &&
		scientist.colonyBodyName === bodyName &&
		!scientist.activeProjectTechId
	);
}

function assignedScientist(anomaly: AnomalyState): ScientistState | undefined {
	const scientist = state.scientists.get(anomaly.scientistId ?? "");
	return isLocalFieldScientist(scientist, anomaly.bodyName) ? scientist : undefined;
}

export function availableFieldScientist(anomaly: AnomalyState): ScientistState | undefined {
	if (
		(anomaly.status !== "discovered" && anomaly.status !== "expedition") ||
		ANOMALIES[anomaly.id].resolution.method === "orbital" ||
		orbitalInvestigator(anomaly) ||
		!(state.colonies.get(anomaly.bodyName)?.population ?? 0) ||
		assignedScientist(anomaly)
	)
		return;
	return [...state.scientists.values()].find(
		(person) =>
			isLocalFieldScientist(person, anomaly.bodyName) && !isScientistFieldAssigned(person.id),
	);
}

export function startFieldExpedition(bodyName: string): boolean {
	const anomaly = anomalyAt(bodyName);
	const scientist = anomaly && availableFieldScientist(anomaly);
	if (!anomaly || !scientist) return false;
	anomaly.scientistId = scientist.id;
	anomaly.status = "expedition";
	return true;
}

export function getFieldExpeditionStatus(anomaly: AnomalyState): string {
	const colony = state.colonies.get(anomaly.bodyName);
	const scientist = assignedScientist(anomaly);
	if (!colony?.population) return "Paused · needs a populated colony";
	if (!scientist) return "Paused · needs an available local scientist";
	if (
		!isSheltered(anomaly.bodyName) &&
		!getGovernor(colony, state) &&
		getSiteWeather(anomaly.bodyName).flare?.active
	)
		return "Paused · solar flare";
	if (!colony.stockpile.supplies) return "Waiting for supplies";
	return `${scientist.name} · ${FIELD_SUPPLIES_PER_DAY} supplies/day`;
}

function suppliedWork(supply: number, days: number, net: number, needed: number) {
	const demand = FIELD_SUPPLIES_PER_DAY - net;
	const fullDays = demand > 0 ? Math.min(days, supply / demand) : days;
	const fractionalRate = Math.max(0, net) / FIELD_SUPPLIES_PER_DAY;
	const worked = Math.min(needed, fullDays + (days - fullDays) * fractionalRate);
	const elapsed = worked <= fullDays ? worked : fullDays + (worked - fullDays) / fractionalRate;
	return { worked, elapsed };
}

/** Integrate upkeep and fieldwork together so depleted stockpiles behave the same at any cadence. */
export function tickFieldExpedition(
	colony: ColonyState,
	days: number,
	netSuppliesPerDay: number,
): void {
	const anomaly = anomalyAt(colony.bodyName);
	const scientist = anomaly?.status === "expedition" && assignedScientist(anomaly);
	if (!anomaly || !scientist || colony.population <= 0) {
		colony.stockpile.supplies = Math.max(0, colony.stockpile.supplies + netSuppliesPerDay * days);
		return;
	}
	const endDay = state.simTime.days;
	let day = endDay - days;
	const protectedWork = !!getGovernor(colony, state);
	const { resolution } = ANOMALIES[anomaly.id];
	const rate = state.depotQuality / state.surveyMultiplier;
	for (const interval of siteWorkIntervals(colony.bodyName, day, endDay, protectedWork)) {
		let supply = colony.stockpile.supplies;
		if (interval.open && anomaly.progress < resolution.days) {
			const { worked, elapsed } = suppliedWork(
				supply,
				interval.days,
				netSuppliesPerDay,
				(resolution.days - anomaly.progress) / rate,
			);
			anomaly.progress += worked * rate;
			supply -= worked * FIELD_SUPPLIES_PER_DAY;
			if (anomaly.progress >= resolution.days - 1e-9) {
				anomaly.progress = resolution.days;
				resolveFind(anomaly, day + elapsed, scientist);
			}
		}
		colony.stockpile.supplies = Math.max(0, supply + netSuppliesPerDay * interval.days);
		day += interval.days;
	}
}
