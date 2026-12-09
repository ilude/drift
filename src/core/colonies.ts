import { findResearch, hasEmpireEffect, type ResearchDefinition } from "../data/research";
import { getResourceDef } from "../data/resources";
import { allocateCapacity } from "../math/capacity-allocation";
import {
	computeShipBuildPoints,
	computeShipResourceCost,
	evaluateDesign,
} from "../math/ship-design-calc";
import { AU_TO_KM } from "../math/ship-physics";
import { getHarshTraining, hasSiteFieldSynergy, isCryoResearch, isSolidSite } from "../math/site";
import { canonicalPositionAU, distanceKmBetween } from "../math/transfer";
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
	MineralProject,
	PlanetEntry,
	Result,
	SavedStateData,
	ScientistState,
	ShipEntry,
} from "../types";
import { isPlanetEntry, isSurveyable } from "../types";
import {
	computeColonySupplies,
	computeColonyWorkforce as computeWorkforce,
	getColonyDailySupplyDrain,
	getConstructionDef,
	getProductionDef,
	INSTALLATION_KEYS,
	INSTALLATION_WORKERS,
	planMineralSpend,
	spendColonyMinerals,
} from "./colony-economy";
import { findAsteroidEntity, findBody } from "./entities";
import {
	isScientistFieldAssigned,
	recordLocalRefining,
	recordOffworldOreDelivery,
	tickFieldExpedition,
} from "./frontier";
import {
	defaultGovernorPolicy,
	GOVERNOR_LOG_LIMIT,
	GOVERNOR_REVIEW_DAYS,
	getGovernor,
	getGovernorBonuses,
	governorDecide,
	governorSkillFor,
} from "./governor";
import { addCoalescedNotification, notifyLowColonySupplies } from "./notifications";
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
import {
	getBaseHabitability,
	getColonyEnvironment,
	getColonyHabitability,
	getConstructionBpMultiplier,
	getSiteProfileAt,
} from "./site-profiles";
import { simTimeToDate, state } from "./state";

export { RESEARCH_DEFS } from "../data/research";
export {
	CONSTRUCTION_DEFS,
	canAffordConstruction,
	computeSupplyDrain,
	getProductionDef,
	PRODUCTION_DEFS,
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

export function hasStockpile(bodyName: string): boolean {
	return state.colonies.has(bodyName);
}

export function canRefuel(bodyName: string): boolean {
	const colony = state.colonies.get(bodyName);
	return !!colony && colony.installations.fuelDepot > 0 && colony.stockpile.fuelKg > 0;
}

export function canService(bodyName: string): boolean {
	const colony = state.colonies.get(bodyName);
	return (
		!!colony &&
		colony.installations.repairYard > 0 &&
		computeColonyWorkforce(colony).staffingRatio > 0
	);
}

export function canGrantShoreLeave(bodyName: string): boolean {
	return (state.colonies.get(bodyName)?.population ?? 0) > 0;
}

export function colonyOffersService(bodyName: string, action: string | null | undefined): boolean {
	switch (action) {
		case "refuel":
			return canRefuel(bodyName);
		case "shore-leave":
			return canGrantShoreLeave(bodyName);
		case "overhaul":
		case "major-refit":
			return canService(bodyName);
		default:
			return false;
	}
}

export function computeColonyWorkforce(colony: ColonyState) {
	return computeWorkforce(colony, getColonyHabitability(colony));
}

function createColony(
	bodyName: string,
	name: string,
	population: number,
	installations: ColonyInstallations,
	stockpile?: Partial<ColonyState["stockpile"]>,
): ColonyState {
	const [body] = findBody(bodyName);
	const habitability = body && isPlanetEntry(body) ? getBaseHabitability(body) : 0.5;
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
			flatPacked: { ...(stockpile?.flatPacked ?? {}) },
		},
		researchPoints: 0,
		constructionProjects: [],
		productionProjects: [],
		shipbuildProjects: [],
		massDriverTarget: null,
		massDriverResource: null,
		academyTrack: "science",
		academyProgress: 0,
		instructorId: null,
		instructorFocus: null,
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

	const home = state.homeworldBodyName;
	const [body] = findBody(home);
	if (!body || !isPlanetEntry(body)) return;
	state.colonies.set(
		home,
		createColony(
			home,
			`${home} Colony`,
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
				shipyard: 3,
				automatedMine: 0,
				massDriver: 0,
				fuelRefinery: 1,
				hydroponics: 1,
			},
			{
				fuelKg: 60_000,
				supplies: 102_500,
				resources: { iron: 15_000, aluminum: 8_000, copper: 4_000, silicon: 3_000, methane: 10_000 },
				flatPacked: {
					"flat-outpost-kit": 1,
					"flat-mine": 1,
					"flat-habitat-pod": 1,
					"flat-fuel-depot": 1,
				},
			},
		),
	);
	seedPersonnel(home, 5, true);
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
	if (state.researchedTechs.has(techId) || isScientistFieldAssigned(scientist.id)) return false;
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
	if (isScientistFieldAssigned(scientistId))
		return { ok: false, message: "This scientist is assigned to a field expedition." };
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
		isScientistFieldAssigned(scientist.id) ||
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

export function allowsAiResearch(): boolean {
	return !!hasEmpireEffect(state.researchedTechs, "basic-automation")?.aiResearch;
}

export function setResearchAiAssisted(techId: string, enabled: boolean): boolean {
	const project = state.researchProjects.get(techId);
	if (!project?.leadScientistId || project.paused || !allowsAiResearch()) return false;
	project.aiAssisted = enabled;
	return true;
}

export function computeProjectRpPerDay(
	colony: ColonyState,
	project: ColonyResearchProject,
	scientist = state.scientists.get(project.leadScientistId ?? ""),
	aiAssisted = project.aiAssisted,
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
	const effectiveLabs =
		aiAssisted && labs >= 2 && def.category === scientist.primaryCategory && allowsAiResearch()
			? (labs - 1) * 1.75
			: labs;
	return effectiveLabs * computeScientistRpPerLab(colony, scientist, def.category);
}

export function getScientistSiteSynergy(bodyName: string | null, primaryCategory: string): boolean {
	const site = bodyName && getSiteProfileAt(bodyName);
	return !!site && hasSiteFieldSynergy(site, primaryCategory);
}

export function computeScientistRpPerLab(
	colony: ColonyState,
	scientist: ScientistState,
	category: string,
	quality = computeColonyQualities(colony).research,
): number {
	const site = getSiteProfileAt(colony.bodyName);
	const cryo = site && isCryoResearch(category) ? site.multipliers.research : 1;
	const synergy = getScientistSiteSynergy(colony.bodyName, scientist.primaryCategory) ? 1.2 : 1;
	return computeResearchProgress(
		1,
		quality,
		getScientistMultiplier(scientist, category) * cryo * synergy,
		1,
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
		harsh: getHarshTraining(getColonyHabitability(colony)),
		quality,
		daysRemaining: perDay > 0 ? (1 - colony.academyProgress) / perDay : null,
	};
}

export function computeColonyQualities(colony: ColonyState): ColonyQualities {
	const profile = getSiteProfileAt(colony.bodyName);
	const site = profile?.multipliers;
	const environment = getColonyEnvironment(colony, profile);
	const { staffingRatio, habitability } = computeWorkforce(colony, environment.habitability);
	const bonuses = getEmpireTechBonuses();
	const { deficit } = computeColonySupplies(colony, state.supplyMultiplier, environment);
	const { schoolBonus, navalBonus } = getAcademyBonuses(colony);
	const supplyPenalty = computeSupplyPenalty(colony.stockpile.supplies, deficit);
	const governorBonuses = getGovernorBonuses(colony, state);
	return {
		governorBonuses,
		construction:
			(BASE_SERVICE_QUALITY + colony.installations.constructionFactory * 0.2) *
			staffingRatio *
			bonuses.construction *
			(site?.industry ?? 1) *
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
			bonuses.refuel *
			(1 + governorBonuses.logistics) *
			supplyPenalty,
		research:
			(BASE_SERVICE_QUALITY + colony.installations.lab * 0.2) *
			staffingRatio *
			bonuses.research *
			(1 + governorBonuses.science) *
			supplyPenalty,
		training:
			(1 + schoolBonus) *
			(1 + navalBonus) *
			staffingRatio *
			supplyPenalty *
			getHarshTraining(habitability).rate,
		mining:
			(BASE_SERVICE_QUALITY + colony.installations.mine * 0.2) *
			staffingRatio *
			bonuses.mining *
			(site?.mining ?? 1) *
			(1 + governorBonuses.logistics) *
			supplyPenalty,
		shipbuilding:
			(BASE_SERVICE_QUALITY + colony.installations.shipyard * 0.2) *
			staffingRatio *
			(site?.shipyard ?? 1) *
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
	const effect = <K extends Parameters<typeof hasEmpireEffect>[1]>(id: K) =>
		hasEmpireEffect(state.researchedTechs, id);
	return {
		survey: effect("survey-automation")?.survey ?? 1,
		mining: effect("mining-drills")?.mining ?? 1,
		repair: effect("maintenance-doctrine")?.repair ?? 1,
		refuel: effect("maintenance-doctrine")?.refuel ?? 1,
		research: effect("lab-instrumentation")?.research ?? 1,
		construction: effect("fabrication-methods")?.construction ?? 1,
	};
}

export function getSurveySpeedMultiplier(): number {
	return 1 / getEmpireTechBonuses().survey;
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
	return industryEta(colony, project, project.totalBp);
}

export function getServiceQualityForShip(ship: ShipEntry): number {
	const [qualities, found] = getColonyQualitiesAtBody(ship.stationTarget ?? ship.hostPlanetName);
	return found ? Math.max(0.1, qualities.repair) : state.depotQuality;
}

export function getRefuelQualityForShip(ship: ShipEntry): number {
	const [qualities, found] = getColonyQualitiesAtBody(ship.stationTarget ?? ship.hostPlanetName);
	return found ? Math.max(0.1, qualities.refuel) : state.depotQuality;
}

function colonySeparationKm(body: PlanetEntry, host: BodyEntry | null, asteroidAU: number): number {
	if (host) return distanceKmBetween(body, host);
	const { x, y, z } = canonicalPositionAU(body);
	return Math.abs(Math.hypot(x, y, z) - asteroidAU) * AU_TO_KM;
}

export function getNearestColonyForShip(
	ship: ShipEntry,
	qualifies = canRefuel,
): Result<PlanetEntry> {
	const station = ship.stationTarget ?? ship.hostPlanetName;
	const [host] = findBody(station);
	const asteroidAU = findAsteroidEntity(station)[0]?.asteroid.au;
	if (!host && asteroidAU === undefined) return err();

	let best: PlanetEntry | null = null;
	let bestDistance = Number.POSITIVE_INFINITY;

	for (const bodyName of state.colonies.keys()) {
		if (!qualifies(bodyName)) continue;
		const [body, bodyFound] = findBody(bodyName);
		if (!bodyFound || !isPlanetEntry(body)) continue;
		if (bodyName === station) return ok(body);
		const dist = colonySeparationKm(body, host, asteroidAU ?? 0);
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
	return industryEta(colony, project, project.totalBp);
}

export function addConstructionProject(
	bodyName: string,
	installationId: ColonyInstallationId,
	quantity: number,
	allocationPct: number,
): ColonyConstructionProject | null {
	const [colony, found] = getColony(bodyName);
	if (!found || quantity <= 0 || allocationPct <= 0) return null;
	if (colony.population <= 0 && INSTALLATION_WORKERS[INSTALLATION_KEYS[installationId]] > 0)
		return null;
	const tech = getConstructionDef(installationId).prerequisiteTech;
	if (tech && !state.researchedTechs.has(tech)) return null;
	return queueConstruction(colony, installationId, quantity, allocationPct, "player");
}

function queueConstruction(
	colony: ColonyState,
	installationId: ColonyInstallationId,
	quantity: number,
	allocationPct: number,
	owner: ColonyConstructionProject["owner"],
): ColonyConstructionProject {
	const def = getConstructionDef(installationId);
	const project: ColonyConstructionProject = {
		totalBp: def.bpCost * getConstructionBpMultiplier(colony),
		resourceCost: { ...def.resourceCost },
		consumed: {},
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
	const decision = governorDecide(colony, state, getColonyEnvironment(colony));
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
	const def = getProductionDef(itemId);
	if (!def || quantity <= 0 || allocationPct <= 0) return null;
	if (def.prerequisiteTech && !state.researchedTechs.has(def.prerequisiteTech)) return null;
	const project: ColonyProductionProject = {
		totalBp: def.bpCost,
		resourceCost: { ...def.resourceCost },
		consumed: {},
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

function withDesignEngine(
	design: Parameters<typeof computeShipResourceCost>[0] & { engineDesignId?: string },
) {
	return {
		...design,
		engineDesign: design.engineDesign ?? state.engineDesigns.get(design.engineDesignId ?? ""),
	};
}

export function getShipbuildBpPerDay(colony: ColonyState): number {
	const qualities = computeColonyQualities(colony);
	return BASE_SHIPBUILD_BP_RATE * colony.installations.shipyard * qualities.shipbuilding;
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

function reserveBuildMaterials(
	project: MineralProject,
	available: Record<string, number>,
): boolean {
	let blocked = false;
	for (const [id, amount] of Object.entries(project.resourceCost)) {
		available[id] = (available[id] ?? 0) - Math.max(0, amount - (project.consumed[id] ?? 0));
		blocked ||= available[id] < 0;
	}
	return blocked;
}

function previewYardSlot(
	colony: ColonyState,
	job: MineralProject,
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
		aheadBlocked = reserveBuildMaterials(project, resources) || aheadBlocked;
	}
	const materials = Object.entries(job.resourceCost).map(([id, total]) => {
		const required = Math.max(0, total - (job.consumed[id] ?? 0));
		return { id, required, shortfall: Math.max(0, required - Math.max(0, resources[id] ?? 0)) };
	});
	const totalBp = Math.max(0, job.totalBp - job.progressBp);
	const startDays = queued?.paused || aheadBlocked || bpPerDay <= 0 ? null : aheadBp / bpPerDay;
	const finishDays =
		startDays === null || materials.some((item) => item.shortfall > 0)
			? null
			: startDays + totalBp / bpPerDay;
	const active = colony.shipbuildProjects.find((project) => !project.paused);
	const bottleneck = queued?.paused
		? null
		: (getMineralBottleneck(colony, job, bpPerDay, resources) ??
			(aheadBlocked && active ? getMineralBottleneck(colony, active, bpPerDay) : null));
	return { totalBp, materials, startDays, finishDays, aheadBlocked, bpPerDay, bottleneck };
}

export function previewShipbuild(
	colony: ColonyState,
	design: Parameters<typeof withDesignEngine>[0],
) {
	const specs = withDesignEngine(design);
	return previewYardSlot(colony, {
		totalBp: computeShipBuildPoints(specs),
		progressBp: 0,
		consumed: {},
		resourceCost: computeShipResourceCost(specs),
	});
}

export function previewQueuedShipbuild(colony: ColonyState, project: ColonyShipbuildProject) {
	return previewYardSlot(colony, project, project);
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
		undefined,
		state.frontier.findUnlocks,
	);
	if (issues.some((issue) => issue.severity === "block")) return null;
	const specs = withDesignEngine(design);
	const resourceCost = computeShipResourceCost(specs);
	const totalBp = computeShipBuildPoints(specs);
	const project: ColonyShipbuildProject = {
		id: `shipbuild-${state.idCounters.project++}`,
		designId,
		shipName,
		totalBp,
		progressBp: 0,
		paused: false,
		resourceCost,
		consumed: {},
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
	const design = state.shipDesigns.get(project.designId);
	if (!design) return;
	const spend = spendColonyMinerals(colony, project, bpGain);
	recordMineralWork(project, spend, bpGain, simDtDays);
	if (!spend.complete) return;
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

export function consumeColonyFuel(bodyName: string, amountKg: number): number {
	const [colony, found] = getColony(bodyName);
	if (amountKg <= 0) return 0;
	if (!found || !canRefuel(bodyName)) return 0;
	const consumed = Math.min(colony.stockpile.fuelKg, amountKg);
	colony.stockpile.fuelKg -= consumed;
	return consumed;
}

export function consumeColonySupplies(bodyName: string, amount: number): number {
	const [colony, found] = getColony(bodyName);
	if (amount <= 0) return 0;
	if (!found) return 0;
	const consumed = Math.min(colony.stockpile.supplies, amount);
	colony.stockpile.supplies -= consumed;
	return consumed;
}

function recordFlow(colony: ColonyState, id: string, kgPerDay: number): void {
	colony.flow ??= {};
	colony.flow[id] = (colony.flow[id] ?? 0) + kgPerDay;
}

const FREIGHT_FLOW_WINDOW_DAYS = 30;
const freightDeliveries = new WeakMap<ColonyState, Map<number, Record<string, number>>>();

export function recordFreightDelivery(colony: ColonyState, id: string, kg: number): void {
	const day = Math.floor(state.simTime.days);
	let deliveries = freightDeliveries.get(colony);
	if (!deliveries) {
		deliveries = new Map();
		freightDeliveries.set(colony, deliveries);
	}
	const daily = deliveries.get(day) ?? {};
	daily[id] = (daily[id] ?? 0) + kg;
	deliveries.set(day, daily);
	recordFlow(colony, id, kg / FREIGHT_FLOW_WINDOW_DAYS);
}

function includeRecentFreightFlow(colony: ColonyState): void {
	const cutoff = Math.floor(state.simTime.days) - FREIGHT_FLOW_WINDOW_DAYS;
	const deliveries = freightDeliveries.get(colony);
	for (const [day, shipment] of deliveries ?? []) {
		if (day <= cutoff) deliveries?.delete(day);
		else
			for (const [id, kg] of Object.entries(shipment))
				recordFlow(colony, id, kg / FREIGHT_FLOW_WINDOW_DAYS);
	}
}

export function canPlanOutpost(body: BodyEntry): boolean {
	return (
		isPlanetEntry(body) &&
		isSurveyable(body) &&
		body.survey.surveyLevel > 0 &&
		isSolidSite(body.data) &&
		(body.data.type === "Moon" || body.data.type === "Dwarf Planet" || body.data.type === "Planet")
	);
}

export function foundOutpost(body: BodyEntry): ColonyState | undefined {
	if (!canPlanOutpost(body) || hasStockpile(body.data.name)) return undefined;
	const installations: ColonyInstallations = {
		constructionFactory: 0,
		repairYard: 0,
		fuelDepot: 0,
		mine: 0,
		lab: 0,
		school: 0,
		academy: 0,
		storage: 1,
		shipyard: 0,
		automatedMine: 0,
		massDriver: 0,
		fuelRefinery: 0,
		hydroponics: 0,
	};
	const colony = createColony(body.data.name, `${body.data.name} Outpost`, 0, installations);
	state.colonies.set(colony.bodyName, colony);
	pushGameLog("Ship", `Founded an outpost at ${colony.bodyName}`, { colony: colony.bodyName });
	return colony;
}

function mineableDeposits(body: BodyEntry) {
	if (!isSurveyable(body) || body.survey.surveyLevel <= 0) return [];
	return body.survey.deposits.filter(
		(deposit) =>
			deposit.minSurveyLevel <= body.survey.surveyLevel &&
			deposit.quantity > deposit.mined &&
			getResourceDef(deposit.resourceId)?.minable,
	);
}

export function projectAutomatedMine(body: BodyEntry) {
	const mining = getSiteProfileAt(body.data.name)?.multipliers.mining ?? 1;
	return mineableDeposits(body).map((deposit) => ({
		id: deposit.resourceId,
		remaining: deposit.quantity - deposit.mined,
		rate: BASE_MINING_RATE * deposit.accessibility * mining,
	}));
}

function tickMining(colony: ColonyState, simDtDays: number, qualities: ColonyQualities): void {
	const mining = getSiteProfileAt(colony.bodyName)?.multipliers.mining ?? 1;
	const count =
		colony.installations.mine * qualities.mining + colony.installations.automatedMine * mining;
	if (count <= 0) return;
	const [body, found] = findBody(colony.bodyName);
	if (!found) return;
	for (const deposit of mineableDeposits(body)) {
		const amount = Math.min(
			deposit.quantity - deposit.mined,
			BASE_MINING_RATE * count * deposit.accessibility * simDtDays,
		);
		deposit.mined += amount;
		if (deposit.resourceId === "methane" && colony.bodyName !== state.homeworldBodyName) {
			colony.localMethane =
				Math.min(colony.localMethane ?? 0, colony.stockpile.resources.methane ?? 0) + amount;
		}
		addColonyStock(colony.bodyName, deposit.resourceId, amount);
		recordFlow(colony, deposit.resourceId, amount / simDtDays);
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

export function getIndustryAllocations(colony: ColonyState): Map<string, number> {
	const projects = listIndustryProjects(colony);
	const total = getColonyBuildPointsPerDay(colony);
	const rates = allocateCapacity(
		projects.map((project) => ({
			allocationPct: industryAllocationPct(colony, project),
			paused: project.paused,
			maxCapacity:
				lastMineralWork.get(project)?.effective ??
				planMineralSpend(project, colony.stockpile.resources, total).bp,
		})),
		total,
	);
	return new Map(projects.map((project, i) => [project.id, rates[i]]));
}

function industryEta(colony: ColonyState, project: IndustryProject, bpCost: number): number | null {
	const rate = getIndustryAllocations(colony).get(project.id) ?? 0;
	return rate > 0
		? Math.max(0, project.quantityRemaining * bpCost - project.progressBp) / rate
		: null;
}

function finishIndustryUnit(colony: ColonyState, project: IndustryProject): void {
	project.progressBp = 0;
	project.consumed = {};
	project.quantityRemaining--;
	if (!("installationId" in project)) {
		colony.stockpile.flatPacked[project.itemId] =
			(colony.stockpile.flatPacked[project.itemId] ?? 0) + 1;
		return;
	}
	colony.installations[INSTALLATION_KEYS[project.installationId]]++;
	if (project.owner !== "governor" || project.quantityRemaining > 0) return;
	const governor = getGovernor(colony, state);
	if (governor) {
		const skill = governorSkillFor(project.installationId);
		governor.skills[skill] = Math.min(0.5, governor.skills[skill] + 0.01);
		governor.experience++;
	}
}

function workIndustryJob(
	colony: ColonyState,
	project: IndustryProject,
	budget: number,
	days: number,
): number {
	let spent = 0;
	while (project.quantityRemaining > 0) {
		const spend = spendColonyMinerals(colony, project, Math.max(0, budget - spent));
		spent += spend.bp;
		if (!spend.complete || spent >= budget) {
			recordMineralWork(project, { ...spend, bp: spent }, budget, days);
			if (spend.complete) finishIndustryUnit(colony, project);
			break;
		}
		finishIndustryUnit(colony, project);
	}
	return spent;
}

/** Construction and production share factories. Each job returns unused BP to the queue. */
function tickIndustry(colony: ColonyState, simDtDays: number, qualities: ColonyQualities): void {
	const total =
		BASE_CONSTRUCTION_BP_RATE *
		colony.installations.constructionFactory *
		qualities.construction *
		simDtDays;
	let remaining = total;
	for (const project of listIndustryProjects(colony)) {
		if (project.paused || total <= 0) continue;
		const [budget] = allocateCapacity(
			[{ allocationPct: industryAllocationPct(colony, project) }],
			total,
			remaining,
		);
		if (budget <= 0) {
			lastMineralWork.delete(project);
			continue;
		}
		remaining = Math.max(0, remaining - workIndustryJob(colony, project, budget, simDtDays));
	}
	colony.constructionProjects = colony.constructionProjects.filter((p) => p.quantityRemaining > 0);
	colony.productionProjects = colony.productionProjects.filter((p) => p.quantityRemaining > 0);
}

const lastMineralWork = new WeakMap<
	MineralProject,
	{ limiting?: string; effective: number; nominal: number }
>();

function recordMineralWork(
	project: MineralProject,
	plan: Pick<ReturnType<typeof planMineralSpend>, "bp" | "limiting">,
	allocatedBp: number,
	days: number,
): void {
	lastMineralWork.set(project, {
		limiting: plan.limiting,
		effective: plan.bp / days,
		nominal: allocatedBp / days,
	});
}

export function getLimitingMineral(
	project: MineralProject,
	resources: ColonyState["stockpile"]["resources"],
	bpPerDay: number,
): string | null {
	return bpPerDay > 0 ? (planMineralSpend(project, resources, bpPerDay).limiting ?? null) : null;
}

export function getMineralBottleneck(
	colony: ColonyState,
	project: MineralProject,
	bpPerDay: number,
	resources = colony.stockpile.resources,
) {
	const limiting = getLimitingMineral(project, resources, bpPerDay);
	if (!limiting) return null;
	const sample = lastMineralWork.get(project);
	const inflow = colony.flow?.[limiting] ?? 0;
	const stock = Math.max(0, resources[limiting] ?? 0);
	const perBp = (project.resourceCost[limiting] ?? 0) / Math.max(1, project.totalBp);
	const effective =
		sample?.limiting === limiting
			? sample.effective
			: Math.min(bpPerDay, perBp > 0 ? Math.max(0, inflow) / perBp : 0);
	const nominal = sample?.limiting === limiting ? sample.nominal : bpPerDay;
	const name = getResourceDef(limiting)?.name ?? limiting;
	const format = (value: number) => Number(value.toFixed(2)).toLocaleString();
	if (effective <= 0 && stock <= 0 && inflow <= 0)
		return `Waiting for ${name} (0 stock, ${format(inflow)}/d inflow)`;
	return `${format(effective)} / ${format(nominal)} BP/day · limited by ${name} (need ${format(nominal * perBp)}/d, inflow ${format(inflow)}/d, stock ${format(stock)})`;
}

export function getIndustryBottleneck(
	colony: ColonyState,
	project: IndustryProject,
): string | null {
	return project.paused
		? null
		: getMineralBottleneck(
				colony,
				project,
				(getColonyBuildPointsPerDay(colony) * industryAllocationPct(colony, project)) / 100,
			);
}

export const COLONY_SUPPLY_WARNING_DAYS = 90;
export const COLONY_STAFFING_WARNING_RATIO = 0.5;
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
	if (
		qualities.staffingRatio < COLONY_STAFFING_WARNING_RATIO &&
		shouldWarn(`${colony.bodyName}:understaffed`)
	) {
		addCoalescedNotification(
			"colony-understaffed",
			`${colony.name}: severe understaffing (${Math.round(qualities.staffingRatio * 100)}%)`,
			colony.bodyName,
			5000,
		);
	}

	const activeConstruction = [...colony.constructionProjects, ...colony.productionProjects].some(
		(p) => !p.paused,
	);
	if (
		colony.installations.constructionFactory > 0 &&
		!activeConstruction &&
		shouldWarn(`${colony.bodyName}:idle-factory`)
	) {
		addCoalescedNotification(
			"colony-idle",
			`${colony.name}: construction factories idle`,
			{ bodyName: colony.bodyName, cause: "idle factories" },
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
			{ bodyName: colony.bodyName, cause: "idle labs" },
			5000,
		);
	}

	const blockedProject = colony.constructionProjects.find(
		(p) => !p.paused && lastMineralWork.get(p)?.limiting,
	);
	if (blockedProject && shouldWarn(`${colony.bodyName}:blocked`)) {
		const def = getConstructionDef(blockedProject.installationId);
		addCoalescedNotification(
			"colony-blocked",
			`${colony.name}: ${def.name} blocked — insufficient resources`,
			{ bodyName: colony.bodyName, cause: def.id },
			5000,
		);
	}

	const { runway } = computeColonySupplies(
		colony,
		state.supplyMultiplier,
		getColonyEnvironment(colony),
	);
	if (runway < COLONY_SUPPLY_WARNING_DAYS && shouldWarn(`${colony.bodyName}:low-supplies`))
		notifyLowColonySupplies(colony, Math.floor(runway));
}

// Plan every shipment before applying any, so newly received ore can't hop twice in one tick.
function settleMassDrivers(colonies: readonly ColonyState[], days: number): void {
	const shipments = colonies.flatMap((source) => {
		const id = source.massDriverResource;
		const target = source.massDriverTarget && state.colonies.get(source.massDriverTarget);
		if (
			source.installations.massDriver <= 0 ||
			!target ||
			target === source ||
			target.installations.massDriver <= 0 ||
			!id ||
			!getResourceDef(id)?.minable
		)
			return [];
		const [from] = findBody(source.bodyName);
		const [to] = findBody(target.bodyName);
		if (!from || !to) return [];
		const distanceAU = distanceKmBetween(from, to) / AU_TO_KM;
		const rate = getSiteProfileAt(source.bodyName)?.multipliers.massDriver ?? 1;
		const capacity = (500 * rate * source.installations.massDriver * days) / Math.max(1, distanceAU);
		const amount = Math.min(source.stockpile.resources[id] ?? 0, capacity);
		return amount > 0 ? [{ source, target, id, amount }] : [];
	});
	for (const { source, target, id, amount } of shipments) {
		source.stockpile.resources[id] -= amount;
		if (id === "methane" && source.localMethane !== undefined)
			source.localMethane = Math.max(0, source.localMethane - amount);
		addColonyStock(target.bodyName, id, amount);
		if (source.bodyName !== state.homeworldBodyName) recordOffworldOreDelivery(target.bodyName);
		recordFlow(source, id, -amount / days);
		recordFlow(target, id, amount / days);
	}
}

export function setMassDriverRoute(
	colony: ColonyState,
	target: string | null,
	resource: string | null,
): boolean {
	if (
		target &&
		(target === colony.bodyName || !state.colonies.get(target)?.installations.massDriver)
	)
		return false;
	if (resource && !getResourceDef(resource)?.minable) return false;
	colony.massDriverTarget = target;
	colony.massDriverResource = resource;
	return true;
}

function dailySupplyDrain(colony: ColonyState): number {
	return getColonyDailySupplyDrain(colony, state.supplyMultiplier, getColonyEnvironment(colony));
}

function deployHabitatPod(colony: ColonyState): void {
	const previousDrain = dailySupplyDrain(colony);
	if (colony.population === 0) {
		colony.name = `${colony.bodyName} Colony`;
		// Staffed industry needs an initial factory in order to build more installations.
		colony.installations.constructionFactory = Math.max(1, colony.installations.constructionFactory);
	}
	colony.population += 250_000;
	colony.stockpile.supplies += 30 * (dailySupplyDrain(colony) - previousDrain);
}

export function assembleFlatPack(colony: ColonyState, flatPackId: string): boolean {
	const count = colony.stockpile.flatPacked[flatPackId] ?? 0;
	const installKey = getProductionDef(flatPackId)?.installation;
	if (count < 1 || (!installKey && flatPackId !== "flat-habitat-pod")) return false;
	if (count === 1) delete colony.stockpile.flatPacked[flatPackId];
	else colony.stockpile.flatPacked[flatPackId] = count - 1;
	if (installKey) colony.installations[installKey]++;
	else deployHabitatPod(colony);
	return true;
}

export const HOMEWORLD_FUEL_FLOOR_KG = 50_000;
const HOMEWORLD_FUEL_FLOOR_RATE = 1_000; // kg/day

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
	const local = Math.min(colony.localMethane ?? 0, methaneAvailable);
	const localUsed = Math.min(local, methaneUsed);
	if (colony.localMethane !== undefined) colony.localMethane = local - localUsed;
	recordLocalRefining(colony, localUsed * METHANE_TO_FUEL_RATIO);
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

function restoreHomeworldFuelFloor(colony: ColonyState, days: number): void {
	const { stockpile, installations } = colony;
	if (
		colony.bodyName !== state.homeworldBodyName ||
		state.frontier.milestones?.["self-fueling"] !== undefined
	)
		return;
	if (installations.fuelRefinery > 0 && (stockpile.resources.methane ?? 0) > 0) return;
	const missing = Math.max(0, HOMEWORLD_FUEL_FLOOR_KG - stockpile.fuelKg);
	stockpile.fuelKg += Math.min(missing, HOMEWORLD_FUEL_FLOOR_RATE * days);
}

function tickIndustryAndServices(colony: ColonyState, simDtDays: number): void {
	restoreHomeworldFuelFloor(colony, simDtDays);
	const supplies = colony.stockpile.supplies;
	const { net, deficit } = computeColonySupplies(
		colony,
		state.supplyMultiplier,
		getColonyEnvironment(colony),
	);
	tickFieldExpedition(colony, simDtDays, net);
	reviewGovernorPolicy(colony);
	const qualities = computeColonyQualities(colony);
	if (colony.installations.academy > 0) {
		const { schoolBonus, navalBonus } = getAcademyBonuses(colony);
		const supplyPenalty = meanTrainingSupplyPenalty(supplies, deficit, simDtDays);
		const quality = (1 + schoolBonus) * (1 + navalBonus) * qualities.staffingRatio * supplyPenalty;
		tickAcademyTraining(colony, simDtDays, quality, schoolBonus);
	}
	tickShipbuilding(colony, simDtDays, qualities);
	tickIndustry(colony, simDtDays, qualities);
	tickFuelRefinery(colony, simDtDays, qualities);
	tickResearch(colony, simDtDays);
	checkColonyWarnings(colony, qualities);
}

function tickColonyPhases(colonies: readonly ColonyState[], simDtDays: number): void {
	if (simDtDays <= 0) return;
	for (const colony of colonies) {
		colony.flow = {};
		includeRecentFreightFlow(colony);
		tickMining(colony, simDtDays, computeColonyQualities(colony));
	}
	settleMassDrivers(colonies, simDtDays);
	for (const colony of colonies) tickIndustryAndServices(colony, simDtDays);
}

export function tickColony(colony: ColonyState, simDtDays: number): void {
	tickColonyPhases([colony], simDtDays);
}

export function tickColonies(simDtDays: number): void {
	tickColonyPhases([...state.colonies.values()], simDtDays);
}
