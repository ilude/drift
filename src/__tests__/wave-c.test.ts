import { beforeEach, describe, expect, it } from "vitest";
import { previewShipDesign, type ShipDesignDraft } from "../core/designs";
import { state } from "../core/state";
import {
	COMPONENT_DEFS,
	type ComponentDef,
	HULL_MATERIALS,
	type HullMaterialDef,
} from "../data/components";
import { RESEARCH_DEFS } from "../data/research";
import { computeShipBuildPoints, computeShipResourceCost } from "../math/ship-design-calc";
import { getTechUnlocks } from "../ui/research-viewer";

const component = (componentId: string, count = 1) => ({ componentId, count });

const starter: ShipDesignDraft = {
	name: "Test ship",
	engineDesignId: "",
	engineSpec: { tierId: "conventional", powerPct: 100, sizeHS: 10 },
	engineCount: 1,
	components: [
		component("bridge-standard"),
		component("reactor-fission"),
		component("crew-standard"),
		component("fuel-small"),
	],
};

beforeEach(() => {
	state.researchedTechs = new Set(RESEARCH_DEFS.map(({ id }) => id));
});

function assertNonDominance<T extends { id: string }>(
	items: readonly T[],
	scores: (item: T) => number[],
) {
	for (const item of items) {
		const reference = scores(item);
		const dominators = items.filter((other) => {
			if (other === item) return false;
			const candidate = scores(other);
			return (
				candidate.every((value, i) => value >= reference[i]) &&
				candidate.some((value, i) => value > reference[i])
			);
		});
		expect(
			dominators.map(({ id }) => id),
			item.id,
		).toEqual([]);
	}
}

const rareCost = ({ materials }: ComponentDef | HullMaterialDef) =>
	Object.entries(materials ?? {})
		.filter(([id]) => ["titanium", "heliate", "caritene", "nemorin", "palladium"].includes(id))
		.reduce((sum, [, kg]) => sum + kg, 0);

const category = (name: ComponentDef["category"]) =>
	COMPONENT_DEFS.filter((part) => part.category === name);

describe("Wave C catalog tradeoffs", () => {
	it("gives every selectable tech a live effect or derived catalog unlock", () => {
		expect(RESEARCH_DEFS.map((tech) => tech.id)).not.toContain("terraforming");
		expect(RESEARCH_DEFS.filter(({ id }) => getTechUnlocks(id).length === 0)).toEqual([]);
		expect(getTechUnlocks("predictive-analysis")).toContainEqual({
			kind: "Component",
			name: "Neural Survey Copilot",
			alsoRequires: ["Basic Automation"],
		});
	});

	it("keeps reactors, hulls, sensors and life support non-dominated", () => {
		assertNonDominance(category("reactor"), (part) => [
			part.powerMW ?? 0,
			-part.massKg,
			-(part.fuelKgPerDay ?? 0),
			-part.crewRequired,
			-(part.wearMultiplier ?? 1),
			-(part.malfunctionMultiplier ?? 1),
			-rareCost(part),
		]);
		assertNonDominance(HULL_MATERIALS, (hull) => [
			-hull.massMultiplier,
			-(hull.wearMultiplier ?? 1),
			-(hull.malfunctionMultiplier ?? 1),
			-hull.systemPowerMultiplier,
			-hull.bpMultiplier,
			-rareCost(hull),
		]);
		assertNonDominance(category("sensor-suite"), (part) => [
			part.surveyLevel ?? 0,
			part.sensorSpeedBonus ?? part.surveySpeed ?? 1,
			-part.powerDrawMW,
			-part.massKg,
			-part.crewRequired,
			-(part.malfunctionMultiplier ?? 1),
			-rareCost(part),
			Number(!!part.neuralCopilot),
		]);
		assertNonDominance([...category("crew-quarters"), ...category("life-support")], (part) => [
			-part.massKg,
			-part.powerDrawMW - (part.transitDrawMW ?? 0),
			part.crewCapacity ?? 0,
			part.deploymentDays ?? 0,
			part.crewGCap ?? 0,
			Number(!!part.hibernation),
			-(part.malfunctionMultiplier ?? 1),
			-(part.transitMalfunctionMultiplier ?? 1),
			-rareCost(part),
		]);
	});

	it("replaces bulk Fe/Al with Palladium for a lighter, less power-hungry but slower build", () => {
		const steel = previewShipDesign(starter);
		const terminus = previewShipDesign({ ...starter, hullMaterial: "terminus-miniaturized" });
		if (!steel.stats || !terminus.stats || !steel.engine || !terminus.engine)
			throw new Error("Missing design reports");
		const original = { ...steel.stats, components: starter.components, engineDesign: steel.engine };
		const mini = { ...terminus.stats, components: starter.components, engineDesign: terminus.engine };
		expect(mini.dryMassKg - terminus.engine.massKg).toBeCloseTo(
			(original.dryMassKg - steel.engine.massKg) * 0.65,
		);
		expect(mini.transitDrawMW).toBeCloseTo(original.transitDrawMW * 0.75);
		expect(mini.surveyDrawMW).toBeCloseTo(original.surveyDrawMW * 0.75);
		expect(computeShipBuildPoints(mini)).toBe(Math.ceil((original.dryMassKg / 50) * 1.5));
		const cost = computeShipResourceCost(mini);
		expect(cost.palladium).toBeGreaterThan(0);
		expect(cost.iron).toBeUndefined();
		expect(cost.aluminum).toBeUndefined();
		expect(terminus.stats.operationalProfile).toBeTruthy();
		expect(Object.isFrozen(terminus.stats.operationalProfile)).toBe(true);
	});

	it("recommends a domestic swap and affordable reactor at a yard without Heliate", () => {
		const stock = { iron: 5_000, aluminum: 5_000, copper: 5_000, silicon: 5_000, heliate: 0 };
		const withoutReactor = starter.components.filter(
			({ componentId }) => componentId !== "reactor-fission",
		);
		const expensive = { ...starter, components: [...withoutReactor, component("reactor-fusion")] };
		expect(previewShipDesign(expensive, undefined, undefined, stock).mineralBottleneck).toMatchObject(
			{
				minerals: ["Heliate"],
				fix: {
					field: "components",
					remove: ["reactor-fusion"],
					add: { componentId: "reactor-compact", count: 1 },
				},
			},
		);
		const deficient = previewShipDesign(
			{ ...starter, components: withoutReactor },
			undefined,
			undefined,
			stock,
		);
		expect(deficient.issues.find(({ code }) => code === "transit-power")?.fix).toMatchObject({
			add: { componentId: "reactor-compact" },
		});
	});
});
