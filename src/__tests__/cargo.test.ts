import { beforeEach, describe, expect, it } from "vitest";
import {
	advanceMissionTransferStep,
	completeMissionTransfer,
	getCargoCapacityKg,
	getCargoWeightKg,
	getMissionTransferTarget,
	hasMissionOrders,
	planHaulLoop,
	tickMissionOrders,
} from "../core/cargo";
import { defaultGovernorPolicy } from "../core/governor";
import { state } from "../core/state";
import type { ColonyState, MissionStep, ShipDesign, ShipEntry } from "../types";

function mockShip(overrides: Partial<ShipEntry> = {}): ShipEntry {
	return {
		data: { name: "Cargo Ship" },
		isShip: true,
		fuelKg: 50000,
		fuelCapacityKg: 50000,
		crew: { count: 50, morale: 100, lastShoreLeave: 0, deploymentLimit: 180 },
		captainId: null,
		passengers: [],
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
			school: 0,
			academy: 0,
			storage: 0,
			shipyard: 0,
			automatedMine: 0,
			massDriver: 0,
			fuelRefinery: 0,
			hydroponics: 0,
		},
		stockpile: {
			fuelKg: 100000,
			supplies: 1000,
			resources: {},
			flatPacked: {},
		},
		massDriverTarget: null,
		massDriverResource: null,
		academyProgress: 0,
		instructorId: null,
		instructorFocus: null,
		governorId: null,
		governorPolicy: defaultGovernorPolicy(),
		researchPoints: 0,
		constructionProjects: [],
		productionProjects: [],
		shipbuildProjects: [],
		academyTrack: "science",
		...overrides,
	};
}

function step(type: MissionStep["type"], opts: Partial<MissionStep> = {}): MissionStep {
	return { id: `step-${Math.random()}`, type, ...opts };
}

describe("frontier cargo", () => {
	beforeEach(() => {
		state.shipDesigns.set("test-design", {
			id: "test-design",
			cargoCapacityKg: 10_000,
		} as ShipDesign);
		state.colonies = new Map([["Earth", mockColony("Earth")]]);
	});

	it("loads and unloads strategic supplies without touching the raw resource map", () => {
		const colony = state.colonies.get("Earth");
		if (!colony) throw new Error("Earth fixture missing");
		const ship = mockShip({
			missionOrders: [
				step("load-cargo", { itemId: "supplies", quantity: 100 }),
				step("unload-cargo", { itemId: "supplies", quantity: 100 }),
			],
		});
		tickMissionOrders(ship, 1);
		expect(ship.cargoHold.supplies).toBe(100);
		expect(colony.stockpile.supplies).toBe(900);
		tickMissionOrders(ship, 1);
		expect(ship.cargoHold.supplies).toBeUndefined();
		expect(colony.stockpile.supplies).toBe(1000);
		expect(colony.stockpile.resources.supplies).toBeUndefined();
	});

	it("waits for required packs and assembles locally only when explicitly deployed", () => {
		const colony = state.colonies.get("Earth");
		if (!colony) throw new Error("Earth fixture missing");
		const itemId = "flat-mine";
		const ship = mockShip({
			missionOrders: [
				step("load-cargo", { itemId, quantity: 1 }),
				step("unload-cargo", { itemId }),
				step("load-cargo", { itemId, quantity: 1 }),
				step("unload-cargo", { itemId, deploy: true }),
			],
		});
		tickMissionOrders(ship, 5);
		expect(ship.missionOrderIndex).toBe(0);
		colony.stockpile.flatPacked[itemId] = 1;
		tickMissionOrders(ship, 0.25);
		expect(ship.cargoHold[itemId]).toBeUndefined();
		tickMissionOrders(ship, 0.25);
		tickMissionOrders(ship, 0.5);
		expect(colony.stockpile.flatPacked[itemId]).toBe(1);
		expect(colony.installations.automatedMine).toBe(0);
		tickMissionOrders(ship, 0.5);
		tickMissionOrders(ship, 0.5);
		expect(colony.stockpile.flatPacked[itemId]).toBeUndefined();
		expect(colony.installations.automatedMine).toBe(1);
	});

	it("waits for a useful haul, rechecks the load port, and still allows a one-off small load", () => {
		const luna = mockColony("Luna", { population: 0 });
		luna.stockpile.resources.iron = 7;
		state.colonies.set("Luna", luna);
		const ship = mockShip({ hostPlanetName: "Luna" });
		expect(planHaulLoop(ship, "Earth", "Luna")).toBe(true);
		tickMissionOrders(ship, 1);
		tickMissionOrders(ship, 1);
		expect(ship.cargoHold.iron).toBe(7);
		expect(ship.missionOrders[ship.missionOrderIndex].holdReason).toBe(
			"Waiting for minerals at Luna (7/500 kg loaded)",
		);

		ship.hostPlanetName = "Earth"; // Interrupted by a safety order.
		const earth = state.colonies.get("Earth");
		if (!earth) throw new Error("Earth fixture missing");
		earth.stockpile.resources.iron = 1000;
		tickMissionOrders(ship, 1);
		expect(getMissionTransferTarget(ship)).toBe("Luna");
		expect(earth.stockpile.resources.iron).toBe(1000);

		ship.hostPlanetName = "Luna";
		luna.stockpile.resources.iron = 493;
		tickMissionOrders(ship, 1);
		expect(ship.cargoHold.iron).toBe(500);
		expect(getMissionTransferTarget(ship)).toBe("Earth");

		luna.stockpile.resources.iron = 7;
		const oneOff = mockShip({
			hostPlanetName: "Luna",
			missionOrders: [step("load-cargo", { itemId: "*raw", targetBodyName: "Luna" })],
		});
		tickMissionOrders(oneOff, 1);
		expect(oneOff.cargoHold.iron).toBe(7);
		expect(hasMissionOrders(oneOff)).toBe(false);
	});

	it("stocks a plain unloaded outpost kit without attempting to found a colony", () => {
		const ship = mockShip({
			cargoHold: { "flat-outpost-kit": 1 },
			missionOrders: [step("unload-cargo", { itemId: "flat-outpost-kit", targetBodyName: "Earth" })],
		});
		tickMissionOrders(ship, 2);
		expect(ship.cargoHold).toEqual({});
		expect(state.colonies.get("Earth")?.stockpile.flatPacked["flat-outpost-kit"]).toBe(1);
		expect(state.colonies.size).toBe(1);
		expect(hasMissionOrders(ship)).toBe(false);
	});

	it("does not consume an outpost kit on an already founded body", () => {
		const ship = mockShip({
			cargoHold: { "flat-outpost-kit": 1 },
			missionOrders: [step("unload-cargo", { itemId: "flat-outpost-kit", deploy: true })],
		});
		tickMissionOrders(ship, 2);
		expect(ship.cargoHold["flat-outpost-kit"]).toBe(1);
		expect(state.colonies.size).toBe(1);
		expect(hasMissionOrders(ship)).toBe(false);
	});
});

describe("cargo weight", () => {
	it("computes zero weight for empty hold", () => {
		const ship = mockShip();
		expect(getCargoWeightKg(ship)).toBe(0);
	});

	it("computes correct weight for resources (1 kg/unit)", () => {
		const ship = mockShip({ cargoHold: { iron: 500, copper: 200 } });
		expect(getCargoWeightKg(ship)).toBe(700);
	});

	it("weighs flat-packs using each catalog item mass", () => {
		const ship = mockShip({ cargoHold: { "flat-mine": 2, "flat-outpost-kit": 3 } });
		expect(getCargoWeightKg(ship)).toBe(7000);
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

describe("mission transfer binding and cargo carry", () => {
	it("does not advance for a safety diversion or a replaced mission step", () => {
		const transfer = step("transfer-to", { id: "mission-A", target: "Mars" });
		const ship = mockShip({ hostPlanetName: "Mars", missionOrders: [transfer] });
		completeMissionTransfer(ship, "Mars");
		expect(ship.missionOrderIndex).toBe(0);
		ship.missionTransferStepId = "replaced-step";
		completeMissionTransfer(ship, "Mars");
		expect(ship.missionOrderIndex).toBe(0);
		ship.missionTransferStepId = transfer.id;
		completeMissionTransfer(ship, "Venus");
		expect(ship.missionOrderIndex).toBe(0);
		ship.missionTransferStepId = transfer.id;
		completeMissionTransfer(ship, "Mars");
		expect(ship.missionOrderIndex).toBe(1);
		expect(ship.missionTransferStepId).toBeNull();
	});

	it("keeps fractional progress and tracks quantity across small load/unload ticks", () => {
		const colony = mockColony("Earth");
		colony.stockpile.flatPacked["flat-mine"] = 9;
		state.colonies.set(colony.bodyName, colony);
		const ship = mockShip({
			designStats: { cargoCapacityKg: 5000 } as ShipDesign,
			missionOrders: [
				step("load-cargo", { itemId: "flat-mine", quantity: 3 }),
				step("unload-cargo", { itemId: "flat-mine", quantity: 2 }),
			],
		});
		for (let i = 0; i < 15; i++) tickMissionOrders(ship, 0.1);
		expect(ship.cargoHold["flat-mine"]).toBe(3);
		expect(ship.missionOrderIndex).toBe(1);
		for (let i = 0; i < 10; i++) tickMissionOrders(ship, 0.1);
		expect(ship.cargoHold["flat-mine"]).toBe(1);
		expect(colony.stockpile.flatPacked["flat-mine"]).toBe(8);
		expect(ship.missionOrderIndex).toBe(2);
	});
});
