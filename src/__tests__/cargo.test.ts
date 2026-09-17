import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	advanceMissionTransferStep,
	getCargoCapacityKg,
	getCargoWeightKg,
	getMissionTransferTarget,
	hasMissionOrders,
	tickMissionOrders,
} from "../core/cargo";
import { loadSavedState, restoreShipState, saveState, state } from "../core/state";
import type { ColonyState, MissionStep, ShipDesign, ShipEntry } from "../types";

function mockShip(overrides: Partial<ShipEntry> = {}): ShipEntry {
	return {
		data: { name: "Cargo Ship" },
		isShip: true,
		fuelKg: 50000,
		fuelCapacityKg: 50000,
		crew: { count: 50, morale: 100, lastShoreLeave: 0, deploymentLimit: 180 },
		commander: { caution: 0.3, initiative: 0.3, experience: 0 },
		maintenance: {
			age: 0,
			totalAge: 0,
			lastRefitAge: 0,
			supplies: 100,
			maxSupplies: 100,
			hullIntegrity: 100,
			overhaulsSinceRefit: 0,
			overhaulsUntilRefit: 3,
		},
		action: { type: null, commandId: null, startTime: 0, duration: 0, progress: 0 },
		commandTree: { entries: [] },
		immediateCommand: null,
		shipState: "orbiting",
		hostPlanetName: "Earth",
		designId: "test-design",
		cargoHold: {},
		missionOrders: [],
		missionOrderIndex: 0,
		mesh: { position: { x: 0, y: 0, z: 0 } },
		...overrides,
	} as unknown as ShipEntry;
}

function mockColony(bodyName: string, overrides: Partial<ColonyState> = {}): ColonyState {
	return {
		bodyName,
		name: bodyName,
		population: 1000,
		habitability: 1,
		installations: {
			constructionFactory: 0,
			repairYard: 0,
			fuelDepot: 0,
			mine: 0,
			lab: 0,
			academy: 0,
			storage: 0,
			shipyard: 0,
			automatedMine: 0,
			massDriver: 0,
			fuelRefinery: 0,
		},
		stockpile: {
			fuelKg: 100000,
			supplies: 1000,
			resources: {},
			flatPacked: {},
		},
		massDriverTarget: null,
		academyProgress: 0,
		researchPoints: 0,
		constructionProjects: [],
		productionProjects: [],
		shipbuildProjects: [],
		transferQueue: [],
		...overrides,
	};
}

function step(type: MissionStep["type"], opts: Partial<MissionStep> = {}): MissionStep {
	return { id: `step-${Math.random()}`, type, ...opts };
}

describe("cargo weight", () => {
	it("computes zero weight for empty hold", () => {
		const ship = mockShip();
		expect(getCargoWeightKg(ship)).toBe(0);
	});

	it("computes correct weight for resources (1 kg/unit)", () => {
		const ship = mockShip({ cargoHold: { iron: 500, copper: 200 } });
		expect(getCargoWeightKg(ship)).toBe(700);
	});

	it("computes correct weight for flat-packed items (500 kg each)", () => {
		const ship = mockShip({ cargoHold: { "flat-mine": 2, "flat-factory": 3 } });
		expect(getCargoWeightKg(ship)).toBe(2500);
	});

	it("computes mixed weight correctly", () => {
		const ship = mockShip({ cargoHold: { iron: 1000, "flat-mine": 1 } });
		expect(getCargoWeightKg(ship)).toBe(1500);
	});
});

describe("cargo capacity", () => {
	beforeEach(() => {
		state.shipDesigns.clear();
	});

	it("returns 0 when no design", () => {
		const ship = mockShip({ designId: null });
		expect(getCargoCapacityKg(ship)).toBe(0);
	});

	it("returns design cargo capacity", () => {
		const design = { id: "test-design", cargoCapacityKg: 5000 } as ShipDesign;
		state.shipDesigns.set("test-design", design);
		const ship = mockShip({ designId: "test-design" });
		expect(getCargoCapacityKg(ship)).toBe(5000);
	});
});

describe("load-cargo step", () => {
	beforeEach(() => {
		state.colonies.clear();
		state.shipDesigns.clear();
		state.shipDesigns.set("test-design", { id: "test-design", cargoCapacityKg: 10000 } as ShipDesign);
	});

	it("transfers resources from colony to ship", () => {
		const colony = mockColony("Earth", {
			stockpile: { fuelKg: 0, supplies: 0, resources: { iron: 5000 }, flatPacked: {} },
		});
		state.colonies.set("Earth", colony);

		const ship = mockShip({
			missionOrders: [step("load-cargo", { itemId: "iron" })],
			missionOrderIndex: 0,
		});

		// 1 sim-day at 1000 kg/day = 1000 units of resource (1 kg each)
		tickMissionOrders(ship, 1);

		expect(ship.cargoHold.iron).toBe(1000);
		expect(colony.stockpile.resources.iron).toBe(4000);
	});

	it("transfers flat-packed items from colony to ship", () => {
		const colony = mockColony("Earth", {
			stockpile: { fuelKg: 0, supplies: 0, resources: {}, flatPacked: { "flat-mine": 10 } },
		});
		state.colonies.set("Earth", colony);

		const ship = mockShip({
			missionOrders: [step("load-cargo", { itemId: "flat-mine" })],
			missionOrderIndex: 0,
		});

		// 1 sim-day at 1000 kg/day, flat-mine = 500 kg each -> 2 units
		tickMissionOrders(ship, 1);

		expect(ship.cargoHold["flat-mine"]).toBe(2);
		expect(colony.stockpile.flatPacked["flat-mine"]).toBe(8);
	});

	it("preserves fractional kg across many small load ticks", () => {
		const colony = mockColony("Earth", {
			stockpile: { fuelKg: 0, supplies: 0, resources: {}, flatPacked: { "flat-mine": 10 } },
		});
		state.colonies.set("Earth", colony);
		const ship = mockShip({
			missionOrders: [step("load-cargo", { itemId: "flat-mine" })],
			missionOrderIndex: 0,
		});

		for (let i = 0; i < 10; i++) tickMissionOrders(ship, 0.1);

		expect(ship.cargoHold["flat-mine"]).toBe(2);
		expect(colony.stockpile.flatPacked["flat-mine"]).toBe(8);
	});

	it("does not exceed cargo capacity", () => {
		state.shipDesigns.set("test-design", { id: "test-design", cargoCapacityKg: 500 } as ShipDesign);
		const colony = mockColony("Earth", {
			stockpile: { fuelKg: 0, supplies: 0, resources: { iron: 5000 }, flatPacked: {} },
		});
		state.colonies.set("Earth", colony);

		const ship = mockShip({
			missionOrders: [step("load-cargo", { itemId: "iron" })],
			missionOrderIndex: 0,
		});

		tickMissionOrders(ship, 1);

		// Can only load 500 units (500 kg capacity, 1 kg/unit), rate allows 1000
		expect(ship.cargoHold.iron).toBe(500);
		// Step should advance (capacity full)
		expect(ship.missionOrderIndex).toBe(1);
	});

	it("advances step when colony runs out", () => {
		const colony = mockColony("Earth", {
			stockpile: { fuelKg: 0, supplies: 0, resources: { iron: 100 }, flatPacked: {} },
		});
		state.colonies.set("Earth", colony);

		const ship = mockShip({
			missionOrders: [step("load-cargo", { itemId: "iron" }), step("repeat")],
			missionOrderIndex: 0,
		});

		tickMissionOrders(ship, 1);

		expect(ship.cargoHold.iron).toBe(100);
		expect(ship.missionOrderIndex).toBe(1);
	});

	it("loads specific quantity then advances", () => {
		const colony = mockColony("Earth", {
			stockpile: { fuelKg: 0, supplies: 0, resources: { iron: 5000 }, flatPacked: {} },
		});
		state.colonies.set("Earth", colony);

		const ship = mockShip({
			missionOrders: [step("load-cargo", { itemId: "iron", quantity: 200 })],
			missionOrderIndex: 0,
		});

		tickMissionOrders(ship, 1);

		// Wanted 200, rate allows 1000, so gets exactly 200
		expect(ship.cargoHold.iron).toBe(200);
		expect(ship.missionOrderIndex).toBe(1);
	});

	it("does nothing when not orbiting", () => {
		state.colonies.set(
			"Earth",
			mockColony("Earth", {
				stockpile: { fuelKg: 0, supplies: 0, resources: { iron: 5000 }, flatPacked: {} },
			}),
		);

		const ship = mockShip({
			shipState: "transferring",
			missionOrders: [step("load-cargo", { itemId: "iron" })],
			missionOrderIndex: 0,
		} as Partial<ShipEntry>);

		tickMissionOrders(ship, 1);

		expect(ship.cargoHold.iron).toBeUndefined();
		expect(ship.missionOrderIndex).toBe(0);
	});
});

describe("unload-cargo step", () => {
	beforeEach(() => {
		state.colonies.clear();
		state.shipDesigns.clear();
		state.shipDesigns.set("test-design", { id: "test-design", cargoCapacityKg: 10000 } as ShipDesign);
	});

	it("transfers resources from ship to colony", () => {
		const colony = mockColony("Earth", {
			stockpile: { fuelKg: 0, supplies: 0, resources: { iron: 0 }, flatPacked: {} },
		});
		state.colonies.set("Earth", colony);

		const ship = mockShip({
			cargoHold: { iron: 3000 },
			missionOrders: [step("unload-cargo", { itemId: "iron" })],
			missionOrderIndex: 0,
		});

		tickMissionOrders(ship, 1);

		// 1000 units transferred at rate
		expect(ship.cargoHold.iron).toBe(2000);
		expect(colony.stockpile.resources.iron).toBe(1000);
	});

	it("preserves fractional kg across many small unload ticks", () => {
		const colony = mockColony("Earth", {
			stockpile: { fuelKg: 0, supplies: 0, resources: {}, flatPacked: {} },
		});
		state.colonies.set("Earth", colony);
		const ship = mockShip({
			cargoHold: { "flat-mine": 10 },
			missionOrders: [step("unload-cargo", { itemId: "flat-mine" })],
			missionOrderIndex: 0,
		});

		for (let i = 0; i < 10; i++) tickMissionOrders(ship, 0.1);

		expect(ship.cargoHold["flat-mine"]).toBe(8);
		expect(colony.stockpile.flatPacked["flat-mine"]).toBe(2);
	});

	it("unloads exactly a requested quantity over multiple ticks", () => {
		const colony = mockColony("Earth", {
			stockpile: { fuelKg: 0, supplies: 0, resources: {}, flatPacked: {} },
		});
		state.colonies.set("Earth", colony);
		const ship = mockShip({
			cargoHold: { "flat-mine": 10 },
			missionOrders: [step("unload-cargo", { itemId: "flat-mine", quantity: 3 })],
			missionOrderIndex: 0,
		});

		for (let i = 0; i < 6; i++) tickMissionOrders(ship, 0.25);

		expect(ship.cargoHold["flat-mine"]).toBe(7);
		expect(colony.stockpile.flatPacked["flat-mine"]).toBe(3);
		expect(ship.missionOrderIndex).toBe(1);
	});

	it("resets transfer progress when a repeat starts", () => {
		const colony = mockColony("Earth", {
			stockpile: { fuelKg: 0, supplies: 0, resources: {}, flatPacked: { "flat-mine": 10 } },
		});
		state.colonies.set("Earth", colony);
		const ship = mockShip({
			missionOrders: [step("load-cargo", { itemId: "flat-mine", quantity: 1 }), step("repeat")],
			missionOrderIndex: 0,
		});

		tickMissionOrders(ship, 0.5);
		expect(ship.cargoHold["flat-mine"]).toBe(1);
		expect(ship.missionOrderIndex).toBe(1);
		tickMissionOrders(ship, 1);
		expect(ship.missionOrderIndex).toBe(0);
		tickMissionOrders(ship, 0.1);
		expect(ship.cargoHold["flat-mine"]).toBe(1);
	});

	it("removes item from hold when fully unloaded", () => {
		const colony = mockColony("Earth", {
			stockpile: { fuelKg: 0, supplies: 0, resources: {}, flatPacked: {} },
		});
		state.colonies.set("Earth", colony);

		const ship = mockShip({
			cargoHold: { iron: 500 },
			missionOrders: [step("unload-cargo", { itemId: "iron" })],
			missionOrderIndex: 0,
		});

		tickMissionOrders(ship, 1);

		expect(ship.cargoHold.iron).toBeUndefined();
		expect(colony.stockpile.resources.iron).toBe(500);
		expect(ship.missionOrderIndex).toBe(1);
	});

	it("advances step when ship has no cargo of type", () => {
		state.colonies.set("Earth", mockColony("Earth"));

		const ship = mockShip({
			cargoHold: {},
			missionOrders: [step("unload-cargo", { itemId: "iron" })],
			missionOrderIndex: 0,
		});

		tickMissionOrders(ship, 1);

		expect(ship.missionOrderIndex).toBe(1);
	});
});

describe("mission order flow", () => {
	beforeEach(() => {
		state.colonies.clear();
		state.shipDesigns.clear();
		state.shipDesigns.set("test-design", { id: "test-design", cargoCapacityKg: 10000 } as ShipDesign);
	});

	it("advances through steps sequentially", () => {
		state.colonies.set(
			"Earth",
			mockColony("Earth", {
				stockpile: { fuelKg: 0, supplies: 0, resources: { iron: 100 }, flatPacked: {} },
			}),
		);

		const ship = mockShip({
			missionOrders: [step("load-cargo", { itemId: "iron" }), step("transfer-to", { target: "Mars" })],
			missionOrderIndex: 0,
		});

		// Load step should complete (only 100 available, all transferred in one tick)
		tickMissionOrders(ship, 1);
		expect(ship.missionOrderIndex).toBe(1);

		// Transfer step: ship is at Earth, target is Mars -> returns Mars
		const target = getMissionTransferTarget(ship);
		expect(target).toBe("Mars");
	});

	it("repeat step resets to index 0", () => {
		state.colonies.set("Earth", mockColony("Earth"));

		const ship = mockShip({
			missionOrders: [step("transfer-to", { target: "Earth" }), step("repeat")],
			missionOrderIndex: 1,
		});

		tickMissionOrders(ship, 1);

		expect(ship.missionOrderIndex).toBe(0);
	});

	it("stops at end when no repeat", () => {
		const ship = mockShip({
			missionOrders: [step("transfer-to", { target: "Earth" })],
			missionOrderIndex: 0,
			hostPlanetName: "Earth",
		});

		// Already at target, should advance past end
		tickMissionOrders(ship, 1);

		expect(ship.missionOrderIndex).toBe(1);
		expect(hasMissionOrders(ship)).toBe(false);
	});

	it("transfer-to advances when already at target", () => {
		const ship = mockShip({
			missionOrders: [step("transfer-to", { target: "Earth" }), step("repeat")],
			missionOrderIndex: 0,
			hostPlanetName: "Earth",
		});

		tickMissionOrders(ship, 1);

		// Should advance past transfer-to since already at Earth
		expect(ship.missionOrderIndex).toBe(1);
	});

	it("getMissionTransferTarget returns null when at target", () => {
		const ship = mockShip({
			missionOrders: [step("transfer-to", { target: "Earth" })],
			missionOrderIndex: 0,
			hostPlanetName: "Earth",
		});

		expect(getMissionTransferTarget(ship)).toBeNull();
	});

	it("getMissionTransferTarget returns target name when not there", () => {
		const ship = mockShip({
			missionOrders: [step("transfer-to", { target: "Mars" })],
			missionOrderIndex: 0,
			hostPlanetName: "Earth",
		});

		expect(getMissionTransferTarget(ship)).toBe("Mars");
	});

	it("advanceMissionTransferStep advances transfer-to step", () => {
		const ship = mockShip({
			missionOrders: [step("transfer-to", { target: "Mars" }), step("repeat")],
			missionOrderIndex: 0,
		});

		advanceMissionTransferStep(ship);

		expect(ship.missionOrderIndex).toBe(1);
	});

	it("advanceMissionTransferStep does nothing on non-transfer step", () => {
		const ship = mockShip({
			missionOrders: [step("load-cargo", { itemId: "iron" })],
			missionOrderIndex: 0,
		});

		advanceMissionTransferStep(ship);

		expect(ship.missionOrderIndex).toBe(0);
	});

	it("hasMissionOrders returns false when empty", () => {
		const ship = mockShip();
		expect(hasMissionOrders(ship)).toBe(false);
	});

	it("hasMissionOrders returns false when past end", () => {
		const ship = mockShip({
			missionOrders: [step("transfer-to", { target: "Mars" })],
			missionOrderIndex: 1,
		});
		expect(hasMissionOrders(ship)).toBe(false);
	});

	it("hasMissionOrders returns true when active", () => {
		const ship = mockShip({
			missionOrders: [step("transfer-to", { target: "Mars" })],
			missionOrderIndex: 0,
		});
		expect(hasMissionOrders(ship)).toBe(true);
	});
});

describe("edge cases", () => {
	beforeEach(() => {
		state.colonies.clear();
		state.shipDesigns.clear();
		state.shipDesigns.set("test-design", { id: "test-design", cargoCapacityKg: 10000 } as ShipDesign);
	});

	it("load step with zero quantity loads everything available", () => {
		const colony = mockColony("Earth", {
			stockpile: { fuelKg: 0, supplies: 0, resources: { iron: 300 }, flatPacked: {} },
		});
		state.colonies.set("Earth", colony);

		const ship = mockShip({
			missionOrders: [step("load-cargo", { itemId: "iron", quantity: 0 })],
			missionOrderIndex: 0,
		});

		tickMissionOrders(ship, 1);

		// quantity=0 treated same as unset — loads all available
		expect(ship.cargoHold.iron).toBe(300);
	});

	it("load step does nothing when colony has no stock", () => {
		const colony = mockColony("Earth", {
			stockpile: { fuelKg: 0, supplies: 0, resources: {}, flatPacked: {} },
		});
		state.colonies.set("Earth", colony);

		const ship = mockShip({
			missionOrders: [step("load-cargo", { itemId: "iron" })],
			missionOrderIndex: 0,
		});

		tickMissionOrders(ship, 1);

		// Colony has 0 iron — step advances (colony empty counts as done)
		expect(ship.cargoHold.iron).toBeUndefined();
		expect(ship.missionOrderIndex).toBe(1);
	});

	it("load step with no itemId advances immediately", () => {
		state.colonies.set("Earth", mockColony("Earth"));

		const ship = mockShip({
			missionOrders: [step("load-cargo"), step("repeat")],
			missionOrderIndex: 0,
		});

		tickMissionOrders(ship, 1);
		expect(ship.missionOrderIndex).toBe(1);
	});

	it("unload step with no itemId advances immediately", () => {
		state.colonies.set("Earth", mockColony("Earth"));

		const ship = mockShip({
			cargoHold: { iron: 100 },
			missionOrders: [step("unload-cargo"), step("repeat")],
			missionOrderIndex: 0,
		});

		tickMissionOrders(ship, 1);
		expect(ship.missionOrderIndex).toBe(1);
	});

	it("unload step does nothing when not orbiting", () => {
		state.colonies.set("Earth", mockColony("Earth"));

		const ship = mockShip({
			shipState: "transferring",
			cargoHold: { iron: 500 },
			missionOrders: [step("unload-cargo", { itemId: "iron" })],
			missionOrderIndex: 0,
		} as Partial<ShipEntry>);

		tickMissionOrders(ship, 1);

		expect(ship.cargoHold.iron).toBe(500);
		expect(ship.missionOrderIndex).toBe(0);
	});

	it("unload step does nothing when no colony at location", () => {
		// No colony set for Earth
		const ship = mockShip({
			cargoHold: { iron: 500 },
			missionOrders: [step("unload-cargo", { itemId: "iron" })],
			missionOrderIndex: 0,
		});

		tickMissionOrders(ship, 1);

		expect(ship.cargoHold.iron).toBe(500);
		expect(ship.missionOrderIndex).toBe(0);
	});

	it("advanceMissionTransferStep does nothing when no orders", () => {
		const ship = mockShip();
		advanceMissionTransferStep(ship);
		expect(ship.missionOrderIndex).toBe(0);
	});

	it("advanceMissionTransferStep does nothing when past end", () => {
		const ship = mockShip({
			missionOrders: [step("transfer-to", { target: "Mars" })],
			missionOrderIndex: 1,
		});
		advanceMissionTransferStep(ship);
		expect(ship.missionOrderIndex).toBe(1);
	});

	it("getMissionTransferTarget returns null when no orders", () => {
		const ship = mockShip();
		expect(getMissionTransferTarget(ship)).toBeNull();
	});

	it("getMissionTransferTarget returns null when step is not transfer-to", () => {
		const ship = mockShip({
			missionOrders: [step("load-cargo", { itemId: "iron" })],
			missionOrderIndex: 0,
		});
		expect(getMissionTransferTarget(ship)).toBeNull();
	});

	it("getMissionTransferTarget returns null when transfer-to has no target", () => {
		const ship = mockShip({
			missionOrders: [step("transfer-to")],
			missionOrderIndex: 0,
		});
		expect(getMissionTransferTarget(ship)).toBeNull();
	});

	it("tickMissionOrders is a no-op when past end of orders", () => {
		const ship = mockShip({
			missionOrders: [step("transfer-to", { target: "Mars" })],
			missionOrderIndex: 5,
		});
		tickMissionOrders(ship, 1);
		expect(ship.missionOrderIndex).toBe(5);
	});

	it("unload specific quantity then advance", () => {
		const colony = mockColony("Earth", {
			stockpile: { fuelKg: 0, supplies: 0, resources: { iron: 0 }, flatPacked: {} },
		});
		state.colonies.set("Earth", colony);

		const ship = mockShip({
			cargoHold: { iron: 5000 },
			missionOrders: [step("unload-cargo", { itemId: "iron", quantity: 200 })],
			missionOrderIndex: 0,
		});

		tickMissionOrders(ship, 1);

		// Wanted to unload 200, rate allows 1000
		expect(ship.cargoHold.iron).toBe(4800);
		expect(colony.stockpile.resources.iron).toBe(200);
		expect(ship.missionOrderIndex).toBe(1);
	});

	it("small simDt transfers fewer units per rate", () => {
		const colony = mockColony("Earth", {
			stockpile: { fuelKg: 0, supplies: 0, resources: { iron: 5000 }, flatPacked: {} },
		});
		state.colonies.set("Earth", colony);

		const ship = mockShip({
			missionOrders: [step("load-cargo", { itemId: "iron" })],
			missionOrderIndex: 0,
		});

		// 0.5 sim-day at 1000 kg/day = 500 units
		tickMissionOrders(ship, 0.5);

		expect(ship.cargoHold.iron).toBe(500);
	});
});

describe("cargo progress preservation", () => {
	beforeEach(() => {
		const store = new Map<string, string>();
		vi.stubGlobal("localStorage", {
			getItem: (key: string) => store.get(key) ?? null,
			setItem: (key: string, value: string) => store.set(key, value),
			removeItem: (key: string) => store.delete(key),
		});
	});
	afterEach(() => vi.unstubAllGlobals());

	it("round-trips partial unload quantity and fractional work through save/restore", () => {
		state.shipDesigns.clear();
		state.colonies.clear();
		const colony = mockColony("Earth");
		state.colonies.set("Earth", colony);
		const ship = mockShip({
			cargoHold: { iron: 5000 },
			missionOrders: [step("unload-cargo", { itemId: "iron", quantity: 2000 })],
		});
		state.bodyMeshes = [ship];
		tickMissionOrders(ship, 0.5005);
		saveState();
		const saved = loadSavedState();
		expect(saved).not.toBeNull();
		ship.missionOrders = [];
		restoreShipState(saved);
		expect(ship.missionOrders[0].cargoTransferRemainderKg).toBeCloseTo(0.5);
		expect(ship.missionOrders[0].cargoUnloadProgress).toBe(500);
		tickMissionOrders(ship, 1.4995);
		expect(ship.cargoHold.iron).toBe(3000);
		expect(colony.stockpile.resources.iron).toBe(2000);
		expect(ship.missionOrderIndex).toBe(1);
		localStorage.removeItem("solar-sim-state");
	});

	it.each([
		"load-cargo",
		"unload-cargo",
	] as const)("does not change %s progress during a nonpositive tick", (type) => {
		state.colonies.set("Earth", mockColony("Earth"));
		const order = step(type, {
			itemId: "iron",
			cargoTransferRemainderKg: 0.5,
			cargoUnloadProgress: 100,
		});
		const ship = mockShip({ cargoHold: { iron: 1000 }, missionOrders: [order] });
		tickMissionOrders(ship, -1);
		tickMissionOrders(ship, 0);
		expect(order.cargoTransferRemainderKg).toBe(0.5);
		expect(order.cargoUnloadProgress).toBe(100);
		expect(ship.cargoHold.iron).toBe(1000);
		expect(ship.missionOrderIndex).toBe(0);
	});
});

describe("full cargo cycle", () => {
	beforeEach(() => {
		state.colonies.clear();
		state.shipDesigns.clear();
		state.shipDesigns.set("test-design", { id: "test-design", cargoCapacityKg: 10000 } as ShipDesign);
	});

	it("load at Earth, transfer, unload at Mars, repeat", () => {
		state.colonies.set(
			"Earth",
			mockColony("Earth", {
				stockpile: { fuelKg: 0, supplies: 0, resources: { iron: 500 }, flatPacked: {} },
			}),
		);
		state.colonies.set(
			"Mars",
			mockColony("Mars", {
				stockpile: { fuelKg: 0, supplies: 0, resources: { iron: 0 }, flatPacked: {} },
			}),
		);

		const ship = mockShip({
			hostPlanetName: "Earth",
			missionOrders: [
				step("load-cargo", { itemId: "iron" }),
				step("transfer-to", { target: "Mars" }),
				step("unload-cargo", { itemId: "iron" }),
				step("transfer-to", { target: "Earth" }),
				step("repeat"),
			],
			missionOrderIndex: 0,
		});

		// Step 0: Load iron at Earth (500 units, all available)
		tickMissionOrders(ship, 1);
		expect(ship.cargoHold.iron).toBe(500);
		expect(ship.missionOrderIndex).toBe(1);

		// Step 1: Transfer to Mars -- getMissionTransferTarget returns "Mars"
		expect(getMissionTransferTarget(ship)).toBe("Mars");

		// Simulate arrival at Mars
		ship.hostPlanetName = "Mars";
		advanceMissionTransferStep(ship);
		expect(ship.missionOrderIndex).toBe(2);

		// Step 2: Unload iron at Mars
		tickMissionOrders(ship, 1);
		expect(ship.cargoHold.iron).toBeUndefined();
		expect(state.colonies.get("Mars")?.stockpile.resources.iron).toBe(500);
		expect(ship.missionOrderIndex).toBe(3);

		// Step 3: Transfer to Earth
		expect(getMissionTransferTarget(ship)).toBe("Earth");
		ship.hostPlanetName = "Earth";
		advanceMissionTransferStep(ship);
		expect(ship.missionOrderIndex).toBe(4);

		// Step 4: Repeat
		tickMissionOrders(ship, 1);
		expect(ship.missionOrderIndex).toBe(0);
	});
});
