import {
	COMPONENT_DEFS,
	type ComponentDef,
	type EngineTierDef,
	findComponent,
	findEngineTier,
	getHullMaterial,
	getUnlockedComponents,
	type HullMaterialDef,
	type HullMaterialId,
	isBridge,
	isCommercialDrive,
} from "../data/components";
import { findResearch } from "../data/research";
import type {
	EngineDesign,
	OperationalProfile,
	ShipDesign,
	ShipDesignComponent,
	ShipStats,
} from "../data/ship-designs";

export const SHIPBUILD_KG_PER_BP = 50;

export function computeShipBuildPoints(design: {
	dryMassKg: number;
	hullMaterial?: HullMaterialId;
	engineDesign?: EngineDesign;
	engineCount?: number;
}): number {
	const material = getHullMaterial(design.hullMaterial);
	const engineMass = (design.engineDesign?.massKg ?? 0) * (design.engineCount ?? 1);
	const baselineMass = engineMass + (design.dryMassKg - engineMass) / material.massMultiplier;
	const workMass =
		material.bpMultiplier === 1 ? design.dryMassKg : baselineMass * material.bpMultiplier;
	return Math.ceil(workMass / SHIPBUILD_KG_PER_BP - 1e-9);
}

export function computeShipResourceCost(design: {
	dryMassKg: number;
	hullMaterial?: HullMaterialId;
	components?: readonly ShipDesignComponent[];
	engineDesign?: EngineDesign;
	engineCount?: number;
}): Record<string, number> {
	const massKg = design.dryMassKg;
	const cost: Record<string, number> = {
		copper: Math.ceil(massKg / 50),
		silicon: Math.ceil(massKg / 100),
	};
	const hull = getHullMaterial(design.hullMaterial);
	for (const [id, kg] of Object.entries(hull.materials)) cost[id] = Math.ceil((kg * massKg) / 1000);
	const add = (materials: Readonly<Record<string, number>> | undefined, count: number) => {
		for (const [id, kg] of Object.entries(materials ?? {})) {
			cost[id] = (cost[id] ?? 0) + kg * count;
		}
	};
	for (const slot of design.components ?? [])
		add(findComponent(slot.componentId)?.materials, slot.count);
	const drive = design.engineDesign;
	if (drive) add(findEngineTier(drive.tierId)?.materials, drive.sizeHS * (design.engineCount ?? 1));
	return cost;
}

export function computeShipSalvage(
	design: Parameters<typeof computeShipResourceCost>[0],
	cargo: Record<string, number> = {},
): Record<string, number> {
	const salvage = { ...cargo };
	for (const [id, amount] of Object.entries(computeShipResourceCost(design))) {
		salvage[id] = (salvage[id] ?? 0) + amount * 0.3;
	}
	return salvage;
}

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
	return (
		Math.max(0.25, Math.ceil(sizeHS * (powerPct / 100) * Math.sqrt(tier.baseAccelG / 0.1)) / 4) *
		(tier.auxPowerMultiplier ?? 1)
	);
}

interface ComponentTotals {
	systems: ComponentDef[];
	quarters: { def: ComponentDef; count: number }[];
	bridgeCrew: number;
	transitDrawMW: number;
	boilOffKgPercent: number;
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
	totals.transitDrawMW += (def.transitDrawMW ?? 0) * count;
	totals.boilOffKgPercent += (def.boilOffPctPerDay ?? 0) * (def.fuelCapacityKg ?? 0) * count;
	totals.maxSupplies += (def.suppliesCapacity ?? 0) * count;
	totals.armorHp += (def.armorHp ?? 0) * count;
	totals.powerSupplyMW += (def.powerMW ?? 0) * count;
	totals.reactorFuelKgPerDay += (def.fuelKgPerDay ?? 0) * count;
	accumulateSystems(totals, def, count);
}

function accumulateSystems(totals: ComponentTotals, def: ComponentDef, count: number): void {
	if (isBridge(def)) totals.bridgeCrew += def.crewRequired * count;
	else totals.crewRequired += def.crewRequired * count;
	if (def.category === "crew-quarters") totals.quarters.push({ def, count });
	if (def.category === "sensor-suite") {
		if (isBetterSensor(def, totals.sensor)) totals.sensor = def;
	} else {
		if (def.category !== "crew-quarters" && !totals.systems.includes(def)) totals.systems.push(def);
		totals.hotelDrawMW += def.powerDrawMW * count;
	}
}

function sensorSpeed(def?: ComponentDef): number {
	return def?.sensorSpeedBonus ?? def?.surveySpeed ?? 1;
}

function isBetterSensor(candidate: ComponentDef, current: ComponentDef | undefined): boolean {
	const depthDelta = (candidate.surveyLevel ?? 0) - (current?.surveyLevel ?? 0);
	return depthDelta > 0 || (depthDelta === 0 && sensorSpeed(candidate) > sensorSpeed(current));
}

function accumulateComponents(components: readonly ShipDesignComponent[]): ComponentTotals {
	const totals: ComponentTotals = {
		systems: [],
		quarters: [],
		bridgeCrew: 0,
		transitDrawMW: 0,
		boilOffKgPercent: 0,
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
	hullMaterial: HullMaterialId;
	operationalProfile: OperationalProfile;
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
	return { level: sensor?.surveyLevel ?? 0, speedMult: sensorSpeed(sensor) };
}

function getCrewRequired(totals: ComponentTotals): number {
	if (totals.systems.some((def) => def.autonomousCore)) return 0;
	const factor = Math.min(1, ...totals.systems.map((def) => def.crewMultiplier ?? 1));
	return totals.bridgeCrew + Math.ceil(totals.crewRequired * factor);
}

// A few couches or long-haul berths cannot cover a larger crew.
function crewAccommodation(
	quarters: ComponentTotals["quarters"],
	crew: number,
	key: "crewGCap" | "deploymentDays",
	fallback: number,
): number {
	const options = quarters
		.map(({ def, count }) => ({
			value: def[key] ?? fallback,
			capacity: (def.crewCapacity ?? 0) * count,
		}))
		.sort((a, b) => b.value - a.value);
	let capacity = 0;
	for (const option of options) {
		capacity += option.capacity;
		if (capacity >= crew) return option.value;
	}
	return fallback;
}

export function getPassengerGCap(
	components: readonly ShipDesignComponent[],
	occupants: number,
): number {
	return crewAccommodation(accumulateComponents(components).quarters, occupants, "crewGCap", 0.25);
}

function operationalProfile(
	totals: ComponentTotals,
	hull: HullMaterialDef,
	tier: EngineTierDef | undefined,
	hotelDrawMW: number,
): OperationalProfile {
	const { systems, sensor, quarters } = totals;
	const parts = [...systems, hull, ...(tier ? [tier] : []), ...(sensor ? [sensor] : [])];
	const product = (
		key:
			| "wearMultiplier"
			| "malfunctionMultiplier"
			| "transitMalfunctionMultiplier"
			| "malfDamageMultiplier",
	) => parts.reduce((value, part) => value * (part[key] ?? 1), 1);
	const crew = getCrewRequired(totals);
	return Object.freeze({
		wearMultiplier: product("wearMultiplier"),
		malfunctionMultiplier: product("malfunctionMultiplier"),
		transitMalfunctionMultiplier: product("transitMalfunctionMultiplier"),
		malfDamageMultiplier: product("malfDamageMultiplier"),
		deploymentDays: crew
			? Math.max(
					crewAccommodation(quarters, crew, "deploymentDays", 180),
					...systems.map((def) => def.deploymentDays ?? 0),
				)
			: 0,
		effectiveCrewGCap: crew
			? Math.max(
					crewAccommodation(quarters, crew, "crewGCap", 0.25),
					...systems.map((def) => def.crewGCap ?? 0),
				)
			: null,
		boilOffPctPerDay: totals.fuelCapacityKg > 0 ? totals.boilOffKgPercent / totals.fuelCapacityKg : 0,
		selfRepairPctPerDay: Math.max(0, ...parts.map((def) => def.selfRepairPctPerDay ?? 0)),
		navFuelBonus: Math.max(0, ...parts.map((def) => def.navFuelBonus ?? 0)),
		surveyLevel: sensor?.surveyLevel ?? 0,
		sensorSpeedBonus: sensorSpeed(sensor),
		neuralCopilot: !!sensor?.neuralCopilot,
		positronicBridge: parts.some((def) => def.positronicBridge),
		autonomousCore: parts.some((def) => def.autonomousCore),
		hibernation: parts.some((def) => def.hibernation),
		reactorFuelKgPerDay: totals.reactorFuelKgPerDay,
		hasRepairPower: totals.powerSupplyMW > 0 && totals.powerSupplyMW >= hotelDrawMW,
		replenishmentMultiplier: Math.max(1, ...systems.map((def) => def.replenishmentMultiplier ?? 1)),
	});
}

export function deriveOperationalProfile(
	design: Pick<ShipDesign, "components" | "hullMaterial">,
	engine?: EngineDesign,
): OperationalProfile {
	const totals = accumulateComponents(design.components);
	const hull = getHullMaterial(design.hullMaterial);
	return operationalProfile(
		totals,
		hull,
		engine && findEngineTier(engine.tierId),
		totals.hotelDrawMW * hull.systemPowerMultiplier,
	);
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
	hullMaterial?: HullMaterialId,
): DesignStats {
	const totals = accumulateComponents(components);
	const tier = findEngineTier(engineDesign.tierId);
	const driveDraw = tier ? engineAuxDrawMW(tier, engineDesign.powerPct, engineDesign.sizeHS) : 0;
	const hull = getHullMaterial(hullMaterial);
	const hotelDrawMW = totals.hotelDrawMW * hull.systemPowerMultiplier;
	const transitDrawMW =
		(totals.hotelDrawMW + totals.transitDrawMW + driveDraw * engineCount) *
		hull.systemPowerMultiplier;
	const surveyDrawMW = hotelDrawMW + (totals.sensor?.powerDrawMW ?? 0) * hull.systemPowerMultiplier;
	const { powerSupplyMW, reactorFuelKgPerDay } = totals;
	const survey = surveyProfile(totals.sensor);
	const dryMassKg = totals.massKg * hull.massMultiplier + engineDesign.massKg * engineCount;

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
		crewRequired: getCrewRequired(totals),
		hullMaterial: hull.id,
		operationalProfile: operationalProfile(totals, hull, tier, hotelDrawMW),
		maxSupplies: totals.maxSupplies,
		sensorMultiplier: totals.sensor ? survey.speedMult : 0,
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
	| { field: "engineSpec"; value: Pick<EngineDesign, "tierId" | "powerPct" | "sizeHS"> }
	| { field: "hullMaterial"; value: HullMaterialId }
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
	hullMaterial?: HullMaterialId;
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

function componentLockReason(
	def: ComponentDef,
	techs: ReadonlySet<string> | undefined,
	finds: readonly string[],
): string | undefined {
	const missing = [def.prerequisiteTech, ...(def.additionalTechs ?? [])].find((tech) =>
		isLocked(tech, techs),
	);
	if (missing) return `${def.name} requires ${researchName(missing)} research.`;
	if (def.prerequisiteFind && !finds.includes(def.prerequisiteFind))
		return `${def.name} requires resolving the Magnetospheric Ribbon.`;
}

function validateComponents(
	components: readonly ShipDesignComponent[],
	researchedTechs?: ReadonlySet<string>,
	finds: readonly string[] = [],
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
		const locked = componentLockReason(def, researchedTechs, finds);
		if (locked) add("locked-component", locked, remove);
		categories.add(def.category);
		if (isBridge(def)) bridgeCount += count;
	}
	if (bridgeCount !== 1)
		add("bridge", `Ship must have exactly 1 bridge (found ${bridgeCount}).`, {
			field: "components",
			remove: COMPONENT_DEFS.filter(isBridge).map((def) => def.id),
			add: { componentId: "bridge-standard", count: 1 },
		});
	const totals = accumulateComponents(components);
	const crewRequired = getCrewRequired(totals);
	const { crewCapacity } = totals;
	if (crewRequired > crewCapacity)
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
	affordable: (reactor: ComponentDef) => boolean = () => true,
): ComponentDef | undefined {
	return getUnlockedComponents(researchedTechs)
		.filter((def) => def.category === "reactor" && affordable(def))
		.sort((a, b) => (b.powerMW ?? 0) - (a.powerMW ?? 0))[0];
}

function checkPower(
	stats: DesignStats,
	researchedTechs: ReadonlySet<string>,
	resources?: Readonly<Record<string, number>>,
): DesignIssue[] {
	const deficit = stats.requiredPowerMW - stats.powerSupplyMW;
	const units = (reactor: ComponentDef) =>
		Math.ceil((stats.requiredPowerMW / 0.9 - stats.powerSupplyMW) / (reactor.powerMW ?? 1));
	const reactor =
		deficit > 0
			? bestUnlockedReactor(
					researchedTechs,
					(candidate) =>
						!resources ||
						Object.entries(candidate.materials ?? {}).every(
							([id, kg]) => (resources[id] ?? 0) >= kg * units(candidate),
						),
				)
			: undefined;
	const fix = reactor?.powerMW && deficit > 0 ? addUnits(reactor.id, units(reactor)) : undefined;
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
	yardResources?: Readonly<Record<string, number>>,
	finds?: readonly string[],
): {
	stats: DesignStats | null;
	issues: DesignIssue[];
} {
	const { engineDesign, engineCount, components, hullMaterial } = draft;
	const issues = validateComponents(components, researchedTechs, finds);
	const hull = getHullMaterial(hullMaterial);
	if (isLocked(hull.prerequisiteTech, researchedTechs))
		issues.push({
			code: "locked-hull",
			severity: "block",
			message: `${hull.name} requires ${researchName(hull.prerequisiteTech)} research.`,
			fix: { field: "hullMaterial", value: "steel" },
		});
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
			? computeShipStats(engineDesign, engineCount, components, hullMaterial)
			: null;
	if (stats) issues.push(...checkPower(stats, researchedTechs, yardResources));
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
