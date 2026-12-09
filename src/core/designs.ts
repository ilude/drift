import {
	type ComponentDef,
	findComponent,
	findEngineTier,
	getHullMaterial,
	getUnlockedComponents,
	getUnlockedEngineTiers,
	type HullMaterialId,
} from "../data/components";
import { DESIGN_PRESETS, type MissionPreset } from "../data/design-presets";
import { crewDeploymentDays } from "../data/research";
import { EARTH_QUANTITIES, getResourceDef } from "../data/resources";
import {
	type DesignRole,
	type EngineDesign,
	type ShipDesign,
	type ShipDesignComponent,
	STARTER_ENGINE,
} from "../data/ship-designs";
import {
	applyComponentFix,
	bestUnlockedReactor,
	computeEngineStats,
	computeShipResourceCost,
	computeShipStats,
	type DesignFix,
	type DesignIssue,
	type DesignStats,
	evaluateDesign,
} from "../math/ship-design-calc";
import { AU_TO_KM, planRoundTrip, planTransferLeg } from "../math/ship-physics";
import { distanceKmBetween, oppositionDistanceKm } from "../math/transfer";
import { isShipEntry } from "../types";
import { getSurveySpeedMultiplier } from "./colonies";
import { findBody, isRouteBody } from "./entities";
import { EARTH_MASS_KG, getBaseSurveyDays } from "./ship-utils";
import { state } from "./state";

type DesignResult<T> = { ok: true; value: T } | { ok: false; issues: DesignIssue[] };

export interface ShipDesignDraft {
	hullMaterial?: HullMaterialId;
	name: string;
	role?: DesignRole;
	presetId?: string;
	engineDesignId: string;
	engineSpec?: EngineSpec;
	engineCount: number;
	components: readonly ShipDesignComponent[];
}

export type EngineSpec = Pick<EngineDesign, "tierId" | "powerPct" | "sizeHS">;
type EngineDraft = EngineSpec & { name: string };

function reject(code: string, message: string): DesignResult<never> {
	return { ok: false, issues: [{ code, severity: "block", message }] };
}

function previewEngine(draft: EngineDraft): DesignResult<EngineDesign> {
	const tier = findEngineTier(draft.tierId);
	if (!tier || (tier.prerequisiteTech && !state.researchedTechs.has(tier.prerequisiteTech))) {
		return reject("locked-engine", "Select an unlocked engine tier.");
	}
	if (
		!tier.powerOptions.some((option) => option.powerPct === draft.powerPct) ||
		!tier.sizeOptions.some((option) => option.sizeHS === draft.sizeHS)
	) {
		return reject("invalid-engine-options", "Select a supported power and drive size.");
	}
	const name = draft.name.trim();
	if (!name) return reject("missing-name", "Enter an engine name.");
	return {
		ok: true,
		value: { ...draft, id: "", name, ...computeEngineStats(tier, draft.powerPct, draft.sizeHS) },
	};
}

export function createEngineDesign(draft: EngineDraft): DesignResult<EngineDesign> {
	const result = previewEngine(draft);
	if (!result.ok) return result;
	const existing = Array.from(state.engineDesigns.values()).find(
		(engine) =>
			engine.tierId === draft.tierId &&
			engine.powerPct === draft.powerPct &&
			engine.sizeHS === draft.sizeHS,
	);
	if (existing) return { ok: true, value: existing };
	const id = `eng-${++state.idCounters.design}`;
	const design = Object.freeze({ ...result.value, id });
	state.engineDesigns.set(id, design);
	return { ok: true, value: design };
}

function resolveDraftEngine(draft: ShipDesignDraft): EngineDesign | undefined {
	if (!draft.engineSpec) return state.engineDesigns.get(draft.engineDesignId);
	const { tierId, powerPct, sizeHS } = draft.engineSpec;
	const name = `${findEngineTier(tierId)?.name ?? tierId} · ${powerPct}% · Class ${sizeHS}`;
	const result = previewEngine({ tierId, powerPct, sizeHS, name });
	return result.ok ? result.value : undefined;
}

function planDesignRoute(distanceKm: number, ship: Parameters<typeof planTransferLeg>[1]) {
	const trip = planRoundTrip(distanceKm, distanceKm, ship, state.fuelBurnMultiplier);
	const outbound = trip?.outbound ?? planTransferLeg(distanceKm, ship, state.fuelBurnMultiplier);
	const returnLeg = trip?.returnLeg ?? null;
	const arrivalFuelKg = outbound ? Math.max(0, ship.fuelKg - outbound.totalFuelKg) : null;
	const remainingFuelKg =
		arrivalFuelKg !== null && returnLeg ? Math.max(0, arrivalFuelKg - returnLeg.totalFuelKg) : null;
	return { outbound, returnLeg, arrivalFuelKg, remainingFuelKg, distanceKm };
}

function previewRoute(
	route: { origin: string; destination: string },
	ship: Parameters<typeof planTransferLeg>[1],
) {
	if (route.origin === route.destination) return null;
	const [origin, originFound] = findBody(route.origin);
	const [destination, destinationFound] = findBody(route.destination);
	if (!originFound || !destinationFound || !isRouteBody(origin) || !isRouteBody(destination))
		return null;
	return {
		current: planDesignRoute(distanceKmBetween(origin, destination), ship),
		opposition: planDesignRoute(oppositionDistanceKm(origin, destination), ship),
		destinationMassKg: "mass" in destination.data ? destination.data.mass : EARTH_MASS_KG,
	};
}

function getLegState(
	stats: NonNullable<ReturnType<typeof evaluateDesign>["stats"]>,
	engine: EngineDesign,
) {
	return {
		...stats,
		fuelKg: stats.fuelCapacityKg,
		fuelMod: engine.fuelMod,
		opBurnKgPerDay: stats.reactorFuelKgPerDay,
		crewGCap: stats.operationalProfile.effectiveCrewGCap ?? undefined,
		boilOffPctPerDay: stats.operationalProfile.boilOffPctPerDay,
		navFuelBonus: stats.operationalProfile.navFuelBonus,
	};
}

type YardResources = Readonly<Record<string, number>>;

const FRONTIER_MINERALS = Object.entries(EARTH_QUANTITIES)
	.filter(([, deposit]) => deposit.qty === 0)
	.map(([id]) => id);

function mineralShortfall(cost: Record<string, number>, stock: YardResources) {
	return FRONTIER_MINERALS.filter((id) => (cost[id] ?? 0) > (stock[id] ?? 0));
}

function frontierDeficit(cost: YardResources, stock: YardResources): number {
	return FRONTIER_MINERALS.reduce(
		(total, id) => total + Math.max(0, (cost[id] ?? 0) - (stock[id] ?? 0)),
		0,
	);
}

function usesMissingMinerals(materials: YardResources | undefined, missing: readonly string[]) {
	return missing.some((id) => (materials?.[id] ?? 0) > 0);
}

function domesticCandidates(
	draft: ShipDesignDraft,
	stats: DesignStats,
	missing: readonly string[],
): DesignFix[] {
	const fixes: DesignFix[] = [];
	if (usesMissingMinerals(getHullMaterial(draft.hullMaterial).materials, missing)) {
		fixes.push({ field: "hullMaterial", value: "steel" });
	}
	const choices = getUnlockedComponents(state.researchedTechs, state.frontier.findUnlocks).filter(
		(part) => !usesMissingMinerals(part.materials, FRONTIER_MINERALS),
	);
	for (const slot of draft.components) {
		const part = findComponent(slot.componentId);
		if (!part || !usesMissingMinerals(part.materials, missing)) continue;
		fixes.push(...domesticComponentFixes(part, slot, choices, stats));
	}
	return fixes;
}

function domesticComponentFixes(
	part: ComponentDef,
	slot: ShipDesignComponent,
	choices: ComponentDef[],
	stats: DesignStats,
): DesignFix[] {
	if (part.category !== "reactor" && part.category !== "sensor-suite") return [];
	const candidates = choices
		.filter((candidate) => candidate.category === part.category)
		.sort((a, b) => (b.powerMW ?? b.surveyLevel ?? 0) - (a.powerMW ?? a.surveyLevel ?? 0));
	const deficit = stats.requiredPowerMW - stats.powerSupplyMW + (part.powerMW ?? 0) * slot.count;
	return candidates.map((candidate) => ({
		field: "components",
		remove: [part.id],
		add: {
			componentId: candidate.id,
			count: candidate.powerMW ? Math.max(1, Math.ceil(deficit / candidate.powerMW)) : slot.count,
		},
	}));
}

function previewMineralBottleneck(
	draft: ShipDesignDraft,
	stats: DesignStats,
	engineDesign: EngineDesign,
	stock: YardResources,
) {
	const cost = computeShipResourceCost({ ...draft, ...stats, engineDesign });
	const missing = mineralShortfall(cost, stock);
	if (!missing.length) return null;
	const fixes = domesticCandidates(draft, stats, missing);
	if (usesMissingMinerals(findEngineTier(engineDesign.tierId)?.materials, missing)) {
		const { powerPct, sizeHS } = engineDesign;
		fixes.push({ field: "engineSpec", value: { tierId: STARTER_ENGINE.tierId, powerPct, sizeHS } });
	}
	const fix = fixes.find((candidate) => {
		const replacement =
			candidate.field === "engineSpec"
				? previewEngine({ ...candidate.value, name: "Nuclear Thermal Engine" })
				: null;
		if (replacement && !replacement.ok) return false;
		const next = {
			...draft,
			engineDesign: replacement?.value ?? engineDesign,
			hullMaterial: candidate.field === "hullMaterial" ? candidate.value : draft.hullMaterial,
			components:
				candidate.field === "components"
					? applyComponentFix(draft.components, candidate)
					: draft.components,
		};
		const result = evaluateDesign(next, state.researchedTechs, stock, state.frontier.findUnlocks);
		return (
			result.stats &&
			!result.issues.some((issue) => issue.severity === "block") &&
			frontierDeficit(computeShipResourceCost({ ...next, ...result.stats }), stock) <
				frontierDeficit(cost, stock)
		);
	});
	return { minerals: missing.map((id) => getResourceDef(id)?.name ?? id), fix };
}

function exceedsDeployment(
	route: NonNullable<ReturnType<typeof previewRoute>>,
	stats: DesignStats,
	deploymentDays: number,
): boolean {
	const { outbound, returnLeg } = route.opposition;
	if (!outbound || !returnLeg) return false; // Fuel feasibility is reported by roundTrip.
	const profile = stats.operationalProfile;
	const surveyDays =
		profile.surveyLevel > 0
			? Math.ceil(
					(getBaseSurveyDays(route.destinationMassKg) *
						state.surveyMultiplier *
						getSurveySpeedMultiplier()) /
						profile.sensorSpeedBonus,
				)
			: 0;
	return outbound.transferDays + returnLeg.transferDays + surveyDays > deploymentDays;
}

function getMissionWarnings(
	preset: MissionPreset,
	stats: DesignStats,
	routeCheck: ReturnType<typeof previewRoute>,
	deploymentDays: number,
): string[] {
	return preset.goals.flatMap((goal) => {
		switch (goal.metric) {
			case "roundTrip":
				return routeCheck && !routeCheck.opposition.returnLeg ? [goal.warning] : [];
			case "endurance":
				return routeCheck && exceedsDeployment(routeCheck, stats, deploymentDays) ? [goal.warning] : [];
			default:
				return stats[goal.metric] < goal.min ? [goal.warning] : [];
		}
	});
}

export function previewShipDesign(
	draft: ShipDesignDraft,
	distanceKm = AU_TO_KM,
	route?: { origin: string; destination: string },
	stock?: YardResources,
) {
	const engineDesign = resolveDraftEngine(draft);
	const { stats, issues } = evaluateDesign(
		{ ...draft, engineDesign },
		state.researchedTechs,
		stock,
		state.frontier.findUnlocks,
	);
	if (!draft.name.trim()) {
		issues.push({
			code: "missing-name",
			severity: "block",
			message: "Enter a ship design name.",
			fix: { field: "name" },
		});
	}
	const tier = engineDesign && findEngineTier(engineDesign.tierId);
	const engine =
		engineDesign && tier
			? { ...engineDesign, ...computeEngineStats(tier, engineDesign.powerPct, engineDesign.sizeHS) }
			: null;
	const ship =
		stats && engineDesign && !issues.some((issue) => issue.severity === "block")
			? getLegState(stats, engineDesign)
			: null;
	const routeCheck = ship && route ? previewRoute(route, ship) : null;
	const preset = DESIGN_PRESETS.find((p) => p.id === (draft.presetId ?? draft.role));
	const deploymentDays = stats
		? crewDeploymentDays(
				stats.crewRequired,
				stats.operationalProfile.deploymentDays,
				state.researchedTechs,
			)
		: 0;
	return {
		stats,
		issues,
		engine,
		leg: ship && !route ? planTransferLeg(distanceKm, ship, state.fuelBurnMultiplier) : null,
		routeCheck,
		missionWarnings:
			stats && preset ? getMissionWarnings(preset, stats, routeCheck, deploymentDays) : [],
		deploymentDays,
		mineralBottleneck:
			stock && stats && engine ? previewMineralBottleneck(draft, stats, engine, stock) : null,
	};
}

function commitShipDesign(draft: ShipDesignDraft, parent?: ShipDesign): DesignResult<ShipDesign> {
	const { stats, issues, engine } = previewShipDesign(draft);
	if (!stats || !engine || issues.some((issue) => issue.severity === "block"))
		return { ok: false, issues };
	const savedEngine = draft.engineSpec
		? createEngineDesign({ ...draft.engineSpec, name: engine.name })
		: { ok: true as const, value: engine };
	if (!savedEngine.ok) return savedEngine;
	const id = `ship-${++state.idCounters.design}`;
	const familyId = parent?.familyId ?? id;
	const revision =
		1 +
		Math.max(
			0,
			...Array.from(state.shipDesigns.values(), (design) =>
				design.familyId === familyId ? design.revision : 0,
			),
		);
	const design: ShipDesign = Object.freeze({
		...stats,
		id,
		familyId,
		revision,
		parentId: parent?.id ?? null,
		name: draft.name.trim(),
		role: draft.role ?? parent?.role ?? "custom",
		presetId: draft.presetId ?? parent?.presetId,
		engineDesignId: savedEngine.value.id,
		engineCount: draft.engineCount,
		components: Object.freeze(draft.components.map((slot) => Object.freeze({ ...slot }))),
	});
	state.shipDesigns.set(id, design);
	return { ok: true, value: design };
}

function componentCapability(def: ComponentDef): number {
	return (
		def.surveyLevel ??
		def.crewCapacity ??
		def.fuelCapacityKg ??
		def.cargoCapacityKg ??
		def.suppliesCapacity ??
		0
	);
}

function selectPresetTier({ tierId, priority }: MissionPreset["drive"]) {
	if (tierId) return findEngineTier(tierId);
	return getUnlockedEngineTiers(state.researchedTechs).sort((a, b) => {
		const thrustOrder = b.baseAccelG * b.baseMassPerHS - a.baseAccelG * a.baseMassPerHS;
		return priority === "thrust" ? thrustOrder : b.baseIspS - a.baseIspS || thrustOrder;
	})[0];
}

function selectPresetSystems(preset: MissionPreset): ShipDesignComponent[] {
	const unlocked = getUnlockedComponents(state.researchedTechs, state.frontier.findUnlocks);
	return preset.systems.flatMap((slot) => {
		if ("componentId" in slot) return [slot];
		const best = unlocked
			.filter((def) => def.category === slot.category)
			.sort((a, b) => componentCapability(b) - componentCapability(a))[0];
		return best ? [{ componentId: best.id, count: slot.count }] : [];
	});
}

export function getPresetDraft(id: string): ShipDesignDraft {
	const preset = DESIGN_PRESETS.find((p) => p.id === id) ?? DESIGN_PRESETS[0];
	const { powerPct, sizeHS } = preset.drive;
	const tier = selectPresetTier(preset.drive) ?? getUnlockedEngineTiers(state.researchedTechs)[0];
	const engineSpec = { tierId: tier.id, powerPct, sizeHS };
	const components = selectPresetSystems(preset);
	if (!components.some((slot) => findComponent(slot.componentId)?.category === "reactor")) {
		const reactor = bestUnlockedReactor(state.researchedTechs);
		const engine = {
			...engineSpec,
			id: "",
			name: tier.name,
			...computeEngineStats(tier, powerPct, sizeHS),
		};
		const required = computeShipStats(engine, 1, components).requiredPowerMW;
		if (reactor?.powerMW)
			components.push({
				componentId: reactor.id,
				count: Math.ceil(required / (0.9 * reactor.powerMW)),
			});
	}
	return {
		name: preset.label,
		role: preset.role,
		presetId: preset.id,
		engineDesignId: "",
		engineSpec,
		engineCount: 1,
		components,
	};
}

export function createShipDesign(draft: ShipDesignDraft): DesignResult<ShipDesign> {
	return commitShipDesign(draft);
}

export function reviseShipDesign(id: string, draft: ShipDesignDraft): DesignResult<ShipDesign> {
	const parent = state.shipDesigns.get(id);
	return parent
		? commitShipDesign(draft, parent)
		: reject("unknown-design", "Ship design not found.");
}

export function setShipDesignObsolete(id: string, obsolete: boolean): DesignResult<ShipDesign> {
	const design = state.shipDesigns.get(id);
	if (!design) return reject("unknown-design", "Ship design not found.");
	const updated = Object.freeze({ ...design, obsolete });
	state.shipDesigns.set(id, updated);
	return { ok: true, value: updated };
}

export function isShipDesignInUse(id: string): boolean {
	return (
		state.bodyMeshes.some((entry) => isShipEntry(entry) && entry.designId === id) ||
		Array.from(state.colonies.values()).some((colony) =>
			colony.shipbuildProjects.some((project) => project.designId === id),
		)
	);
}

export function deleteShipDesign(id: string): DesignResult<string> {
	if (isShipDesignInUse(id))
		return reject(
			"design-in-use",
			"Live ships or queued builds use this revision. Mark it obsolete instead.",
		);
	return state.shipDesigns.delete(id)
		? { ok: true, value: id }
		: reject("unknown-design", "Ship design not found.");
}
