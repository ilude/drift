import {
	type ComponentDef,
	findEngineTier,
	getUnlockedComponents,
	getUnlockedEngineTiers,
} from "../data/components";
import { DESIGN_PRESETS } from "../data/design-presets";
import type {
	DesignRole,
	EngineDesign,
	ShipDesign,
	ShipDesignComponent,
} from "../data/ship-designs";
import {
	bestUnlockedReactor,
	computeEngineStats,
	computeShipStats,
	type DesignIssue,
	evaluateDesign,
} from "../math/ship-design-calc";
import { AU_TO_KM, planRoundTrip, planTransferLeg } from "../math/ship-physics";
import { distanceKmBetween, oppositionDistanceKm } from "../math/transfer";
import { isShipEntry } from "../types";
import { findBody, isRouteBody } from "./entities";
import { state } from "./state";

type DesignResult<T> = { ok: true; value: T } | { ok: false; issues: DesignIssue[] };

export interface ShipDesignDraft {
	name: string;
	role?: DesignRole;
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
	};
}

export function previewShipDesign(
	draft: ShipDesignDraft,
	distanceKm = AU_TO_KM,
	route?: { origin: string; destination: string },
) {
	const engineDesign = resolveDraftEngine(draft);
	const { stats, issues } = evaluateDesign({ ...draft, engineDesign }, state.researchedTechs);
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
	const preset = DESIGN_PRESETS.find((p) => p.role === draft.role);
	const missionWarnings =
		stats && preset
			? preset.goals.flatMap((goal) => {
					const unmet =
						goal.metric === "roundTrip"
							? !!routeCheck && !routeCheck.opposition.returnLeg
							: stats[goal.metric] < goal.min;
					return unmet ? [goal.warning] : [];
				})
			: [];
	return {
		stats,
		issues,
		engine,
		leg: ship && !route ? planTransferLeg(distanceKm, ship, state.fuelBurnMultiplier) : null,
		routeCheck,
		missionWarnings,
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

export function getPresetDraft(role: DesignRole): ShipDesignDraft {
	const preset = DESIGN_PRESETS.find((p) => p.role === role) ?? DESIGN_PRESETS[0];
	const { priority, powerPct, sizeHS } = preset.drive;
	const tier = getUnlockedEngineTiers(state.researchedTechs).sort((a, b) => {
		const thrustOrder = b.baseAccelG * b.baseMassPerHS - a.baseAccelG * a.baseMassPerHS;
		return priority === "thrust" ? thrustOrder : b.baseIspS - a.baseIspS || thrustOrder;
	})[0];
	const engineSpec = { tierId: tier.id, powerPct, sizeHS };
	const engine = {
		...engineSpec,
		id: "",
		name: tier.name,
		...computeEngineStats(tier, powerPct, sizeHS),
	};
	const unlocked = getUnlockedComponents(state.researchedTechs);
	const components = preset.systems.flatMap(({ category, count }) => {
		const best = unlocked
			.filter((def) => def.category === category)
			.sort((a, b) => componentCapability(b) - componentCapability(a))[0];
		return best ? [{ componentId: best.id, count }] : [];
	});
	const reactor = bestUnlockedReactor(state.researchedTechs);
	const required = computeShipStats(engine, 1, components).requiredPowerMW;
	if (reactor?.powerMW) {
		components.push({
			componentId: reactor.id,
			count: Math.ceil(required / (0.9 * reactor.powerMW)),
		});
	}
	return {
		name: preset.label,
		role: preset.role,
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
