import { getHullMaterial } from "../data/components";
import { crewDeploymentDays, findResearch } from "../data/research";
import { getSolStarterSeams } from "../data/resources";
import { computeShipSalvage, deriveOperationalProfile } from "../math/ship-design-calc";
import { ENGINE_TYPES } from "../math/ship-physics";
import type {
	AppState,
	CategoryKey,
	CategoryVisibility,
	ColonyProductionProject,
	ColonyState,
	FleetState,
	IdCounters,
	PersonnelState,
	SavedShipData,
	SavedStateData,
	ShipEntry,
	SurveyState,
} from "../types";
import { isShipEntry, isSurveyable } from "../types";
import {
	computeSupplyDrain,
	getColonyDailySupplyDrain,
	getConstructionDef,
	getProductionDef,
	normalizeInstallations,
} from "./colony-economy";
import { GameClock } from "./game-clock";
import { defaultGovernorPolicy, GOVERNOR_LOG_LIMIT } from "./governor";

export const MAX_CLICK_DIST = 50;
export const PERSONNEL_HISTORY_LIMIT = 20;

// Simulation epoch: January 20, 2038 (day after Unix Y2K38 overflow)
const SIM_EPOCH: Date = new Date(2038, 0, 20);

export function simTimeToDate(simTime: number): Date {
	const ms = simTime * 86400000;
	return new Date(SIM_EPOCH.getTime() + ms);
}

export function truncateDate(date: Date, speed: number): Date {
	if (speed >= 30) {
		date.setDate(1);
		date.setHours(0, 0, 0, 0);
	} else if (speed >= 8 / 24) {
		date.setHours(0, 0, 0, 0);
	} else if (speed >= 1 / 24) {
		date.setMinutes(0, 0, 0);
	} else if (speed >= 2 / 1440) {
		date.setSeconds(0, 0);
	}
	return date;
}

export function formatDateTime(date: Date): string {
	const y = date.getFullYear();
	const mo = String(date.getMonth() + 1).padStart(2, "0");
	const d = String(date.getDate()).padStart(2, "0");
	const h = String(date.getHours()).padStart(2, "0");
	const mi = String(date.getMinutes()).padStart(2, "0");
	const s = String(date.getSeconds()).padStart(2, "0");
	return `${y}-${mo}-${d} ${h}:${mi}:${s}`;
}

/** Log with in-game datetime prefix. */
export function gameLog(...args: unknown[]): void {
	console.log(`[${state.simTime.formatDateTime()}]`, ...args);
}

/** Warn with in-game datetime prefix. */
export function gameWarn(...args: unknown[]): void {
	console.warn(`[${state.simTime.formatDateTime()}]`, ...args);
}

export function speedLabel(timeSpeed: number): string {
	if (timeSpeed === 0) return "Paused";
	if (timeSpeed < 1) return `${Math.round(timeSpeed * 24)} hrs / sec`;
	if (timeSpeed < 30) return `${timeSpeed} day${timeSpeed === 1 ? "" : "s"} / sec`;
	return `${Math.round(timeSpeed / 30)} month${timeSpeed < 60 ? "" : "s"} / sec`;
}

export const MASTER_SEED: number = 42;
const SAVE_KEY = "solar-sim-state";
const SAVE_VERSION = 13;

function newIdCounters(): IdCounters {
	return {
		design: 0,
		project: 0,
		scientist: 0,
		officer: 0,
		administrator: 0,
		fleet: 0,
		"fleet-order": 0,
		ship: 0,
		notification: 0,
		command: 0,
	};
}

export const state: AppState = {
	bodyMeshes: [],
	asteroidBelts: [],
	selectedBody: null,
	flyTo: null,
	simTime: new GameClock(0),
	timeSpeed: 0,
	backgroundSim: false,
	currentSystemKey: "sol",
	homeworldBodyName: "Earth",
	frontier: {},
	systemLuminosity: 1,
	discoveredSystems: new Map(),
	masterRng: null,
	randomClickCount: 0,
	personnelRngDraws: 0,
	BODIES: null,
	COMETS: null,
	ASTEROID_BELTS: null,
	categoryVisibility: Object.fromEntries(
		(
			[
				"Star",
				"Planet",
				"Dwarf Planet",
				"Centaur",
				"Moon",
				"Comet",
				"Asteroid",
				"Ship",
			] as CategoryKey[]
		).map((k) => [
			k,
			{
				labels: true,
				orbits: k !== "Comet" && k !== "Dwarf Planet" && k !== "Centaur" && k !== "Asteroid",
				trails:
					k === "Comet" || k === "Dwarf Planet" || k === "Centaur" || k === "Asteroid" || k === "Ship",
			},
		]),
	) as Record<CategoryKey, CategoryVisibility>,
	debugStepFrames: 0,
	debugStepSpeed: 0,
	renderNeeded: true,
	surveyMultiplier: 0.1,
	repairMultiplier: 1,
	refuelMultiplier: 1,
	moraleMultiplier: 1,
	trainingMultiplier: 1,
	supplyMultiplier: 1,
	fuelBurnMultiplier: 1,
	depotQuality: 1,
	shipIntents: new Map(),
	colonies: new Map(),
	scientists: new Map(),
	officers: new Map(),
	administrators: new Map(),
	fleets: new Map(),
	lostShips: [],
	researchProjects: new Map(),
	gameLog: [],
	researchedTechs: new Set(),
	notifications: [],
	notificationPauseConfig: {
		info: false,
		"survey-complete": false,
		"low-fuel": false,
		"low-morale": false,
		"maintenance-needed": false,
		"mission-complete": true,
		malfunction: true,
		"ship-destroyed": true,
		"transfer-complete": false,
		"action-complete": false,
		"colony-understaffed": false,
		"colony-idle": false,
		"colony-blocked": false,
		"colony-low-supplies": false,
		"ship-built": false,
		"fleet-diverted": false,
		"scientist-graduated": false,
		"personnel-graduated": false,
		crisis: true,
	},
	firstSurveyCompleted: false,
	surveyedCount: 0,
	totalSurveyableCount: 0,
	engineDesigns: new Map(),
	shipDesigns: new Map(),
	missileDesigns: new Map(),
	turretDesigns: new Map(),
	sensorDesigns: new Map(),
	idCounters: newIdCounters(),
};

function saveSurveys(): NonNullable<SavedStateData["surveys"]> {
	const bodies: [string, SurveyState][] = [];
	for (const entry of state.bodyMeshes) {
		if (
			isSurveyable(entry) &&
			(entry.survey.surveyLevel > 0 || entry.survey.deposits.some((deposit) => deposit.mined > 0))
		) {
			bodies.push([entry.data.name, entry.survey]);
		}
	}
	const asteroids: [string, SurveyState][] = [];
	for (const belt of state.asteroidBelts) {
		for (const asteroid of belt.asteroids) {
			if (
				asteroid.survey.surveyLevel > 0 ||
				asteroid.survey.deposits.some((deposit) => deposit.mined > 0)
			) {
				asteroids.push([asteroid.designation, asteroid.survey]);
			}
		}
	}
	return { bodies, asteroids };
}

export function restoreSurveyState(saved: SavedStateData): void {
	const bodies = new Map(saved.surveys?.bodies);
	const asteroids = new Map(saved.surveys?.asteroids);
	for (const entry of state.bodyMeshes) {
		const survey = bodies.get(entry.data.name);
		if (survey && isSurveyable(entry)) entry.survey = structuredClone(survey);
	}
	for (const belt of state.asteroidBelts) {
		for (const asteroid of belt.asteroids) {
			const survey = asteroids.get(asteroid.designation);
			if (survey) asteroid.survey = structuredClone(survey);
		}
	}
	state.firstSurveyCompleted = saved.firstSurveyCompleted ?? false;
}

export function saveState(): boolean {
	if (state.isSandboxDemo) return false;
	const systems: SavedStateData["discoveredSystems"] = [];
	state.discoveredSystems.forEach((sys, key) => {
		if (key === "sol" || sys.seed === null) return;
		systems.push({ key, name: sys.name, seed: sys.seed, luminosity: sys.systemData.luminosity });
	});
	const ships: SavedShipData[] = state.bodyMeshes
		.filter(isShipEntry)
		.filter((ship) => ship.status !== "lost")
		.map((ship) => ({
			name: ship.data.name,
			id: ship.id,
			designId: ship.designId,
			status: ship.status,
			radiationDoseDays: ship.radiationDoseDays ?? 0,
			radiationCrisisCount: ship.radiationCrisisCount,
			lastCrisisDay: ship.lastCrisisDay,
			interruptedScan: ship.interruptedScan,
			burnMode: ship.burnMode,
			color: ship.data.color,
			stats: ship.designStats,
			dryMassKg: ship.dryMassKg,
			fuelCapacityKg: ship.fuelCapacityKg,
			action: ship.action,
			immediateCommand: ship.immediateCommand,
			stationTarget: ship.stationTarget,
			angle: ship.angle,
			orbitA: ship.orbitA,
			distance: ship.data.distance,
			position: ship.mesh?.position && {
				x: ship.mesh.position.x,
				y: ship.mesh.position.y,
				z: ship.mesh.position.z,
			},
			pendingTransfer: ship.pendingTransfer,
			missionTransferStepId: ship.missionTransferStepId,
			cargoTransfer: ship.cargoTransfer,
			hostPlanetName: ship.hostPlanetName,
			keelDate: ship.keelDate,
			fuelKg: ship.fuelKg,
			engineId: ship.engineId,
			crew: { ...ship.crew },
			captainId: ship.captainId,
			fleetId: ship.fleetId,
			fleetCompletedOrderId: ship.fleetCompletedOrderId,
			passengers: (ship.passengers ?? []).map((passenger) => ({ ...passenger })),
			maintenance: { ...ship.maintenance },
			commandTree: { entries: [...ship.commandTree.entries] },
			cargoHold: { ...(ship.cargoHold ?? {}) },
			offworldOre: ship.offworldOre && { ...ship.offworldOre },
			missionOrders: (ship.missionOrders ?? []).map((s) => ({ ...s })),
			missionOrderIndex: ship.missionOrderIndex ?? 0,
			...(ship.surveyPlan
				? {
						surveyPlan: {
							targets: [...ship.surveyPlan.targets],
							accelG: ship.surveyPlan.accelG,
							returnFuelKg: ship.surveyPlan.returnFuelKg,
						},
					}
				: {}),
			...(ship.shipState === "transferring"
				? {
						shipState: ship.shipState,
						transferTarget: ship.transferTarget ?? undefined,
						transferOrigin: ship.transferOrigin,
						transferStartTime: ship.transferStartTime,
						transferTimeDays: ship.transferTimeDays,
						physicalStartTime: ship.physicalStartTime,
						physicalDurationDays: ship.physicalDurationDays,
						physicalOriginBodyName: ship.physicalOriginBodyName,
						transferArrivalNotBeforeDay: ship.transferArrivalNotBeforeDay,
						visualStartTime: ship.visualStartTime,
						visualDurationDays: ship.visualDurationDays,
						transferFuelTotal: ship.transferFuelTotal,
						transferAccelG: ship.transferAccelG,
						transferDisplayStart: ship.transferDisplayStart,
						transferDisplayDays: ship.transferDisplayDays,
						p0x: ship.p0x,
						p0y: ship.p0y,
						p0z: ship.p0z,
						t0x: ship.t0x,
						t0y: ship.t0y,
						t0z: ship.t0z,
						p1x: ship.p1x,
						p1y: ship.p1y,
						p1z: ship.p1z,
						t1x: ship.t1x,
						t1y: ship.t1y,
						t1z: ship.t1z,
					}
				: {}),
		}));

	const data: SavedStateData = {
		version: SAVE_VERSION,
		simTime: state.simTime.days,
		currentSystemKey: state.currentSystemKey,
		homeworldBodyName: state.homeworldBodyName,
		frontier: { ...state.frontier, wrecks: state.frontier.wrecks ?? [] },
		randomClickCount: state.randomClickCount,
		personnelRngDraws: state.personnelRngDraws,
		discoveredSystems: systems,
		ships,
		colonies: Array.from(state.colonies.values(), deepCopyColony),
		scientists: Array.from(state.scientists.values()).map((scientist) => ({
			...scientist,
			projectQueue: [...scientist.projectQueue],
			categoryBonuses: { ...scientist.categoryBonuses },
			completedProjects: [...scientist.completedProjects],
			experienceByCategory: { ...scientist.experienceByCategory },
		})),
		officers: [...state.officers.values()],
		administrators: [...state.administrators.values()],
		fleets: [...state.fleets.values()].map(copyFleet),
		lostShips: state.lostShips.map(copyLostShip),
		researchProjects: Array.from(state.researchProjects.values()).map((project) => ({ ...project })),
		gameLog: state.gameLog.map((entry) => ({
			...entry,
			meta: entry.meta ? { ...entry.meta } : undefined,
		})),
		researchedTechs: Array.from(state.researchedTechs.values()),
		engineDesigns: Array.from(state.engineDesigns.values()),
		shipDesigns: Array.from(state.shipDesigns.values()).map((d) => ({
			...d,
			components: [...d.components],
		})),
		idCounters: { ...state.idCounters },
		surveys: saveSurveys(),
		bodyAngles: state.bodyMeshes
			.filter((entry) => !isShipEntry(entry))
			.map((entry) => [entry.data.name, entry.angle]),
		shipIntents: Array.from(state.shipIntents.values()),
		firstSurveyCompleted: state.firstSurveyCompleted,
		missileDesigns: Array.from(state.missileDesigns.values()),
		turretDesigns: Array.from(state.turretDesigns.values()),
		sensorDesigns: Array.from(state.sensorDesigns.values()),
	};
	try {
		localStorage.setItem(SAVE_KEY, JSON.stringify(data));
		return true;
	} catch (_) {
		return false;
	}
}

function migrateShipsV5(ships: SavedStateData["ships"]): void {
	for (const ship of ships) {
		const m = ship.maintenance as unknown as Record<string, unknown>;
		if (m.totalAge === undefined) m.totalAge = m.age;
		if (m.lastRefitAge === undefined) m.lastRefitAge = 0;
	}
}

function migrateColoniesV8(colonies: SavedStateData["colonies"]): void {
	for (const colony of colonies ?? []) {
		const s = colony.stockpile as unknown as Record<string, unknown>;
		if (!s.flatPacked) s.flatPacked = {};
		const c = colony as unknown as Record<string, unknown>;
		if (!c.productionProjects) c.productionProjects = [];
	}
}

function migrateColoniesV9(colonies: SavedStateData["colonies"]): void {
	for (const colony of colonies ?? []) {
		const c = colony as unknown as Record<string, unknown>;
		if (!c.shipbuildProjects) c.shipbuildProjects = [];
	}
}

function migrateEarthSupplies(colony: ColonyState): void {
	if (colony.bodyName !== "Earth") return;
	const oldDrain =
		computeSupplyDrain(colony.population, 1, 1) + (colony.installations.school ?? 0) * 25;
	const newDrain = getColonyDailySupplyDrain(colony, 1, { isHomeworld: true });
	if (oldDrain > 0) colony.stockpile.supplies *= newDrain / oldDrain;
}

function migrateProductionV12(project: ColonyProductionProject): void {
	const def = getProductionDef(project.itemId);
	if (!def) return;
	project.totalBp = def.bpCost;
	project.resourceCost = { ...def.resourceCost };
	project.consumed = {};
}

function migrateColoniesV12(colonies: SavedStateData["colonies"]): void {
	for (const colony of colonies ?? []) {
		colony.installations = normalizeInstallations(colony.installations);
		migrateEarthSupplies(colony);
		colony.massDriverResource = null;
		for (const project of colony.constructionProjects ?? []) {
			if (String(project.installationId) === "lab") project.installationId = "research-lab";
			const def = getConstructionDef(project.installationId);
			project.totalBp = def.bpCost;
			project.resourceCost = { ...def.resourceCost };
			project.consumed = {};
		}
		for (const project of colony.productionProjects ?? []) migrateProductionV12(project);
		for (const project of colony.shipbuildProjects ?? []) project.consumed = {};
	}
}

function migrateSolSeams(saved: SavedStateData): void {
	if (saved.currentSystemKey !== "sol") return;
	for (const [name, survey] of saved.surveys?.bodies ?? []) {
		if (survey.surveyLevel <= 0) continue;
		for (const seam of getSolStarterSeams(name)) {
			if (!survey.deposits.some((deposit) => deposit.resourceId === seam.resourceId))
				survey.deposits.push(seam);
		}
	}
}

/** Before D3, derelicts retained their cargo but had no rescuable roster. */
function migrateLegacyWrecks(saved: SavedStateData): void {
	saved.frontier ??= {};
	const frontier = saved.frontier;
	if (Array.isArray(frontier.milestones)) delete frontier.milestones;
	if (frontier.wrecks?.length) return;
	frontier.wrecks = [];
	for (const ship of saved.ships ?? []) {
		if (ship?.status !== "derelict" || ship.shipState === "transferring") continue;
		const design = saved.shipDesigns?.find(({ id }) => id === ship.designId);
		const engineDesign = saved.engineDesigns?.find(({ id }) => id === design?.engineDesignId);
		const dryMassKg =
			ship.dryMassKg ??
			design?.dryMassKg ??
			ENGINE_TYPES.find(({ id }) => id === ship.engineId)?.dryMassKg ??
			0;
		frontier.wrecks.push({
			id: `wreck:${ship.id ?? ship.name}`,
			name: `${ship.name} wreck`,
			bodyName: ship.stationTarget ?? ship.hostPlanetName,
			source: "ship",
			salvage: computeShipSalvage({ ...design, engineDesign, dryMassKg }, ship.cargoHold),
			strandedPersonIds: [],
			rescueDeadlineDay: null,
			createdDay: saved.simTime,
			decayEndDay: saved.simTime + 180,
		});
		ship.cargoHold = {};
	}
}

function migrateVersionedState(migrated: SavedStateData): SavedStateData {
	if (migrated.version === 4) migrated.version = 5;
	if (migrated.version === 5) {
		migrateShipsV5(migrated.ships);
		migrated.version = 6;
	}
	if (migrated.version === 6) migrated.version = 7;
	if (migrated.version === 7) migrated.version = 8;
	if (migrated.version === 8) {
		migrateColoniesV8(migrated.colonies);
		migrated.version = 9;
	}
	if (migrated.version === 9) {
		migrateColoniesV9(migrated.colonies);
		migrated.version = 10;
	}
	if (migrated.version === 10) migrated.version = 11;
	if (migrated.version === 11) {
		migrateColoniesV12(migrated.colonies);
		migrateSolSeams(migrated);
		migrated.version = 12;
	}
	if (migrated.version === 12) {
		// Legacy generated starts seeded their first populated colony on a solid body.
		migrated.homeworldBodyName ??=
			migrated.currentSystemKey === "sol"
				? "Earth"
				: migrated.colonies?.find((colony) => colony.population > 0)?.bodyName;
		migrateLegacyWrecks(migrated);
		for (const ship of migrated.ships ?? []) ship.radiationDoseDays ??= 0;
		// Placements and discovery are reconciled after the system and its surveys are restored.
		migrated.version = 13;
	}
	return migrated;
}

function migrateSavedState(data: SavedStateData | Record<string, unknown>): SavedStateData | null {
	if ((data as Record<string, unknown>).version === 3 && (data as Record<string, unknown>).ship) {
		const legacy = (data as { ship: SavedShipData }).ship;
		return migrateVersionedState({
			...(data as SavedStateData),
			version: 4,
			discoveredSystems: [],
			ships: [
				{
					...legacy,
					name: legacy.name ?? "ISS Explorer",
					hostPlanetName: legacy.hostPlanetName ?? "Earth",
				},
			],
		});
	}

	const migrated = migrateVersionedState(data as SavedStateData);
	// D2 development saves were already v13, but had no real wreck inventory.
	if (migrated.version === 13 && !migrated.frontier?.wrecks) migrateLegacyWrecks(migrated);
	return migrated.version === SAVE_VERSION &&
		Number.isFinite(migrated.simTime) &&
		typeof migrated.currentSystemKey === "string" &&
		Array.isArray(migrated.discoveredSystems) &&
		Array.isArray(migrated.ships) &&
		migrated.ships.every(
			(ship) => typeof ship?.name === "string" && typeof ship.hostPlanetName === "string",
		)
		? migrated
		: null;
}

// Before v12, saves could omit the colony and command-staff data the runtime seeded.
const legacyStarts = new WeakSet<SavedStateData>();

export function needsLegacyStartBackfill(saved: SavedStateData): boolean {
	return legacyStarts.has(saved);
}

export function loadSavedState(): SavedStateData | null {
	try {
		const raw = localStorage.getItem(SAVE_KEY);
		if (!raw) return null;
		const data = JSON.parse(raw) as SavedStateData;
		const legacy = data.version < 12;
		const saved = migrateSavedState(data);
		if (legacy && saved) legacyStarts.add(saved);
		return saved;
	} catch (_) {
		return null;
	}
}

function restoreShipLocation(ship: ShipEntry, saved: SavedShipData): void {
	ship.keelDate = saved.keelDate ?? 0;
	ship.fuelKg = saved.fuelKg;
	ship.engineId = saved.engineId;
	ship.hostPlanetName = saved.hostPlanetName;
	if (saved.designId !== undefined) ship.designId = saved.designId;
	if (saved.stats) {
		const profile = saved.stats.operationalProfile;
		ship.designStats = {
			...saved.stats,
			operationalProfile: profile
				? Object.freeze({ ...profile })
				: ship.designStats?.operationalProfile,
		};
	}
	ship.dryMassKg = saved.dryMassKg ?? ship.dryMassKg;
	ship.fuelCapacityKg = saved.fuelCapacityKg ?? ship.fuelCapacityKg;
	ship.angle = saved.angle ?? ship.angle;
	ship.orbitA = saved.orbitA ?? ship.orbitA;
	ship.data.distance = saved.distance ?? ship.data.distance;
	if (saved.position) ship.mesh.position.set(saved.position.x, saved.position.y, saved.position.z);
}

function restoreCrewDeployment(ship: ShipEntry): void {
	const profile =
		ship.designStats?.operationalProfile ??
		state.shipDesigns.get(ship.designId ?? "")?.operationalProfile;
	if (profile?.autonomousCore) ship.crew.count = 0;
	ship.crew.deploymentLimit = crewDeploymentDays(
		ship.crew.count,
		profile?.deploymentDays ?? 180,
		state.researchedTechs,
	);
}

function restoreShipFields(ship: ShipEntry, saved: SavedShipData): void {
	if (saved.crew) ship.crew = { ...ship.crew, ...saved.crew };
	if (ship.crew) restoreCrewDeployment(ship);
	if (saved.maintenance) {
		ship.maintenance = { ...ship.maintenance, ...saved.maintenance };
		// Ensure new fields exist (forward compat)
		ship.maintenance.totalAge ??= ship.maintenance.age;
		ship.maintenance.lastRefitAge ??= 0;
	}
	if (saved.commandTree) ship.commandTree = saved.commandTree;
	ship.status = saved.status;
	ship.radiationDoseDays = Number.isFinite(saved.radiationDoseDays)
		? Math.max(0, saved.radiationDoseDays ?? 0)
		: 0;
	ship.radiationCrisisCount = saved.radiationCrisisCount;
	ship.lastCrisisDay = saved.lastCrisisDay;
	ship.interruptedScan = saved.interruptedScan && { ...saved.interruptedScan };
	ship.burnMode = saved.burnMode === "sprint" ? "sprint" : "cruise";
	ship.transferAccelG = saved.transferAccelG;
	ship.captainId = saved.captainId ?? null;
	ship.fleetId = saved.fleetId ?? null;
	ship.fleetCompletedOrderId = saved.fleetCompletedOrderId ?? null;
	ship.passengers = (saved.passengers ?? []).map((passenger) => ({ ...passenger }));
}

function restoreShipOrders(ship: ShipEntry, saved: SavedShipData): void {
	ship.action = saved.action ? { ...saved.action } : ship.action;
	ship.immediateCommand = saved.immediateCommand ?? null;
	ship.stationTarget = saved.stationTarget ?? null;
	ship.pendingTransfer = saved.pendingTransfer ?? null;
	ship.missionTransferStepId = saved.missionTransferStepId ?? null;
	ship.cargoTransfer = saved.cargoTransfer
		? { ...saved.cargoTransfer, elapsedDays: saved.cargoTransfer.elapsedDays ?? 0 }
		: undefined;
	if (saved.surveyPlan) {
		ship.surveyPlan = { ...saved.surveyPlan, returnFuelKg: saved.surveyPlan.returnFuelKg ?? 0 };
	} else {
		ship.surveyPlan = null;
	}
	ship.cargoHold = saved.cargoHold ? { ...saved.cargoHold } : {};
	ship.offworldOre = saved.offworldOre && { ...saved.offworldOre };
	ship.missionOrders = (saved.missionOrders ?? []).map((s) => ({ ...s }));
	ship.missionOrderIndex = saved.missionOrderIndex ?? 0;
}

function applySplineFields(ship: ShipEntry, saved: SavedShipData): void {
	ship.p0x = saved.p0x ?? 0;
	ship.p0y = saved.p0y ?? 0;
	ship.p0z = saved.p0z ?? 0;
	ship.t0x = saved.t0x ?? 0;
	ship.t0y = saved.t0y ?? 0;
	ship.t0z = saved.t0z ?? 0;
	ship.p1x = saved.p1x ?? 0;
	ship.p1y = saved.p1y ?? 0;
	ship.p1z = saved.p1z ?? 0;
	ship.t1x = saved.t1x ?? 0;
	ship.t1y = saved.t1y ?? 0;
	ship.t1z = saved.t1z ?? 0;
}

function restoreTransferState(ship: ShipEntry, saved: SavedShipData): void {
	if (saved.shipState !== "transferring" || !saved.transferTarget) {
		ship.shipState = "orbiting";
		ship.transferTarget = null;
		ship.transferFuelTotal = 0;
		return;
	}
	ship.shipState = "transferring";
	ship.transferTarget = saved.transferTarget;
	ship.transferOrigin = saved.transferOrigin;
	ship.transferStartTime = saved.transferStartTime ?? 0;
	ship.transferTimeDays = saved.transferTimeDays ?? 0;
	ship.transferFuelTotal = saved.transferFuelTotal ?? 0;
	ship.transferDisplayStart = saved.transferDisplayStart ?? ship.transferStartTime;
	ship.transferDisplayDays = saved.transferDisplayDays ?? ship.transferTimeDays;
	ship.physicalStartTime = saved.physicalStartTime ?? ship.transferDisplayStart;
	ship.physicalDurationDays = saved.physicalDurationDays ?? ship.transferDisplayDays;
	ship.physicalOriginBodyName =
		saved.physicalOriginBodyName ?? ship.transferOrigin ?? ship.hostPlanetName;
	ship.transferArrivalNotBeforeDay = saved.transferArrivalNotBeforeDay;
	ship.visualStartTime = saved.visualStartTime;
	ship.visualDurationDays = saved.visualDurationDays;
	applySplineFields(ship, saved);
}

export function restoreShipState(
	savedData: SavedStateData | null,
	createMissing?: (savedShip: SavedShipData) => ShipEntry | undefined,
): void {
	if (!savedData || !savedData.ships || savedData.ships.length === 0) return;
	for (const savedShip of savedData.ships) {
		const shipEntry =
			state.bodyMeshes.find(
				(e) =>
					isShipEntry(e) && (savedShip.id ? e.id === savedShip.id : e.data.name === savedShip.name),
			) ?? createMissing?.(savedShip);
		if (!shipEntry || !isShipEntry(shipEntry)) continue;
		restoreShipLocation(shipEntry, savedShip);
		restoreShipFields(shipEntry, savedShip);
		restoreShipOrders(shipEntry, savedShip);
		restoreTransferState(shipEntry, savedShip);
	}
}

function deepCopyColony(colony: ColonyState): ColonyState {
	// Pre-personnel saves used abstract transfer requests and the old lab installation ID.
	const {
		transferQueue: _legacyQueue,
		flow: _transientFlow,
		...fields
	} = colony as ColonyState & {
		transferQueue?: unknown;
	};
	return {
		...fields,
		academyTrack: colony.academyTrack ?? "science",
		academyProgress: colony.academyProgress ?? 0,
		instructorId: colony.instructorId ?? null,
		instructorFocus: colony.instructorFocus ?? null,
		governorId: colony.governorId ?? null,
		governorPolicy: copyGovernorPolicy(colony.governorPolicy),
		installations: normalizeInstallations(colony.installations),
		massDriverResource: colony.massDriverResource ?? null,
		stockpile: {
			fuelKg: colony.stockpile.fuelKg,
			supplies: colony.stockpile.supplies,
			resources: { ...colony.stockpile.resources },
			flatPacked: { ...(colony.stockpile.flatPacked ?? {}) },
		},
		constructionProjects: (colony.constructionProjects ?? []).map((p) => ({
			...p,
			resourceCost: { ...p.resourceCost },
			consumed: { ...p.consumed },
			installationId: String(p.installationId) === "lab" ? "research-lab" : p.installationId,
			owner: p.owner === "governor" ? "governor" : "player",
		})),
		productionProjects: (colony.productionProjects ?? []).map((p) => ({
			...p,
			resourceCost: { ...p.resourceCost },
			consumed: { ...p.consumed },
		})),
		shipbuildProjects: (colony.shipbuildProjects ?? []).map((p) => ({
			...p,
			resourceCost: { ...p.resourceCost },
			consumed: { ...p.consumed },
		})),
	};
}

function copyGovernorPolicy(policy: ColonyState["governorPolicy"] | undefined) {
	const defaults = defaultGovernorPolicy();
	return {
		...defaults,
		...policy,
		domains: { ...defaults.domains, ...policy?.domains },
		log: (policy?.log ?? []).slice(-GOVERNOR_LOG_LIMIT).map((entry) => ({ ...entry })),
	};
}

function copyLostShip(record: AppState["lostShips"][number]) {
	return { ...record, passengerNames: [...record.passengerNames] };
}

function copyFleet(fleet: FleetState): FleetState {
	const fanOutSurveys: FleetState["fanOutSurveys"] = fleet.fanOutSurveys && Object.create(null);
	if (fanOutSurveys) {
		for (const [name, survey] of Object.entries(fleet.fanOutSurveys ?? {}))
			fanOutSurveys[name] = { ...survey };
	}
	return {
		...fleet,
		shipNames: [...fleet.shipNames],
		orders: fleet.orders.map((order) => ({ ...order })),
		participatingShips: [...fleet.participatingShips],
		detachedShips: [...fleet.detachedShips],
		diversionReasons: { ...fleet.diversionReasons },
		surveyDoctrine: fleet.surveyDoctrine === "fan-out" ? "fan-out" : "together",
		fanOutSurveys,
	};
}

function copyPersonnel<T extends PersonnelState>(person: T): T {
	return {
		...person,
		traits: [...(person.traits ?? [])],
		experience: person.experience ?? 0,
		graduatedDay: person.graduatedDay ?? 0,
		history: (person.history ?? []).slice(-PERSONNEL_HISTORY_LIMIT).map((event) => ({ ...event })),
		serviceRecord: person.serviceRecord?.slice(-20).map((event) => ({ ...event })),
	};
}

function restorePersonnel(savedData: SavedStateData): void {
	for (const scientist of savedData.scientists ?? []) {
		state.scientists.set(scientist.id, {
			...copyPersonnel(scientist),
			baseAdminCap: scientist.baseAdminCap ?? scientist.adminCap,
			projectQueue: [...scientist.projectQueue],
			categoryBonuses: { ...scientist.categoryBonuses },
			completedProjects: [...scientist.completedProjects],
			experienceByCategory: { ...scientist.experienceByCategory },
		});
	}
	for (const officer of savedData.officers ?? []) {
		state.officers.set(officer.id, {
			...copyPersonnel(officer),
			skills: { ...officer.skills },
			assignment: officer.assignment && { ...officer.assignment },
		});
	}
	for (const administrator of savedData.administrators ?? []) {
		state.administrators.set(administrator.id, {
			...copyPersonnel(administrator),
			skills: { ...administrator.skills },
			assignment: administrator.assignment && { ...administrator.assignment },
		});
	}
}

function restoreResearchProjects(savedData: SavedStateData): void {
	for (const project of savedData.researchProjects ?? []) {
		if (findResearch(project.techId)) state.researchProjects.set(project.techId, { ...project });
	}
	for (const scientist of state.scientists.values()) {
		scientist.projectQueue = scientist.projectQueue.filter((id) => !!findResearch(id));
		if (scientist.activeProjectTechId && !findResearch(scientist.activeProjectTechId)) {
			scientist.activeProjectTechId = null;
			scientist.assignedLabs = 0;
		}
	}
}

export function resetGameProgress(): void {
	const personnelRngDraws = state.personnelRngDraws;
	restoreColonyState(null);
	state.personnelRngDraws = personnelRngDraws;
	state.researchedTechs.clear();
	state.engineDesigns.clear();
	state.shipDesigns.clear();
	state.missileDesigns.clear();
	state.turretDesigns.clear();
	state.sensorDesigns.clear();
	state.idCounters = newIdCounters();
}

export function restoreColonyState(savedData: SavedStateData | null): void {
	state.isSandboxDemo = false;
	state.colonies.clear();
	state.scientists.clear();
	state.officers.clear();
	state.administrators.clear();
	state.fleets.clear();
	state.frontier = structuredClone(savedData?.frontier ?? {});
	if (savedData?.homeworldBodyName) state.homeworldBodyName = savedData.homeworldBodyName;
	state.lostShips = (savedData?.lostShips ?? []).map(copyLostShip);
	state.personnelRngDraws = savedData?.personnelRngDraws ?? 0;
	state.researchProjects.clear();
	state.gameLog = [];
	if (!savedData) return;
	for (const colony of savedData.colonies ?? []) {
		state.colonies.set(colony.bodyName, deepCopyColony(colony));
	}
	restorePersonnel(savedData);
	restoreGovernorAssignments();
	restoreAcademyAssignments();
	for (const fleet of savedData.fleets ?? []) state.fleets.set(fleet.id, copyFleet(fleet));
	restoreResearchProjects(savedData);
	state.gameLog = (savedData.gameLog ?? []).map((entry) => ({
		...entry,
		meta: entry.meta ? { ...entry.meta } : undefined,
	}));
	state.researchedTechs = new Set(savedData.researchedTechs ?? []);
	restoreDesignState(savedData);
}

function restoreGovernorAssignments(): void {
	for (const administrator of state.administrators.values()) {
		const assigned = administrator.assignment?.bodyName;
		const colony = assigned && state.colonies.get(assigned);
		if (colony && administrator.colonyBodyName === assigned && !colony.governorId)
			colony.governorId = administrator.id;
	}
}

function restoreAcademyAssignments(): void {
	for (const colony of state.colonies.values()) {
		const officer = state.officers.get(colony.instructorId ?? "");
		if (
			colony.installations.academy > 0 &&
			officer &&
			!officer.deceased &&
			officer.assignment?.kind === "academy" &&
			officer.assignment.bodyName === colony.bodyName &&
			officer.colonyBodyName === colony.bodyName
		)
			continue;
		colony.instructorId = null;
		colony.instructorFocus = null;
	}
	for (const officer of state.officers.values()) {
		if (
			officer.assignment?.kind === "academy" &&
			state.colonies.get(officer.assignment.bodyName)?.instructorId !== officer.id
		)
			officer.assignment = null;
	}
}

function restoreShipDesign(sd: NonNullable<SavedStateData["shipDesigns"]>[number]) {
	return Object.freeze({
		...sd,
		familyId: sd.familyId ?? sd.id,
		parentId: sd.parentId ?? null,
		revision: sd.revision ?? 1,
		hullMaterial: getHullMaterial(sd.hullMaterial).id,
		operationalProfile: sd.operationalProfile
			? Object.freeze({ ...sd.operationalProfile })
			: deriveOperationalProfile(sd, state.engineDesigns.get(sd.engineDesignId)),
		crewRequired: sd.crewRequired ?? sd.crewCapacity,
		components: Object.freeze(sd.components.map((slot) => Object.freeze({ ...slot }))),
	});
}

function restoreDesignState(savedData: SavedStateData): void {
	state.engineDesigns.clear();
	for (const ed of savedData.engineDesigns ?? []) {
		state.engineDesigns.set(ed.id, Object.freeze({ ...ed }));
	}
	state.shipDesigns.clear();
	for (const sd of savedData.shipDesigns ?? []) {
		state.shipDesigns.set(sd.id, restoreShipDesign(sd));
	}
	state.missileDesigns.clear();
	for (const md of savedData.missileDesigns ?? []) {
		state.missileDesigns.set(md.id, { ...md });
	}
	state.turretDesigns.clear();
	for (const td of savedData.turretDesigns ?? []) {
		state.turretDesigns.set(td.id, { ...td });
	}
	state.sensorDesigns.clear();
	for (const sd2 of savedData.sensorDesigns ?? []) {
		state.sensorDesigns.set(sd2.id, { ...sd2 });
	}
	state.idCounters = restoreIdCounters(savedData);
}

function highestId(ids: string[]): number {
	return ids.reduce((max, id) => Math.max(max, Number(id.match(/-(\d+)$/)?.[1] ?? 0)), 0);
}

function restoreIdCounters(saved: SavedStateData): IdCounters {
	const counters = saved.idCounters
		? { ...newIdCounters(), ...saved.idCounters }
		: restoreLegacyCounters(saved);
	const fleetIds = [...state.fleets.keys()];
	const stepIds = [...state.fleets.values()].flatMap((fleet) => fleet.orders.map((step) => step.id));
	if (fleetIds.length) counters.fleet = Math.max(counters.fleet, highestId(fleetIds) + 1);
	if (stepIds.length)
		counters["fleet-order"] = Math.max(counters["fleet-order"], highestId(stepIds) + 1);
	return counters;
}

function restoreLegacyCounters(saved: SavedStateData): IdCounters {
	const counters = newIdCounters();
	counters.design = Math.max(
		saved.designCounter ?? 0,
		highestId([
			...state.engineDesigns.keys(),
			...state.shipDesigns.keys(),
			...state.missileDesigns.keys(),
			...state.turretDesigns.keys(),
			...state.sensorDesigns.keys(),
		]),
	);
	counters.scientist = state.scientists.size > 0 ? highestId([...state.scientists.keys()]) + 1 : 0;
	counters.officer = state.officers.size > 0 ? highestId([...state.officers.keys()]) + 1 : 0;
	counters.administrator =
		state.administrators.size > 0 ? highestId([...state.administrators.keys()]) + 1 : 0;
	counters.project =
		highestId(
			Array.from(state.colonies.values()).flatMap((colony) =>
				[...colony.constructionProjects, ...colony.productionProjects, ...colony.shipbuildProjects].map(
					(project) => project.id,
				),
			),
		) + 1;
	return counters;
}
