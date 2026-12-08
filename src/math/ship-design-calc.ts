import {
	COMPONENT_DEFS,
	type ComponentDef,
	type EngineTierDef,
	findComponent,
	findEngineTier,
	getUnlockedComponents,
	isCommercialDrive,
} from "../data/components";
import { findResearch } from "../data/research";
import type { EngineDesign, ShipDesignComponent, ShipStats } from "../data/ship-designs";

export const SHIPBUILD_KG_PER_BP = 50;

export function formatMass(kg: number): string {
	return kg >= 1000 ? `${(kg / 1000).toLocaleString()} t` : `${kg.toLocaleString()} kg`;
}

/**
 * Compute engine stats from a tier definition, power percentage, and size in Hull Spaces.
 *
 * - accelG scales linearly with powerPct (more power → more thrust)
 * - ispS is constant per tier — fuel tradeoff is expressed entirely through fuelMod
 * - massKg = sizeHS * baseMassPerHS
 * - fuelMod = (powerPct/100)^2.5 * (1 - sizeHS/100), clamped to min 0.01
 */
export function computeEngineStats(tier: EngineTierDef, powerPct: number, sizeHS: number) {
	const baseFuelMod = Math.max(0.01, (powerPct / 100) ** 2.5 * (1 - sizeHS / 100));
	const isCommercial = isCommercialDrive(powerPct, sizeHS);
	return {
		accelG: tier.baseAccelG * (powerPct / 100),
		ispS: tier.baseIspS,
		massKg: sizeHS * tier.baseMassPerHS,
		fuelMod: isCommercial ? baseFuelMod * 0.1 : baseFuelMod,
		isCommercial,
		powerDrawMW: engineAuxDrawMW(tier, powerPct, sizeHS),
	};
}

// Quarter-MW increments keep electrical budgets exact. This load does not affect thrust.
function engineAuxDrawMW(tier: EngineTierDef, powerPct: number, sizeHS: number): number {
	return Math.max(0.25, Math.ceil(sizeHS * (powerPct / 100) * Math.sqrt(tier.baseAccelG / 0.1)) / 4);
}

interface ComponentTotals {
	massKg: number;
	fuelCapacityKg: number;
	cargoCapacityKg: number;
	crewCapacity: number;
	crewRequired: number;
	maxSupplies: number;
	sensor: ComponentDef | undefined;
	armorHp: number;
	hotelDrawMW: number;
	powerSupplyMW: number;
	reactorFuelKgPerDay: number;
}

function accumulateSlot(totals: ComponentTotals, def: ComponentDef, count: number): void {
	totals.massKg += def.massKg * count;
	totals.fuelCapacityKg += (def.fuelCapacityKg ?? 0) * count;
	totals.cargoCapacityKg += (def.cargoCapacityKg ?? 0) * count;
	totals.crewCapacity += (def.crewCapacity ?? 0) * count;
	totals.crewRequired += def.crewRequired * count;
	totals.maxSupplies += (def.suppliesCapacity ?? 0) * count;
	totals.armorHp += (def.armorHp ?? 0) * count;
	totals.powerSupplyMW += (def.powerMW ?? 0) * count;
	totals.reactorFuelKgPerDay += (def.fuelKgPerDay ?? 0) * count;
	if (def.category === "sensor-suite") {
		if (isBetterSensor(def, totals.sensor)) totals.sensor = def;
	} else {
		totals.hotelDrawMW += def.powerDrawMW * count;
	}
}

function isBetterSensor(candidate: ComponentDef, current: ComponentDef | undefined): boolean {
	const depthDelta = (candidate.surveyLevel ?? 0) - (current?.surveyLevel ?? 0);
	return (
		depthDelta > 0 || (depthDelta === 0 && (candidate.surveySpeed ?? 0) > (current?.surveySpeed ?? 0))
	);
}

function accumulateComponents(components: readonly ShipDesignComponent[]): ComponentTotals {
	const totals: ComponentTotals = {
		massKg: 0,
		fuelCapacityKg: 0,
		cargoCapacityKg: 0,
		crewCapacity: 0,
		crewRequired: 0,
		maxSupplies: 0,
		sensor: undefined,
		armorHp: 0,
		hotelDrawMW: 0,
		powerSupplyMW: 0,
		reactorFuelKgPerDay: 0,
	};
	for (const slot of components) {
		const def = findComponent(slot.componentId);
		if (def && validCount(slot.count)) accumulateSlot(totals, def, slot.count);
	}
	return totals;
}

export interface DesignStats extends ShipStats {
	powerSupplyMW: number;
	transitDrawMW: number;
	surveyDrawMW: number;
	requiredPowerMW: number;
	transitMarginMW: number;
	surveyMarginMW: number;
	reactorFuelKgPerDay: number;
	surveyLevel: number;
	surveySpeed: number;
}

function surveyProfile(sensor: ComponentDef | undefined) {
	return { level: sensor?.surveyLevel ?? 0, speedMult: sensor?.surveySpeed ?? 1 };
}

export function computeComponentOperations(components: readonly ShipDesignComponent[]) {
	const { sensor, reactorFuelKgPerDay } = accumulateComponents(components);
	return { survey: surveyProfile(sensor), reactorFuelKgPerDay };
}

/**
 * Derive all ship stats from an engine design and a list of components.
 *
 * Sensor bonuses take the best single value (not summed) — better sensors
 * replace lesser ones rather than stacking. All other capabilities sum across
 * all components of that type.
 *
 * Ship accelG = (engineAccelG * engineMassKg * engineCount) / dryMassKg
 * This preserves the identity: a ship whose dry mass equals one engine mass
 * accelerates at exactly that engine's accelG.
 */
export function computeShipStats(
	engineDesign: EngineDesign,
	engineCount: number,
	components: readonly ShipDesignComponent[],
): DesignStats {
	const totals = accumulateComponents(components);
	const tier = findEngineTier(engineDesign.tierId);
	const driveDraw = tier ? engineAuxDrawMW(tier, engineDesign.powerPct, engineDesign.sizeHS) : 0;
	const transitDrawMW = totals.hotelDrawMW + driveDraw * engineCount;
	const surveyDrawMW = totals.hotelDrawMW + (totals.sensor?.powerDrawMW ?? 0);
	const { powerSupplyMW, reactorFuelKgPerDay } = totals;
	const survey = surveyProfile(totals.sensor);
	const dryMassKg = totals.massKg + engineDesign.massKg * engineCount;

	// Total thrust (in mass-equivalent units) divided by total dry mass.
	// Force of one engine = accelG * massKg * G_ACCEL (Newtons).
	// Ship accelG = totalForce / (dryMassKg * G_ACCEL) = accelG * massKg * count / dryMassKg.
	const accelG =
		dryMassKg > 0 ? (engineDesign.accelG * engineDesign.massKg * engineCount) / dryMassKg : 0;

	return {
		dryMassKg,
		fuelCapacityKg: totals.fuelCapacityKg,
		cargoCapacityKg: totals.cargoCapacityKg,
		crewCapacity: totals.crewCapacity,
		crewRequired: totals.crewRequired,
		maxSupplies: totals.maxSupplies,
		sensorMultiplier: totals.sensor?.surveySpeed ?? 0,
		accelG,
		ispS: engineDesign.ispS,
		armorHp: totals.armorHp,
		powerSupplyMW,
		transitDrawMW,
		surveyDrawMW,
		requiredPowerMW: Math.max(transitDrawMW, surveyDrawMW),
		transitMarginMW: powerSupplyMW - transitDrawMW,
		surveyMarginMW: powerSupplyMW - surveyDrawMW,
		reactorFuelKgPerDay,
		surveyLevel: survey.level,
		surveySpeed: survey.speedMult,
	};
}

export type DesignFix =
	| { field: "engineCount"; value: number }
	| { field: "engineDesignId" | "name" }
	| { field: "components"; remove?: readonly string[]; add?: ShipDesignComponent };

export function applyComponentFix(
	components: readonly ShipDesignComponent[],
	fix: Extract<DesignFix, { field: "components" }>,
): ShipDesignComponent[] {
	const next = components.filter((slot) => !fix.remove?.includes(slot.componentId));
	const add = fix.add;
	if (add) {
		const index = next.findIndex((slot) => slot.componentId === add.componentId);
		if (index < 0) next.push(add);
		else next[index] = { componentId: add.componentId, count: next[index].count + add.count };
	}
	return next;
}

function addUnits(componentId: string, count = 1): DesignFix {
	return { field: "components", add: { componentId, count } };
}
export interface DesignIssue {
	code: string;
	severity: "block" | "warn";
	message: string;
	fix?: DesignFix;
}
export interface DesignDraft {
	engineDesign: EngineDesign | undefined;
	engineCount: number;
	components: readonly ShipDesignComponent[];
}

function validCount(value: number): boolean {
	return Number.isSafeInteger(value) && value > 0;
}

function isLocked(tech: string | null, researchedTechs?: ReadonlySet<string>): boolean {
	return tech !== null && researchedTechs?.has(tech) === false;
}

function researchName(id: string | null): string {
	return findResearch(id)?.name ?? "additional";
}

function validateComponents(
	components: readonly ShipDesignComponent[],
	researchedTechs?: ReadonlySet<string>,
): DesignIssue[] {
	const issues: DesignIssue[] = [];
	const add = (code: string, message: string, fix: DesignFix) =>
		issues.push({ code, severity: "block", message, fix });
	let bridgeCount = 0;
	const categories = new Set<string>();
	for (const { componentId, count } of components) {
		const def = findComponent(componentId);
		const remove: DesignFix = { field: "components", remove: [componentId] };
		if (!def) {
			add("unknown-component", "A component is not in the catalog. Remove it to continue.", remove);
			continue;
		}
		if (!validCount(count)) {
			add("invalid-component-count", `${def.name} needs a positive whole count.`, remove);
			continue;
		}
		if (isLocked(def.prerequisiteTech, researchedTechs)) {
			add(
				"locked-component",
				`${def.name} requires ${researchName(def.prerequisiteTech)} research.`,
				remove,
			);
		}
		categories.add(def.category);
		if (def.category === "bridge") bridgeCount += count;
	}
	if (bridgeCount !== 1)
		add("bridge", `Ship must have exactly 1 bridge (found ${bridgeCount}).`, {
			field: "components",
			remove: COMPONENT_DEFS.filter((def) => def.category === "bridge").map((def) => def.id),
			add: { componentId: "bridge-standard", count: 1 },
		});
	const { crewRequired, crewCapacity } = accumulateComponents(components);
	if (!categories.has("crew-quarters") || crewCapacity < crewRequired)
		add(
			categories.has("crew-quarters") ? "crew-capacity" : "crew-quarters",
			`Crew quarters hold ${crewCapacity}, but ${crewRequired} crew are required. Add quarters.`,
			addUnits("crew-small", Math.max(1, Math.ceil((crewRequired - crewCapacity) / 25))),
		);
	if (!categories.has("fuel-tank"))
		add("fuel-tank", "Add at least one fuel tank.", addUnits("fuel-small"));
	return issues;
}

export function bestUnlockedReactor(
	researchedTechs: ReadonlySet<string>,
): ComponentDef | undefined {
	return getUnlockedComponents(researchedTechs)
		.filter((def) => def.category === "reactor")
		.sort((a, b) => (b.powerMW ?? 0) - (a.powerMW ?? 0))[0];
}

function checkPower(stats: DesignStats, researchedTechs: ReadonlySet<string>): DesignIssue[] {
	const reactor = bestUnlockedReactor(researchedTechs);
	const deficit = stats.requiredPowerMW - stats.powerSupplyMW;
	const fix =
		reactor?.powerMW && deficit > 0
			? addUnits(
					reactor.id,
					Math.ceil((stats.requiredPowerMW / 0.9 - stats.powerSupplyMW) / reactor.powerMW),
				)
			: undefined;
	const issues: DesignIssue[] = [];
	for (const [mode, margin] of [
		["Transit", stats.transitMarginMW],
		["Survey", stats.surveyMarginMW],
	] as const) {
		const code = `${mode.toLowerCase()}-power`;
		if (margin < 0) {
			issues.push({
				code,
				severity: "block",
				message: `${mode} needs ${-margin} MW more. Add reactor capacity.`,
				fix,
			});
		} else if (margin > 0 && margin < stats.powerSupplyMW * 0.1) {
			issues.push({ code, severity: "warn", message: `${mode} has less than 10% power margin.` });
		}
	}
	return issues;
}

export function evaluateDesign(
	draft: DesignDraft,
	researchedTechs: ReadonlySet<string>,
): {
	stats: DesignStats | null;
	issues: DesignIssue[];
} {
	const { engineDesign, engineCount, components } = draft;
	const issues = validateComponents(components, researchedTechs);
	const tier = engineDesign && findEngineTier(engineDesign.tierId);
	if (!tier) {
		issues.push({
			code: "unknown-engine",
			severity: "block",
			message: "Select a known engine design.",
			fix: { field: "engineDesignId" },
		});
	} else if (isLocked(tier.prerequisiteTech, researchedTechs)) {
		issues.push({
			code: "locked-engine",
			severity: "block",
			message: `${tier.name} requires ${researchName(tier.prerequisiteTech)} research.`,
			fix: { field: "engineDesignId" },
		});
	}
	if (!validCount(engineCount)) {
		issues.push({
			code: "invalid-engine-count",
			severity: "block",
			message: "Ship must have a positive whole number of engines.",
			fix: { field: "engineCount", value: 1 },
		});
	}
	const stats =
		engineDesign && validCount(engineCount)
			? computeShipStats(engineDesign, engineCount, components)
			: null;
	if (stats) issues.push(...checkPower(stats, researchedTechs));
	return { stats, issues };
}

// Compatibility helper for callers that only have a component list.
export function validateShipDesign(
	engineCount: number,
	components: readonly ShipDesignComponent[],
) {
	const errors = validateComponents(components).map((issue) => issue.message);
	if (!validCount(engineCount)) errors.unshift("Ship must have at least one engine.");
	return { valid: errors.length === 0, errors };
}
