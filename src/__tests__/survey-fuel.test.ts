import { describe, expect, it } from "vitest";
import { canAffordSurveyRoundTrip } from "../core/survey-fuel";
import type { BodyEntry, PlanetEntry, ShipEntry } from "../types";

function mockBody(name: string, x: number): BodyEntry {
	return {
		data: { name, type: "Planet", distance: 0 },
		mesh: { position: { x, y: 0, z: 0 } },
		isMoon: false,
		isShip: false,
		isComet: false,
	} as unknown as BodyEntry;
}

function mockShip(fuelKg: number): ShipEntry {
	return {
		fuelKg,
		dryMassKg: 5_000,
		engineId: "conventional",
	} as unknown as ShipEntry;
}

describe("canAffordSurveyRoundTrip", () => {
	const host = mockBody("MB-0001", 0);
	const target = mockBody("MB-0002", 0.01);
	const colony = mockBody("Earth", 0) as PlanetEntry;

	it("allows an affordable asteroid-to-asteroid survey to continue", () => {
		expect(canAffordSurveyRoundTrip(mockShip(50_000), host, target, colony)).toBe(true);
	});

	it("rejects an asteroid-to-asteroid survey when fuel is truly insufficient", () => {
		expect(canAffordSurveyRoundTrip(mockShip(0), host, target, colony)).toBe(false);
	});
});
