import fc from "fast-check";
import { beforeEach, describe, expect, it } from "vitest";
import { RESEARCH_DEFS } from "../core/colonies";
import {
	createEngineDesign,
	createShipDesign,
	deleteShipDesign,
	getPresetDraft,
	previewShipDesign,
	reviseShipDesign,
	setShipDesignObsolete,
} from "../core/designs";
import { state } from "../core/state";
import { DESIGN_PRESETS } from "../data/design-presets";
import { STARTER_ENGINE, STARTER_HULLS } from "../data/ship-designs";
import { applyComponentFix, formatMass } from "../math/ship-design-calc";
import type { ShipEntry } from "../types";

const engineDraft = { name: "Mako", tierId: "conventional", powerPct: 100, sizeHS: 10 };

function validDraft() {
	const engine = createEngineDesign(engineDraft);
	if (!engine.ok) throw new Error("Fixture engine rejected");
	return {
		name: "Prospector",
		engineDesignId: engine.value.id,
		engineCount: 1,
		components: [
			{ componentId: "bridge-standard", count: 1 },
			{ componentId: "crew-small", count: 1 },
			{ componentId: "fuel-small", count: 1 },
			{ componentId: "reactor-fission", count: 1 },
		],
	};
}

beforeEach(() => {
	state.engineDesigns.clear();
	state.shipDesigns.clear();
	state.researchedTechs.clear();
	state.colonies.clear();
	state.bodyMeshes = [];
});

describe("authoritative design actions", () => {
	it.each([
		"ion-drive",
		"icf-drive",
	])("suggests a domestic drive for a frontier-limited %s draft", (tierId) => {
		const base = validDraft();
		state.researchedTechs = new Set(RESEARCH_DEFS.map(({ id }) => id));
		const draft = {
			...base,
			engineSpec: { tierId, sizeHS: 10, powerPct: 50 },
		};
		const report = previewShipDesign(draft, undefined, undefined, {});
		const fix = report.mineralBottleneck?.fix;
		expect(fix).toEqual({
			field: "engineSpec",
			value: { tierId: "conventional", sizeHS: 10, powerPct: 50 },
		});
		if (fix?.field !== "engineSpec") throw new Error("No domestic drive suggestion");
		expect(
			previewShipDesign({ ...draft, engineSpec: fix.value }, undefined, undefined, {})
				.mineralBottleneck,
		).toBeNull();
	});

	it("computes the same stats for preview and committed designs", () => {
		const base = validDraft();
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 10 }),
				fc.integer({ min: 1, max: 8 }),
				(engines, tanks) => {
					const draft = {
						...base,
						engineCount: engines,
						components: base.components.map((slot) =>
							slot.componentId === "fuel-small" ? { ...slot, count: tanks } : slot,
						),
					};
					draft.components.push({ componentId: "reactor-fission", count: Math.ceil(engines / 3) });
					const report = previewShipDesign(draft);
					const result = createShipDesign(draft);
					expect(report.issues).toEqual([]);
					expect(result.ok).toBe(true);
					expect(report.stats).not.toBeNull();
					if (result.ok) expect(result.value).toMatchObject(report.stats ?? {});
				},
			),
		);
	});

	it.each([0, -1, 1.5, NaN, Infinity])("rejects an invalid count of %s", (count) => {
		const base = validDraft();
		const draft = {
			...base,
			components: [...base.components, { componentId: "cargo-standard", count }],
		};
		expect(previewShipDesign(draft).issues.map((issue) => issue.code)).toContain(
			"invalid-component-count",
		);
		expect(createShipDesign(draft).ok).toBe(false);
	});

	it("blocks unknown components and insufficient crew capacity", () => {
		const base = validDraft();
		const draft = {
			...base,
			components: [
				...base.components,
				{ componentId: "imaginary", count: 1 },
				{ componentId: "maint-basic", count: 4 },
			],
		};
		const report = previewShipDesign(draft);
		expect(report.issues.map((issue) => issue.code)).toEqual(
			expect.arrayContaining(["unknown-component", "crew-capacity"]),
		);
		expect(report.stats?.crewRequired).toBe(28);
		expect(createShipDesign(draft).ok).toBe(false);
	});

	it("enforces tech locks in both engine creation and ship commit", () => {
		const lockedEngine = { ...engineDraft, tierId: "nuclear-pulse" };
		expect(createEngineDesign(lockedEngine).ok).toBe(false);
		state.researchedTechs.add("nuclear-pulse-engine");
		const engine = createEngineDesign(lockedEngine);
		if (!engine.ok) throw new Error("Unlocked engine rejected");
		state.researchedTechs.clear();
		const base = validDraft();
		const draft = {
			...base,
			engineDesignId: engine.value.id,
			components: [...base.components, { componentId: "crew-large", count: 1 }],
		};
		const { issues } = previewShipDesign(draft);
		expect(issues).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					code: "locked-engine",
					message: expect.stringContaining("Nuclear Pulse Engine research"),
				}),
				expect.objectContaining({
					code: "locked-component",
					message: expect.stringContaining("Closed-Cycle Life Support research"),
				}),
			]),
		);
		expect(createShipDesign(draft).ok).toBe(false);
		state.researchedTechs.add("nuclear-pulse-engine");
		state.researchedTechs.add("closed-cycle-life-support");
		expect(createShipDesign(draft).ok).toBe(true);
	});

	it("creates a new revision and only changes archival metadata when obsoleting", () => {
		const draft = validDraft();
		const first = createShipDesign(draft);
		if (!first.ok) throw new Error("Fixture design rejected");
		const latest = reviseShipDesign(first.value.id, { ...draft, engineCount: 2 });
		if (!latest.ok) throw new Error("Revision rejected");
		draft.components[0].count = 5;
		expect(latest.value).toMatchObject({
			familyId: first.value.id,
			parentId: first.value.id,
			revision: 2,
		});
		expect(first.value.engineCount).toBe(1);
		expect(first.value.components[0].count).toBe(1);
		state.bodyMeshes = [{ isShip: true, designId: first.value.id } as ShipEntry];
		expect(deleteShipDesign(first.value.id).ok).toBe(false);
		expect(setShipDesignObsolete(first.value.id, true).ok).toBe(true);
		expect(first.value.obsolete).toBeUndefined();
		expect(state.shipDesigns.get(first.value.id)?.obsolete).toBe(true);
		expect(deleteShipDesign(latest.value.id).ok).toBe(true);
	});

	it.each([
		{ powerPct: 100, sizeHS: 25, margin: 0, severity: undefined },
		{ powerPct: 90, sizeHS: 25, margin: 0.5, severity: "warn" },
		{ powerPct: 100, sizeHS: 30, margin: -1.25, severity: "block" },
	])("uses the transit power margin $margin to decide whether to publish", ({
		powerPct,
		sizeHS,
		margin,
		severity,
	}) => {
		const base = validDraft();
		const draft = {
			...base,
			components: [...base.components, { componentId: "fuel-small", count: 1 }],
			engineSpec: { tierId: "conventional", powerPct, sizeHS },
		};
		const report = previewShipDesign(draft);
		expect(report.stats).toMatchObject({
			powerSupplyMW: 8,
			transitDrawMW: 8 - margin,
			surveyDrawMW: 1.75,
			requiredPowerMW: 8 - margin,
			transitMarginMW: margin,
			surveyMarginMW: 6.25,
		});
		expect(report.issues.find((issue) => issue.code === "transit-power")?.severity).toBe(severity);
		expect(createShipDesign(draft).ok).toBe(severity !== "block");
	});

	it("checks survey power independently and fixes it with the best unlocked reactor", () => {
		state.researchedTechs = new Set(["deep-scan-array", "compact-fission", "fusion-power"]);
		const base = validDraft();
		const draft = {
			...base,
			components: [
				...base.components.map((slot) =>
					slot.componentId === "crew-small" ? { ...slot, componentId: "crew-standard" } : slot,
				),
				{ componentId: "sensor-deep", count: 2 },
			],
		};
		const report = previewShipDesign(draft);
		expect(report.stats).toMatchObject({
			transitDrawMW: 4.5,
			surveyDrawMW: 12,
			requiredPowerMW: 12,
			transitMarginMW: 3.5,
			surveyMarginMW: -4,
		});
		const { fix } = report.issues.find((issue) => issue.code === "survey-power") ?? {};
		expect(createShipDesign(draft).ok).toBe(false);
		expect(fix).toEqual({ field: "components", add: { componentId: "reactor-fusion", count: 1 } });
		if (fix?.field !== "components") throw new Error("Missing reactor fix");
		const fixed = { ...draft, components: applyComponentFix(draft.components, fix) };
		expect(previewShipDesign(fixed).issues).toEqual([]);
		expect(createShipDesign(fixed).ok).toBe(true);
	});

	it.each([
		["bridge-standard", "bridge"],
		["crew-small", "crew-quarters"],
		["reactor-fission", "transit-power"],
	])("applying the %s fix makes a draft publishable", (componentId, code) => {
		const base = validDraft();
		const draft = {
			...base,
			components: base.components.filter((slot) => slot.componentId !== componentId),
		};
		const fix = previewShipDesign(draft).issues.find((issue) => issue.code === code)?.fix;
		if (fix?.field !== "components") throw new Error("Missing component fix");
		const fixed = { ...draft, components: applyComponentFix(draft.components, fix) };
		expect(previewShipDesign(fixed).issues).toEqual([]);
		expect(createShipDesign(fixed).ok).toBe(true);
	});

	it("publishes the starter designs with positive margins", () => {
		for (const hull of STARTER_HULLS) {
			const draft = { ...hull, engineDesignId: "", engineSpec: STARTER_ENGINE, engineCount: 1 };
			const { stats, issues } = previewShipDesign(draft);
			expect(issues).toEqual([]);
			expect(stats?.transitMarginMW).toBeGreaterThan(0);
			expect(stats?.surveyMarginMW).toBeGreaterThan(0);
			expect(createShipDesign(draft).ok).toBe(true);
		}
		expect(state.engineDesigns.size).toBe(1);
	});

	it.each([false, true])("generates valid mission presets with late tech unlocked: %s", (late) => {
		if (late) state.researchedTechs = new Set(RESEARCH_DEFS.map((def) => def.id));
		for (const { role } of DESIGN_PRESETS) {
			const draft = getPresetDraft(role);
			const { stats, issues, missionWarnings } = previewShipDesign(draft);
			expect(issues).toEqual([]);
			expect(missionWarnings).toEqual([]);
			expect(stats?.powerSupplyMW).toBeGreaterThanOrEqual(late ? 64 : 8);
			expect(createShipDesign(draft)).toMatchObject({ ok: true, value: { role } });
			if (role === "surveyor") expect(stats?.surveyLevel).toBe(late ? 3 : 1);
		}
		expect(state.engineDesigns.size).toBe(2);
	});

	it("formats engine masses as actual kg or metric tonnes", () => {
		expect(formatMass(600)).toBe("600 kg");
		expect(formatMass(1250)).toBe(`${(1.25).toLocaleString()} t`);
	});
});
