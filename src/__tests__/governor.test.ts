import { beforeEach, describe, expect, it } from "vitest";
import {
	addConstructionProject,
	addProductionProject,
	computeColonyQualities,
	getColonyBuildPointsPerDay,
	getIndustryAllocations,
	rebuildProjectIndex,
	seedStartingColonies,
	tickColony,
} from "../core/colonies";
import { getColonyDailySupplyDrain } from "../core/colony-economy";
import { rebuildEntityMaps } from "../core/entities";
import { GameClock } from "../core/game-clock";
import { GOVERNOR_REVIEW_DAYS, governorDecide, previewGovernorDecision } from "../core/governor";
import { assignAdministrator } from "../core/personnel";
import { describeGovernorSiteImpact, getColonyEnvironment } from "../core/site-profiles";
import { state } from "../core/state";
import { getSolSystem } from "../data/sol-data";
import type { PlanetEntry } from "../types";

beforeEach(() => {
	state.simTime = new GameClock(0);
	state.masterRng = null;
	state.researchedTechs.clear();
	state.notifications = [];
	state.bodyMeshes = [
		{ data: getSolSystem().bodies.find((body) => body.name === "Earth"), mesh: {} } as PlanetEntry,
	];
	rebuildEntityMaps();
	seedStartingColonies();
});

function earthGovernor() {
	const colony = state.colonies.get("Earth");
	const [governor] = state.administrators.values();
	if (!colony || !governor) throw new Error("Missing Earth or governor");
	return { colony, governor };
}

describe("Colony governors", () => {
	it("halves environmental surcharge at high skill without discounting the underlying cost", () => {
		const { colony: earth, governor } = earthGovernor();
		const venusData = getSolSystem().bodies.find(({ name }) => name === "Venus");
		if (!venusData) throw new Error("Missing Venus");
		const venus: PlanetEntry = {
			...(state.bodyMeshes[0] as PlanetEntry),
			data: venusData,
			mesh: {} as PlanetEntry["mesh"],
		};
		state.bodyMeshes.push(venus);
		rebuildEntityMaps();
		const colony = {
			...structuredClone(earth),
			bodyName: "Venus",
			population: 350_000,
			habitability: 0.7,
		};
		colony.installations.school = 0;
		state.colonies.set("Venus", colony);
		const dailyDrain = () =>
			getColonyDailySupplyDrain(colony, state.supplyMultiplier, getColonyEnvironment(colony));
		const before = addConstructionProject("Venus", "mine", 1, 20);
		expect(before?.totalBp).toBe(120);
		expect(dailyDrain()).toBeCloseTo(1000);
		governor.colonyBodyName = "Venus";
		governor.skills = { construction: 0.5, logistics: 0.25, science: 0 };
		expect(describeGovernorSiteImpact(colony, governor)).toContain("upkeep 2× → 1.5× (-250/d)");
		expect(assignAdministrator("Venus", governor.id)).toBe(true);
		expect(dailyDrain()).toBeCloseTo(750);
		expect(addConstructionProject("Venus", "mine", 1, 20)?.totalBp).toBe(100);
		expect(before?.totalBp).toBe(120);
		expect(
			getColonyDailySupplyDrain({ ...colony, population: 0 }, 1, getColonyEnvironment(colony)),
		).toBe(0);
	});
	it("requires a vacant local appointment and bounds passive bonuses even with automation off", () => {
		const { colony, governor } = earthGovernor();
		governor.skills = { construction: 0.9, logistics: 0.1, science: 0.5 };
		const base = computeColonyQualities(colony);
		governor.colonyBodyName = "Mars";
		expect(assignAdministrator(colony.bodyName, governor.id)).toBe(false);
		governor.colonyBodyName = "Earth";
		expect(assignAdministrator(colony.bodyName, governor.id)).toBe(true);
		const quality = computeColonyQualities(colony);
		expect(colony.governorPolicy.enabled).toBe(false);
		expect(quality.governorBonuses).toEqual({ construction: 0.25, logistics: 0.1, science: 0.25 });
		expect(quality.construction).toBeCloseTo(base.construction * 1.25);
		expect(quality.shipbuilding).toBeCloseTo(base.shipbuilding * 1.25);
		expect(quality.refuel).toBeCloseTo(base.refuel * 1.1);
		expect(quality.mining).toBeCloseTo(base.mining * 1.1);
		expect(quality.research).toBeCloseTo(base.research * 1.25);
		expect(assignAdministrator(colony.bodyName, null)).toBe(true);
		expect(computeColonyQualities(colony)).toEqual(base);
	});

	it("returns deterministic dry-runs under explicit domains, workforce and cap constraints", () => {
		const { colony, governor } = earthGovernor();
		expect(assignAdministrator(colony.bodyName, governor.id)).toBe(true);
		colony.installations.school = 0;
		expect(previewGovernorDecision(colony, state)).toEqual({
			decision: null,
			reason: "Enable at least one Auto-Build domain.",
		});
		const policy = colony.governorPolicy;
		policy.domains.education = true;
		policy.allocationCapPct = 17;
		const before = structuredClone(colony);
		const preview = previewGovernorDecision(colony, state);
		expect(preview.decision).toMatchObject({
			installationType: "school",
			quantity: 1,
			allocationPct: 17,
		});
		expect(previewGovernorDecision(colony, state)).toEqual(preview);
		expect(governorDecide(colony, state)).toBeNull();
		expect(colony).toEqual(before);
		policy.enabled = true;
		expect(governorDecide(colony, state)).toEqual(preview.decision);
		colony.population = 1_000;
		expect(governorDecide(colony, state)).toBeNull();
	});

	it("explains the absence of shortages or an existing governor build", () => {
		const { colony, governor } = earthGovernor();
		expect(assignAdministrator(colony.bodyName, governor.id)).toBe(true);
		colony.governorPolicy.domains.mining = true;
		expect(previewGovernorDecision(colony, state)).toEqual({
			decision: null,
			reason: "No shortages in enabled domains.",
		});
		const job = addConstructionProject(colony.bodyName, "school", 1, 20);
		if (!job) throw new Error("Missing governor build");
		job.owner = "governor";
		expect(previewGovernorDecision(colony, state)).toEqual({
			decision: null,
			reason: "A governor job is already in progress.",
		});
	});

	it("queues at most one job after player industry, observes the cap, and leaves research untouched", () => {
		const { colony, governor } = earthGovernor();
		expect(assignAdministrator("Earth", governor.id)).toBe(true);
		colony.installations.fuelDepot = 0;
		const policy = colony.governorPolicy;
		policy.enabled = true;
		policy.domains.infrastructure = true;
		policy.allocationCapPct = 20;
		const research = {
			techId: "survey-automation",
			colonyBodyName: "Earth",
			leadScientistId: null,
			assignedLabs: 0,
			progressRp: 7,
			paused: true,
			queuedAt: 0,
			startedAt: null,
			difficulty: 1,
		};
		state.researchProjects.set(research.techId, research);
		rebuildProjectIndex();
		const beforeResearch = structuredClone(research);
		const player = addConstructionProject("Earth", "mine", 2, 35);
		const production = addProductionProject(colony, "flat-mine", 2, 60);
		if (!player || !production) throw new Error("Missing player projects");
		tickColony(colony, 1);
		const job = colony.constructionProjects[1];
		const bp = getColonyBuildPointsPerDay(colony);
		expect(job).toMatchObject({ installationId: "fuel-depot", owner: "governor", allocationPct: 20 });
		expect(getIndustryAllocations(colony).get(production.id)).toBeCloseTo(bp * 0.6);
		expect(getIndustryAllocations(colony).get(job.id)).toBeCloseTo(bp * 0.05);
		expect(job.progressBp).toBeCloseTo(bp * 0.05);
		expect(player).toMatchObject({ allocationPct: 35, paused: false, owner: "player" });
		expect(production).toMatchObject({ allocationPct: 60, paused: false });
		expect(state.researchProjects.get(research.techId)).toEqual(beforeResearch);
		expect(policy.log[0]).toMatchObject({
			action: "Queued Fuel Depot",
			reason: expect.stringContaining("refueling"),
		});
		const later = addConstructionProject("Earth", "storage", 1, 45);
		expect(colony.constructionProjects).toEqual([player, later, job]);
		state.simTime.advanceDays(GOVERNOR_REVIEW_DAYS);
		tickColony(colony, 1);
		expect(colony.constructionProjects.filter((entry) => entry.owner === "governor")).toEqual([job]);
		if (later) later.paused = true;
		production.paused = true;
		policy.allocationCapPct = 10;
		expect(getIndustryAllocations(colony).get(job.id)).toBeCloseTo(
			getColonyBuildPointsPerDay(colony) * 0.1,
		);
	});

	it("disabling leaves the queued job intact; its completion improves the relevant governor skill", () => {
		const { colony, governor } = earthGovernor();
		expect(assignAdministrator("Earth", governor.id)).toBe(true);
		colony.installations.school = 0;
		const policy = colony.governorPolicy;
		policy.domains.education = true;
		policy.enabled = true;
		tickColony(colony, 1);
		const [job] = colony.constructionProjects;
		const scienceBefore = governor.skills.science;
		expect(job).toMatchObject({ installationId: "school", owner: "governor" });
		policy.enabled = false;
		job.paused = true;
		const kept = structuredClone(job);
		state.simTime.advanceDays(GOVERNOR_REVIEW_DAYS);
		tickColony(colony, 1);
		expect(colony.constructionProjects).toEqual([kept]);
		expect(policy.log).toHaveLength(1);
		job.paused = false;
		job.progressBp = 79;
		tickColony(colony, 1);
		expect(colony.installations.school).toBe(1);
		expect(colony.constructionProjects).toEqual([]);
		expect(governor.skills.science).toBeCloseTo(scienceBefore + 0.01);
		expect(governor.experience).toBe(1);
	});
});
