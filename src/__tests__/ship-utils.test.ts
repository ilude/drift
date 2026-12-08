import { beforeEach, describe, expect, it } from "vitest";
import { createShipDesign, getPresetDraft } from "../core/designs";
import {
	EARTH_MASS_KG,
	getSurveyDuration,
	resolveShipPhysics,
	resolveShipSurveyProfile,
} from "../core/ship-utils";
import { state } from "../core/state";
import type { ShipDesignComponent } from "../data/ship-designs";
import type { ShipEntry } from "../types";

function mockShip(overrides: Partial<ShipEntry> = {}): ShipEntry {
	return {
		data: { name: "Test", type: "Ship" },
		engineId: "conventional",
		fuelKg: 10_000,
		dryMassKg: 5_000,
		crew: { count: 12, morale: 100, lastShoreLeave: 0, deploymentLimit: 180 },
		...overrides,
	} as unknown as ShipEntry;
}

beforeEach(() => {
	state.shipDesigns.clear();
	state.engineDesigns.clear();
	state.researchedTechs.clear();
	state.surveyMultiplier = 1;
});

describe("resolveShipPhysics", () => {
	it("uses legacy engineId fallback when no designId", () => {
		const physics = resolveShipPhysics(mockShip());
		expect(physics.accelG).toBeGreaterThan(0);
		expect(physics.ispS).toBeGreaterThan(0);
	});

	it("uses design accelG/ispS when designId resolves", () => {
		state.shipDesigns.set("design-1", {
			id: "design-1",
			familyId: "design-1",
			parentId: null,
			revision: 1,
			crewRequired: 10,
			name: "Test Design",
			engineDesignId: "eng-1",
			engineCount: 1,
			components: [],
			dryMassKg: 5_000,
			fuelCapacityKg: 50_000,
			cargoCapacityKg: 0,
			crewCapacity: 25,
			maxSupplies: 100,
			sensorMultiplier: 1.0,
			accelG: 0.5,
			ispS: 2_000_000,
			armorHp: 0,
		});
		const physics = resolveShipPhysics(mockShip({ designId: "design-1" }));
		expect(physics.accelG).toBe(0.5);
		expect(physics.ispS).toBe(2_000_000);
	});

	it("falls back to engineId when designId is present but design not found", () => {
		const physics = resolveShipPhysics(mockShip({ designId: "missing-design" }));
		expect(physics.accelG).toBeGreaterThan(0);
	});

	it("adds the installed reactor fuel to daily operational burn", () => {
		const ship = hull([{ componentId: "reactor-fission", count: 2 }]);
		expect(resolveShipPhysics(ship).opBurnKgPerDay).toBe(12);
	});
});

function hull(missionParts: readonly ShipDesignComponent[]) {
	state.researchedTechs.add("advanced-telemetry");
	state.researchedTechs.add("deep-scan-array");
	const draft = getPresetDraft("custom");
	const result = createShipDesign({
		...draft,
		components: [...draft.components, ...missionParts],
	});
	if (!result.ok) throw new Error(result.issues.map((issue) => issue.message).join("; "));
	return mockShip({
		designId: result.value.id,
		maintenance: { hullIntegrity: 100 } as ShipEntry["maintenance"],
	});
}

describe("mounted survey suites", () => {
	it("allows surface surveys only for truly legacy ships without a design", () => {
		expect(resolveShipSurveyProfile(mockShip())).toEqual({ level: 1, speedMult: 1 });
		expect(resolveShipSurveyProfile(mockShip({ designId: "missing" })).level).toBe(0);
		expect(resolveShipSurveyProfile(hull([]))).toEqual({ level: 0, speedMult: 1 });
	});

	it("uses the best mounted suite without stacking speed, even if all sensor techs are known", () => {
		const basic = hull([{ componentId: "sensor-basic", count: 1 }]);
		const improved = hull([{ componentId: "sensor-improved", count: 1 }]);
		const deep = hull([
			{ componentId: "reactor-fission", count: 1 },
			{ componentId: "sensor-basic", count: 1 },
			{ componentId: "sensor-deep", count: 2 },
		]);
		expect(resolveShipSurveyProfile(basic)).toEqual({ level: 1, speedMult: 1 });
		expect(resolveShipSurveyProfile(improved)).toEqual({ level: 2, speedMult: 1.35 });
		expect(resolveShipSurveyProfile(deep)).toEqual({ level: 3, speedMult: 0.8 });
		expect(getSurveyDuration(EARTH_MASS_KG, basic, 1)).toBe(40);
		expect(getSurveyDuration(EARTH_MASS_KG, improved, 1)).toBe(Math.ceil(40 / 1.35));
		expect(getSurveyDuration(EARTH_MASS_KG, deep, 1)).toBe(Math.ceil(40 / 0.8));
	});
});
