import { beforeEach, describe, expect, it } from "vitest";
import {
	computeColonyWorkforce,
	computeProjectRpPerDay,
	getAcademyTraining,
	queueResearchProjectForScientist,
	RESEARCH_DEFS,
	rebuildProjectIndex,
	tickColonies,
	tickColony,
} from "../core/colonies";
import { incrementExperience, learnFromMalfunction } from "../core/commander";
import { getHullWearAge, tickShipSimulation } from "../core/commands";
import { rebuildEntityMaps } from "../core/entities";
import {
	addFleetShip,
	assignFleetCaptain,
	createFleet,
	getFleetCaptainCandidates,
} from "../core/fleets";
import { GameClock } from "../core/game-clock";
import { defaultGovernorPolicy } from "../core/governor";
import {
	assignAcademyInstructor,
	assignAdministrator,
	assignCaptain,
	describeCommandCandidate,
	getAcademyInstructor,
	getAdministratorCandidates,
	getAutoFillCaptain,
	getCaptainCandidates,
	getColonyAdministrator,
	getFreeResearchLabs,
	getPersonnelVacancies,
	getScientistsAtColony,
	recordResearchCompletion,
	seedPersonnel,
	setAcademyTrack,
	setScientistLabs,
} from "../core/personnel";
import {
	EARTH_MASS_KG,
	getSurveyDuration,
	resolveCommander,
	resolveShipPhysics,
} from "../core/ship-utils";
import { state } from "../core/state";
import {
	commitTransferSim,
	completeTransferSim,
	estimateShipLeg,
	initiateTransfer,
} from "../core/transfers";
import { seededRandom } from "../core/utils";
import { getSolSystem } from "../data/sol-data";
import type { AcademyTrack, ColonyState, PlanetEntry, ShipEntry } from "../types";
import { projectSnapshotFromActive } from "../ui/research-viewer";

function makeColony(bodyName: string): ColonyState {
	return {
		bodyName,
		name: bodyName,
		population: 10_000_000,
		habitability: 1,
		installations: {
			constructionFactory: 0,
			repairYard: 0,
			fuelDepot: 0,
			mine: 0,
			lab: 4,
			school: 0,
			academy: 1,
			storage: 0,
			shipyard: 0,
			automatedMine: 0,
			massDriver: 0,
			fuelRefinery: 0,
			hydroponics: 0,
		},
		stockpile: { fuelKg: 0, supplies: 1_000_000_000, resources: {}, flatPacked: {} },
		massDriverTarget: null,
		massDriverResource: null,
		academyProgress: 0,
		instructorId: null,
		instructorFocus: null,
		governorId: null,
		governorPolicy: defaultGovernorPolicy(),
		academyTrack: "science",
		researchPoints: 0,
		constructionProjects: [],
		productionProjects: [],
		shipbuildProjects: [],
	};
}

function makeShip(name: string): ShipEntry {
	return {
		id: name,
		data: { name, type: "Ship", distance: 1 },
		isShip: true,
		designId: null,
		hostPlanetName: "Earth",
		shipState: "orbiting",
		stationTarget: null,
		captainId: null,
		passengers: [],
		engineId: "conventional",
		dryMassKg: 5000,
		fuelKg: 50_000,
		fuelCapacityKg: 50_000,
		crew: { count: 10, morale: 100, lastShoreLeave: 0, deploymentLimit: 180 },
		maintenance: {
			hullIntegrity: 100,
			supplies: 100,
			maxSupplies: 100,
			age: 0,
			totalAge: 0,
			lastRefitAge: 0,
		},
		action: { type: null },
		commandTree: { entries: [] },
		surveyPlan: null,
	} as unknown as ShipEntry;
}

function makeBody(name: string, x: number): PlanetEntry {
	return {
		data: { name, type: "Planet", distance: 1 + x / 1000 },
		mesh: { position: { x, y: 0, z: 0 } },
		isMoon: false,
	} as unknown as PlanetEntry;
}

beforeEach(() => {
	state.colonies = new Map([
		["Earth", makeColony("Earth")],
		["Mars", makeColony("Mars")],
	]);
	state.bodyMeshes = [makeBody("Earth", 10), makeBody("Mars", 30)];
	rebuildEntityMaps();
	state.scientists.clear();
	state.officers.clear();
	state.administrators.clear();
	state.researchProjects.clear();
	state.researchedTechs.clear();
	rebuildProjectIndex();
	state.masterRng = seededRandom(350);
	state.personnelRngDraws = 0;
	state.idCounters = {
		design: 0,
		project: 0,
		ship: 0,
		scientist: 0,
		officer: 0,
		administrator: 0,
		fleet: 0,
		"fleet-order": 0,
		notification: 0,
		command: 0,
	};
	state.simTime = new GameClock(0);
});

function earth(): ColonyState {
	const colony = state.colonies.get("Earth");
	if (!colony) throw new Error("Missing Earth test colony");
	return colony;
}

function starters() {
	seedPersonnel("Earth", 5, true);
	const officers = [...state.officers.values()];
	return {
		commodore: officers[0],
		officer: officers[1],
		administrator: [...state.administrators.values()][0],
	};
}

describe("education and training", () => {
	it("makes schools improve graduate skill and speed with diminishing returns, staffing and supply upkeep", () => {
		const colony = earth();
		const original = getAcademyTraining(colony);
		const workers = computeColonyWorkforce(colony).usedWorkers;
		colony.installations.school = 1;
		const one = getAcademyTraining(colony);
		colony.installations.school = 2;
		const two = getAcademyTraining(colony);
		expect(one.schoolBonus).toBeCloseTo(0.3);
		expect(two.schoolBonus - one.schoolBonus).toBeLessThan(one.schoolBonus);
		expect(one.daysRemaining).toBeLessThan(original.daysRemaining ?? 0);
		expect(computeColonyWorkforce(colony).usedWorkers - workers).toBe(50_000);
		const supplies = colony.stockpile.supplies;
		tickColony(colony, 1);
		expect(supplies - colony.stockpile.supplies).toBe(50);
		const graduateWithSchools = (schools: number) => {
			state.masterRng = seededRandom(350);
			colony.installations.school = schools;
			colony.academyProgress = 0.99;
			tickColony(colony, 11);
			const scientist = [...state.scientists.values()].at(-1);
			if (!scientist) throw new Error("No scientist graduated");
			return scientist.categoryBonuses[scientist.primaryCategory];
		};
		expect(graduateWithSchools(1)).toBeGreaterThan(graduateWithSchools(0));
		colony.population = 1;
		expect(getAcademyTraining(colony).daysRemaining).toBeNull();
	});

	it.each([
		["science", "scientists"],
		["naval", "officers"],
		["administration", "administrators"],
	] as const)("graduates the %s track through the shared colony tick", (track: AcademyTrack, pool) => {
		const colony = earth();
		setAcademyTrack(colony, track);
		colony.academyProgress = 0.9;
		state.simTime.advanceDays(101);
		tickColonies(101);
		const [graduate] = state[pool].values();
		expect(state[pool].size).toBe(1);
		expect(state.officers.size + state.scientists.size + state.administrators.size).toBe(1);
		expect(colony.academyProgress).toBeCloseTo(0.001);
		expect(graduate).toMatchObject({ colonyBodyName: "Earth", experience: 0, graduatedDay: 101 });
		expect(graduate.history[0].text).toContain("Graduated");
	});

	it("counts academy slots once and grants shipyard and repair-yard synergy only to Naval", () => {
		const colony = earth();
		const one = getAcademyTraining(colony);
		colony.installations.academy = 3;
		const three = getAcademyTraining(colony);
		expect(three.quality).toBe(one.quality);
		expect(three.daysRemaining).toBeCloseTo((one.daysRemaining ?? 0) / 3);
		colony.installations.shipyard = 1;
		colony.installations.repairYard = 2;
		expect(getAcademyTraining(colony).quality).toBe(one.quality);
		setAcademyTrack(colony, "naval");
		const naval = getAcademyTraining(colony);
		expect(naval.navalBonus).toBeGreaterThan(0);
		expect(naval.quality).toBeGreaterThan(three.quality);
	});

	it("integrates the same progress over large and small ticks as supplies run out", () => {
		const colony = earth();
		const supplies = 95 * colony.population * 0.001;
		colony.stockpile.supplies = supplies;
		tickColony(colony, 100);
		const largeTick = colony.academyProgress;
		colony.academyProgress = 0;
		colony.stockpile.supplies = supplies;
		for (let i = 0; i < 100; i++) tickColony(colony, 1);
		expect(colony.academyProgress).toBeCloseTo(largeTick, 12);
	});
});

describe("harsh-world specialists and instructors", () => {
	it("trains slower with extra supplies but graduates higher-skilled Hardened officers", () => {
		const comfortable = earth();
		const harsh = makeColony("Salusa Secundus");
		harsh.habitability = 0.35;
		state.colonies.set(harsh.bodyName, harsh);
		state.masterRng = () => 0.5;
		setAcademyTrack(comfortable, "naval");
		setAcademyTrack(harsh, "naval");
		const training = getAcademyTraining(harsh);
		expect(training.harsh).toMatchObject({ rate: 0.75, skill: 0.08 });
		expect(training.harsh.extraSuppliesPerAcademy).toBeGreaterThan(0);
		tickColonies(100);
		expect(comfortable.academyProgress).toBeCloseTo(0.1);
		expect(harsh.academyProgress).toBeCloseTo(0.075);
		comfortable.academyProgress = harsh.academyProgress = 0.99;
		tickColonies(20);
		const [earthGrad, harshGrad] = state.officers.values();
		expect(earthGrad.traits).not.toContain("Hardened");
		expect(harshGrad.traits).toContain("Hardened");
		expect(harshGrad.skills.leadership - earthGrad.skills.leadership).toBeCloseTo(0.08);
	});

	it("reserves an exclusive instructor billet and teaches the chosen focus at Naval graduation", () => {
		const colony = earth();
		const { commodore, officer } = starters();
		const ship = makeShip("Explorer");
		state.bodyMeshes.push(ship);
		rebuildEntityMaps();
		const fleet = createFleet("Training Fleet");
		if (!fleet) throw new Error("No fleet");
		addFleetShip(fleet, ship);
		expect(assignCaptain(ship, officer.id)).toBe(true);
		expect(assignAcademyInstructor(colony, officer.id)).toBe(false);
		expect(assignAcademyInstructor(colony, commodore.id)).toBe(true);
		expect(getAcademyInstructor(colony)).toBe(commodore);
		expect(colony.instructorFocus).toBe("leadership");
		expect(getCaptainCandidates(ship, true)).not.toContain(commodore);
		expect(getFleetCaptainCandidates(fleet, true)).not.toContain(commodore);
		expect(assignCaptain(ship, commodore.id, true)).toBe(false);
		expect(assignFleetCaptain(fleet, commodore.id, true)).toBe(false);
		expect(assignAcademyInstructor(colony, commodore.id, "engineering")).toBe(true);
		setAcademyTrack(colony, "naval");
		state.masterRng = () => 0.5;
		colony.academyProgress = 0.99;
		tickColony(colony, 20);
		const grad = [...state.officers.values()].at(-1);
		expect(grad?.skills.engineering).toBeCloseTo(0.125 + 0.3 * commodore.skills.engineering);
		expect(grad?.skills.leadership).toBeCloseTo(0.125);
		expect(grad?.history.map(({ text }) => text)).toContain(
			`Trained under ${commodore.name} (engineering)`,
		);
		expect(assignAcademyInstructor(colony, null)).toBe(true);
		expect(commodore.assignment).toBeNull();
		expect(assignFleetCaptain(fleet, commodore.id)).toBe(true);
	});

	it("moves command between local ships or fleets without leaving an officer assigned twice", () => {
		const { commodore } = starters();
		const origin = makeShip("Origin");
		const target = makeShip("Target");
		state.bodyMeshes.push(origin, target);
		rebuildEntityMaps();
		const fleet = createFleet("Fleet Exchange");
		if (!fleet) throw new Error("No fleet");
		addFleetShip(fleet, target);
		expect(assignCaptain(origin, commodore.id)).toBe(true);
		expect(getFleetCaptainCandidates(fleet, true)).toContain(commodore);
		expect(assignFleetCaptain(fleet, commodore.id, true)).toBe(true);
		expect(origin.captainId).toBeNull();
		expect(assignCaptain(target, commodore.id, true)).toBe(true);
		expect(fleet.captainId).toBeNull();
		expect(commodore.assignment).toEqual({ kind: "ship", shipName: "Target" });
	});

	it("uses the same cryo project rate and scientist synergy in the sim and Research Viewer", () => {
		const jupiter = getSolSystem().bodies.find(({ name }) => name === "Jupiter");
		const europa = jupiter?.moons.find(({ name }) => name === "Europa");
		if (!jupiter || !europa) throw new Error("Missing Europa");
		const parent = { ...makeBody(jupiter.name, 50), data: jupiter };
		state.bodyMeshes.push(parent, {
			...makeBody(europa.name, 51),
			data: { ...europa, type: "Moon", moons: [] },
			isMoon: true,
			parentMesh: parent.mesh,
		});
		rebuildEntityMaps();
		const colony = makeColony("Europa");
		colony.habitability = 0.35;
		state.colonies.set(colony.bodyName, colony);
		seedPersonnel(colony.bodyName, 1, false);
		const [scientist] = state.scientists.values();
		scientist.primaryCategory = "industry";
		scientist.categoryBonuses = {};
		expect(queueResearchProjectForScientist(scientist.id, "survey-automation", 1).ok).toBe(true);
		const project = state.researchProjects.get("survey-automation");
		if (!project) throw new Error("No active project");
		const base = computeProjectRpPerDay(colony, project);
		expect(base).toBeCloseTo(5 * 1.3 * 1.25);
		scientist.primaryCategory = "survey";
		const rpPerDay = computeProjectRpPerDay(colony, project);
		expect(rpPerDay).toBeCloseTo(base * 1.2);
		expect(projectSnapshotFromActive(project).rpPerDay).toBeCloseTo(rpPerDay);
		tickColony(colony, 1);
		expect(project.progressRp).toBeCloseTo(rpPerDay);
	});
});

describe("personnel assignments and skills", () => {
	it("seeds command staff and preserves captain traits and service on reassignment", () => {
		const { commodore, officer } = starters();
		const alpha = makeShip("Alpha");
		const beta = makeShip("Beta");
		const distant = makeShip("Distant");
		distant.hostPlanetName = "Mars";
		state.bodyMeshes.push(alpha, beta, distant);
		rebuildEntityMaps();
		expect(state.scientists.size).toBe(5);
		expect(state.administrators.size).toBe(1);
		expect(state.officers.size).toBe(3);
		expect(commodore.rank).toBe("commodore");
		expect(getPersonnelVacancies().ships).toHaveLength(3);
		expect(getCaptainCandidates(alpha).map(({ id }) => id)).toContain(officer.id);
		expect(resolveCommander(alpha, state)).toEqual({
			caution: 0.3,
			initiative: 0.3,
			experience: 0,
			skills: { navigation: 0, survey: 0, engineering: 0, leadership: 0 },
		});
		expect(assignCaptain(distant, officer.id)).toBe(false);
		expect(assignCaptain(alpha, officer.id)).toBe(true);
		expect(assignCaptain(beta, officer.id)).toBe(false);
		expect(getCaptainCandidates(beta)).not.toContain(officer);
		const initiative = officer.initiative;
		const caution = officer.caution;
		officer.experience = 29;
		incrementExperience(alpha);
		learnFromMalfunction(alpha);
		expect(officer.caution).toBeGreaterThan(caution);
		expect(officer.rank).toBe("commodore");
		expect(assignCaptain(alpha, null)).toBe(true);
		expect(assignCaptain(beta, officer.id)).toBe(true);
		expect(resolveCommander(beta)).toBe(officer);
		expect(officer.initiative).toBe(initiative);
		expect(officer.experience).toBe(30);
		commitTransferSim(beta, 5, "Mars");
		expect(officer.colonyBodyName).toBeNull();
		expect(assignCaptain(beta, null)).toBe(false);
		completeTransferSim(beta);
		expect(officer.colonyBodyName).toBe("Mars");
		expect(assignCaptain(beta, null)).toBe(true);
		expect(assignCaptain(alpha, officer.id)).toBe(false);
		expect(resolveCommander(beta).experience).toBe(0);
	});

	it("auto-fills with a non-Commodore but leaves the higher-ranked officer eligible for manual appointment", () => {
		const { commodore, officer } = starters();
		const ship = makeShip("Alpha");
		commodore.skills = { leadership: 0.5, survey: 0.5, engineering: 0.5, navigation: 0.5 };
		expect(getCaptainCandidates(ship)[0]).toBe(commodore);
		expect(getAutoFillCaptain(ship)?.rank).toBe("captain");
		expect(assignCaptain(ship, commodore.id)).toBe(true);
		officer.skills = { survey: 0.14, navigation: 0.09, engineering: 0.03, leadership: 0.02 };
		officer.caution = 0.2;
		expect(describeCommandCandidate(officer)).toContain("Capt · Survey +14%, Nav +9% · Bold");
		officer.caution = 0.7;
		expect(describeCommandCandidate(officer)).toContain("Cautious");
	});

	it("only fills an administrator vacancy with someone local and unassigned", () => {
		const { administrator } = starters();
		expect(getAdministratorCandidates("Earth")).toEqual([administrator]);
		expect(assignAdministrator("Mars", administrator.id)).toBe(false);
		expect(assignAdministrator("Earth", administrator.id)).toBe(true);
		expect(getColonyAdministrator("Earth")).toBe(administrator);
		expect(getAdministratorCandidates("Earth")).toEqual([]);
		expect(getPersonnelVacancies().colonies.map(({ bodyName }) => bodyName)).toEqual(["Mars"]);
		expect(assignAdministrator("Mars", administrator.id)).toBe(false);
		expect(assignAdministrator("Earth", null)).toBe(true);
		expect(administrator.assignment).toBeNull();
	});

	it("applies survey and navigation through the shared duration, physics and transfer planner", () => {
		const { officer } = starters();
		const ship = makeShip("Test Ship");
		const mars = state.bodyMeshes[1];
		const actingDays = getSurveyDuration(EARTH_MASS_KG, ship, 1);
		const actingLeg = estimateShipLeg(ship, mars);
		expect(actingLeg).not.toBeNull();
		expect(assignCaptain(ship, officer.id)).toBe(true);
		expect(getSurveyDuration(EARTH_MASS_KG, ship, 1)).toBe(
			Math.ceil(actingDays / (1 + officer.skills.survey)),
		);
		expect(resolveShipPhysics(ship).fuelMod).toBeCloseTo(1 - officer.skills.navigation);
		const skilledLeg = estimateShipLeg(ship, mars);
		if (!actingLeg || !skilledLeg) throw new Error("Expected both transfers to be affordable");
		expect(skilledLeg.totalFuelKg).toBeLessThan(actingLeg.totalFuelKg);
		expect(initiateTransfer(ship, mars)).toBe(true);
		expect(ship.transferTimeDays).toBe(skilledLeg.transferDays);
		expect(ship.transferFuelTotal).toBe(skilledLeg.totalFuelKg);
		const fuel = ship.fuelKg;
		tickShipSimulation(ship, skilledLeg.transferDays / 2, skilledLeg.transferDays / 2);
		expect(fuel - ship.fuelKg).toBeCloseTo(skilledLeg.totalFuelKg / 2);
	});

	it("reduces actual hull wear and the chance of a malfunction through engineering", () => {
		const { officer } = starters();
		const acting = makeShip("AA");
		const trained = makeShip("AA");
		officer.skills = { navigation: 0, survey: 0, engineering: 0.5, leadership: 0 };
		officer.experience = 0;
		expect(assignCaptain(trained, officer.id)).toBe(true);
		for (const ship of [acting, trained]) {
			commitTransferSim(ship, 60, "Mars");
			// Identical deterministic rolls: the first is between the two failure rates.
			tickShipSimulation(ship, 30, 30);
		}
		expect(acting.maintenance.supplies).toBeLessThan(100);
		expect(trained.maintenance.supplies).toBe(100);
		expect(getHullWearAge(trained)).toBe(15);
		expect(getHullWearAge(acting)).toBe(30);
		for (const ship of [acting, trained]) {
			completeTransferSim(ship);
			ship.maintenance.hullIntegrity = 100;
			tickShipSimulation(ship, 365, 395);
		}
		expect(trained.maintenance.totalAge).toBe(acting.maintenance.totalAge);
		expect(trained.maintenance.hullIntegrity).toBeGreaterThan(acting.maintenance.hullIntegrity);
	});

	it("uses leadership to slow crew morale decay", () => {
		const { officer } = starters();
		const acting = makeShip("Acting");
		const trained = makeShip("Trained");
		officer.skills.leadership = 0.25;
		expect(assignCaptain(trained, officer.id)).toBe(true);
		for (const ship of [acting, trained]) {
			ship.hostPlanetName = "Away";
			tickShipSimulation(ship, 360, 360);
		}
		expect(trained.crew.morale).toBeGreaterThan(acting.crew.morale);
		expect(trained.crew.lastShoreLeave).toBe(acting.crew.lastShoreLeave);
	});
});

it("grows lab cap after completed research, caps specialties at 50%, and enforces local slots", () => {
	starters();
	const colony = earth();
	const [scientist, other] = getScientistsAtColony("Earth");
	scientist.baseAdminCap = 5;
	scientist.adminCap = 5;
	const tech = RESEARCH_DEFS.find((def) => def.id === "survey-automation");
	if (!tech) throw new Error("Missing research definition");
	scientist.completedProjects = ["prior-tech-1", "prior-tech-2"];
	scientist.categoryBonuses[tech.category] = 0.499;
	expect(queueResearchProjectForScientist(scientist.id, tech.id, 3).ok).toBe(true);
	expect(getFreeResearchLabs(colony)).toBe(1);
	expect(setScientistLabs(other.id, 2)).toBe(false);
	const project = state.researchProjects.get(tech.id);
	if (!project) throw new Error("Missing active research");
	project.progressRp = tech.rpCost - 0.001;
	tickColony(colony, 1);
	expect(scientist.completedProjects).toContain(tech.id);
	expect(scientist.experience).toBeGreaterThan(0);
	expect(scientist.categoryBonuses[tech.category]).toBe(0.5);
	expect(scientist.adminCap).toBe(6);
	for (let i = 0; i < 25; i++) recordResearchCompletion(scientist, `test-${i}`, `Test ${i}`);
	expect(scientist.adminCap).toBe(8);
	expect(scientist.history).toHaveLength(20);
	colony.installations.lab = 20;
	expect(setScientistLabs(scientist.id, 9)).toBe(false);
	expect(setScientistLabs(scientist.id, 8)).toBe(true);
});
