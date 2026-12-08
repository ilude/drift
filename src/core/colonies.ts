import { findResearch, type ResearchDefinition } from "../data/research";
import { allocateCapacity } from "../math/capacity-allocation";
import { DIST_SCALE } from "../math/orbit";
import { evaluateDesign, SHIPBUILD_KG_PER_BP } from "../math/ship-design-calc";
import type {
	BodyEntry,
	ColonyConstructionProject,
	ColonyInstallationId,
	ColonyInstallations,
	ColonyProductionProject,
	ColonyQualities,
	ColonyResearchProject,
	ColonyShipbuildProject,
	ColonyState,
	GameLogCategory,
	PlanetEntry,
	Result,
	SavedStateData,
	ScientistState,
	ShipDesign,
	ShipEntry,
} from "../types";
import { isPlanetEntry, isSurveyable } from "../types";
import {
	type ConstructionDefinition,
	canAffordConstruction,
	computeColonyWorkforce,
	getColonyDailySupplyDrain,
	getConstructionDef,
	INSTALLATION_KEYS,
} from "./colony-economy";
import { findAsteroidEntity, findBody } from "./entities";
import {
	defaultGovernorPolicy,
	GOVERNOR_LOG_LIMIT,
	GOVERNOR_REVIEW_DAYS,
	getGovernor,
	getGovernorBonuses,
	governorDecide,
	governorSkillFor,
} from "./governor";
import { addCoalescedNotification } from "./notifications";
import {
	canAssignLabs,
	computeAcademyProgress,
	getScientistsAtColony,
	recordResearchCompletion,
	seedCommandStaff,
	seedPersonnel,
	setScientistLabs,
	tickAcademyTraining,
} from "./personnel";
import { err, ok } from "./result";
import { simTimeToDate, state } from "./state";

export { RESEARCH_DEFS } from "../data/research";
export {
	CONSTRUCTION_DEFS,
	canAffordConstruction,
	computeColonyWorkforce,
	computeSupplyDrain,
} from "./colony-economy";

const BASE_STORAGE_CAPACITY = 100_000;
const STORAGE_CAPACITY_PER_INSTALLATION = 50_000;
const BASE_SERVICE_QUALITY = 0.5;
const BASE_MINING_RATE = 10;
const BASE_RESEARCH_RATE = 5;
const BASE_CONSTRUCTION_BP_RATE = 2;
const CATEGORY_GROWTH_RATE = 0.0015;

export function computeSupplyPenalty(supplies: number, dailyDrain: number): number {
	if (dailyDrain <= 0) return 1.0;
	const daysRemaining = supplies / dailyDrain;
	if (daysRemaining >= 90) return 1.0;
	if (daysRemaining <= 0) return 0.5;
	return 0.5 + 0.5 * (daysRemaining / 90);
}

// Per-colony project index — eliminates O(C×P) scan in tickResearch / checkColonyWarnings.
const _projectsByColony = new Map<string, Set<ColonyResearchProject>>();

function _indexAdd(project: ColonyResearchProject): void {
	let set = _projectsByColony.get(project.colonyBodyName);
	if (!set) {
		set = new Set();
		_projectsByColony.set(project.colonyBodyName, set);
	}
	set.add(project);
}

function _indexRemove(project: ColonyResearchProject): void {
	_projectsByColony.get(project.colonyBodyName)?.delete(project);
}

export function rebuildProjectIndex(): void {
	_projectsByColony.clear();
	for (const project of state.researchProjects.values()) {
		_indexAdd(project);
	}
}

export function getProjectsForColony(bodyName: string): Set<ColonyResearchProject> {
	return _projectsByColony.get(bodyName) ?? new Set();
}

interface ProductionDefinition {
	id: string;
	name: string;
	bpCost: number;
	description: string;
	resourceCost?: Record<string, number>;
}

export const PRODUCTION_DEFS: readonly ProductionDefinition[] = [
	{
		id: "flat-mine",
		name: "Automated Mine (flat-packed)",
		bpCost: 100,
		description: "Flat-packed automated mine for deployment at remote bodies.",
		resourceCost: { iron: 300, copper: 100, aluminum: 50 },
	},
	{
		id: "flat-mass-driver",
		name: "Mass Driver (flat-packed)",
		bpCost: 150,
		description: "Flat-packed mass driver for launching resources to other colonies.",
		resourceCost: { iron: 500, copper: 200, aluminum: 100, silicon: 50 },
	},
	{
		id: "flat-fuel-depot",
		name: "Fuel Depot (flat-packed)",
		bpCost: 80,
		description: "Flat-packed fuel depot for remote refueling.",
		resourceCost: { iron: 300, copper: 100, aluminum: 50 },
	},
];

function bodyDistanceAU(body: BodyEntry): number {
	if (body.data.distance > 0 && !body.isMoon) return body.data.distance;
	const { x, y, z } = body.mesh.position;
	return (Math.hypot(x, y, z) / DIST_SCALE) ** 2;
}

function clampBonus(value: number): number {
	return Math.max(0, Math.min(0.5, value));
}

function getScientistMultiplier(scientist: ScientistState, category: string): number {
	return 1 + clampBonus(scientist.categoryBonuses[category] ?? 0);
}

function ensureExperienceKey(scientist: ScientistState, category: string): void {
	if (scientist.experienceByCategory[category] === undefined)
		scientist.experienceByCategory[category] = 0;
	if (scientist.categoryBonuses[category] === undefined) scientist.categoryBonuses[category] = 0;
}

function pushGameLog(
	category: GameLogCategory,
	message: string,
	meta?: Record<string, string | number | boolean | null>,
): void {
	state.gameLog.push({
		id: state.gameLog.length + 1,
		category,
		simTime: state.simTime.days,
		message,
		meta,
	});
}

function formatSimDate(simDay: number): string {
	return simTimeToDate(simDay).toISOString().slice(0, 10);
}

export function getColony(bodyName: string): Result<ColonyState> {
	const colony = state.colonies.get(bodyName);
	return colony ? ok(colony) : err();
}

export function hasColony(bodyName: string): boolean {
	return state.colonies.has(bodyName) || (state.colonies.size === 0 && bodyName === "Earth");
}

function getHabitabilityForBody(entry: PlanetEntry): number {
	if (entry.data.type === "Moon" || entry.data.type === "Dwarf Planet") return 0.35;
	if (entry.data.type === "Centaur") return 0.2;
	if (entry.data.type === "Planet") {
		switch (entry.data._category) {
			case "gasGiant":
			case "iceGiant":
				return 0;
			case "subNeptune":
				return 0.25;
			default:
				return entry.data.name === "Earth" ? 1 : 0.7;
		}
	}
	return 0.25;
}

function createColony(
	bodyName: string,
	name: string,
	population: number,
	installations: ColonyInstallations,
	stockpile?: Partial<ColonyState["stockpile"]>,
): ColonyState {
	const [body] = findBody(bodyName);
	const habitability = body && isPlanetEntry(body) ? getHabitabilityForBody(body) : 0.5;
	return {
		bodyName,
		name,
		population,
		habitability,
		installations,
		stockpile: {
			fuelKg: stockpile?.fuelKg ?? 0,
			supplies: stockpile?.supplies ?? 0,
			resources: { ...(stockpile?.resources ?? {}) },
			flatPacked: {},
		},
		researchPoints: 0,
		constructionProjects: [],
		productionProjects: [],
		shipbuildProjects: [],
		massDriverTarget: null,
		academyTrack: "science",
		academyProgress: 0,
		governorId: null,
		governorPolicy: defaultGovernorPolicy(),
	};
}

export function seedStartingColonies(): void {
	state.colonies.clear();
	state.scientists.clear();
	state.officers.clear();
	state.administrators.clear();
	state.researchProjects.clear();
	rebuildProjectIndex();
	state.gameLog = [];

	const [earth] = findBody("Earth");
	if (earth && isPlanetEntry(earth)) {
		state.colonies.set(
			earth.data.name,
			createColony(
				earth.data.name,
				"Earth Colony",
				5_000_000_000,
				{
					constructionFactory: 4,
					repairYard: 4,
					fuelDepot: 4,
					mine: 2,
					lab: 4,
					school: 1,
					academy: 1,
					storage: 6,
					shipyard: 1,
					automatedMine: 0,
					massDriver: 0,
					fuelRefinery: 1,
				},
				{
					fuelKg: 2_000_000,
					supplies: 500_000_000,
					resources: {
						iron: 15_000,
						aluminum: 8_000,
						copper: 4_000,
						silicon: 3_000,
						methane: 10_000,
					},
				},
			),
		);
		seedPersonnel(earth.data.name, 5, true);
		return;
	}

	const fallback = state.bodyMeshes.find(
		(entry) =>
			isPlanetEntry(entry) &&
			entry.data.type !== "Star" &&
			entry.data._category !== "gasGiant" &&
			entry.data._category !== "iceGiant",
	);
	if (!fallback || !isPlanetEntry(fallback)) return;

	state.colonies.set(
		fallback.data.name,
		createColony(
			fallback.data.name,
			`${fallback.data.name} Outpost`,
			250_000,
			{
				constructionFactory: 1,
				repairYard: 1,
				fuelDepot: 1,
				mine: 1,
				lab: 1,
				school: 0,
				academy: 0,
				storage: 2,
				shipyard: 0,
				automatedMine: 0,
				massDriver: 0,
				fuelRefinery: 0,
			},
			{ fuelKg: 100_000, supplies: 2_000 },
		),
	);
	seedPersonnel(fallback.data.name, 2, false);
}

export function seedMissingStartingCommandStaff(saved: SavedStateData): void {
	const officers = saved.officers === undefined && state.officers.size === 0;
	const administrator = saved.administrators === undefined && state.administrators.size === 0;
	if (!officers && !administrator) return;
	const firstColony = state.colonies.values().next().value;
	if (firstColony) seedCommandStaff(firstColony.bodyName, officers, administrator);
}

function getScientist(scientistId: string): Result<ScientistState> {
	const scientist = state.scientists.get(scientistId);
	return scientist ? ok(scientist) : err();
}

function getResearchDef(techId: string): Result<ResearchDefinition> {
	const def = findResearch(techId);
	return def ? ok(def) : err();
}

function getProject(techId: string): Result<ColonyResearchProject> {
	const project = state.researchProjects.get(techId);
	return project ? ok(project) : err();
}

function canStartProject(scientist: ScientistState, techId: string): boolean {
	if (state.researchedTechs.has(techId)) return false;
	const [def, found] = getResearchDef(techId);
	if (!found) return false;
	for (const prereq of def.prerequisites) {
		if (!state.researchedTechs.has(prereq)) return false;
	}
	if (!canAssignLabs(scientist, scientist.assignedLabs) || scientist.assignedLabs <= 0) return false;
	const [existing, existingFound] = getProject(def.id);
	if (!existingFound) return true;
	if (existing.leadScientistId === scientist.id) return false;
	return existing.leadScientistId === null;
}

export function canResearchTech(techId: string): boolean {
	const [def, found] = getResearchDef(techId);
	if (!found) return false;
	if (state.researchedTechs.has(techId)) return false;
	return def.prerequisites.every((p) => state.researchedTechs.has(p));
}

function activateProject(scientist: ScientistState, techId: string): void {
	if (!scientist.colonyBodyName) return;
	const existing = state.researchProjects.get(techId);
	if (existing) _indexRemove(existing);
	const project: ColonyResearchProject = {
		techId,
		colonyBodyName: scientist.colonyBodyName,
		leadScientistId: scientist.id,
		assignedLabs: scientist.assignedLabs,
		progressRp: existing?.progressRp ?? 0,
		paused: false,
		queuedAt: existing?.queuedAt ?? state.simTime.days,
		startedAt: existing?.startedAt ?? state.simTime.days,
		difficulty: existing?.difficulty ?? getResearchDef(techId)[0]?.difficulty ?? 1,
	};
	state.researchProjects.set(techId, project);
	_indexAdd(project);
	scientist.activeProjectTechId = techId;
}

function maybeActivateNextProject(scientist: ScientistState): void {
	if (scientist.activeProjectTechId !== null) return;
	scientist.projectQueue = scientist.projectQueue.filter(
		(techId) => !state.researchedTechs.has(techId),
	);
	const index = scientist.projectQueue.findIndex((techId) => canStartProject(scientist, techId));
	if (index < 0) return;
	const [techId] = scientist.projectQueue.splice(index, 1);
	activateProject(scientist, techId);
}

export function queueResearchProjectForScientist(
	scientistId: string,
	techId: string,
	requestedLabs?: number,
): { ok: true } | { ok: false; message: string } {
	const scientist = state.scientists.get(scientistId);
	if (!scientist?.colonyBodyName || !state.colonies.has(scientist.colonyBodyName))
		return { ok: false, message: "Choose a scientist stationed at a colony." };
	if (!getResearchDef(techId)[1] || state.researchedTechs.has(techId))
		return { ok: false, message: "Choose an unfinished research technology." };
	if (scientist.activeProjectTechId === techId || scientist.projectQueue.includes(techId))
		return { ok: false, message: "This scientist already has that project." };
	if (state.researchProjects.get(techId)?.leadScientistId)
		return { ok: false, message: "Another scientist already leads that project." };
	const labs = requestedLabs ?? scientist.assignedLabs;
	if (labs <= 0) return { ok: false, message: "Assign at least one lab to queue a project." };
	if (!canAssignLabs(scientist, labs))
		return { ok: false, message: "Lab count exceeds available labs or the scientist's limit." };
	if (requestedLabs !== undefined && !scientist.activeProjectTechId)
		setScientistLabs(scientistId, labs);
	scientist.projectQueue.push(techId);
	maybeActivateNextProject(scientist);
	return { ok: true };
}

export function reorderScientistQueue(
	scientistId: string,
	fromIndex: number,
	toIndex: number,
): boolean {
	const [scientist, found] = getScientist(scientistId);
	if (!found) return false;
	if (fromIndex < 0 || toIndex < 0) return false;
	if (fromIndex >= scientist.projectQueue.length || toIndex >= scientist.projectQueue.length)
		return false;
	if (fromIndex === toIndex) return true;
	const [item] = scientist.projectQueue.splice(fromIndex, 1);
	scientist.projectQueue.splice(toIndex, 0, item);
	return true;
}

export function removeFromScientistQueue(scientistId: string, techId: string): boolean {
	const [scientist, found] = getScientist(scientistId);
	if (!found) return false;
	const idx = scientist.projectQueue.indexOf(techId);
	if (idx === -1) return false;
	scientist.projectQueue.splice(idx, 1);
	return true;
}

export function cancelResearchProject(techId: string): boolean {
	const project = state.researchProjects.get(techId);
	if (project) {
		state.researchProjects.delete(techId);
		_indexRemove(project);
		if (project.leadScientistId) {
			const scientist = state.scientists.get(project.leadScientistId);
			if (scientist && scientist.activeProjectTechId === techId) {
				scientist.activeProjectTechId = null;
				maybeActivateNextProject(scientist);
			}
		}
	}
	// Also remove from all scientist queues so the tech returns to available
	for (const scientist of state.scientists.values()) {
		const idx = scientist.projectQueue.indexOf(techId);
		if (idx !== -1) scientist.projectQueue.splice(idx, 1);
	}
	return true;
}

export function setResearchPaused(techId: string, paused: boolean): boolean {
	const project = state.researchProjects.get(techId);
	if (!project) return false;
	if (project.paused === paused) return true;
	const scientist = state.scientists.get(project.leadScientistId ?? "");
	if (paused) {
		project.paused = true;
		project.resumeLabs = project.assignedLabs;
		project.assignedLabs = 0;
		if (scientist?.activeProjectTechId === techId) {
			scientist.activeProjectTechId = null;
			scientist.assignedLabs = 0;
		}
		return true;
	}
	if (
		!scientist ||
		scientist.activeProjectTechId !== null ||
		scientist.colonyBodyName !== project.colonyBodyName
	)
		return false;
	const labs = scientist.assignedLabs || project.resumeLabs || 1;
	if (!canAssignLabs(scientist, labs)) return false;
	scientist.assignedLabs = labs;
	scientist.activeProjectTechId = techId;
	project.assignedLabs = labs;
	project.paused = false;
	return true;
}

function completeProject(project: ColonyResearchProject, scientist: ScientistState): void {
	state.researchedTechs.add(project.techId);
	state.researchProjects.delete(project.techId);
	_indexRemove(project);
	scientist.activeProjectTechId = null;
	const [def] = getResearchDef(project.techId);
	recordResearchCompletion(scientist, project.techId, def?.name ?? project.techId);
	pushGameLog("Research", `Completed ${def?.name ?? project.techId}`, {
		techId: project.techId,
		scientist: scientist.name,
		date: formatSimDate(state.simTime.days),
		colony: project.colonyBodyName,
	});
	maybeActivateNextProject(scientist);
	if (typeof window !== "undefined") {
		window.dispatchEvent(new CustomEvent("research-state-changed"));
	}
}

/** Pure calculation: compute research progress for one tick. */
export function computeResearchProgress(
	effectiveLabs: number,
	researchQuality: number,
	categoryMultiplier: number,
	difficulty: number,
	simDtDays: number,
): { rpGain: number; experienceGain: number; bonusGrowth: number } {
	const rpGain =
		BASE_RESEARCH_RATE * effectiveLabs * researchQuality * categoryMultiplier * simDtDays;
	const experienceGain = simDtDays * difficulty;
	const bonusGrowth = simDtDays * difficulty * CATEGORY_GROWTH_RATE;
	return { rpGain, experienceGain, bonusGrowth };
}

export function computeProjectRpPerDay(
	colony: ColonyState,
	project: ColonyResearchProject,
	scientist = state.scientists.get(project.leadScientistId ?? ""),
): number {
	const [def] = getResearchDef(project.techId);
	if (!def || !scientist || project.paused || scientist.id !== project.leadScientistId) return 0;
	if (
		project.colonyBodyName !== colony.bodyName ||
		scientist.colonyBodyName !== colony.bodyName ||
		scientist.activeProjectTechId !== project.techId
	)
		return 0;
	const labs = Math.min(scientist.assignedLabs, scientist.adminCap, colony.installations.lab);
	return computeResearchProgress(
		labs,
		computeColonyQualities(colony).research,
		getScientistMultiplier(scientist, def.category),
		def.difficulty,
		1,
	).rpGain;
}

function tickResearchProject(
	colony: ColonyState,
	project: ColonyResearchProject,
	simDtDays: number,
): void {
	const [def] = getResearchDef(project.techId);
	const scientist = state.scientists.get(project.leadScientistId ?? "");
	const rpPerDay = computeProjectRpPerDay(colony, project, scientist);
	if (!def || !scientist || rpPerDay <= 0) return;
	const gain = rpPerDay * simDtDays;
	const experienceGain = simDtDays * def.difficulty;
	project.progressRp += gain;
	colony.researchPoints += gain;

	ensureExperienceKey(scientist, def.category);
	scientist.experience += experienceGain;
	scientist.experienceByCategory[def.category] += experienceGain;
	const grown = scientist.categoryBonuses[def.category] + experienceGain * CATEGORY_GROWTH_RATE;
	scientist.categoryBonuses[def.category] = clampBonus(grown);

	if (project.progressRp >= def.rpCost) {
		completeProject(project, scientist);
	}
}

function getAcademyBonuses(colony: ColonyState) {
	const schools = colony.installations.school;
	const yards = colony.installations.shipyard + 0.5 * colony.installations.repairYard;
	return {
		schoolBonus: (0.6 * schools) / (1 + schools),
		navalBonus: colony.academyTrack === "naval" ? (0.4 * yards) / (1 + yards) : 0,
	};
}

export function getAcademyTraining(colony: ColonyState) {
	const bonuses = getAcademyBonuses(colony);
	const quality = computeColonyQualities(colony).training;
	const perDay = computeAcademyProgress(colony.installations.academy, quality, 1);
	return {
		...bonuses,
		quality,
		daysRemaining: perDay > 0 ? (1 - colony.academyProgress) / perDay : null,
	};
}

export function computeColonyQualities(colony: ColonyState): ColonyQualities {
	const workforce = computeColonyWorkforce(colony);
	const staffingRatio = workforce.staffingRatio;
	const bonuses = getEmpireTechBonuses();
	const dailyDrain = getColonyDailySupplyDrain(colony, state.supplyMultiplier);
	const { schoolBonus, navalBonus } = getAcademyBonuses(colony);
	const supplyPenalty = computeSupplyPenalty(colony.stockpile.supplies, dailyDrain);
	const governorBonuses = getGovernorBonuses(colony, state);
	return {
		governorBonuses,
		construction:
			(BASE_SERVICE_QUALITY + colony.installations.constructionFactory * 0.2) *
			staffingRatio *
			bonuses.construction *
			(1 + governorBonuses.construction) *
			supplyPenalty,
		repair:
			(BASE_SERVICE_QUALITY + colony.installations.repairYard * 0.25) *
			staffingRatio *
			bonuses.repair *
			(1 + governorBonuses.logistics) *
			supplyPenalty,
		refuel:
			(BASE_SERVICE_QUALITY + colony.installations.fuelDepot * 0.25) *
			staffingRatio *
			bonuses.refuel *
			(1 + governorBonuses.logistics) *
			supplyPenalty,
		research:
			(BASE_SERVICE_QUALITY + colony.installations.lab * 0.2) *
			staffingRatio *
			bonuses.research *
			(1 + governorBonuses.science) *
			supplyPenalty,
		training: (1 + schoolBonus) * (1 + navalBonus) * staffingRatio * supplyPenalty,
		mining:
			(BASE_SERVICE_QUALITY + colony.installations.mine * 0.2) *
			staffingRatio *
			bonuses.mining *
			(1 + governorBonuses.logistics) *
			supplyPenalty,
		shipbuilding:
			(BASE_SERVICE_QUALITY + colony.installations.shipyard * 0.2) *
			staffingRatio *
			(1 + governorBonuses.construction) *
			supplyPenalty,
		storageCapacity:
			BASE_STORAGE_CAPACITY + colony.installations.storage * STORAGE_CAPACITY_PER_INSTALLATION,
		staffingRatio,
	};
}

function getEmpireTechBonuses(): {
	survey: number;
	mining: number;
	repair: number;
	refuel: number;
	research: number;
	construction: number;
} {
	return {
		survey: state.researchedTechs.has("survey-automation") ? 1.15 : 1,
		mining: state.researchedTechs.has("mining-drills") ? 1.25 : 1,
		repair: state.researchedTechs.has("maintenance-doctrine") ? 1.15 : 1,
		refuel: state.researchedTechs.has("maintenance-doctrine") ? 1.15 : 1,
		research: state.researchedTechs.has("lab-instrumentation") ? 1.2 : 1,
		construction: state.researchedTechs.has("fabrication-methods") ? 1.25 : 1,
	};
}

export function getSurveySpeedMultiplier(): number {
	return 1 / getEmpireTechBonuses().survey;
}

function deductConstructionResources(colony: ColonyState, def: ConstructionDefinition): void {
	if (!def.resourceCost) return;
	for (const [resourceId, amount] of Object.entries(def.resourceCost)) {
		colony.stockpile.resources[resourceId] = (colony.stockpile.resources[resourceId] ?? 0) - amount;
	}
}

function getColonyQualitiesAtBody(bodyName: string): Result<ColonyQualities> {
	const [colony, found] = getColony(bodyName);
	return found ? ok(computeColonyQualities(colony)) : err();
}

export function getColonyBuildPointsPerDay(colony: ColonyState): number {
	const qualities = computeColonyQualities(colony);
	return (
		BASE_CONSTRUCTION_BP_RATE * colony.installations.constructionFactory * qualities.construction
	);
}

export function getConstructionProjectEtaDays(
	colony: ColonyState,
	project: ColonyConstructionProject,
): number | null {
	return industryEta(colony, project, getConstructionDef(project.installationId).bpCost);
}

export function getServiceQualityForShip(ship: ShipEntry): number {
	const [qualities, found] = getColonyQualitiesAtBody(ship.hostPlanetName);
	return found ? Math.max(0.1, qualities.repair) : state.depotQuality;
}

export function getRefuelQualityForShip(ship: ShipEntry): number {
	const [qualities, found] = getColonyQualitiesAtBody(ship.hostPlanetName);
	return found ? Math.max(0.1, qualities.refuel) : state.depotQuality;
}

function resolveHostAU(hostPlanetName: string): number {
	const [host, hostFound] = findBody(hostPlanetName);
	if (hostFound) return bodyDistanceAU(host);
	const [astResult, astFound] = findAsteroidEntity(hostPlanetName);
	return astFound ? astResult.asteroid.au : -1;
}

export function getNearestColonyForShip(ship: ShipEntry): Result<PlanetEntry> {
	const hostAU = resolveHostAU(ship.hostPlanetName);
	if (hostAU < 0) return err();

	if (state.colonies.size === 0) {
		const [earth, earthFound] = findBody("Earth");
		return earthFound && isPlanetEntry(earth) ? ok(earth) : err();
	}

	let best: PlanetEntry | null = null;
	let bestDistance = Number.POSITIVE_INFINITY;

	for (const bodyName of state.colonies.keys()) {
		const [body, bodyFound] = findBody(bodyName);
		if (!bodyFound || !isPlanetEntry(body)) continue;
		const dist = Math.abs(bodyDistanceAU(body) - hostAU);
		if (dist < bestDistance) {
			bestDistance = dist;
			best = body;
		}
	}

	return best ? ok(best) : err();
}

export function addColonyStock(bodyName: string, resourceId: string, amount: number): void {
	if (amount <= 0) return;
	const [colony, found] = getColony(bodyName);
	if (!found) return;
	colony.stockpile.resources[resourceId] = (colony.stockpile.resources[resourceId] ?? 0) + amount;
}

export function getColonyResourceStock(bodyName: string, resourceId: string): number {
	const [colony] = getColony(bodyName);
	return colony?.stockpile.resources[resourceId] ?? 0;
}

export function getProductionProjectEtaDays(
	colony: ColonyState,
	project: ColonyProductionProject,
): number | null {
	const def = getProductionDef(project.itemId);
	return def ? industryEta(colony, project, def.bpCost) : null;
}

export function addConstructionProject(
	bodyName: string,
	installationId: ColonyInstallationId,
	quantity: number,
	allocationPct: number,
): ColonyConstructionProject | null {
	const [colony, found] = getColony(bodyName);
	if (!found || quantity <= 0 || allocationPct <= 0) return null;
	return queueConstruction(colony, installationId, quantity, allocationPct, "player");
}

function queueConstruction(
	colony: ColonyState,
	installationId: ColonyInstallationId,
	quantity: number,
	allocationPct: number,
	owner: ColonyConstructionProject["owner"],
): ColonyConstructionProject {
	const project: ColonyConstructionProject = {
		id: `build-${state.idCounters.project++}`,
		installationId,
		owner,
		quantityRemaining: quantity,
		totalQuantity: quantity,
		allocationPct,
		progressBp: 0,
		paused: false,
	};
	const governorIndex = colony.constructionProjects.findIndex((entry) => entry.owner === "governor");
	if (owner === "player" && governorIndex !== -1)
		colony.constructionProjects.splice(governorIndex, 0, project);
	else colony.constructionProjects.push(project);
	return project;
}

function reviewGovernorPolicy(colony: ColonyState): void {
	const policy = colony.governorPolicy;
	const day = state.simTime.days;
	if (
		!policy?.enabled ||
		!getGovernor(colony, state) ||
		day - policy.lastReviewDay < GOVERNOR_REVIEW_DAYS
	)
		return;
	policy.lastReviewDay = day;
	const decision = governorDecide(colony, state);
	if (decision) {
		queueConstruction(
			colony,
			decision.installationType,
			decision.quantity,
			decision.allocationPct,
			"governor",
		);
	}
	policy.log.push({
		day,
		action: decision
			? `Queued ${getConstructionDef(decision.installationType).name}`
			: "No build queued",
		reason: decision?.reason ?? "No eligible build under the current policy and queue.",
	});
	if (policy.log.length > GOVERNOR_LOG_LIMIT) policy.log.shift();
}

export function cancelConstructionProject(bodyName: string, projectId: string): void {
	const [colony, found] = getColony(bodyName);
	if (!found) return;
	colony.constructionProjects = colony.constructionProjects.filter(
		(project) => project.id !== projectId,
	);
}

export function toggleConstructionProjectPaused(bodyName: string, projectId: string): void {
	const [colony] = getColony(bodyName);
	const project = colony?.constructionProjects.find((entry) => entry.id === projectId);
	if (!project) return;
	project.paused = !project.paused;
}

export function getProductionDef(itemId: string): ProductionDefinition | undefined {
	return PRODUCTION_DEFS.find((d) => d.id === itemId);
}

export function canAffordProduction(colony: ColonyState, itemId: string): boolean {
	const def = getProductionDef(itemId);
	if (!def?.resourceCost) return true;
	for (const [resourceId, amount] of Object.entries(def.resourceCost)) {
		if ((colony.stockpile.resources[resourceId] ?? 0) < amount) return false;
	}
	return true;
}

export function getProductionBpPerDay(colony: ColonyState): number {
	const qualities = computeColonyQualities(colony);
	return (
		BASE_CONSTRUCTION_BP_RATE * colony.installations.constructionFactory * qualities.construction
	);
}

export function addProductionProject(
	colony: ColonyState,
	itemId: string,
	quantity: number,
	allocationPct: number,
): ColonyProductionProject | null {
	if (!getProductionDef(itemId) || quantity <= 0 || allocationPct <= 0) return null;
	const project: ColonyProductionProject = {
		id: `prod-${state.idCounters.project++}`,
		itemId,
		quantityRemaining: quantity,
		totalQuantity: quantity,
		allocationPct,
		progressBp: 0,
		paused: false,
	};
	colony.productionProjects.push(project);
	return project;
}

export function pauseProductionProject(colony: ColonyState, projectId: string): void {
	const project = colony.productionProjects.find((p) => p.id === projectId);
	if (!project) return;
	project.paused = !project.paused;
}

export function cancelProductionProject(colony: ColonyState, projectId: string): void {
	colony.productionProjects = colony.productionProjects.filter((p) => p.id !== projectId);
}

// --- Shipbuilding ---

const BASE_SHIPBUILD_BP_RATE = 1;

interface CompletedShipbuild {
	designId: string;
	name: string;
	bodyName: string;
	fuelKg: number;
}

const _completedShipbuilds: CompletedShipbuild[] = [];

export function drainCompletedShipbuilds(): CompletedShipbuild[] {
	return _completedShipbuilds.splice(0);
}

export function computeShipResourceCost(
	design: Pick<ShipDesign, "dryMassKg">,
): Record<string, number> {
	const massKg = design.dryMassKg;
	return {
		iron: Math.ceil(massKg / 5),
		aluminum: Math.ceil(massKg / 20),
		copper: Math.ceil(massKg / 50),
		silicon: Math.ceil(massKg / 100),
	};
}

export function getShipbuildBpPerDay(colony: ColonyState): number {
	const qualities = computeColonyQualities(colony);
	return BASE_SHIPBUILD_BP_RATE * colony.installations.shipyard * qualities.shipbuilding;
}

function hasResources(colony: ColonyState, cost: Record<string, number>): boolean {
	return Object.entries(cost).every(
		([id, amount]) => (colony.stockpile.resources[id] ?? 0) >= amount,
	);
}

export function canAffordShipbuild(colony: ColonyState, design: ShipDesign): boolean {
	return hasResources(colony, computeShipResourceCost(design));
}

export function shipbuildQueueProblem(
	colony: ColonyState | undefined,
	shipName: string,
): string | null {
	if (!colony || colony.installations.shipyard <= 0) return "Choose a colony with a shipyard.";
	const normalized = shipName.trim().toLowerCase();
	if (!normalized) return "Enter a name for the new ship.";
	const sameName = (name: string) => name.toLowerCase() === normalized;
	const occupied =
		state.bodyMeshes.some((entry) => sameName(entry.data.name)) ||
		_completedShipbuilds.some((build) => sameName(build.name)) ||
		[...new Set([colony, ...state.colonies.values()])].some((candidate) =>
			candidate.shipbuildProjects.some((project) => sameName(project.shipName)),
		);
	return occupied ? "That name is already in use by a body, ship or queued build." : null;
}

function previewYardSlot(
	colony: ColonyState,
	totalBp: number,
	cost: Record<string, number>,
	queued?: ColonyShipbuildProject,
) {
	const resources = { ...colony.stockpile.resources };
	const bpPerDay = getShipbuildBpPerDay(colony);
	let aheadBp = 0;
	let aheadBlocked = false;
	for (const project of colony.shipbuildProjects) {
		if (project === queued) break;
		if (project.paused) continue;
		aheadBp += Math.max(0, project.totalBp - project.progressBp);
		for (const [id, amount] of Object.entries(project.resourceCost)) {
			resources[id] = (resources[id] ?? 0) - amount;
			if (resources[id] < 0) aheadBlocked = true;
		}
	}
	const materials = Object.entries(cost).map(([id, required]) => ({
		id,
		required,
		shortfall: Math.max(0, required - Math.max(0, resources[id] ?? 0)),
	}));
	const startDays = queued?.paused || aheadBlocked || bpPerDay <= 0 ? null : aheadBp / bpPerDay;
	const finishDays =
		startDays === null || materials.some((item) => item.shortfall > 0)
			? null
			: startDays + totalBp / bpPerDay;
	return { totalBp, materials, startDays, finishDays, aheadBlocked, bpPerDay };
}

export function previewShipbuild(colony: ColonyState, design: Pick<ShipDesign, "dryMassKg">) {
	return previewYardSlot(
		colony,
		Math.ceil(design.dryMassKg / SHIPBUILD_KG_PER_BP),
		computeShipResourceCost(design),
	);
}

export function previewQueuedShipbuild(colony: ColonyState, project: ColonyShipbuildProject) {
	return previewYardSlot(
		colony,
		Math.max(0, project.totalBp - project.progressBp),
		project.resourceCost,
		project,
	);
}

export function addShipbuildProject(
	colony: ColonyState,
	designId: string,
	shipName: string,
): ColonyShipbuildProject | null {
	const design = state.shipDesigns.get(designId);
	if (!design || design.obsolete || shipbuildQueueProblem(colony, shipName)) return null;
	shipName = shipName.trim();
	const { issues } = evaluateDesign(
		{
			...design,
			engineDesign: state.engineDesigns.get(design.engineDesignId),
		},
		state.researchedTechs,
	);
	if (issues.some((issue) => issue.severity === "block")) return null;
	const resourceCost = computeShipResourceCost(design);
	const totalBp = Math.ceil(design.dryMassKg / SHIPBUILD_KG_PER_BP);
	const project: ColonyShipbuildProject = {
		id: `shipbuild-${state.idCounters.project++}`,
		designId,
		shipName,
		totalBp,
		progressBp: 0,
		paused: false,
		resourceCost,
	};
	colony.shipbuildProjects.push(project);
	return project;
}

export function cancelShipbuildProject(colony: ColonyState, projectId: string): void {
	colony.shipbuildProjects = colony.shipbuildProjects.filter((p) => p.id !== projectId);
}

export function pauseShipbuildProject(colony: ColonyState, projectId: string): void {
	const project = colony.shipbuildProjects.find((p) => p.id === projectId);
	if (!project) return;
	project.paused = !project.paused;
}

function tickShipbuilding(
	colony: ColonyState,
	simDtDays: number,
	qualities: ColonyQualities,
): void {
	if (colony.installations.shipyard <= 0) return;
	const project = colony.shipbuildProjects.find((p) => !p.paused);
	if (!project) return;

	const bpGain =
		BASE_SHIPBUILD_BP_RATE * colony.installations.shipyard * qualities.shipbuilding * simDtDays;
	project.progressBp = Math.min(project.totalBp, project.progressBp + bpGain);
	if (project.progressBp < project.totalBp || !hasResources(colony, project.resourceCost)) return;
	const design = state.shipDesigns.get(project.designId);
	if (!design) return;

	for (const [resourceId, amount] of Object.entries(project.resourceCost)) {
		colony.stockpile.resources[resourceId] -= amount;
	}
	const fuelKg =
		colony.installations.fuelDepot > 0 ? Math.min(colony.stockpile.fuelKg, design.fuelCapacityKg) : 0;
	colony.stockpile.fuelKg -= fuelKg;
	_completedShipbuilds.push({
		fuelKg,
		designId: project.designId,
		name: project.shipName,
		bodyName: colony.bodyName,
	});
	cancelShipbuildProject(colony, project.id);
	pushGameLog("Ship", `${project.shipName} construction complete at ${colony.bodyName}`, {
		ship: project.shipName,
		colony: colony.bodyName,
		date: formatSimDate(state.simTime.days),
	});
}

function completeProductionUnit(
	colony: ColonyState,
	project: ColonyProductionProject,
	def: ProductionDefinition,
): void {
	project.progressBp -= def.bpCost;
	if (def.resourceCost) {
		for (const [resourceId, amount] of Object.entries(def.resourceCost)) {
			colony.stockpile.resources[resourceId] = (colony.stockpile.resources[resourceId] ?? 0) - amount;
		}
	}
	colony.stockpile.flatPacked[project.itemId] =
		(colony.stockpile.flatPacked[project.itemId] ?? 0) + 1;
	project.quantityRemaining--;
}

export function consumeColonyFuel(bodyName: string, amountKg: number): number {
	const [colony, found] = getColony(bodyName);
	if (amountKg <= 0) return 0;
	if (!found) return state.colonies.size === 0 && bodyName === "Earth" ? amountKg : 0;
	const consumed = Math.min(colony.stockpile.fuelKg, amountKg);
	colony.stockpile.fuelKg -= consumed;
	return consumed;
}

export function consumeColonySupplies(bodyName: string, amount: number): number {
	const [colony, found] = getColony(bodyName);
	if (amount <= 0) return 0;
	if (!found) return state.colonies.size === 0 && bodyName === "Earth" ? amount : 0;
	const consumed = Math.min(colony.stockpile.supplies, amount);
	colony.stockpile.supplies -= consumed;
	return consumed;
}

function tickMining(colony: ColonyState, simDtDays: number, qualities: ColonyQualities): void {
	if (colony.installations.mine <= 0) return;
	const [body, bodyFound] = findBody(colony.bodyName);
	if (!bodyFound || !isSurveyable(body) || body.survey.surveyLevel <= 0) return;

	for (const deposit of body.survey.deposits) {
		const remaining = Math.max(0, deposit.quantity - deposit.mined);
		if (remaining <= 0 || deposit.minSurveyLevel > body.survey.surveyLevel) continue;
		const amount = Math.min(
			remaining,
			BASE_MINING_RATE *
				colony.installations.mine *
				qualities.mining *
				deposit.accessibility *
				simDtDays,
		);
		if (amount <= 0) continue;
		deposit.mined += amount;
		addColonyStock(colony.bodyName, deposit.resourceId, amount);
	}
}

function tickResearch(colony: ColonyState, simDtDays: number): void {
	for (const project of [...getProjectsForColony(colony.bodyName)]) {
		tickResearchProject(colony, project, simDtDays);
	}
	for (const scientist of getScientistsAtColony(colony.bodyName)) {
		maybeActivateNextProject(scientist);
	}
}

type IndustryProject = ColonyConstructionProject | ColonyProductionProject;

function listIndustryProjects(colony: ColonyState): IndustryProject[] {
	return [
		...colony.constructionProjects.filter((project) => project.owner !== "governor"),
		...colony.productionProjects,
		...colony.constructionProjects.filter((project) => project.owner === "governor"),
	];
}

export function industryAllocationPct(colony: ColonyState, project: IndustryProject): number {
	return "owner" in project && project.owner === "governor"
		? Math.min(project.allocationPct, colony.governorPolicy.allocationCapPct)
		: project.allocationPct;
}

function industryDef(project: IndustryProject) {
	return "installationId" in project
		? getConstructionDef(project.installationId)
		: getProductionDef(project.itemId);
}

function industryRemainingBp(colony: ColonyState, project: IndustryProject): number {
	const def = industryDef(project);
	if (!def) return 0;
	let affordable = project.quantityRemaining;
	for (const [resource, cost] of Object.entries(def.resourceCost ?? {})) {
		if (cost > 0)
			affordable = Math.min(
				affordable,
				Math.floor((colony.stockpile.resources[resource] ?? 0) / cost),
			);
	}
	return Math.max(0, affordable * def.bpCost - project.progressBp);
}

export function getIndustryAllocations(colony: ColonyState): Map<string, number> {
	const projects = listIndustryProjects(colony);
	const rates = allocateCapacity(
		projects.map((project) => ({
			allocationPct: industryAllocationPct(colony, project),
			paused: project.paused,
			blocked: !industryCanAfford(colony, project),
		})),
		getColonyBuildPointsPerDay(colony),
	);
	return new Map(projects.map((project, i) => [project.id, rates[i]]));
}

function industryEta(colony: ColonyState, project: IndustryProject, bpCost: number): number | null {
	const rate = getIndustryAllocations(colony).get(project.id) ?? 0;
	return rate > 0
		? Math.max(0, project.quantityRemaining * bpCost - project.progressBp) / rate
		: null;
}

function industryCanAfford(colony: ColonyState, project: IndustryProject): boolean {
	return "installationId" in project
		? canAffordConstruction(colony, project.installationId)
		: canAffordProduction(colony, project.itemId);
}

function finishIndustryUnit(colony: ColonyState, project: IndustryProject): void {
	if ("installationId" in project) {
		const def = getConstructionDef(project.installationId);
		project.progressBp -= def.bpCost;
		deductConstructionResources(colony, def);
		project.quantityRemaining--;
		colony.installations[INSTALLATION_KEYS[project.installationId]]++;
		if (project.owner === "governor" && project.quantityRemaining === 0) {
			const governor = getGovernor(colony, state);
			if (governor) {
				const skill = governorSkillFor(project.installationId);
				governor.skills[skill] = Math.min(0.5, governor.skills[skill] + 0.01);
				governor.experience++;
			}
		}
	} else {
		const def = getProductionDef(project.itemId);
		if (def) completeProductionUnit(colony, project, def);
	}
}

/** Construction and production draw on the same factories, in displayed queue order. */
function tickIndustry(colony: ColonyState, simDtDays: number, qualities: ColonyQualities): void {
	const total =
		BASE_CONSTRUCTION_BP_RATE *
		colony.installations.constructionFactory *
		qualities.construction *
		simDtDays;
	let remaining = total;
	for (const project of listIndustryProjects(colony)) {
		const def = industryDef(project);
		if (!def || project.paused || remaining <= 0) continue;
		// Recheck shared resources after earlier jobs consume their inputs.
		const maxCapacity = industryRemainingBp(colony, project);
		const [bp] = allocateCapacity(
			[{ ...project, allocationPct: industryAllocationPct(colony, project), maxCapacity }],
			total,
			remaining,
		);
		project.progressBp += bp;
		remaining -= bp;
		while (
			project.quantityRemaining > 0 &&
			project.progressBp >= def.bpCost &&
			industryCanAfford(colony, project)
		) {
			finishIndustryUnit(colony, project);
		}
	}
	colony.constructionProjects = colony.constructionProjects.filter(
		(project) => project.quantityRemaining > 0,
	);
	colony.productionProjects = colony.productionProjects.filter(
		(project) => project.quantityRemaining > 0,
	);
}

const WARNING_INTERVAL_DAYS = 30;
const lastWarningDay = new Map<string, number>();

function shouldWarn(key: string): boolean {
	const last = lastWarningDay.get(key) ?? -Infinity;
	if (state.simTime.days - last < WARNING_INTERVAL_DAYS) return false;
	lastWarningDay.set(key, state.simTime.days);
	return true;
}

export function resetColonyWarningState(): void {
	lastWarningDay.clear();
}

function checkColonyWarnings(colony: ColonyState, qualities: ColonyQualities): void {
	if (qualities.staffingRatio < 0.5 && shouldWarn(`${colony.bodyName}:understaffed`)) {
		addCoalescedNotification(
			"colony-understaffed",
			`${colony.name}: severe understaffing (${Math.round(qualities.staffingRatio * 100)}%)`,
			colony.bodyName,
			5000,
		);
	}

	const activeConstruction = colony.constructionProjects.some((p) => !p.paused);
	if (
		colony.installations.constructionFactory > 0 &&
		!activeConstruction &&
		shouldWarn(`${colony.bodyName}:idle-factory`)
	) {
		addCoalescedNotification(
			"colony-idle",
			`${colony.name}: construction factories idle`,
			colony.bodyName,
			5000,
		);
	}

	let hasActiveResearch = false;
	for (const p of getProjectsForColony(colony.bodyName)) {
		if (!p.paused) {
			hasActiveResearch = true;
			break;
		}
	}
	if (
		colony.installations.lab > 0 &&
		!hasActiveResearch &&
		shouldWarn(`${colony.bodyName}:idle-lab`)
	) {
		addCoalescedNotification(
			"colony-idle",
			`${colony.name}: research labs idle`,
			colony.bodyName,
			5000,
		);
	}

	const blockedProject = colony.constructionProjects.find((p) => {
		if (p.paused) return false;
		const def = getConstructionDef(p.installationId);
		return (
			p.progressBp >= def.bpCost &&
			def.resourceCost &&
			!canAffordConstruction(colony, p.installationId)
		);
	});
	if (blockedProject && shouldWarn(`${colony.bodyName}:blocked`)) {
		const def = getConstructionDef(blockedProject.installationId);
		addCoalescedNotification(
			"colony-blocked",
			`${colony.name}: ${def.name} blocked — insufficient resources`,
			colony.bodyName,
			5000,
		);
	}

	const dailyDrain = getColonyDailySupplyDrain(colony, state.supplyMultiplier);
	if (dailyDrain > 0 && colony.stockpile.supplies / dailyDrain < 90) {
		if (shouldWarn(`${colony.bodyName}:low-supplies`)) {
			const daysLeft = Math.floor(colony.stockpile.supplies / dailyDrain);
			addCoalescedNotification(
				"colony-low-supplies",
				`${colony.name}: low supplies (${daysLeft} days remaining)`,
				colony.bodyName,
				5000,
			);
		}
	}
}

// --- Automated mining (no workforce) ---

function tickAutomatedMining(colony: ColonyState, simDtDays: number): void {
	const count = colony.installations.automatedMine;
	if (count <= 0) return;
	const [body, found] = findBody(colony.bodyName);
	if (!found || !isSurveyable(body)) return;
	for (const deposit of body.survey.deposits ?? []) {
		const remaining = deposit.quantity - deposit.mined;
		if (remaining <= 0) continue;
		const amount = Math.min(remaining, BASE_MINING_RATE * count * deposit.accessibility * simDtDays);
		if (amount <= 0) continue;
		deposit.mined += amount;
		addColonyStock(colony.bodyName, deposit.resourceId, amount);
	}
}

// --- Mass driver ---

const MASS_DRIVER_RATE_PER_DAY = 500; // kg/day per mass driver

function tickMassDriver(colony: ColonyState, simDtDays: number): void {
	if (colony.installations.massDriver <= 0 || !colony.massDriverTarget) return;
	const [targetColony, targetFound] = getColony(colony.massDriverTarget);
	if (!targetFound || targetColony.installations.massDriver <= 0) return;

	let remaining = MASS_DRIVER_RATE_PER_DAY * colony.installations.massDriver * simDtDays;
	for (const [resourceId, amount] of Object.entries(colony.stockpile.resources)) {
		if (amount <= 0 || remaining <= 0) continue;
		const transfer = Math.min(amount, remaining);
		colony.stockpile.resources[resourceId] -= transfer;
		targetColony.stockpile.resources[resourceId] =
			(targetColony.stockpile.resources[resourceId] ?? 0) + transfer;
		remaining -= transfer;
	}
}

// --- Flat-pack assembly ---

const FLAT_PACK_INSTALL_MAP: Record<string, keyof ColonyInstallations> = {
	"flat-mine": "automatedMine",
	"flat-automated-mine": "automatedMine",
	"flat-mass-driver": "massDriver",
	"flat-fuel-depot": "fuelDepot",
};

export function assembleFlatPack(colony: ColonyState, flatPackId: string): boolean {
	const count = colony.stockpile.flatPacked[flatPackId] ?? 0;
	if (count <= 0) return false;
	const installKey = FLAT_PACK_INSTALL_MAP[flatPackId];
	if (!installKey) return false;
	colony.stockpile.flatPacked[flatPackId] = count - 1;
	if (colony.stockpile.flatPacked[flatPackId] <= 0) {
		delete colony.stockpile.flatPacked[flatPackId];
	}
	colony.installations[installKey]++;
	return true;
}

const EARTH_FUEL_RESTOCK_PER_DAY = 1_000; // kg/day safety net during transition to refinery production

const BASE_REFINERY_RATE = 500; // kg fuel per refinery per day at quality 1.0
const METHANE_TO_FUEL_RATIO = 200; // 1 unit methane → 200 kg fuel

export function computeFuelRefineryOutput(
	refineryCount: number,
	constructionQuality: number,
	fuelBurnMultiplier: number,
	simDtDays: number,
): number {
	return (BASE_REFINERY_RATE * refineryCount * constructionQuality * simDtDays) / fuelBurnMultiplier;
}

function tickFuelRefinery(
	colony: ColonyState,
	simDtDays: number,
	qualities: ColonyQualities,
): void {
	if (colony.installations.fuelRefinery <= 0) return;
	const fuelOutput = computeFuelRefineryOutput(
		colony.installations.fuelRefinery,
		qualities.construction,
		state.fuelBurnMultiplier,
		simDtDays,
	);
	const methaneNeeded = fuelOutput / METHANE_TO_FUEL_RATIO;
	const methaneAvailable = colony.stockpile.resources.methane ?? 0;
	const methaneUsed = Math.min(methaneNeeded, methaneAvailable);
	const actualFuel = methaneUsed * METHANE_TO_FUEL_RATIO;

	colony.stockpile.resources.methane = methaneAvailable - methaneUsed;
	colony.stockpile.fuelKg += actualFuel;
}

// Integrate the linear supply penalty over the part of a tick below 90 days of stock.
// Training should not get a different rate just because background ticks are larger.
function meanTrainingSupplyPenalty(supplies: number, dailyDrain: number, days: number): number {
	if (dailyDrain <= 0 || days <= 0) return computeSupplyPenalty(supplies, dailyDrain);
	const start = supplies / dailyDrain;
	const end = start - days;
	const ample = Math.max(0, start - Math.max(90, end));
	const depleted = Math.max(0, Math.min(start, 0) - end);
	const from = Math.max(0, end);
	const to = Math.min(90, start);
	const reduced = Math.max(0, to - from);
	const reducedPenalty = 0.5 + (from + to) / 360;
	return (ample + depleted * 0.5 + reduced * reducedPenalty) / days;
}

export function tickColony(colony: ColonyState, simDtDays: number): void {
	// Safety net: Earth gets a small baseline fuel trickle until refinery chains are established
	if (colony.bodyName === "Earth") {
		colony.stockpile.fuelKg += EARTH_FUEL_RESTOCK_PER_DAY * simDtDays;
	}
	const supplies = colony.stockpile.supplies;
	const drain = getColonyDailySupplyDrain(colony, state.supplyMultiplier);
	colony.stockpile.supplies = Math.max(0, supplies - drain * simDtDays);
	if (simDtDays > 0) reviewGovernorPolicy(colony);
	const qualities = computeColonyQualities(colony);
	if (colony.installations.academy > 0 && simDtDays > 0) {
		const { schoolBonus, navalBonus } = getAcademyBonuses(colony);
		const supplyPenalty = meanTrainingSupplyPenalty(supplies, drain, simDtDays);
		const quality = (1 + schoolBonus) * (1 + navalBonus) * qualities.staffingRatio * supplyPenalty;
		tickAcademyTraining(colony, simDtDays, quality, schoolBonus);
	}
	tickIndustry(colony, simDtDays, qualities);
	tickShipbuilding(colony, simDtDays, qualities);
	tickMining(colony, simDtDays, qualities);
	tickAutomatedMining(colony, simDtDays);
	tickMassDriver(colony, simDtDays);
	tickFuelRefinery(colony, simDtDays, qualities);
	tickResearch(colony, simDtDays);
	checkColonyWarnings(colony, qualities);
}

export function tickColonies(simDtDays: number): void {
	for (const colony of state.colonies.values()) {
		tickColony(colony, simDtDays);
	}
}
