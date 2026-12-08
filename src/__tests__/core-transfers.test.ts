import { describe, expect, it } from "vitest";
import { createEngineDesign, createShipDesign, previewShipDesign } from "../core/designs";
import { rebuildEntityMaps } from "../core/entities";
import { state } from "../core/state";
import { computeAdjustedFuelBudget, estimateShipLeg, initiateTransfer } from "../core/transfers";
import {
	AU_TO_KM,
	computeTotalFuelCost,
	findAffordableAccelG,
	planRoundTrip,
	planTransferLeg,
} from "../math/ship-physics";
import { distanceKmBetween } from "../math/transfer";
import type { PlanetEntry, ShipEntry } from "../types";

describe("computeAdjustedFuelBudget", () => {
	it("proportionally reduces budget for partial remaining time", () => {
		expect(computeAdjustedFuelBudget(100, 10, 5)).toBe(50);
	});

	it("returns zero when totalDays is zero", () => {
		expect(computeAdjustedFuelBudget(100, 0, 5)).toBe(0);
	});

	it("returns full budget when remaining equals total", () => {
		expect(computeAdjustedFuelBudget(100, 10, 10)).toBe(100);
	});

	it("returns zero budget when remaining is zero", () => {
		expect(computeAdjustedFuelBudget(100, 10, 0)).toBe(0);
	});

	it("handles fractional days correctly", () => {
		expect(computeAdjustedFuelBudget(300, 15, 5)).toBeCloseTo(100, 10);
	});
});

describe("shared leg planning", () => {
	it("finds an affordable intermediate band even when both endpoints exceed the budget", () => {
		const distance = 100_000_000;
		const maxAccelG = 1;
		const minAccelG = 0.001;
		const budget = 3500;
		const ispS = 50_000;
		const dryMassKg = 1000;
		const fuelCapacityKg = 100_000;
		const fuel = (accelG: number) =>
			computeTotalFuelCost(distance, accelG, ispS, dryMassKg, fuelCapacityKg).totalFuelKg;
		expect(fuel(minAccelG)).toBeGreaterThan(budget);
		expect(fuel(maxAccelG)).toBeGreaterThan(budget);
		const plan = findAffordableAccelG(distance, ispS, dryMassKg, fuelCapacityKg, maxAccelG, budget);
		expect(plan?.accelG).toBeGreaterThan(minAccelG);
		expect(plan?.accelG).toBeLessThan(maxAccelG);
		expect(plan?.totalFuelKg).toBeCloseTo(budget, 3);
	});

	it("throttles the outbound leg to leave enough for a return when full-speed planning fails", () => {
		const distance = 100_000_000;
		const ship = {
			accelG: 1,
			ispS: 50_000,
			dryMassKg: 1000,
			fuelCapacityKg: 100_000,
			fuelKg: 6500,
			fuelMod: 1,
		};
		const unreserved = planTransferLeg(distance, ship);
		if (!unreserved) throw new Error("Outbound leg should be feasible");
		expect(
			planTransferLeg(distance, { ...ship, fuelKg: ship.fuelKg - unreserved.totalFuelKg }),
		).toBeNull();
		const trip = planRoundTrip(distance, distance, ship);
		if (!trip) throw new Error("Throttled round trip should be feasible");
		expect(trip.outbound.accelG).toBeLessThan(unreserved.accelG);
		expect(trip.outbound.totalFuelKg + trip.returnLeg.totalFuelKg).toBeLessThanOrEqual(ship.fuelKg);
		expect(planTransferLeg(distance, { ...ship, fuelKg: trip.outboundBudgetKg })).toEqual(
			trip.outbound,
		);
	});

	it("uses the same fuel and duration in preview, leg estimation and dispatch", () => {
		const engine = createEngineDesign({
			name: "Test",
			tierId: "conventional",
			powerPct: 50,
			sizeHS: 10,
		});
		if (!engine.ok) throw new Error("Fixture engine rejected");
		const draft = {
			name: "Test ship",
			engineDesignId: engine.value.id,
			engineCount: 2,
			components: [
				{ componentId: "bridge-standard", count: 1 },
				{ componentId: "crew-small", count: 1 },
				{ componentId: "fuel-standard", count: 1 },
				{ componentId: "reactor-fission", count: 1 },
			],
		};
		const design = createShipDesign(draft);
		if (!design.ok) throw new Error("Fixture design rejected");
		function planet(name: string, distance: number) {
			return {
				data: { name, distance, type: "Planet" },
				mesh: { position: { x: distance, y: 0, z: 0 } },
			} as PlanetEntry;
		}
		const from = planet("Earth", 1);
		const to = planet("Mars", 2);
		const ship = {
			...design.value,
			isShip: true,
			shipState: "orbiting",
			burnMode: "cruise",
			maintenance: { hullIntegrity: 100 },
			crew: { count: design.value.crewRequired, morale: 100, lastShoreLeave: 0, deploymentLimit: 90 },
			designId: design.value.id,
			data: { name: "Test ship" },
			hostPlanetName: "Earth",
			fuelKg: design.value.fuelCapacityKg,
		} as unknown as ShipEntry;
		state.bodyMeshes = [from, to, ship];
		rebuildEntityMaps();
		state.fuelBurnMultiplier = 1.7;
		const distance = distanceKmBetween(from, to);
		const pure = planTransferLeg(
			distance,
			{ ...design.value, fuelKg: ship.fuelKg, fuelMod: engine.value.fuelMod, opBurnKgPerDay: 4 },
			state.fuelBurnMultiplier,
		);
		const noPlantBurn = planTransferLeg(
			distance,
			{ ...design.value, fuelKg: ship.fuelKg, fuelMod: engine.value.fuelMod },
			state.fuelBurnMultiplier,
		);
		if (!pure || !noPlantBurn) throw new Error("Both transfers should be feasible");
		expect(pure.totalFuelKg - noPlantBurn.totalFuelKg).toBeCloseTo(
			(4 * pure.transferDays) / state.fuelBurnMultiplier,
		);
		expect(previewShipDesign(draft, distance).leg).toEqual(pure);
		expect(estimateShipLeg(ship, to)).toEqual(pure);
		const route = previewShipDesign(draft, undefined, {
			origin: "Earth",
			destination: "Mars",
		}).routeCheck;
		expect(route?.current.outbound).toEqual(pure);
		expect(route?.current.returnLeg).not.toBeNull();
		expect(route?.opposition.distanceKm).toBe(3 * AU_TO_KM);
		expect(route?.opposition.outbound?.totalFuelKg).toBeGreaterThan(pure.totalFuelKg);
		expect(initiateTransfer(ship, to)).toBe(true);
		expect(ship.transferFuelTotal).toBe(pure?.totalFuelKg);
		expect(ship.transferTimeDays).toBe(pure?.transferDays);
	});
});
