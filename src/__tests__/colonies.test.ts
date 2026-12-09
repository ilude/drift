import { beforeEach, describe, expect, it } from "vitest";
import {
	addColonyStock,
	addConstructionProject,
	addProductionProject,
	addShipbuildProject,
	assembleFlatPack,
	canAffordConstruction,
	cancelResearchProject,
	cancelShipbuildProject,
	computeColonyQualities,
	computeColonyWorkforce,
	computeProjectRpPerDay,
	computeResearchProgress,
	computeSupplyDrain,
	computeSupplyPenalty,
	consumeColonyFuel,
	consumeColonySupplies,
	drainCompletedShipbuilds,
	foundOutpost,
	getColony,
	getColonyBuildPointsPerDay,
	getColonyResourceStock,
	getConstructionProjectEtaDays,
	getIndustryBottleneck,
	getNearestColonyForShip,
	getProductionProjectEtaDays,
	getShipbuildBpPerDay,
	pauseShipbuildProject,
	queueResearchProjectForScientist,
	resetColonyWarningState,
	seedStartingColonies,
	setMassDriverRoute,
	setResearchPaused,
	tickColonies,
	tickColony,
} from "../core/colonies";
import { computeColonySupplies, spendMinerals } from "../core/colony-economy";
import { rebuildEntityMaps } from "../core/entities";
import { defaultGovernorPolicy } from "../core/governor";
import { getScientistsAtColony, setScientistLabs } from "../core/personnel";
import { state } from "../core/state";
import {
	EARTH_QUANTITIES,
	generateDeposits,
	generateEarthDeposits,
	RESOURCES,
} from "../data/resources";
import { getSolSystem } from "../data/sol-data";
import { generateSystem } from "../data/system-generator";
import { computeShipResourceCost } from "../math/ship-design-calc";
import type { ColonyState, PlanetEntry, ShipEntry } from "../types";
import { projectSnapshotFromActive } from "../ui/research-viewer";

function mockPlanet(name: string, overrides: Partial<PlanetEntry> = {}): PlanetEntry {
	return {
		data: {
			name,
			type: "Planet",
			distance: 1,
			e: 0,
			period: 365,
			radius: 6371,
			mass: 5.972e24,
			color: "#fff",
			moons: [],
			_category: "rocky",
		},
		mesh: { position: { x: 0, y: 0, z: 0 } },
		selRing: {},
		orbitLine: null,
		orbitRadius: 0,
		labelDiv: {},
		trail: {} as PlanetEntry["trail"],
		angle: 0,
		speed: 0,
		parentMesh: null,
		moons: [],
		isMoon: false,
		screenSize: 0,
		geomLevels: null,
		lodLevel: 0,
		planetRing: null,
		cloudMesh: null,
		baseSize: 1,
		realisticSize: 1,
		survey: { surveyLevel: 0, deposits: [] },
		...overrides,
	} as unknown as PlanetEntry;
}

function mockShip(hostPlanetName: string): ShipEntry {
	return {
		data: {
			name: "ISS Test",
			type: "Ship",
			distance: 1,
			period: 1,
			radius: 1,
			color: "#fff",
			moons: [],
		},
		mesh: { position: { x: 0, y: 0, z: 0 } },
		hostPlanetName,
		shipState: "orbiting",
	} as unknown as ShipEntry;
}

function makeColony(bodyName: string, overrides: Partial<ColonyState> = {}): ColonyState {
	return {
		bodyName,
		name: `${bodyName} Colony`,
		population: 1_000_000,
		habitability: 1,
		installations: {
			constructionFactory: 1,
			repairYard: 1,
			fuelDepot: 1,
			mine: 1,
			lab: 3,
			school: 0,
			academy: 0,
			storage: 1,
			shipyard: 0,
			automatedMine: 0,
			massDriver: 0,
			fuelRefinery: 0,
			hydroponics: 0,
		},
		stockpile: { fuelKg: 1000, supplies: 100, resources: {}, flatPacked: {} },
		massDriverTarget: null,
		massDriverResource: null,
		researchPoints: 0,
		constructionProjects: [],
		productionProjects: [],
		shipbuildProjects: [],
		academyTrack: "science",
		academyProgress: 0,
		instructorId: null,
		instructorFocus: null,
		governorId: null,
		governorPolicy: defaultGovernorPolicy(),
		...overrides,
	};
}

describe("colonies", () => {
	beforeEach(() => {
		state.colonies.clear();
		state.scientists.clear();
		state.researchProjects.clear();
		state.researchedTechs.clear();
		state.notifications = [];
		resetColonyWarningState();
		state.bodyMeshes = [];
		rebuildEntityMaps();
	});

	it("seedStartingColonies creates Earth colony and initial scientists", () => {
		state.bodyMeshes = [mockPlanet("Earth")];
		rebuildEntityMaps();
		seedStartingColonies();

		const [colony, found] = getColony("Earth");
		expect(found).toBe(true);
		if (!colony) throw new Error("expected colony");
		expect(colony.population).toBeGreaterThan(1_000_000_000);
		expect(getScientistsAtColony("Earth").length).toBeGreaterThan(0);
	});

	it("computeColonyWorkforce reports staffing ratio", () => {
		const workforce = computeColonyWorkforce(
			makeColony("Earth", {
				population: 100_000,
				installations: {
					constructionFactory: 0,
					repairYard: 2,
					fuelDepot: 2,
					mine: 2,
					lab: 2,
					school: 0,
					academy: 2,
					storage: 2,
					shipyard: 0,
					automatedMine: 0,
					massDriver: 0,
					fuelRefinery: 0,
					hydroponics: 0,
				},
			}),
		);

		expect(workforce.usedWorkers).toBeGreaterThan(workforce.availableWorkers);
		expect(workforce.staffingRatio).toBeLessThan(1);
	});

	it("computeColonyQualities scales down when understaffed", () => {
		const full = computeColonyQualities(makeColony("Earth"));
		const understaffed = computeColonyQualities(
			makeColony("Earth", {
				population: 100_000,
				installations: {
					constructionFactory: 0,
					repairYard: 3,
					fuelDepot: 3,
					mine: 3,
					lab: 3,
					school: 0,
					academy: 3,
					storage: 3,
					shipyard: 0,
					automatedMine: 0,
					massDriver: 0,
					fuelRefinery: 0,
					hydroponics: 0,
				},
			}),
		);

		expect(understaffed.repair).toBeLessThan(full.repair);
		expect(understaffed.refuel).toBeGreaterThan(full.refuel); // Depots operate without workers.
	});

	it("stockpile helpers add and consume resources", () => {
		state.colonies.set("Earth", makeColony("Earth"));

		addColonyStock("Earth", "iron", 25);
		expect(getColonyResourceStock("Earth", "iron")).toBe(25);

		expect(consumeColonyFuel("Earth", 400)).toBe(400);
		const [earthColony] = getColony("Earth");
		expect(earthColony?.stockpile.fuelKg).toBe(600);

		expect(consumeColonySupplies("Earth", 30)).toBe(30);
		const [earthColony2] = getColony("Earth");
		expect(earthColony2?.stockpile.supplies).toBe(70);
	});

	it("tickColony mines surveyed deposits into stockpile", () => {
		const earth = mockPlanet("Earth", {
			survey: {
				surveyLevel: 1,
				deposits: [
					{ resourceId: "iron", quantity: 100, accessibility: 1, mined: 0, minSurveyLevel: 1 },
				],
			},
		});
		state.bodyMeshes = [earth];
		rebuildEntityMaps();
		const colony = makeColony("Earth");
		state.colonies.set("Earth", colony);

		tickColony(colony, 1);

		expect(getColonyResourceStock("Earth", "iron")).toBeGreaterThan(0);
		expect(earth.survey?.deposits[0].mined).toBeGreaterThan(0);
	});

	it("scientist queue drives active research and completion", () => {
		state.bodyMeshes = [mockPlanet("Earth")];
		rebuildEntityMaps();
		state.colonies.set("Earth", makeColony("Earth"));
		seedStartingColonies();
		const scientist = getScientistsAtColony("Earth")[0];
		expect(scientist).toBeDefined();
		// adminCap is 1–5 (RNG), so request 1 which is always valid
		const setLabs = setScientistLabs(scientist.id, 1);
		expect(setLabs).toBe(true);
		const queued = queueResearchProjectForScientist(scientist.id, "survey-automation");
		expect(queued.ok).toBe(true);

		const [colony] = getColony("Earth");
		tickColony(colony as ColonyState, 30);

		expect(state.researchedTechs.has("survey-automation")).toBe(true);
		expect(state.gameLog.some((entry) => entry.category === "Research")).toBe(true);
	});

	it("getNearestColonyForShip returns closest colony by orbital distance", () => {
		state.bodyMeshes = [
			mockPlanet("Earth", { data: { ...mockPlanet("Earth").data, distance: 1 } }),
			mockPlanet("Mars", { data: { ...mockPlanet("Mars").data, distance: 1.5 } }),
			mockPlanet("Jupiter", { data: { ...mockPlanet("Jupiter").data, distance: 5 } }),
		];
		rebuildEntityMaps();
		state.colonies.set("Earth", makeColony("Earth"));
		state.colonies.set("Jupiter", makeColony("Jupiter"));

		const [nearest, nearestFound] = getNearestColonyForShip(mockShip("Mars"));
		expect(nearestFound).toBe(true);
		if (!nearest) throw new Error("expected colony");
		expect(nearest.data.name).toBe("Earth");
	});

	it("tickColony advances construction projects into completed installations", () => {
		const earth = mockPlanet("Earth");
		state.bodyMeshes = [earth];
		const colony = makeColony("Earth", {
			installations: {
				constructionFactory: 4,
				repairYard: 1,
				fuelDepot: 1,
				mine: 0,
				lab: 1,
				school: 0,
				academy: 0,
				storage: 1,
				shipyard: 0,
				automatedMine: 0,
				massDriver: 0,
				fuelRefinery: 0,
				hydroponics: 0,
			},
			stockpile: {
				fuelKg: 1000,
				supplies: 100,
				resources: { iron: 5000, copper: 2000 },
				flatPacked: {},
			},
		});
		state.colonies.set("Earth", colony);
		addConstructionProject("Earth", "mine", 1, 100);

		tickColony(colony, 20);

		expect(colony.installations.mine).toBeGreaterThan(0);
		expect(colony.constructionProjects).toHaveLength(0);
	});

	it("construction deducts resources from colony stockpile on completion", () => {
		state.bodyMeshes = [mockPlanet("Earth")];
		const colony = makeColony("Earth", {
			installations: {
				constructionFactory: 4,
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
			stockpile: { fuelKg: 0, supplies: 0, resources: { iron: 500, copper: 100 }, flatPacked: {} },
		});
		state.colonies.set("Earth", colony);
		addConstructionProject("Earth", "mine", 1, 100);

		tickColony(colony, 20);

		expect(colony.installations.mine).toBe(1);
		expect(colony.stockpile.resources.iron).toBe(300);
		expect(colony.stockpile.resources.copper).toBe(50);
	});

	it("construction stalls when colony lacks resources", () => {
		state.bodyMeshes = [mockPlanet("Earth")];
		const colony = makeColony("Earth", {
			installations: {
				constructionFactory: 4,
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
			stockpile: { fuelKg: 0, supplies: 0, resources: { iron: 10 }, flatPacked: {} },
		});
		state.colonies.set("Earth", colony);
		addConstructionProject("Earth", "mine", 1, 100);

		tickColony(colony, 20);

		expect(colony.installations.mine).toBe(0);
		expect(colony.constructionProjects).toHaveLength(1);
		const project = colony.constructionProjects[0];
		expect(project.progressBp).toBe(0);
	});

	it("canAffordConstruction returns false when resources insufficient", () => {
		const colony = makeColony("Earth", {
			stockpile: { fuelKg: 0, supplies: 0, resources: { iron: 100 }, flatPacked: {} },
		});
		expect(canAffordConstruction(colony, "mine")).toBe(false);
		expect(canAffordConstruction(colony, "storage")).toBe(false);
	});

	it("canAffordConstruction returns true when resources sufficient", () => {
		const colony = makeColony("Earth", {
			stockpile: {
				fuelKg: 0,
				supplies: 0,
				resources: { iron: 5000, copper: 2000, aluminum: 1000 },
				flatPacked: {},
			},
		});
		expect(canAffordConstruction(colony, "mine")).toBe(true);
		expect(canAffordConstruction(colony, "construction-factory")).toBe(true);
	});

	it("warns when colony is severely understaffed", () => {
		state.bodyMeshes = [mockPlanet("Earth")];
		const colony = makeColony("Earth", {
			population: 100,
			installations: {
				constructionFactory: 10,
				repairYard: 10,
				fuelDepot: 10,
				mine: 10,
				lab: 10,
				school: 0,
				academy: 10,
				storage: 10,
				shipyard: 10,
				automatedMine: 0,
				massDriver: 0,
				fuelRefinery: 0,
				hydroponics: 0,
			},
		});
		state.colonies.set("Earth", colony);

		tickColony(colony, 1);

		const warning = state.notifications.find((n) => n.type === "colony-understaffed");
		expect(warning).toBeDefined();
		expect(warning?.message).toContain("understaffing");
	});

	it("does not warn when colony is well-staffed", () => {
		state.bodyMeshes = [mockPlanet("Earth")];
		const colony = makeColony("Earth");
		state.colonies.set("Earth", colony);

		tickColony(colony, 1);

		const warning = state.notifications.find((n) => n.type === "colony-understaffed");
		expect(warning).toBeUndefined();
	});

	it("warns when construction factories are idle", () => {
		state.bodyMeshes = [mockPlanet("Earth")];
		const colony = makeColony("Earth");
		state.colonies.set("Earth", colony);

		tickColony(colony, 1);

		const warning = state.notifications.find(
			(n) => n.type === "colony-idle" && n.message.includes("construction"),
		);
		expect(warning).toBeDefined();
	});

	it("does not repeat warning within 30 game-days", () => {
		state.bodyMeshes = [mockPlanet("Earth")];
		const colony = makeColony("Earth");
		state.colonies.set("Earth", colony);

		tickColony(colony, 1);
		const count1 = state.notifications.filter((n) => n.type === "colony-idle").length;

		tickColony(colony, 1);
		const count2 = state.notifications.filter((n) => n.type === "colony-idle").length;

		expect(count2).toBe(count1);
	});

	it("repeats warning after warning state is reset and 30 days elapse", () => {
		state.bodyMeshes = [mockPlanet("Earth")];
		const colony = makeColony("Earth");
		state.colonies.set("Earth", colony);

		tickColony(colony, 1);
		const idleWarnings1 = state.notifications.filter((n) => n.type === "colony-idle");
		expect(idleWarnings1.length).toBeGreaterThan(0);

		state.notifications = [];
		state.simTime = { days: state.simTime.days + 31 } as typeof state.simTime;
		resetColonyWarningState();
		tickColony(colony, 1);
		const idleWarnings2 = state.notifications.filter((n) => n.type === "colony-idle");
		expect(idleWarnings2.length).toBeGreaterThan(0);
	});
});

describe("computeResearchProgress", () => {
	const BASE_RESEARCH_RATE = 5;
	const CATEGORY_GROWTH_RATE = 0.0015;

	it("RP gain scales linearly with labs", () => {
		const a = computeResearchProgress(1, 1, 1, 1, 1);
		const b = computeResearchProgress(3, 1, 1, 1, 1);
		expect(b.rpGain).toBeCloseTo(a.rpGain * 3);
	});

	it("RP gain scales with research quality", () => {
		const a = computeResearchProgress(2, 0.5, 1, 1, 1);
		const b = computeResearchProgress(2, 1.5, 1, 1, 1);
		expect(b.rpGain).toBeCloseTo(a.rpGain * 3);
	});

	it("RP gain scales with category multiplier", () => {
		const a = computeResearchProgress(2, 1, 1, 1, 1);
		const b = computeResearchProgress(2, 1, 2, 1, 1);
		expect(b.rpGain).toBeCloseTo(a.rpGain * 2);
	});

	it("RP gain scales with simDtDays", () => {
		const a = computeResearchProgress(2, 1, 1, 1, 1);
		const b = computeResearchProgress(2, 1, 1, 1, 10);
		expect(b.rpGain).toBeCloseTo(a.rpGain * 10);
	});

	it("RP gain matches formula: BASE_RESEARCH_RATE * labs * quality * multiplier * dt", () => {
		const result = computeResearchProgress(4, 1.2, 1.5, 2, 3);
		expect(result.rpGain).toBeCloseTo(BASE_RESEARCH_RATE * 4 * 1.2 * 1.5 * 3);
	});

	it("experience gain proportional to difficulty * time", () => {
		const result = computeResearchProgress(1, 1, 1, 3, 7);
		expect(result.experienceGain).toBeCloseTo(3 * 7);
	});

	it("bonus growth proportional to difficulty * time * CATEGORY_GROWTH_RATE", () => {
		const result = computeResearchProgress(1, 1, 1, 2, 5);
		expect(result.bonusGrowth).toBeCloseTo(2 * 5 * CATEGORY_GROWTH_RATE);
	});

	it("zero labs produces zero RP gain", () => {
		const result = computeResearchProgress(0, 1, 1, 1, 1);
		expect(result.rpGain).toBe(0);
	});
});

describe("factory production", () => {
	beforeEach(() => {
		state.colonies.clear();
		state.bodyMeshes = [mockPlanet("Earth")];
		rebuildEntityMaps();
		seedStartingColonies();
	});

	it("tickColony advances production projects", () => {
		const [colony] = getColony("Earth");
		if (!colony) throw new Error("no colony");
		// Ensure resources available
		addColonyStock("Earth", "iron", 10_000);
		addColonyStock("Earth", "copper", 5_000);
		addColonyStock("Earth", "aluminum", 5_000);
		addProductionProject(colony, "flat-mine", 1, 100);
		// Tick enough days to complete (100 BP at ~8 BP/day = ~12 days)
		for (let i = 0; i < 20; i++) tickColony(colony, 1);
		expect(colony.stockpile.flatPacked["flat-mine"] ?? 0).toBeGreaterThanOrEqual(1);
	});

	it("production deducts resources on completion", () => {
		const [colony] = getColony("Earth");
		if (!colony) throw new Error("no colony");
		addColonyStock("Earth", "iron", 10_000);
		addColonyStock("Earth", "copper", 5_000);
		addColonyStock("Earth", "aluminum", 5_000);
		const ironBefore = colony.stockpile.resources.iron ?? 0;
		addProductionProject(colony, "flat-mine", 1, 100);
		for (let i = 0; i < 20; i++) tickColony(colony, 1);
		expect(colony.stockpile.resources.iron ?? 0).toBeLessThan(ironBefore);
	});

	it("paused production projects are skipped", () => {
		const [colony] = getColony("Earth");
		if (!colony) throw new Error("no colony");
		addColonyStock("Earth", "iron", 10_000);
		addColonyStock("Earth", "copper", 5_000);
		addColonyStock("Earth", "aluminum", 5_000);
		addProductionProject(colony, "flat-mine", 1, 100);
		colony.productionProjects[0].paused = true;
		const stockBefore = colony.stockpile.flatPacked["flat-mine"];
		for (let i = 0; i < 20; i++) tickColony(colony, 1);
		expect(colony.stockpile.flatPacked["flat-mine"]).toBe(stockBefore);
	});
});

function makeShipDesign(dryMassKg: number) {
	return {
		id: "design-test",
		familyId: "design-test",
		parentId: null,
		revision: 1,
		crewRequired: 10,
		name: "Test Ship",
		engineDesignId: "eng-1",
		engineCount: 1,
		components: [
			{ componentId: "bridge-standard", count: 1 },
			{ componentId: "crew-small", count: 1 },
			{ componentId: "fuel-small", count: 1 },
			{ componentId: "reactor-fission", count: 1 },
		],
		dryMassKg,
		fuelCapacityKg: 10_000,
		cargoCapacityKg: 0,
		crewCapacity: 10,
		maxSupplies: 100,
		sensorMultiplier: 1,
		accelG: 0.1,
		ispS: 10_000,
		armorHp: 0,
	};
}

describe("shipbuilding", () => {
	beforeEach(() => {
		state.colonies.clear();
		state.shipDesigns.clear();
		state.engineDesigns.set("eng-1", {
			id: "eng-1",
			name: "Test Engine",
			tierId: "conventional",
			accelG: 0.1,
			ispS: 10_000,
			fuelMod: 1,
			massKg: 60,
			isCommercial: false,
			powerPct: 100,
			sizeHS: 1,
		});
		state.bodyMeshes = [mockPlanet("Earth")];
		rebuildEntityMaps();
		// drain any leftover completed builds from previous tests
		drainCompletedShipbuilds();
	});

	it("computeShipResourceCost scales with mass", () => {
		const design = makeShipDesign(1000);
		const cost = computeShipResourceCost(design);
		expect(cost.iron).toBe(Math.ceil(1000 / 5));
		expect(cost.aluminum).toBe(Math.ceil(1000 / 20));
		expect(cost.copper).toBe(Math.ceil(1000 / 50));
		expect(cost.silicon).toBe(Math.ceil(1000 / 100));
	});

	it("getShipbuildBpPerDay is zero without shipyards", () => {
		const colony = makeColony("Earth");
		expect(getShipbuildBpPerDay(colony)).toBe(0);
	});

	it("getShipbuildBpPerDay is positive with shipyards", () => {
		const colony = makeColony("Earth", {
			installations: {
				constructionFactory: 1,
				repairYard: 0,
				fuelDepot: 0,
				mine: 0,
				lab: 0,
				school: 0,
				academy: 0,
				storage: 0,
				shipyard: 1,
				automatedMine: 0,
				massDriver: 0,
				fuelRefinery: 0,
				hydroponics: 0,
			},
		});
		expect(getShipbuildBpPerDay(colony)).toBeGreaterThan(0);
	});

	it("tickShipbuilding completes ship and pushes to drain queue", () => {
		const design = makeShipDesign(500);
		state.shipDesigns.set(design.id, design);
		const totalBp = Math.ceil(500 / 50); // 10
		const cost = computeShipResourceCost(design);
		const colony = makeColony("Earth", {
			installations: {
				constructionFactory: 0,
				repairYard: 0,
				fuelDepot: 0,
				mine: 0,
				lab: 0,
				school: 0,
				academy: 0,
				storage: 0,
				shipyard: 1,
				automatedMine: 0,
				massDriver: 0,
				fuelRefinery: 0,
				hydroponics: 0,
			},
			stockpile: {
				fuelKg: 0,
				supplies: 0,
				resources: { ...cost },
				flatPacked: {},
			},
		});
		state.colonies.set("Earth", colony);
		addShipbuildProject(colony, design.id, "SS Tester");
		// Tick enough days to finish (10 BP, ~0.7 BP/day with base quality)
		for (let i = 0; i < totalBp * 10; i++) tickColony(colony, 1);
		const completed = drainCompletedShipbuilds();
		expect(completed.length).toBe(1);
		expect(completed[0].name).toBe("SS Tester");
		expect(completed[0].bodyName).toBe("Earth");
		expect(completed[0].designId).toBe(design.id);
	});

	it("tickShipbuilding deducts resources on completion", () => {
		const design = makeShipDesign(500);
		state.shipDesigns.set(design.id, design);
		const cost = computeShipResourceCost(design);
		const colony = makeColony("Earth", {
			installations: {
				constructionFactory: 0,
				repairYard: 0,
				fuelDepot: 0,
				mine: 0,
				lab: 0,
				school: 0,
				academy: 0,
				storage: 0,
				shipyard: 1,
				automatedMine: 0,
				massDriver: 0,
				fuelRefinery: 0,
				hydroponics: 0,
			},
			stockpile: {
				fuelKg: 0,
				supplies: 0,
				resources: { ...cost },
				flatPacked: {},
			},
		});
		state.colonies.set("Earth", colony);
		addShipbuildProject(colony, design.id, "SS Deduct");
		for (let i = 0; i < 200; i++) tickColony(colony, 1);
		drainCompletedShipbuilds();
		// Resources should be depleted
		for (const [res, amount] of Object.entries(cost)) {
			expect(colony.stockpile.resources[res] ?? 0).toBeCloseTo(0, 9);
			expect(amount).toBeGreaterThan(0);
		}
	});

	it("tickShipbuilding stalls when resources insufficient", () => {
		const design = makeShipDesign(500);
		state.shipDesigns.set(design.id, design);
		const colony = makeColony("Earth", {
			installations: {
				constructionFactory: 0,
				repairYard: 0,
				fuelDepot: 0,
				mine: 0,
				lab: 0,
				school: 0,
				academy: 0,
				storage: 0,
				shipyard: 1,
				automatedMine: 0,
				massDriver: 0,
				fuelRefinery: 0,
				hydroponics: 0,
			},
			stockpile: {
				fuelKg: 0,
				supplies: 0,
				resources: {}, // no resources
				flatPacked: {},
			},
		});
		state.colonies.set("Earth", colony);
		addShipbuildProject(colony, design.id, "SS Stall");
		for (let i = 0; i < 200; i++) tickColony(colony, 1);
		const completed = drainCompletedShipbuilds();
		expect(completed.length).toBe(0);
		// The yard cannot earn unpaid build points.
		expect(colony.shipbuildProjects.length).toBe(1);
		expect(colony.shipbuildProjects[0].progressBp).toBe(0);
	});

	it("paused shipbuild projects are skipped", () => {
		const design = makeShipDesign(500);
		state.shipDesigns.set(design.id, design);
		const cost = computeShipResourceCost(design);
		const colony = makeColony("Earth", {
			installations: {
				constructionFactory: 0,
				repairYard: 0,
				fuelDepot: 0,
				mine: 0,
				lab: 0,
				school: 0,
				academy: 0,
				storage: 0,
				shipyard: 1,
				automatedMine: 0,
				massDriver: 0,
				fuelRefinery: 0,
				hydroponics: 0,
			},
			stockpile: {
				fuelKg: 0,
				supplies: 0,
				resources: { ...cost },
				flatPacked: {},
			},
		});
		state.colonies.set("Earth", colony);
		addShipbuildProject(colony, design.id, "SS Paused");
		pauseShipbuildProject(colony, colony.shipbuildProjects[0].id);
		for (let i = 0; i < 200; i++) tickColony(colony, 1);
		const completed = drainCompletedShipbuilds();
		expect(completed.length).toBe(0);
		expect(colony.shipbuildProjects[0].progressBp).toBe(0);
	});

	it("cancelShipbuildProject removes project", () => {
		const design = makeShipDesign(500);
		state.shipDesigns.set(design.id, design);
		const colony = makeColony("Earth");
		colony.installations.shipyard = 1;
		state.colonies.set("Earth", colony);
		addShipbuildProject(colony, design.id, "SS Cancel");
		expect(colony.shipbuildProjects.length).toBe(1);
		cancelShipbuildProject(colony, colony.shipbuildProjects[0].id);
		expect(colony.shipbuildProjects.length).toBe(0);
	});
});

describe("automated mining + mass driver", () => {
	beforeEach(() => {
		state.colonies.clear();
		state.bodyMeshes = [];
	});

	it("automated mines extract without workforce", () => {
		const body = mockPlanet("Asteroid-1", {
			survey: {
				surveyLevel: 1,
				deposits: [
					{ resourceId: "iron", quantity: 1000, accessibility: 1, mined: 0, minSurveyLevel: 1 },
				],
			},
		});
		state.bodyMeshes = [body];
		rebuildEntityMaps();
		const colony = makeColony("Asteroid-1", {
			population: 0,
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
				automatedMine: 2,
				massDriver: 0,
				fuelRefinery: 0,
				hydroponics: 0,
			},
		});
		state.colonies.set("Asteroid-1", colony);

		tickColony(colony, 1);
		expect(getColonyResourceStock("Asteroid-1", "iron")).toBeGreaterThan(0);
	});

	it("mass driver transfers resources to target colony", () => {
		const body1 = mockPlanet("Outpost");
		const body2 = mockPlanet("Earth");
		state.bodyMeshes = [body1, body2];
		rebuildEntityMaps();

		const outpost = makeColony("Outpost", {
			population: 0,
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
				massDriver: 1,
				fuelRefinery: 0,
				hydroponics: 0,
			},
			stockpile: { fuelKg: 0, supplies: 0, resources: { iron: 1000 }, flatPacked: {} },
			massDriverTarget: "Earth",
			massDriverResource: "iron",
		});
		const earth = makeColony("Earth", {
			installations: {
				constructionFactory: 1,
				repairYard: 1,
				fuelDepot: 1,
				mine: 1,
				lab: 3,
				school: 0,
				academy: 0,
				storage: 1,
				shipyard: 0,
				automatedMine: 0,
				massDriver: 1,
				fuelRefinery: 0,
				hydroponics: 0,
			},
		});
		state.colonies.set("Outpost", outpost);
		state.colonies.set("Earth", earth);

		tickColony(outpost, 1);
		expect(outpost.stockpile.resources.iron).toBeLessThan(1000);
		expect(earth.stockpile.resources.iron ?? 0).toBeGreaterThan(0);
	});

	it("mass driver requires receiver to have mass driver", () => {
		const body1 = mockPlanet("Outpost");
		const body2 = mockPlanet("Earth");
		state.bodyMeshes = [body1, body2];
		rebuildEntityMaps();

		const outpost = makeColony("Outpost", {
			population: 0,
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
				massDriver: 1,
				fuelRefinery: 0,
				hydroponics: 0,
			},
			stockpile: { fuelKg: 0, supplies: 0, resources: { iron: 1000 }, flatPacked: {} },
			massDriverTarget: "Earth",
			massDriverResource: "iron",
		});
		const earth = makeColony("Earth"); // no mass driver
		state.colonies.set("Outpost", outpost);
		state.colonies.set("Earth", earth);

		tickColony(outpost, 1);
		expect(outpost.stockpile.resources.iron).toBe(1000); // no transfer
	});

	it("assembleFlatPack converts flat-pack to installation", () => {
		const colony = makeColony("Earth", {
			stockpile: { fuelKg: 0, supplies: 0, resources: {}, flatPacked: { "flat-mine": 2 } },
		});
		expect(assembleFlatPack(colony, "flat-mine")).toBe(true);
		expect(colony.installations.automatedMine).toBe(1);
		expect(colony.stockpile.flatPacked["flat-mine"]).toBe(1);
	});

	it("assembleFlatPack fails when no flat-packs", () => {
		const colony = makeColony("Earth");
		expect(assembleFlatPack(colony, "flat-mine")).toBe(false);
		expect(colony.installations.automatedMine).toBe(0);
	});
});

describe("computeSupplyDrain", () => {
	it("is proportional to population", () => {
		const a = computeSupplyDrain(1_000_000, 1, 1);
		const b = computeSupplyDrain(2_000_000, 1, 1);
		expect(b).toBeCloseTo(a * 2);
	});

	it("scales with supplyMultiplier", () => {
		const a = computeSupplyDrain(1_000_000, 1, 1);
		const b = computeSupplyDrain(1_000_000, 2, 1);
		expect(b).toBeCloseTo(a * 2);
	});

	it("scales with simDtDays", () => {
		const a = computeSupplyDrain(1_000_000, 1, 1);
		const b = computeSupplyDrain(1_000_000, 1, 10);
		expect(b).toBeCloseTo(a * 10);
	});

	it("matches formula: pop * 0.001 * multiplier * dt", () => {
		expect(computeSupplyDrain(500_000, 2, 3)).toBeCloseTo(500_000 * 0.001 * 2 * 3);
	});
});

describe("computeSupplyPenalty", () => {
	it("returns 1.0 when supplies cover 90+ days", () => {
		const drain = 10;
		expect(computeSupplyPenalty(900, drain)).toBe(1.0);
		expect(computeSupplyPenalty(1800, drain)).toBe(1.0);
	});

	it("returns 0.5 when supplies are zero", () => {
		expect(computeSupplyPenalty(0, 10)).toBe(0.5);
	});

	it("returns 1.0 when daily drain is zero", () => {
		expect(computeSupplyPenalty(0, 0)).toBe(1.0);
	});

	it("lerps between 0.5 and 1.0 based on days remaining", () => {
		const drain = 10;
		// 45 days = halfway between 0 and 90 → 0.75
		expect(computeSupplyPenalty(450, drain)).toBeCloseTo(0.75);
	});
});

describe("supply consumption integration", () => {
	beforeEach(() => {
		state.colonies.clear();
		state.bodyMeshes = [mockPlanet("Earth")];
		rebuildEntityMaps();
		state.notifications = [];
		resetColonyWarningState();
		state.supplyMultiplier = 1;
	});

	it("supplies decrease after tickColony", () => {
		const colony = makeColony("Earth", {
			population: 5_000_000_000,
			stockpile: { fuelKg: 0, supplies: 10_000, resources: {}, flatPacked: {} },
		});
		state.colonies.set("Earth", colony);
		tickColony(colony, 1);
		expect(colony.stockpile.supplies).toBeLessThan(10_000);
	});

	it("supplies floor at zero and do not go negative", () => {
		const colony = makeColony("Earth", {
			population: 5_000_000_000,
			stockpile: { fuelKg: 0, supplies: 0, resources: {}, flatPacked: {} },
		});
		state.colonies.set("Earth", colony);
		tickColony(colony, 10);
		expect(colony.stockpile.supplies).toBe(0);
	});

	it("colony with zero supplies has reduced quality vs well-supplied colony", () => {
		const depleted = makeColony("Earth", {
			population: 5_000_000_000,
			stockpile: { fuelKg: 0, supplies: 0, resources: {}, flatPacked: {} },
		});
		const stocked = makeColony("Earth", {
			population: 5_000_000_000,
			stockpile: { fuelKg: 0, supplies: 1_000_000, resources: {}, flatPacked: {} },
		});
		const depletedQ = computeColonyQualities(depleted);
		const stockedQ = computeColonyQualities(stocked);
		expect(depletedQ.mining).toBeLessThan(stockedQ.mining);
		expect(depletedQ.research).toBeLessThan(stockedQ.research);
		expect(depletedQ.construction).toBeLessThan(stockedQ.construction);
	});

	it("warns when supplies drop below 90 days remaining", () => {
		// 1M logistics-dependent residents, drain = 1000/day; 80 days of supplies = 80_000
		const colony = makeColony("Earth", {
			population: 5_000_000_000,
			stockpile: { fuelKg: 0, supplies: 80_000, resources: {}, flatPacked: {} },
		});
		state.colonies.set("Earth", colony);
		tickColony(colony, 1);
		const warning = state.notifications.find((n) => n.type === "colony-low-supplies");
		expect(warning).toBeDefined();
		expect(warning?.message).toContain("low supplies");
	});

	it("does not warn when supplies are above 90 days", () => {
		// 1M logistics-dependent residents, drain = 1000/day; 100 days = 100_000 supplies
		const colony = makeColony("Earth", {
			population: 5_000_000_000,
			stockpile: { fuelKg: 0, supplies: 100_000, resources: {}, flatPacked: {} },
		});
		state.colonies.set("Earth", colony);
		tickColony(colony, 1);
		const warning = state.notifications.find((n) => n.type === "colony-low-supplies");
		expect(warning).toBeUndefined();
	});
});

describe("Wave A1 macro economy", () => {
	beforeEach(() => {
		state.bodyMeshes = [mockPlanet("Earth")];
		rebuildEntityMaps();
		state.supplyMultiplier = 1;
		state.researchedTechs.clear();
		seedStartingColonies();
	});

	it("fixes Earth IDs and reserves four starter seams for the correct survey depths", () => {
		expect(getSolSystem().luminosity).toBe(1);
		expect(generateSystem(42).luminosity).toBeGreaterThan(0);
		expect(Object.keys(EARTH_QUANTITIES).every((id) => RESOURCES.some((r) => r.id === id))).toBe(
			true,
		);
		const earth = generateEarthDeposits();
		expect(earth.find((d) => d.resourceId === "silicon")?.quantity).toBe(60_000);
		for (const [name, type, id, minSurveyLevel] of [
			["Luna", "Moon", "palladium", 1],
			["Mars", "Planet", "caritene", 2],
			["Ceres", "Dwarf Planet", "heliate", 2],
			["Europa", "Moon", "nemorin", 3],
		] as const) {
			expect(earth.find((d) => d.resourceId === id)?.quantity).toBe(0);
			expect(generateDeposits(42, name, type, 1_000, { isSol: true })).toContainEqual(
				expect.objectContaining({ resourceId: id, minSurveyLevel, quantity: expect.any(Number) }),
			);
		}
	});

	it("holds both staffed and automated mines until each seam is surveyed", () => {
		const [colony] = getColony("Earth");
		const body = state.bodyMeshes[0] as PlanetEntry;
		if (!colony || !body.survey) throw new Error("Earth fixture missing");
		colony.installations.automatedMine = 2;
		body.survey.deposits = [
			{ resourceId: "iron", quantity: 100, mined: 0, accessibility: 1, minSurveyLevel: 1 },
			{ resourceId: "heliate", quantity: 100, mined: 0, accessibility: 0.4, minSurveyLevel: 2 },
		];
		tickColonies(1);
		expect(body.survey.deposits.map((d) => d.mined)).toEqual([0, 0]);
		body.survey.surveyLevel = 1;
		tickColonies(1);
		expect(body.survey.deposits[0].mined).toBeGreaterThan(20);
		expect(body.survey.deposits[1].mined).toBe(0);
		body.survey.surveyLevel = 2;
		tickColonies(1);
		expect(body.survey.deposits[1].mined).toBeGreaterThan(8);
		expect(colony.flow?.heliate).toEqual(body.survey.deposits[1].mined);
	});

	it("throttles BP to low inflow and conserves both minerals across fractional ticks", () => {
		const project = {
			totalBp: 10,
			progressBp: 0,
			consumed: {},
			resourceCost: { iron: 30, palladium: 12 },
		};
		const stock = { iron: 30, palladium: 0 };
		for (let day = 0; day < 30; day++) {
			stock.palladium += 0.4;
			const spend = spendMinerals(project, stock, 1);
			expect(spend.bp).toBeCloseTo(1 / 3);
			expect(stock.palladium).toBeGreaterThanOrEqual(0);
			expect(stock.iron).toBeGreaterThanOrEqual(0);
		}
		expect(project.progressBp).toBe(10);
		expect(stock.iron).toBeCloseTo(0, 9);
		expect(stock.palladium).toBeCloseTo(0, 9);
		expect(project.consumed).toEqual({
			iron: expect.closeTo(30, 9),
			palladium: expect.closeTo(12, 9),
		});
	});

	it("spends stock in yard, player factory, governor order and returns blocked BP", () => {
		const [colony] = getColony("Earth");
		if (!colony) throw new Error("Earth fixture missing");
		const { installations, stockpile } = colony;
		installations.mine = 0;
		const queued = addConstructionProject("Earth", "mine", 1, 100);
		const player = addProductionProject(colony, "flat-mine", 1, 100);
		if (!queued || !player) throw new Error("Factory jobs missing");
		queued.owner = "governor";
		const design = makeShipDesign(2500);
		const yard = {
			id: "yard-1",
			designId: design.id,
			shipName: "Hauler",
			totalBp: 50,
			progressBp: 0,
			paused: false,
			resourceCost: { iron: 100 },
			consumed: {},
		};
		state.shipDesigns.set(design.id, design);
		colony.shipbuildProjects.push(yard);
		stockpile.resources.iron = 1.4;
		tickColonies(1);
		expect(yard.progressBp).toBeCloseTo(0.7);
		expect(player.progressBp).toBe(0);
		expect(queued.progressBp).toBe(0);
		expect(getIndustryBottleneck(colony, player)).toContain("Waiting for Iron");
		pauseShipbuildProject(colony, yard.id);
		stockpile.resources.iron = 3;
		tickColonies(1);
		expect(player.progressBp).toBeCloseTo(1);
		expect(queued.progressBp).toBe(0);
		stockpile.resources.iron = 3;
		stockpile.resources.aluminum = 0;
		tickColonies(1);
		expect(player.progressBp).toBeCloseTo(1);
		expect(queued.progressBp).toBeCloseTo(1.2);
		expect(stockpile.resources.iron).toBeCloseTo(0);
	});

	it("ships one selected ore over distance without order-dependent double hops", () => {
		function run(names: string[]) {
			const bodies = ["Alpha", "Beta", "Gamma"].map((name, index) => {
				const body = mockPlanet(name);
				body.data.distance = 1 + index * 2;
				return body;
			});
			state.bodyMeshes = bodies;
			rebuildEntityMaps();
			state.colonies.clear();
			for (const name of names) {
				const colony = makeColony(name, { population: 0 });
				colony.installations.massDriver = 1;
				state.colonies.set(name, colony);
			}
			const [from] = getColony("Alpha");
			const [relay] = getColony("Beta");
			const [dest] = getColony("Gamma");
			if (!from || !relay || !dest) throw new Error("Driver fixtures missing");
			from.stockpile.resources = { iron: 1_000, copper: 50 };
			relay.stockpile.resources = { iron: 10 };
			expect(setMassDriverRoute(from, "Alpha", "iron")).toBe(false);
			expect(setMassDriverRoute(from, "Beta", "iron")).toBe(true);
			expect(setMassDriverRoute(relay, "Gamma", "iron")).toBe(true);
			tickColonies(1);
			return [from, relay, dest].map((c) => ({ stock: c.stockpile.resources, flow: c.flow }));
		}
		const forward = run(["Alpha", "Beta", "Gamma"]);
		expect(forward).toEqual([
			{ stock: { iron: 750, copper: 50 }, flow: { iron: -250 } },
			{ stock: { iron: 250 }, flow: { iron: 240 } },
			{ stock: { iron: 10 }, flow: { iron: 10 } },
		]);
		expect(run(["Gamma", "Beta", "Alpha"])).toEqual(forward);
	});

	it("starts Earth with about 240 days of supplies and stabilizes on a second Hydroponics build", () => {
		const [earth] = getColony("Earth");
		if (!earth) throw new Error("Earth fixture missing");
		expect(computeColonySupplies(earth, 1, { isHomeworld: true })).toEqual({
			consumption: 1025,
			production: 600,
			net: -425,
			deficit: 425,
			runway: 102_500 / 425,
		});
		expect(addConstructionProject("Earth", "hydroponics", 1, 100)).toBeNull();
		expect(addProductionProject(earth, "flat-hydroponics", 1, 100)).toBeNull();
		state.researchedTechs.add("basic-hydroponics");
		expect(addConstructionProject("Earth", "hydroponics", 1, 100)).not.toBeNull();
		for (let day = 0; day < 20; day++) tickColonies(1);
		expect(earth.installations.hydroponics).toBe(2);
		earth.stockpile.supplies = 0;
		tickColonies(1);
		expect(earth.stockpile.supplies).toBe(175);
		expect(computeColonySupplies(earth, 1, { isHomeworld: true })).toMatchObject({
			production: 1200,
			net: 175,
			runway: Infinity,
		});
		const body = mockPlanet("Mars", { survey: { surveyLevel: 1, deposits: [] } });
		const outpost = foundOutpost(body);
		if (!outpost) throw new Error("Could not found outpost");
		expect(computeColonySupplies(outpost, 1)).toMatchObject({
			consumption: 0,
			production: 0,
			runway: Infinity,
		});
	});
});

describe("ordered factory and research rates", () => {
	beforeEach(() => {
		state.bodyMeshes = [mockPlanet("Earth")];
		state.researchedTechs.clear();
		rebuildEntityMaps();
		seedStartingColonies();
	});

	it("shares ordered BP caps and blocked jobs between simulation and ETAs", () => {
		const colony = makeColony("Mars", {
			stockpile: {
				fuelKg: 0,
				supplies: 500_000,
				resources: { iron: 5000, copper: 5000, aluminum: 5000 },
				flatPacked: {},
			},
		});
		state.colonies.set(colony.bodyName, colony);
		addConstructionProject(colony.bodyName, "research-lab", 1, 100); // blocked: no silicon
		addConstructionProject(colony.bodyName, "mine", 1, 80);
		addProductionProject(colony, "flat-mine", 1, 70);
		const [blocked, mine] = colony.constructionProjects;
		const [production] = colony.productionProjects;
		const total = getColonyBuildPointsPerDay(colony);
		expect(getConstructionProjectEtaDays(colony, blocked)).toBeNull();
		expect(getConstructionProjectEtaDays(colony, mine)).toBeCloseTo(80 / (total * 0.8));
		expect(getProductionProjectEtaDays(colony, production)).toBeCloseTo(100 / (total * 0.2));
		tickColony(colony, 1);
		expect(blocked.progressBp).toBe(0);
		expect(mine.progressBp).toBeCloseTo(total * 0.8);
		expect(production.progressBp).toBeCloseTo(total * 0.2);
	});

	it("uses identical quality and specialty RP in progress and the UI snapshot", () => {
		const [colony] = getColony("Earth");
		if (!colony) throw new Error("Fixture colony missing");
		const [scientist] = getScientistsAtColony("Earth");
		scientist.primaryCategory = "survey";
		scientist.categoryBonuses.survey = 0.31;
		expect(queueResearchProjectForScientist(scientist.id, "survey-automation", 1).ok).toBe(true);
		const project = state.researchProjects.get("survey-automation");
		if (!project) throw new Error("Fixture project missing");
		const rate = computeProjectRpPerDay(colony, project);
		expect(rate).toBeGreaterThan(0);
		const snapshot = projectSnapshotFromActive(project);
		expect(snapshot.rpPerDay).toBe(rate);
		expect(snapshot.etaDay).toBeCloseTo(state.simTime.days + snapshot.totalRp / rate);
		tickColony(colony, 0.25);
		expect(project.progressRp).toBeCloseTo(rate * 0.25);
	});

	it("assigns atomically, releases labs on pause, and prevents double assignment on resume", () => {
		const [scientist] = getScientistsAtColony("Earth");
		expect(
			queueResearchProjectForScientist(scientist.id, "survey-automation", scientist.adminCap + 1).ok,
		).toBe(false);
		expect(scientist.activeProjectTechId).toBeNull();
		expect(scientist.projectQueue).toEqual([]);
		expect(queueResearchProjectForScientist(scientist.id, "survey-automation", 1).ok).toBe(true);
		const project = state.researchProjects.get("survey-automation");
		if (!project) throw new Error("Fixture project missing");
		project.progressRp = 12;
		expect(setResearchPaused(project.techId, true)).toBe(true);
		expect(scientist.assignedLabs).toBe(0);
		expect(project.assignedLabs).toBe(0);
		expect(queueResearchProjectForScientist(scientist.id, "mining-drills", 1).ok).toBe(true);
		expect(setResearchPaused(project.techId, false)).toBe(false);
		expect(project.paused).toBe(true);
		expect(scientist.activeProjectTechId).toBe("mining-drills");
		cancelResearchProject("mining-drills");
		expect(setResearchPaused(project.techId, false)).toBe(true);
		expect(project.progressRp).toBe(12);
		expect(scientist.assignedLabs).toBe(1);
	});

	it("rejects zero labs and preserves a busy scientist's allocation when queuing another project", () => {
		const [scientist] = getScientistsAtColony("Earth");
		scientist.adminCap = 3;
		const queue = (techId: string, labs: number) =>
			queueResearchProjectForScientist(scientist.id, techId, labs);
		expect(queue("survey-automation", 0)).toEqual({
			ok: false,
			message: "Assign at least one lab to queue a project.",
		});
		expect(scientist.projectQueue).toEqual([]);
		expect(state.researchProjects.has("survey-automation")).toBe(false);
		expect(queue("survey-automation", 2).ok).toBe(true);
		expect(queue("mining-drills", 0).ok).toBe(false);
		expect(queue("mining-drills", 1).ok).toBe(true);
		expect(scientist.projectQueue).toEqual(["mining-drills"]);
		expect(scientist.assignedLabs).toBe(2);
		expect(state.researchProjects.get("survey-automation")?.assignedLabs).toBe(2);
	});

	it("keeps a temporarily locked queued project until its prerequisite is available", () => {
		const [scientist] = getScientistsAtColony("Earth");
		const [colony] = getColony("Earth");
		if (!colony) throw new Error("Fixture colony missing");
		expect(queueResearchProjectForScientist(scientist.id, "advanced-telemetry", 1).ok).toBe(true);
		tickColony(colony, 1);
		expect(scientist.projectQueue).toEqual(["advanced-telemetry"]);
		state.researchedTechs.add("survey-automation");
		tickColony(colony, 1);
		expect(scientist.activeProjectTechId).toBe("advanced-telemetry");
		expect(scientist.projectQueue).toEqual([]);
	});
});
