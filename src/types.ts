import type * as THREE from "three";
import type { EngineDesign, ShipDesign, ShipStats } from "./data/ship-designs";

export type {
	EngineDesign,
	OperationalProfile,
	ShipDesign,
	ShipDesignComponent,
} from "./data/ship-designs";

import type { GameClock } from "./core/game-clock";

// Go-style result tuple: [value, true] on success, [null, false] on failure.
// Usage: const [body, found] = findBody("Earth");
//        if (!found) return;  // body is BodyEntry here (non-null guaranteed)
export type Result<T> = readonly [T, true] | readonly [null, false];

export interface Vector3Like {
	x: number;
	y: number;
	z: number;
}

// --- Resource types ---

export type ResourceCategory = "metal" | "volatile" | "industrial" | "radioactive" | "umbral";

export interface ResourceDeposit {
	resourceId: string;
	quantity: number;
	accessibility: number;
	mined: number;
	minSurveyLevel: number;
}

export interface SystemResourceBudget {
	richness: number;
}

// --- Survey / resource state ---

export interface SurveyState {
	surveyLevel: number;
	deposits: ResourceDeposit[];
}

export interface Surveyable {
	survey: SurveyState;
}

// --- Body data types (input data from sol-data / system-generator) ---

export interface MoonData {
	name: string;
	/** Visual orbit scale. Physical semimajor axis is derived from period and mass. */
	distance: number;
	e: number;
	period: number;
	radius: number;
	mass: number;
	color: string;
}

export interface RingData {
	inner: number;
	outer: number;
	color?: string;
	opacity?: number;
	tilt?: number;
}

export interface BodyData {
	name: string;
	type: "Star" | "Planet" | "Dwarf Planet" | "Centaur" | "Asteroid" | "Moon";
	distance: number;
	e: number;
	period: number;
	radius: number;
	mass: number;
	color: string;
	emissive?: boolean;
	moons: MoonData[];
	rings?: RingData;
	// Internal fields from system-generator
	_radiusEarths?: number;
	_category?: PlanetCategory;
	_isDwarf?: boolean;
	_isDetached?: boolean;
}

export interface CometData {
	name: string;
	a: number;
	e: number;
	period: number;
	inc: number;
	node: number;
	peri: number;
	color: string;
	mass: number;
}

export interface CometEntryData {
	name: string;
	type: "Comet";
	distance: number;
	period: number;
	radius: number;
	color: string;
	moons: MoonData[];
	a: number;
	e: number;
	inc: number;
	incRad: number;
	nodeRad: number;
	periRad: number;
	mass: number;
}

export interface ShipEntryData {
	name: string;
	type: "Ship";
	distance: number;
	period: number;
	radius: number;
	color: string;
	moons: MoonData[];
}

export type PlanetCategory = "rocky" | "subNeptune" | "iceGiant" | "gasGiant";
export type ShipState = "orbiting" | "transferring";
export type ShipStatus = "derelict" | "lost";
export type BurnMode = "cruise" | "sprint";

export interface LostShipRecord {
	id: string;
	shipName: string;
	designId: string | null;
	day: number;
	location: string;
	cause: string;
	status: ShipStatus;
	captainName: string | null;
	passengerNames: string[];
}

// --- Command priority tree ---

export type CommandType =
	| "survey-nearest"
	| "investigate"
	| "transfer-to"
	| "refuel"
	| "refuel-ship"
	| "shore-leave"
	| "overhaul"
	| "major-refit"
	| "return-to-base"
	| "load-cargo"
	| "unload-cargo"
	| "idle";

// --- Mission order types ---

export type MissionStepType = "load-cargo" | "unload-cargo" | "transfer-to" | "repeat";

export type FleetOrderStep = { id: string } & (
	| { type: "transfer" | "survey"; target: string }
	| { type: "hold"; days: number | null }
);

export interface FleetState {
	id: string;
	name: string;
	shipNames: string[];
	flagshipName: string | null;
	captainId: string | null;
	orders: FleetOrderStep[];
	orderIndex: number;
	activeOrderId: string | null;
	participatingShips: string[];
	detachedShips: string[];
	diversionReasons: Record<string, string>;
	waitForDetached: boolean;
	paused: boolean;
	holdDaysRemaining: number | null;
	surveyLevel: number | null;
	surveyDoctrine: "together" | "fan-out";
	/** Local survey targets for the current fan-out order. No target means regroup only. */
	fanOutSurveys?: Record<string, { target: string; level: number; surveyed?: boolean }>;
}

export interface MissionStep {
	wreckId?: string;
	rescueReturn?: boolean;
	id: string;
	type: MissionStepType;
	target?: string;
	itemId?: string;
	quantity?: number;
	deploy?: boolean;
	targetBodyName?: string;
	minLoadKg?: number;
	maxWaitDays?: number;
	holdReason?: string;
}

export type CommandCondition =
	| { type: "always" }
	| { type: "fuel-below"; threshold: number }
	| { type: "morale-below"; threshold: number }
	| { type: "hull-below"; threshold: number }
	| { type: "supplies-below"; threshold: number };

export interface CommandEntry {
	id: string;
	command: CommandType;
	condition: CommandCondition;
	target?: string;
	enabled: boolean;
	origin: "class" | "fleet" | "ship";
}

export interface CommandTree {
	entries: CommandEntry[];
}

export interface CommandResult {
	action:
		| "transfer"
		| "survey"
		| "investigate"
		| "refuel"
		| "refuel-ship"
		| "overhaul"
		| "major-refit"
		| "shore-leave"
		| "load-cargo"
		| "unload-cargo"
		| "idle";
	target?: string;
	holdReason?: "solar-flare";
}

// --- Ship intent types ---

export type ShipIntent =
	| { type: "surveying"; target: string; shipName: string }
	| { type: "survey-plan"; targets: string[]; shipName: string }
	| { type: "transferring"; destination: string; shipName: string }
	| { type: "refueling"; location: string; shipName: string }
	| { type: "overhauling"; location: string; shipName: string }
	| { type: "shore-leave"; location: string; shipName: string }
	| { type: "idle"; location: string; shipName: string }
	| { type: "tanking"; target: string; shipName: string }
	| { type: "refitting"; location: string; shipName: string };

export interface SurveyPlan {
	targets: string[];
	accelG: number;
	returnFuelKg: number;
}

export interface SurveyCandidate {
	name: string;
	position: Vector3Like;
}

// --- Ship sub-interfaces ---

export interface ShipCrew {
	count: number;
	morale: number;
	lastShoreLeave: number;
	leadershipDaysSaved?: number;
	hibernationDaysSaved?: number;
	radiationMoraleUntilDay?: number;
	deploymentLimit: number;
}

export interface Commander {
	caution: number;
	initiative: number;
	experience: number;
}

export type ColonyInstallationId =
	| "construction-factory"
	| "repair-yard"
	| "fuel-depot"
	| "mine"
	| "research-lab"
	| "school"
	| "academy"
	| "storage"
	| "shipyard"
	| "automated-mine"
	| "mass-driver"
	| "fuel-refinery"
	| "hydroponics";

export interface ColonyInstallations {
	constructionFactory: number;
	repairYard: number;
	fuelDepot: number;
	mine: number;
	lab: number;
	school: number;
	academy: number;
	storage: number;
	shipyard: number;
	automatedMine: number;
	massDriver: number;
	fuelRefinery: number;
	hydroponics: number;
}

export interface ColonyStockpile {
	fuelKg: number;
	supplies: number;
	resources: Record<string, number>;
	flatPacked: Record<string, number>;
}

export interface MineralProject {
	totalBp: number;
	progressBp: number;
	resourceCost: Record<string, number>;
	consumed: Record<string, number>;
}

export interface ColonyProductionProject extends MineralProject {
	id: string;
	itemId: string;
	quantityRemaining: number;
	totalQuantity: number;
	allocationPct: number;
	paused: boolean;
}

export interface ColonyShipbuildProject extends MineralProject {
	id: string;
	designId: string;
	shipName: string;
	paused: boolean;
}

export interface ColonyState {
	localMethane?: number;
	bodyName: string;
	name: string;
	population: number;
	habitability: number;
	installations: ColonyInstallations;
	stockpile: ColonyStockpile;
	researchPoints: number;
	constructionProjects: ColonyConstructionProject[];
	productionProjects: ColonyProductionProject[];
	shipbuildProjects: ColonyShipbuildProject[];
	massDriverTarget: string | null;
	massDriverResource: string | null;
	flow?: Record<string, number>;
	academyTrack: AcademyTrack;
	academyProgress: number;
	instructorId: string | null;
	instructorFocus: keyof OfficerSkills | null;
	governorId: string | null;
	governorPolicy: GovernorPolicy;
}

export interface GovernorPolicy {
	enabled: boolean;
	domains: Record<"construction" | "mining" | "infrastructure" | "education", boolean>;
	allocationCapPct: number;
	lastReviewDay: number;
	log: { day: number; action: string; reason: string }[];
}

export interface ColonyWorkforce {
	totalPopulation: number;
	workforceRatio: number;
	habitability: number;
	availableWorkers: number;
	usedWorkers: number;
	staffingRatio: number;
}

export interface ColonyQualities {
	construction: number;
	repair: number;
	refuel: number;
	research: number;
	training: number;
	mining: number;
	shipbuilding: number;
	storageCapacity: number;
	staffingRatio: number;
	governorBonuses: AdministratorState["skills"];
}

export interface ColonyConstructionProject extends MineralProject {
	id: string;
	installationId: ColonyInstallationId;
	owner: "player" | "governor";
	quantityRemaining: number;
	totalQuantity: number;
	allocationPct: number;
	paused: boolean;
}

export interface ColonyResearchProject {
	aiAssisted?: boolean;
	techId: string;
	colonyBodyName: string;
	leadScientistId: string | null;
	assignedLabs: number;
	progressRp: number;
	paused: boolean;
	resumeLabs?: number;
	queuedAt: number;
	startedAt: number | null;
	difficulty: number;
}

export type AcademyTrack = "science" | "naval" | "administration";

export interface PersonnelState {
	id: string;
	name: string;
	colonyBodyName: string | null;
	traits: string[];
	experience: number;
	graduatedDay: number;
	history: { day: number; text: string }[];
	serviceRecord?: { day: number; event: string; shipName?: string }[];
	deceased?: boolean;
	stranded?: boolean;
}

export interface ScientistState extends PersonnelState {
	primaryCategory: string;
	secondaryCategory: string;
	activeProjectTechId: string | null;
	projectQueue: string[];
	assignedLabs: number;
	adminCap: number;
	baseAdminCap: number;
	categoryBonuses: Record<string, number>;
	completedProjects: string[];
	experienceByCategory: Record<string, number>;
}

export interface OfficerSkills {
	navigation: number;
	survey: number;
	engineering: number;
	leadership: number;
}

export interface OfficerState extends PersonnelState, Commander {
	groundedUntilDay?: number;
	rank: "lieutenant" | "captain" | "commodore";
	skills: OfficerSkills;
	assignment:
		| { kind: "ship"; shipName: string }
		| { kind: "fleet"; fleetId: string }
		| { kind: "academy"; bodyName: string }
		| null;
}

export interface AdministratorState extends PersonnelState {
	skills: { construction: number; logistics: number; science: number };
	assignment: { kind: "colony"; bodyName: string } | null;
}

export interface PersonnelPassenger {
	rescuedFrom?: string;
	personId: string;
	destinationBodyName: string;
}

export type GameLogCategory = "Research" | "Colony" | "Logistics" | "Ship" | "System";

export interface GameLogEntry {
	id: number;
	category: GameLogCategory;
	simTime: number;
	message: string;
	meta?: Record<string, string | number | boolean | null>;
}

export interface ShipMaintenance {
	age: number;
	totalAge: number;
	// Lifetime days of hull wear avoided through engineering.
	hullWearSavedDays?: number;
	sprintWearDays?: number;
	lastRefitAge: number;
	supplies: number;
	maxSupplies: number;
	hullIntegrity: number;
	overhaulsSinceRefit: number;
	overhaulsUntilRefit: number;
}

export interface ShipAction {
	type: CommandType | null;
	commandId: string | null;
	target?: string;
	surveyLevel?: number;
	stalledUntilDay?: number;
	startTime: number;
	duration: number;
	progress: number;
}

// --- Notification types ---

export type NotificationType =
	| "crisis"
	| "info"
	| "survey-complete"
	| "low-fuel"
	| "low-morale"
	| "maintenance-needed"
	| "mission-complete"
	| "malfunction"
	| "ship-destroyed"
	| "transfer-complete"
	| "action-complete"
	| "colony-understaffed"
	| "colony-idle"
	| "colony-blocked"
	| "colony-low-supplies"
	| "ship-built"
	| "fleet-diverted"
	| "personnel-graduated"
	| "scientist-graduated";

export interface GameNotification {
	id: number;
	type: NotificationType;
	message: string;
	simTime: number;
	bodyName?: string;
	shipName?: string;
	asteroidName?: string;
	cause?: string;
	severity?: "warning" | "critical";
	repeatCount?: number;
	read: boolean;
}

// --- Trail state ---

export interface TrailState {
	line: THREE.Line;
	positions: Float32Array;
	colors: Float32Array;
	indices: Uint16Array;
	maxPoints: number;
	count: number;
	head: number;
	baseColor: THREE.Color;
	sampleAccum: number;
}

// --- Pending transfer ---

export interface PendingTransfer {
	gameDays: number;
	targetName: string;
	optimalLocalAngle: number;
}

// --- Body entry discriminated union ---

interface BaseEntry {
	mesh: THREE.Mesh;
	selRing: THREE.Mesh;
	orbitLine: THREE.Line | null;
	orbitRadius: number;
	labelDiv: HTMLDivElement;
	labelX?: number;
	labelY?: number;
	labelDisplay?: string;
	labelOpacityTier?: string;
	labelUpdateFrame?: number;
	trail: TrailState;
	angle: number;
	speed: number;
	parentMesh: THREE.Mesh | null;
	/** Physical orbit reference; parentMesh is only for rendering. */
	orbitalParent?: PlanetEntry;
	moons: BodyEntry[];
	isMoon: boolean;
	screenSize: number;
	geomLevels: THREE.SphereGeometry[] | null;
	lodLevel: number;
}

export interface PlanetEntry extends BaseEntry {
	data: BodyData;
	isShip?: false;
	isComet?: false;
	survey?: SurveyState;
	planetRing: THREE.Mesh | null;
	cloudMesh: THREE.Mesh | null;
	baseSize: number;
	realisticSize: number;
}

export interface CometEntry extends BaseEntry, Surveyable {
	data: CometEntryData;
	isShip?: false;
	isComet: true;
}

export interface ShipEntry extends BaseEntry {
	data: ShipEntryData;
	id: string;
	designStats?: ShipStats;
	isShip: true;
	isComet?: false;
	// Ship physics
	engineId: string;
	dryMassKg: number;
	fuelKg: number;
	fuelCapacityKg: number;
	// Ship state machine
	shipState: ShipState;
	radiationDoseDays?: number;
	radiationCrisisCount?: number;
	lastCrisisDay?: number;
	interruptedScan?: InterruptedScan;
	status?: ShipStatus;
	burnMode: BurnMode;
	transferAccelG?: number;
	hostPlanetName: string;
	orbitA: number;
	// Transfer fields (Hermite spline)
	transferTarget: string | null;
	transferOrigin?: string;
	transferStartTime: number;
	physicalStartTime?: number;
	physicalDurationDays?: number;
	physicalOriginBodyName?: string;
	transferArrivalNotBeforeDay?: number;
	visualStartTime?: number;
	visualDurationDays?: number;
	transferTimeDays: number;
	// Original transfer timing (not reset by re-spline, used for UI display)
	transferDisplayStart: number;
	transferDisplayDays: number;
	transferFuelTotal: number;
	p0x: number;
	p0y: number;
	p0z: number;
	t0x: number;
	t0y: number;
	t0z: number;
	p1x: number;
	p1y: number;
	p1z: number;
	t1x: number;
	t1y: number;
	t1z: number;
	pendingTransfer: PendingTransfer | null;
	// Visual
	tailPositions: Float32Array;
	tailIndex: number;
	tailCount: number;
	tailLine: THREE.Line | null;
	// Frame counters
	lastAngle?: number;
	departFrameCount?: number;
	baseSize: number;
	realisticSize: number;
	// Command & autonomy
	commandTree: CommandTree;
	immediateCommand: CommandEntry | null;
	crew: ShipCrew;
	captainId: string | null;
	fleetId: string | null;
	fleetCompletedOrderId: string | null;
	passengers: PersonnelPassenger[];
	maintenance: ShipMaintenance;
	action: ShipAction;
	// Station-keeping: track a non-planet body (comet, moon) instead of orbiting host
	stationTarget: string | null;
	surveyPlan: SurveyPlan | null;
	// Commissioning date in sim-days (set at creation, never changes)
	keelDate: number;
	// Ship design reference (null for legacy ships)
	designId: string | null;
	// Cargo logistics
	cargoHold: Record<string, number>;
	offworldOre?: Record<string, number>;
	missionOrders: MissionStep[];
	missionOrderIndex: number;
	missionTransferStepId?: string | null;
	cargoTransfer?: { stepId: string; carryKg: number; movedUnits: number; elapsedDays: number };
}

export type BodyEntry = PlanetEntry | CometEntry | ShipEntry;

// --- Type guards ---

export function isShipEntry(entry: BodyEntry): entry is ShipEntry {
	return (entry as ShipEntry).isShip === true;
}

export function isCometEntry(entry: BodyEntry): entry is CometEntry {
	return (entry as CometEntry).isComet === true;
}

export function isPlanetEntry(entry: BodyEntry): entry is PlanetEntry {
	return !isShipEntry(entry) && !isCometEntry(entry);
}

export function isSurveyable(obj: unknown): obj is Surveyable {
	return obj != null && typeof (obj as Surveyable).survey === "object";
}

// --- Engine type ---

export interface EngineType {
	id: string;
	name: string;
	accelG: number;
	ispS: number;
	dryMassKg: number;
}

// --- Transfer check result ---

export interface TransferResult {
	feasible: boolean;
	fuelUsedKg?: number;
	deltaVRequired?: number;
	deltaVAvailable?: number;
	transferDays?: number;
}

export interface FuelCostResult {
	rocketFuelKg: number;
	opBurnKg: number;
	totalFuelKg: number;
	transferDays: number;
}

export interface ThrottleResult extends FuelCostResult {
	accelG: number;
}

// --- Ship design types ---

export interface MissileDesign {
	id: string;
	name: string;
	sizeHS: number;
	warheadStrength: number;
	enginePower: number;
	agility: number;
	fuelCapacity: number;
	sensorStrength: number;
	// Derived
	speed: number;
	range: number;
	damage: number;
}

export interface TurretDesign {
	id: string;
	name: string;
	weaponType: "laser" | "railgun" | "particle-beam" | "gauss";
	caliber: number;
	trackingSpeed: number;
	// Derived
	damage: number;
	range: number;
	rateOfFire: number;
	sizeHS: number;
}

export interface SensorDesign {
	id: string;
	name: string;
	sensorType: "geological" | "gravitational" | "active" | "passive-thermal" | "passive-em";
	resolution: number;
	sizeHS: number;
	// Derived
	range: number;
	strength: number;
}

// --- Ship state for transfer check ---

export interface ShipPhysicsState {
	crewGCap?: number;
	boilOffPctPerDay?: number;
	navFuelBonus?: number;
	/** Additional fuel per day for the installed power plants. */
	opBurnKgPerDay?: number;
	opBurnFactor?: number;
	fuelKg: number;
	dryMassKg: number;
	accelG: number;
	ispS: number;
	fuelMod: number;
}

// --- Asteroid belt ---

export interface AsteroidBeltData {
	name: string;
	minAU: number;
	maxAU: number;
	count: number;
	color: string;
	size: number;
	maxInc: number;
}

export interface AsteroidInfo extends Surveyable {
	designation: string;
	epochAngle?: number;
	au: number;
	period: number;
	diameter: number;
	mass: number;
	beltIndex?: number;
}

export interface AsteroidBeltEntry {
	belt: AsteroidBeltData;
	points: THREE.Points;
	positions: Float32Array;
	angles: Float32Array;
	radii: Float32Array;
	speeds: Float32Array;
	inclinations: Float32Array;
	nodeAngles: Float32Array;
	cosInc: Float32Array;
	sinInc: Float32Array;
	cosNode: Float32Array;
	sinNode: Float32Array;
	yOffsets: Float32Array;
	count: number;
	asteroids: AsteroidInfo[];
	colors: Float32Array;
}

// --- FlyTo state ---

export interface FlyToState {
	entry: BodyEntry;
	camOffset: THREE.Vector3;
	zoomDist: number;
	startCam: THREE.Vector3;
	startTarget: THREE.Vector3;
	startTime: number;
	duration: number;
}

// --- Category visibility ---

export interface CategoryVisibility {
	labels: boolean;
	orbits: boolean;
	trails: boolean;
}

export type CategoryKey =
	| "Star"
	| "Planet"
	| "Dwarf Planet"
	| "Centaur"
	| "Moon"
	| "Comet"
	| "Asteroid"
	| "Ship";

// --- App state ---

export interface NotificationPauseConfig {
	info: boolean;
	"survey-complete": boolean;
	"low-fuel": boolean;
	"low-morale": boolean;
	"maintenance-needed": boolean;
	"mission-complete": boolean;
	malfunction: boolean;
	"ship-destroyed": boolean;
	"transfer-complete": boolean;
	"action-complete": boolean;
	"colony-understaffed": boolean;
	"colony-idle": boolean;
	"colony-blocked": boolean;
	"colony-low-supplies": boolean;
	"ship-built": boolean;
	"fleet-diverted": boolean;
	"scientist-graduated": boolean;
	"personnel-graduated": boolean;
	crisis: boolean;
}

export type AnomalyId =
	| "sealed-lava-tube"
	| "cryovolcanic-plume"
	| "anomalous-gravimetry"
	| "silent-beacon"
	| "magnetospheric-ribbon"
	| "sunward-vent-field";

export type FindUnlock = "sensor-ribbon" | "flare-almanac" | `sheltered:${string}`;

export interface AnomalyState {
	id: AnomalyId;
	bodyName: string;
	status: "hidden" | "signature" | "discovered" | "expedition" | "resolved";
	/** Field expedition progress in nominal workdays. Orbital progress lives on ShipAction. */
	progress: number;
	scientistId?: string;
	resolvedDay?: number;
	result?: string;
}

export interface InterruptedScan {
	type: "survey-nearest" | "investigate";
	target: string;
	surveyLevel?: number;
	progress: number;
}

export type CharterMilestone = "first-foothold" | "self-fueling" | "gate-metals" | "charted-system";

export interface FrontierState {
	anomalies?: AnomalyState[];
	wrecks?: import("./core/wrecks").WreckState[];
	pendingCrises?: import("./core/crises").PendingCrisis[];
	lastSystemCrisisDay?: number;
	milestones?: Partial<Record<CharterMilestone, number>>;
	findUnlocks?: FindUnlock[];
	beaconWreckBodyName?: string;
}

export interface AppState {
	isSandboxDemo?: boolean;
	bodyMeshes: BodyEntry[];
	asteroidBelts: AsteroidBeltEntry[];
	selectedBody: BodyEntry | null;
	flyTo: FlyToState | null;
	simTime: GameClock;
	timeSpeed: number;
	backgroundSim: boolean;
	currentSystemKey: string;
	homeworldBodyName: string;
	frontier: FrontierState;
	systemLuminosity: number;
	discoveredSystems: Map<string, DiscoveredSystem>;
	masterRng: (() => number) | null;
	randomClickCount: number;
	personnelRngDraws: number;
	BODIES: BodyData[] | null;
	COMETS: CometData[] | null;
	ASTEROID_BELTS: AsteroidBeltData[] | null;
	categoryVisibility: Record<CategoryKey, CategoryVisibility>;
	debugStepFrames: number;
	debugStepSpeed: number;
	renderNeeded: boolean;
	// Notifications
	notifications: GameNotification[];
	notificationPauseConfig: NotificationPauseConfig;
	firstSurveyCompleted: boolean;
	surveyedCount: number;
	totalSurveyableCount: number;
	// Game hardness multipliers (1.0 = 100% = default, higher = slower/harder)
	surveyMultiplier: number;
	repairMultiplier: number;
	refuelMultiplier: number;
	moraleMultiplier: number;
	trainingMultiplier: number;
	supplyMultiplier: number;
	fuelBurnMultiplier: number;
	// Depot quality (1.0 = 100% = standard facilities, eventually per-location)
	depotQuality: number;
	shipIntents: Map<string, ShipIntent>;
	colonies: Map<string, ColonyState>;
	scientists: Map<string, ScientistState>;
	officers: Map<string, OfficerState>;
	administrators: Map<string, AdministratorState>;
	fleets: Map<string, FleetState>;
	lostShips: LostShipRecord[];
	researchProjects: Map<string, ColonyResearchProject>;
	gameLog: GameLogEntry[];
	researchedTechs: Set<string>;
	engineDesigns: Map<string, EngineDesign>;
	shipDesigns: Map<string, ShipDesign>;
	missileDesigns: Map<string, MissileDesign>;
	turretDesigns: Map<string, TurretDesign>;
	sensorDesigns: Map<string, SensorDesign>;
	idCounters: IdCounters;
}

// --- System data ---

export interface SystemData {
	name: string;
	homeworldBodyName: string;
	frontierSeams?: Readonly<Record<string, ResourceDeposit>>;
	luminosity: number;
	bodies: BodyData[];
	comets: CometData[];
	asteroidBelts: AsteroidBeltData[];
	resourceBudget?: SystemResourceBudget;
}

export interface DiscoveredSystem {
	name: string;
	seed: number | null;
	systemData: SystemData;
}

export type IdCounters = Record<
	| "design"
	| "project"
	| "scientist"
	| "officer"
	| "administrator"
	| "fleet"
	| "fleet-order"
	| "ship"
	| "notification"
	| "command",
	number
>;

// --- Saved state ---

export interface SavedShipData {
	id?: string;
	designId?: string | null;
	color?: string;
	stats?: ShipStats;
	dryMassKg?: number;
	fuelCapacityKg?: number;
	angle?: number;
	orbitA?: number;
	distance?: number;
	position?: Vector3Like;
	action?: ShipAction;
	radiationDoseDays?: number;
	radiationCrisisCount?: number;
	lastCrisisDay?: number;
	interruptedScan?: InterruptedScan;
	immediateCommand?: CommandEntry | null;
	stationTarget?: string | null;
	transferDisplayStart?: number;
	transferDisplayDays?: number;
	pendingTransfer?: PendingTransfer | null;
	missionTransferStepId?: string | null;
	cargoTransfer?: ShipEntry["cargoTransfer"];
	name: string;
	hostPlanetName: string;
	fuelKg: number;
	engineId: string;
	crew: ShipCrew;
	commander?: Commander; // legacy saves
	captainId?: string | null;
	fleetId?: string | null;
	fleetCompletedOrderId?: string | null;
	passengers?: PersonnelPassenger[];
	maintenance: ShipMaintenance;
	commandTree: CommandTree;
	keelDate?: number;
	// Transfer state (optional — only present if ship was transferring)
	shipState?: ShipState;
	status?: ShipStatus;
	burnMode?: BurnMode;
	transferAccelG?: number;
	transferTarget?: string;
	transferOrigin?: string;
	transferStartTime?: number;
	physicalStartTime?: number;
	physicalDurationDays?: number;
	physicalOriginBodyName?: string;
	transferArrivalNotBeforeDay?: number;
	visualStartTime?: number;
	visualDurationDays?: number;
	transferTimeDays?: number;
	transferFuelTotal?: number;
	// Cargo logistics
	cargoHold?: Record<string, number>;
	offworldOre?: Record<string, number>;
	missionOrders?: MissionStep[];
	missionOrderIndex?: number;
	// Hermite spline knots
	p0x?: number;
	p0y?: number;
	p0z?: number;
	t0x?: number;
	t0y?: number;
	t0z?: number;
	p1x?: number;
	p1y?: number;
	p1z?: number;
	t1x?: number;
	t1y?: number;
	t1z?: number;
	surveyPlan?: SurveyPlan;
}

export interface SavedStateData {
	version: number;
	simTime: number;
	currentSystemKey: string;
	randomClickCount: number;
	discoveredSystems: Array<{ key: string; name: string; seed: number; luminosity?: number }>;
	ships: SavedShipData[];
	homeworldBodyName?: string;
	frontier?: FrontierState;
	personnelRngDraws?: number;
	colonies?: ColonyState[];
	scientists?: ScientistState[];
	officers?: OfficerState[];
	administrators?: AdministratorState[];
	fleets?: FleetState[];
	lostShips?: LostShipRecord[];
	researchProjects?: ColonyResearchProject[];
	gameLog?: GameLogEntry[];
	researchedTechs?: string[];
	engineDesigns?: EngineDesign[];
	shipDesigns?: ShipDesign[];
	missileDesigns?: MissileDesign[];
	turretDesigns?: TurretDesign[];
	sensorDesigns?: SensorDesign[];
	designCounter?: number; // legacy saves
	idCounters?: IdCounters;
	surveys?: { bodies: [string, SurveyState][]; asteroids: [string, SurveyState][] };
	bodyAngles?: [string, number][];
	shipIntents?: ShipIntent[];
	firstSurveyCompleted?: boolean;
}

// --- Hohmann transfer result ---

export interface HohmannResult {
	a: number;
	e: number;
	periodYears: number;
	transferTimeDays: number;
}

// --- Hohmann delta-v result ---

export interface HohmannDeltaVResult {
	dvDepart: number;
	dvArrive: number;
	dvTotal: number;
}

// --- Spectral type ---

export interface SpectralType {
	type: string;
	weight: number;
	massMin: number;
	massMax: number;
	radMin: number;
	radMax: number;
	tempMin: number;
	tempMax: number;
	color: string;
	lumMin: number;
	lumMax: number;
}
