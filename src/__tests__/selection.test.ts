/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from "vitest";

import { GameClock } from "../core/game-clock";
import { state } from "../core/state";
import type { BodyEntry, ResourceDeposit, ShipEntry } from "../types";
import {
	classifyMiningValue,
	formatAccessibilityBar,
	formatShipAction,
	formatShipDuration,
	getZoomDistance,
	selectBody,
} from "../ui/selection";

vi.mock("../rendering/scene", () => ({
	scene: { add: vi.fn() },
	camera: {
		position: {
			length: () => 120,
			clone: () => ({
				x: 0,
				y: 120,
				z: 80,
				subVectors: () => ({ normalize: () => ({ x: 0, y: 1, z: 0 }) }),
			}),
		},
		aspect: 1,
		updateProjectionMatrix: vi.fn(),
	},
	renderer: {
		setSize: vi.fn(),
		setPixelRatio: vi.fn(),
		domElement: { addEventListener: vi.fn() },
	},
	controls: { target: { x: 0, z: 0, clone: () => ({ x: 0, y: 0, z: 0 }) } },
	labelContainer: { appendChild: vi.fn(), style: {} },
	trailGroups: { add: vi.fn() },
	cometGroup: { add: vi.fn() },
	gridGroup: { visible: true },
	ZOOM_BASE: 120,
}));

vi.mock("../rendering/rendering", () => ({
	COMET_ORBIT_OPACITY: 0.03,
	COMET_ORBIT_SELECTED_OPACITY: 0.05,
	initiateTransfer: vi.fn(),
}));

function mockShip(overrides: Partial<ShipEntry> = {}): ShipEntry {
	return {
		isShip: true,
		data: { name: "TestShip", type: "Ship", distance: 1 },
		shipState: "orbiting",
		transferTarget: null,
		transferStartTime: 0,
		transferTimeDays: 0,
		transferDisplayStart: 0,
		transferDisplayDays: 0,
		action: { type: null, commandId: null, startTime: 0, duration: 0, progress: 0 },
		hostPlanetName: "Earth",
		fuelKg: 50000,
		fuelCapacityKg: 50000,
		engineId: "ion",
		crew: { count: 50, morale: 100, lastShoreLeave: 0, deploymentLimit: 180 },
		maintenance: {
			age: 0,
			totalAge: 0,
			lastRefitAge: 0,
			supplies: 100,
			maxSupplies: 100,
			hullIntegrity: 100,
		},
		commandTree: { entries: [] },
		immediateCommand: null,
		...overrides,
	} as unknown as ShipEntry;
}

describe("formatShipAction", () => {
	it("shows transit with ETA when transferring", () => {
		state.simTime = new GameClock(110);
		const ship = mockShip({
			shipState: "transferring",
			transferTarget: "Mars",
			transferStartTime: 100,
			transferTimeDays: 15,
			transferDisplayStart: 100,
			transferDisplayDays: 15,
		});
		expect(formatShipAction(ship)).toBe("In transit to Mars");
	});

	it("shows destination when transfer is past due", () => {
		state.simTime = new GameClock(120);
		const ship = mockShip({
			shipState: "transferring",
			transferTarget: "Jupiter",
			transferStartTime: 100,
			transferTimeDays: 15,
			transferDisplayStart: 100,
			transferDisplayDays: 15,
		});
		expect(formatShipAction(ship)).toBe("In transit to Jupiter");
	});

	it("shows Surveying when orbiting with survey in progress", () => {
		state.simTime = new GameClock(50);
		const ship = mockShip({
			shipState: "orbiting",
			action: {
				type: "survey-nearest",
				commandId: null,
				startTime: 40,
				duration: 20,
				progress: 0.5,
				target: "Mars",
			},
		});
		expect(formatShipAction(ship)).toBe("Surveying Mars");
	});

	it("shows En route when orbiting with survey not yet started", () => {
		state.simTime = new GameClock(50);
		const ship = mockShip({
			shipState: "orbiting",
			action: {
				type: "survey-nearest",
				commandId: null,
				startTime: 0,
				duration: 0,
				progress: 0,
				target: "Venus",
			},
		});
		expect(formatShipAction(ship)).toBe("En route to Venus");
	});
});

describe("formatShipDuration", () => {
	it("shows remaining/total days during transfer", () => {
		state.simTime = new GameClock(107.9);
		const ship = mockShip({
			shipState: "transferring",
			transferStartTime: 100,
			transferTimeDays: 15,
			transferDisplayStart: 100,
			transferDisplayDays: 15,
		});
		// elapsed=7.9, remaining=15-7.9=7.1, total=15
		expect(formatShipDuration(ship)).toBe("7d / 15d");
	});

	it("uses decimal format for sub-day transfers", () => {
		state.simTime = new GameClock(100.3);
		const ship = mockShip({
			shipState: "transferring",
			transferStartTime: 100,
			transferTimeDays: 0.8,
			transferDisplayStart: 100,
			transferDisplayDays: 0.8,
		});
		// elapsed=0.3, remaining=0.5, total=0.8
		expect(formatShipDuration(ship)).toBe("0.5d / 0.8d");
	});

	it("shows action remaining/total when orbiting with active action", () => {
		state.simTime = new GameClock(50);
		const ship = mockShip({
			shipState: "orbiting",
			action: {
				type: "survey-nearest",
				commandId: null,
				startTime: 40,
				duration: 20,
				progress: 0.5,
				target: "Mars",
			},
		});
		// elapsed=0.5*20=10, remaining=20-10=10, total=20
		expect(formatShipDuration(ship)).toBe("10d / 20d");
	});

	it("shows full duration remaining at start of action (progress=0)", () => {
		state.simTime = new GameClock(50);
		const ship = mockShip({
			shipState: "orbiting",
			action: {
				type: "survey-nearest",
				commandId: null,
				startTime: 50,
				duration: 10,
				progress: 0,
				target: "Mars",
			},
		});
		// remaining=10-0=10, total=10 — not "0d / 10d"
		expect(formatShipDuration(ship)).toBe("10d / 10d");
	});

	it("returns empty string when orbiting with no active action", () => {
		state.simTime = new GameClock(50);
		const ship = mockShip({ shipState: "orbiting" });
		expect(formatShipDuration(ship)).toBe("");
	});
});

describe("getZoomDistance", () => {
	it("returns large distance for Star", () => {
		const star = getZoomDistance("Star", false);
		const planet = getZoomDistance("Planet", false);
		expect(star).toBeGreaterThan(planet);
	});

	it("returns small distance for Moon type", () => {
		const moon = getZoomDistance("Moon", false);
		const planet = getZoomDistance("Planet", false);
		expect(moon).toBeLessThan(planet);
	});

	it("returns small distance when isMoon flag is true regardless of type", () => {
		const moonFlagged = getZoomDistance("Planet", true);
		const planet = getZoomDistance("Planet", false);
		expect(moonFlagged).toBeLessThan(planet);
	});

	it("returns planet-sized distance for unknown type", () => {
		const unknown = getZoomDistance("Asteroid", false);
		const planet = getZoomDistance("Planet", false);
		expect(unknown).toBe(planet);
	});

	it("returns positive number for all known types", () => {
		for (const type of ["Star", "Planet", "Dwarf Planet", "Moon", "Comet", "Ship"]) {
			expect(getZoomDistance(type, false)).toBeGreaterThan(0);
		}
	});
});

describe("formatAccessibilityBar", () => {
	it("formats zero accessibility as all dots", () => {
		expect(formatAccessibilityBar(0)).toBe("[.....]");
	});

	it("formats full accessibility as all equals", () => {
		expect(formatAccessibilityBar(1)).toBe("[=====]");
	});

	it("formats 0.5 accessibility as 2.5 rounded to 3 equals", () => {
		expect(formatAccessibilityBar(0.5)).toBe("[===..]");
	});

	it("formats 0.2 accessibility as 1 equal", () => {
		expect(formatAccessibilityBar(0.2)).toBe("[=....]");
	});

	it("formats 0.8 accessibility as 4 equals", () => {
		expect(formatAccessibilityBar(0.8)).toBe("[====.]");
	});

	it("always returns 7 characters total with brackets", () => {
		for (let i = 0; i <= 10; i++) {
			const result = formatAccessibilityBar(i / 10);
			expect(result).toHaveLength(7);
			expect(result).toMatch(/^\[.{5}\]$/);
		}
	});
});

describe("selected-body resource panel", () => {
	it("hides deep deposits and their value at level 1, then includes them at level 3", () => {
		document.body.innerHTML = `
			<div id="info-panel"></div>
			<div id="info-title"></div>
			<div id="info-type"></div>
			<div id="info-resources-section" class="hidden"></div>
			<div id="info-survey-status"></div>
			<div id="info-resources-list"></div>
		`;

		const survey = {
			surveyLevel: 1,
			deposits: [
				{ resourceId: "iron", quantity: 1_000, accessibility: 1, mined: 0, minSurveyLevel: 1 },
				{
					resourceId: "palladium",
					quantity: 200_000,
					accessibility: 1,
					mined: 0,
					minSurveyLevel: 3,
				},
			],
		};
		const entry = {
			data: { name: "Surveyed Planet", type: "Planet", color: "#fff", moons: [] },
			isMoon: false,
			isShip: false,
			isComet: false,
			mesh: { position: { x: 0, y: 0, z: 0 } },
			selRing: { material: { opacity: 0 } },
			survey,
		} as unknown as BodyEntry;

		state.selectedBody = null;
		selectBody(entry);
		const list = document.getElementById("info-resources-list");
		expect(list?.textContent).toContain("Iron");
		expect(list?.textContent).not.toContain("Palladium");
		expect(list?.textContent).toContain("Mining Value: Low");

		survey.surveyLevel = 3;
		selectBody(entry);
		expect(list?.textContent).toContain("Palladium");
		expect(list?.textContent).toContain("Mining Value: High");
	});
});

describe("classifyMiningValue", () => {
	it("returns None and gray for empty deposits", () => {
		const result = classifyMiningValue([], 1);
		expect(result).toEqual({
			score: 0,
			label: "None",
			color: "#666666",
		});
	});

	it("returns None for deposits all above survey level", () => {
		const deposits: ResourceDeposit[] = [
			{
				resourceId: "iron",
				quantity: 100000,
				accessibility: 1,
				mined: 0,
				minSurveyLevel: 3,
			},
		];
		const result = classifyMiningValue(deposits, 1);
		expect(result).toEqual({
			score: 0,
			label: "None",
			color: "#666666",
		});
	});

	it("returns Low for score between 0 and 10000", () => {
		const deposits: ResourceDeposit[] = [
			{
				resourceId: "iron",
				quantity: 1000,
				accessibility: 1,
				mined: 0,
				minSurveyLevel: 1,
			},
		];
		const result = classifyMiningValue(deposits, 1);
		expect(result.label).toBe("Low");
		expect(result.color).toBe("#888888");
		expect(result.score).toBe(1000);
	});

	it("returns Medium for score between 10000 and 100000", () => {
		const deposits: ResourceDeposit[] = [
			{
				resourceId: "iron",
				quantity: 50000,
				accessibility: 0.5,
				mined: 0,
				minSurveyLevel: 1,
			},
		];
		const result = classifyMiningValue(deposits, 1);
		expect(result.label).toBe("Medium");
		expect(result.color).toBe("#aaaa44");
		expect(result.score).toBe(25000);
	});

	it("returns High for score over 100000", () => {
		const deposits: ResourceDeposit[] = [
			{
				resourceId: "iron",
				quantity: 500000,
				accessibility: 0.5,
				mined: 0,
				minSurveyLevel: 1,
			},
		];
		const result = classifyMiningValue(deposits, 1);
		expect(result.label).toBe("High");
		expect(result.color).toBe("#4a6a4a");
		expect(result.score).toBe(250000);
	});

	it("combines multiple deposits for total score", () => {
		const deposits: ResourceDeposit[] = [
			{
				resourceId: "iron",
				quantity: 30000,
				accessibility: 1,
				mined: 0,
				minSurveyLevel: 1,
			},
			{
				resourceId: "water",
				quantity: 40000,
				accessibility: 1,
				mined: 0,
				minSurveyLevel: 1,
			},
		];
		const result = classifyMiningValue(deposits, 1);
		expect(result.score).toBe(70000);
		expect(result.label).toBe("Medium");
	});

	it("filters deposits by survey level", () => {
		const deposits: ResourceDeposit[] = [
			{
				resourceId: "iron",
				quantity: 200000,
				accessibility: 1,
				mined: 0,
				minSurveyLevel: 1,
			},
			{
				resourceId: "platinum",
				quantity: 100000,
				accessibility: 1,
				mined: 0,
				minSurveyLevel: 3,
			},
		];
		const result = classifyMiningValue(deposits, 2);
		expect(result.score).toBe(200000);
		expect(result.label).toBe("High");
	});
});
