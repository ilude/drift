/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from "vitest";
import { rebuildEntityMaps } from "../core/entities";
import { resolveShipPhysics } from "../core/ship-utils";
import { state } from "../core/state";
import {
	computeAdjustedFuelBudget,
	initiateTransfer,
	physicalDistanceBetween,
	previewTransfer,
	setTransferHooks,
} from "../core/transfers";
import { findEngineTier } from "../data/components";
import { keplerRadius, meanToTrue, scaleDist } from "../math/orbit";
import { computeEngineStats, computeShipStats } from "../math/ship-design-calc";
import { computeTotalFuelCost } from "../math/ship-physics";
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

describe("moving-target interception plan", () => {
	it.each([
		false,
		true,
	])("uses one predicted endpoint for preview and execution (custom design: %s)", (customDesign) => {
		const host = {
			data: { name: "Earth", distance: 1, e: 0, type: "Planet" },
			mesh: { position: { x: scaleDist(1), y: 0, z: 0 } },
			angle: 0,
			speed: 0,
			isMoon: false,
			isShip: false,
			isComet: false,
		} as unknown as PlanetEntry;
		const target = {
			data: { name: "Mars", distance: 1.524, e: 0, type: "Planet" },
			mesh: { position: { x: scaleDist(1.524), y: 0, z: 0 } },
			angle: 0,
			speed: (2 * Math.PI) / (1.881 * 365.25),
			isMoon: false,
			isShip: false,
			isComet: false,
		} as unknown as PlanetEntry;
		const ship = {
			isShip: true,
			shipState: "orbiting",
			hostPlanetName: "Earth",
			engineId: "conventional",
			dryMassKg: 5_000,
			fuelKg: 50_000,
			fuelCapacityKg: 50_000,
			data: { name: "Test Ship", distance: 1, type: "Ship" },
		} as unknown as ShipEntry;
		if (customDesign) {
			const tier = findEngineTier("conventional");
			if (!tier) throw new Error("Missing conventional tier");
			const engine = {
				id: "preview-engine",
				name: "Preview Engine",
				tierId: tier.id,
				powerPct: 150,
				sizeHS: 10,
				...computeEngineStats(tier, 150, 10),
			};
			state.engineDesigns.set(engine.id, engine);
			const components = [{ componentId: "fuel-standard", count: 1 }];
			const design = {
				id: "preview-design",
				name: "Preview Ship",
				engineDesignId: engine.id,
				engineCount: 2,
				components,
				...computeShipStats(engine, 2, components),
			};
			state.shipDesigns.set(design.id, design);
			ship.designId = design.id;
			ship.dryMassKg = design.dryMassKg;
			ship.fuelCapacityKg = design.fuelCapacityKg;
			ship.fuelKg = design.fuelCapacityKg;
		}
		const physics = resolveShipPhysics(ship);
		if (customDesign) expect(physics.accelG).not.toBe(0.1);
		let committed: { days: number; endpoint: { x: number; y: number; z: number } } | null = null;
		setTransferHooks(
			(_entry, _target, days, _name, endpoint) => {
				committed = { days, endpoint: endpoint as { x: number; y: number; z: number } };
			},
			vi.fn(),
			vi.fn(),
		);
		state.bodyMeshes = [host, target];
		rebuildEntityMaps();

		const beforePreview = structuredClone(ship);
		const preview = previewTransfer(ship, target);
		expect(preview).not.toBeNull();
		expect(ship).toEqual(beforePreview);
		expect(committed).toBeNull();
		expect(initiateTransfer(ship, target)).toBe(true);
		expect(ship.transferFuelTotal).toBeCloseTo(preview?.fuelKg ?? -1, 8);
		expect(committed).not.toBeNull();
		expect(preview?.transferDays).toBeCloseTo((committed as { days: number } | null)?.days ?? 0, 8);
		const plan = committed as unknown as {
			days: number;
			endpoint: { x: number; y: number; z: number };
		};
		const theta = meanToTrue(target.angle + target.speed * plan.days, target.data.e);
		const radius = scaleDist(keplerRadius(target.data.distance, target.data.e, theta));
		const predicted = { x: Math.cos(theta) * radius, y: 0, z: Math.sin(theta) * radius };
		const endpointError = Math.hypot(
			plan.endpoint.x - predicted.x,
			plan.endpoint.y - predicted.y,
			plan.endpoint.z - predicted.z,
		);
		expect(endpointError).toBeLessThan(0.001);

		const displacement = physicalDistanceBetween(host, target, plan.days);
		const expectedCost = computeTotalFuelCost(
			displacement,
			preview?.accelG ?? physics.accelG,
			physics.ispS,
			physics.dryMassKg,
			ship.fuelCapacityKg,
			state.fuelBurnMultiplier,
			physics.fuelMod,
		);
		expect(ship.transferFuelTotal).toBeCloseTo(expectedCost.totalFuelKg, 5);
		expect(Math.abs(plan.days - expectedCost.transferDays)).toBeLessThan(1e-8);
	});

	it("converges for a fast circular coorbiter without fixed-point oscillation", () => {
		const radiusAU = 0.02;
		const host = {
			data: { name: "Host", distance: radiusAU, e: 0, type: "Planet" },
			mesh: { position: { x: scaleDist(radiusAU), y: 0, z: 0 } },
			angle: 0,
			speed: 0,
			isMoon: false,
			isShip: false,
			isComet: false,
		} as unknown as PlanetEntry;
		const target = {
			data: { name: "Coorbiter", distance: radiusAU, e: 0, type: "Planet" },
			mesh: {
				position: {
					x: scaleDist(radiusAU * Math.cos(0.1)),
					y: 0,
					z: scaleDist(radiusAU * Math.sin(0.1)),
				},
			},
			angle: 0.1,
			speed: (2 * Math.PI) / (Math.sqrt(radiusAU ** 3) * 365.25),
			isMoon: false,
			isShip: false,
			isComet: false,
		} as unknown as PlanetEntry;
		const ship = {
			isShip: true,
			shipState: "orbiting",
			hostPlanetName: "Host",
			engineId: "conventional",
			dryMassKg: 5_000,
			fuelKg: 50_000,
			fuelCapacityKg: 50_000,
			data: { name: "Coorbiter Ship", distance: radiusAU, type: "Ship" },
		} as unknown as ShipEntry;
		let committed: { days: number } | null = null;
		setTransferHooks(
			(_entry, _target, days) => {
				committed = { days };
			},
			vi.fn(),
			vi.fn(),
		);
		state.bodyMeshes = [host, target];
		rebuildEntityMaps();

		expect(initiateTransfer(ship, target)).toBe(true);
		expect(committed).not.toBeNull();
		const plan = committed as unknown as { days: number };
		const displacement = physicalDistanceBetween(host, target, plan.days);
		const expectedCost = computeTotalFuelCost(displacement, 0.1, 1_000_000, 5_000, 50_000);

		expect(Math.abs(plan.days - expectedCost.transferDays)).toBeLessThan(1e-8);
		expect(ship.transferFuelTotal).toBeCloseTo(expectedCost.totalFuelKg, 5);
	});
});
