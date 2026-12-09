import "./style.css";
import * as THREE from "three";
import { initializeHomeworld } from "./core/bootstrap";
import { completeMissionTransfer, getMissionTransferTarget, tickMissionOrders } from "./core/cargo";
import {
	colonyOffersService,
	getNearestColonyForShip,
	getServiceQualityForShip,
	getSurveySpeedMultiplier,
	rebuildProjectIndex,
	resetColonyWarningState,
	seedMissingStartingCommandStaff,
	seedStartingColonies,
	tickColonies,
} from "./core/colonies";
import {
	getCommanderOrders,
	incrementExperience,
	isAtColony,
	learnFromEmergencyReturn,
	prepareCommanderAction,
	resolveShipDirective,
} from "./core/commander";
import {
	getHullWearAge,
	getShipHullCeiling,
	getUnsurvevedMoonsOfHost,
	HULL_REPAIR_PER_DAY,
	invalidateRefuelTargetCache,
	invalidateSurveyTargetCache,
	OVERHAUL_CEILING_RECOVERY,
	REFIT_BASE_DAYS,
	SUPPLY_RESTOCK_PER_DAY,
	selectNextRefuelTarget,
	selectNextSurveyTarget,
	tankerLegBudget,
	tankerTransferRate,
	tickShipSimulation,
	tickTankerTransfer,
} from "./core/commands";
import { chooseCrisis, resumeInterruptedScan } from "./core/crises";
import {
	findAsteroidEntity,
	findBody,
	findShip,
	findStar,
	rebuildEntityMaps,
	resolveEntity,
} from "./core/entities";
import {
	completeFleetSurveyLeg,
	completeFleetTransfer,
	dispatchFleetOrder,
	getFleetDirective,
	getFleetDispatchCandidates,
	readyFleetPreflight,
	startFleetSurveyOnArrival,
	suspendFleetShip,
	tickFleets,
} from "./core/fleets";
import {
	advanceScanAction,
	applySurfaceSurvey,
	completeInvestigation,
	discoverAnomaly,
	initializeFrontier,
	startInvestigation,
	tickCharterMilestones,
} from "./core/frontier";
import { GameClock } from "./core/game-clock";
import { invalidateIntentsCache, publishIntent } from "./core/intents";
import {
	addCoalescedNotification,
	addNotification,
	clearNotifications,
} from "./core/notifications";
import { readOperationsMap } from "./core/operations-map";
import { updateCaptainLocation } from "./core/personnel";
import {
	EARTH_MASS_KG,
	getSurveyDuration,
	resolveShipSensorLevel,
	shipUsesCrewMorale,
} from "./core/ship-utils";
import { getDepartureWeatherHold, getSystemSeed } from "./core/site-profiles";
import {
	gameLog,
	gameWarn,
	MASTER_SEED,
	needsLegacyStartBackfill,
	restoreColonyState,
	restoreSurveyState,
	state,
} from "./core/state";
import { advanceSurveyPlan, clearSurveyPlan } from "./core/survey-planner";
import {
	estimateShipRoundTrip,
	isShipTransferDue,
	resolveTransferBody,
	setTransferHooks,
} from "./core/transfers";
import { seededRandom } from "./core/utils";
import { decayWreckSalvage, settleWrecks } from "./core/wrecks";
import { hasEmpireEffect } from "./data/research";
import { generateDeposits } from "./data/resources";
import { getSolSystem } from "./data/sol-data";
import { generateSystem } from "./data/system-generator";
import { distanceKmBetween } from "./math/transfer";
import { SURVEYED_ASTEROID_COLOR } from "./rendering/bodies";
import { placeFleetDemo } from "./rendering/fleet-demo";
import {
	createAsteroidBelts,
	createBodies,
	createComets,
	createOperationsOverlay,
	disposeOperationsOverlay,
	operationsOverlay,
	sharedResources,
	updateAsteroids,
	updatePositions,
} from "./rendering/rendering";
import { camera, cometGroup, controls, renderer, scene, trailGroups } from "./rendering/scene";
import {
	asteroidProxy,
	commissionCompletedShipbuilds,
	completeTransferState,
	initiateTransfer,
	recreateSavedShips,
	setOnTransferComplete,
	showTransferStatus,
	visualCommitTransfer,
} from "./rendering/ship-transfer";
import type {
	BodyEntry,
	CommandResult,
	PlanetEntry,
	SavedStateData,
	ShipEntry,
	SystemData,
} from "./types";
import { isCometEntry, isShipEntry, isSurveyable, type Surveyable } from "./types";
import { pushResourceUpdate } from "./ui/resource-viewer";
import {
	clearSelectionCards,
	selectBody,
	setCrisisChoiceHandler,
	setupClickHandlers,
	updateAllPinnedPanels,
	updateFlyTo,
	updateFollow,
	updateSelectedBody,
} from "./ui/selection";
import type { PerfTimings } from "./ui/ui";
import {
	buildBodyList,
	initSurveyCounts,
	refreshColonyBottleneckBadges,
	refreshContactBadges,
	setupUI,
	updateHUD,
	updateLabels,
	updatePerfDisplay,
} from "./ui/ui";

// ---------------------------------------------------------------------------
// Initialize
// ---------------------------------------------------------------------------
let starEntry: PlanetEntry | null = null;

function cacheStarEntry(): void {
	const [star, starFound] = findStar();
	starEntry = starFound ? star : null;
}

state.masterRng = seededRandom(MASTER_SEED);

const sol: SystemData = getSolSystem();
state.discoveredSystems.set("sol", {
	name: "Sol System",
	seed: null,
	systemData: sol,
});

// Register transfer hooks
setOnTransferComplete(onTransferComplete);
setCrisisChoiceHandler((ship, choice) => {
	if (!chooseCrisis(ship, choice)) return false;
	const action = ship.action;
	if (
		action.progress >= 1 &&
		!action.stalledUntilDay &&
		(action.type === "investigate" || action.type === "survey-nearest")
	)
		completeAction(ship);
	return true;
});
setTransferHooks(visualCommitTransfer, showTransferStatus, asteroidProxy);

// Dismiss splash screen and reveal game UI
const splash = document.getElementById("splash-screen");
if (splash) {
	splash.querySelector(".splash-bar-fill")?.addEventListener("animationend", () => {
		const fill = splash.querySelector(".splash-bar-fill") as HTMLElement;
		if (fill) fill.style.width = "100%";
		splash.classList.add("fade-out");
		splash.addEventListener("transitionend", () => {
			document.body.classList.add("loaded");
		});
	});
}

// ---------------------------------------------------------------------------
// Teardown & load system
// ---------------------------------------------------------------------------
function safeDispose(resource: THREE.BufferGeometry | THREE.Material): void {
	if (!sharedResources.has(resource)) resource.dispose();
}

function disposeBodyEntry(entry: BodyEntry): void {
	scene.remove(entry.mesh);
	if (entry.geomLevels) {
		entry.geomLevels.forEach((g) => {
			safeDispose(g);
		});
	} else {
		safeDispose(entry.mesh.geometry);
	}
	if ((entry.mesh.material as THREE.MeshStandardMaterial).map)
		(entry.mesh.material as THREE.MeshStandardMaterial).map?.dispose();
	safeDispose(entry.mesh.material as THREE.Material);
	entry.mesh.children.forEach((child) => {
		if (child !== entry.selRing) {
			(child as THREE.Mesh).geometry.dispose();
			if (((child as THREE.Mesh).material as THREE.MeshStandardMaterial).map)
				((child as THREE.Mesh).material as THREE.MeshStandardMaterial).map?.dispose();
			((child as THREE.Mesh).material as THREE.Material).dispose();
		}
	});
	if (entry.selRing) {
		safeDispose(entry.selRing.geometry);
		safeDispose(entry.selRing.material as THREE.Material);
	}
	if (entry.orbitLine) {
		scene.remove(entry.orbitLine);
		safeDispose(entry.orbitLine.geometry);
		safeDispose(entry.orbitLine.material as THREE.Material);
	}
	if (entry.labelDiv) entry.labelDiv.remove();
	if (entry.trail) {
		trailGroups.remove(entry.trail.line);
		entry.trail.line.geometry.dispose();
		(entry.trail.line.material as THREE.Material).dispose();
	}
	if (isShipEntry(entry)) {
		if (entry.tailLine) {
			scene.remove(entry.tailLine);
			entry.tailLine.geometry.dispose();
		}
	}
}

function teardownSystem(): void {
	disposeOperationsOverlay();
	state.bodyMeshes.forEach(disposeBodyEntry);
	state.bodyMeshes.length = 0;
	state.fleets.clear();

	state.asteroidBelts.forEach((ab) => {
		scene.remove(ab.points);
		ab.points.geometry.dispose();
		(ab.points.material as THREE.Material).dispose();
	});
	state.asteroidBelts = [];

	while (cometGroup.children.length > 0) {
		const child = cometGroup.children[0] as THREE.Mesh;
		cometGroup.remove(child);
		safeDispose(child.geometry);
		safeDispose(child.material as THREE.Material);
	}

	state.selectedBody = null;
	state.flyTo = null;
	state.shipIntents.clear();
	invalidateIntentsCache();
	invalidateSurveyTargetCache();
	invalidateRefuelTargetCache();
	_lastCommandEval.clear();
	_missionCargoRunning.clear();
	resetColonyWarningState();
	document.getElementById("info-panel")?.classList.add("hidden");
	clearSelectionCards();
	document.getElementById("info-colony-section")?.replaceChildren();
	document.getElementById("command-tree-container")?.replaceChildren();
}

function restoreSurveyVisuals(): void {
	for (const belt of state.asteroidBelts) {
		belt.asteroids.forEach((asteroid, i) => {
			if (asteroid.survey.surveyLevel > 0)
				belt.colors.set(SURVEYED_ASTEROID_COLOR, (asteroid.beltIndex ?? i) * 3);
		});
		belt.points.geometry.attributes.color.needsUpdate = true;
	}
}

function restoreSystemContents(saved: SavedStateData): void {
	restoreColonyState(saved);
	rebuildProjectIndex();
	if (needsLegacyStartBackfill(saved)) {
		if (!saved.colonies) seedStartingColonies();
		seedMissingStartingCommandStaff(saved);
	}
	restoreSurveyState(saved);
	restoreSurveyVisuals();
	recreateSavedShips(saved);
	for (const intent of saved.shipIntents ?? []) publishIntent(intent.shipName, intent);
}

function loadSystem(systemData: SystemData, saved?: SavedStateData, fleetDemo = false): void {
	const previousSelection = saved && state.selectedBody?.data.name;
	teardownSystem();
	clearNotifications();
	const homeworld = saved?.homeworldBodyName ?? systemData.homeworldBodyName;
	state.homeworldBodyName = homeworld;
	state.simTime = new GameClock(saved?.simTime ?? 0);
	state.firstSurveyCompleted = false;
	state.BODIES = systemData.bodies;
	state.systemLuminosity = systemData.luminosity;
	state.COMETS = systemData.comets;
	state.ASTEROID_BELTS = systemData.asteroidBelts;
	createBodies();
	createComets();
	const angles = new Map(saved?.bodyAngles);
	for (const entry of state.bodyMeshes) entry.angle = angles.get(entry.data.name) ?? entry.angle;
	updatePositions(0, 300, true);
	state.asteroidBelts = createAsteroidBelts();
	rebuildEntityMaps();
	if (saved) restoreSystemContents(saved);
	else {
		initializeHomeworld(homeworld);
		if (fleetDemo) placeFleetDemo();
	}
	rebuildEntityMaps();
	initializeFrontier(systemData, !saved);
	initSurveyCounts();
	buildBodyList();
	createOperationsOverlay();
	nextOperationsRefresh = 0;
	colonyBadgesDirty = true;
	cacheStarEntry();
	(document.querySelector(".system-name") as HTMLElement).textContent = `${systemData.name} \u25be`;
	document.title = `Drift - ${systemData.name}`;
	const selection =
		(previousSelection && findBody(previousSelection)[0]) ||
		((saved || fleetDemo) && findShip()[0]) ||
		findBody(homeworld)[0];
	if (selection) selectBody(selection);
	updateAllPinnedPanels();
	updateHUD(camera.position.distanceTo(controls.target));
	pushResourceUpdate();
	state.renderNeeded = true;
	window.dispatchEvent(new Event("wake-render"));
}

function startFleetDemo(): void {
	state.currentSystemKey = "sol";
	loadSystem(sol, undefined, true);
}

function continueGame(saved: SavedStateData): boolean {
	const systems = new Map([
		["sol", { name: sol.name, seed: null as number | null, systemData: sol }],
	]);
	for (const system of saved.discoveredSystems) {
		if (system.key === "sol") continue;
		const generated = generateSystem(
			system.seed,
			system.key === saved.currentSystemKey ? saved.homeworldBodyName : undefined,
		);
		systems.set(system.key, {
			name: system.name,
			seed: system.seed,
			systemData: { ...generated, luminosity: system.luminosity ?? generated.luminosity },
		});
	}
	const system = systems.get(saved.currentSystemKey);
	if (!system) return false;
	state.discoveredSystems = systems;
	state.currentSystemKey = saved.currentSystemKey;
	state.randomClickCount = saved.randomClickCount ?? 0;
	state.masterRng = seededRandom(MASTER_SEED);
	const priorDraws = state.randomClickCount + (saved.personnelRngDraws ?? 0);
	for (let i = 0; i < priorDraws; i++) state.masterRng();
	loadSystem(system.systemData, saved);
	return true;
}

// ---------------------------------------------------------------------------
// Ship command dispatch
// ---------------------------------------------------------------------------
function surveyDuration(mass: number, ship: ShipEntry, targetLevel: number): number {
	return getSurveyDuration(mass, ship, targetLevel, getSurveySpeedMultiplier());
}

function noAction(): ShipEntry["action"] {
	return { type: null, commandId: null, startTime: 0, duration: 0, progress: 0 };
}

function mkAction(
	type: ShipEntry["action"]["type"],
	commandId: string,
	startTime = 0,
	duration = 0,
	target?: string,
): ShipEntry["action"] {
	return { type, commandId, target, startTime, duration, progress: 0 };
}

function completeSurveyBody(body: BodyEntry & Surveyable): void {
	const currentLevel = body.survey.surveyLevel;
	if (currentLevel === 0) {
		applySurfaceSurvey(body);
		const revealed = body.survey.deposits.filter((deposit) => deposit.minSurveyLevel <= 1);
		const names = revealed
			.map((d) => d.resourceId)
			.slice(0, 3)
			.join(", ");
		const summary = revealed.length > 0 ? `${revealed.length} deposits (${names})` : "no deposits";
		addCoalescedNotification("survey-complete", `Surveyed ${body.data.name} -- ${summary}`, {
			bodyName: body.data.name,
			cause: "level 1",
		});
	} else {
		const newLevel = currentLevel + 1;
		body.survey = { ...body.survey, surveyLevel: newLevel };
		const deeper = body.survey.deposits.filter((d) => d.minSurveyLevel === newLevel);
		const summary =
			deeper.length > 0
				? `${deeper.length} deeper deposit${deeper.length > 1 ? "s" : ""} revealed`
				: "no new deposits at this depth";
		addCoalescedNotification(
			"survey-complete",
			`Level ${newLevel} survey of ${body.data.name} -- ${summary}`,
			{ bodyName: body.data.name, cause: `level ${newLevel}` },
		);
	}
	discoverAnomaly(body);
}

function completeSurveyAsteroid(bodyName: string): void {
	const [hit, hitFound] = findAsteroidEntity(bodyName);
	if (!hitFound) return;

	const currentLevel = hit.asteroid.survey.surveyLevel;
	if (currentLevel === 0) {
		const deposits = generateDeposits(
			getSystemSeed(),
			hit.asteroid.designation,
			"Asteroid",
			hit.asteroid.diameter / 2,
			{
				luminosity: state.discoveredSystems.get(state.currentSystemKey)?.systemData.luminosity,
				distanceAU: hit.asteroid.au,
				beltMinAU: hit.beltEntry.belt.minAU,
				beltMaxAU: hit.beltEntry.belt.maxAU,
			},
		);
		hit.asteroid.survey = { surveyLevel: 1, deposits };
		state.surveyedCount++;

		const idx = hit.asteroid.beltIndex ?? 0;
		const c = hit.beltEntry.colors;
		c[idx * 3] = SURVEYED_ASTEROID_COLOR[0];
		c[idx * 3 + 1] = SURVEYED_ASTEROID_COLOR[1];
		c[idx * 3 + 2] = SURVEYED_ASTEROID_COLOR[2];
		hit.beltEntry.points.geometry.attributes.color.needsUpdate = true;

		const revealed = deposits.filter((deposit) => deposit.minSurveyLevel <= 1);
		const names = revealed
			.map((d) => d.resourceId)
			.slice(0, 3)
			.join(", ");
		const summary = revealed.length > 0 ? `${revealed.length} deposits (${names})` : "no deposits";
		addCoalescedNotification(
			"survey-complete",
			`Surveyed ${hit.asteroid.designation} -- ${summary}`,
			{ asteroidName: hit.asteroid.designation, cause: `level ${currentLevel + 1}` },
		);
	} else {
		const newLevel = currentLevel + 1;
		hit.asteroid.survey = { ...hit.asteroid.survey, surveyLevel: newLevel };
		const deeper = hit.asteroid.survey.deposits.filter((d) => d.minSurveyLevel === newLevel);
		const summary =
			deeper.length > 0
				? `${deeper.length} deeper deposit${deeper.length > 1 ? "s" : ""} revealed`
				: "no new deposits at this depth";
		addCoalescedNotification(
			"survey-complete",
			`Level ${newLevel} survey of ${hit.asteroid.designation} -- ${summary}`,
			{ asteroidName: hit.asteroid.designation, cause: `level ${currentLevel + 1}` },
		);
	}
}

function completeSurvey(ship: ShipEntry): void {
	const action = ship.action;
	const bodyName = action.target ?? ship.hostPlanetName;
	ship.action = noAction();
	updateCaptainLocation(ship);
	if (resolveShipSensorLevel(ship) === 0) return;
	if (action.surveyLevel !== undefined) {
		const [entity] = resolveEntity(bodyName);
		if (!entity?.survey || resolveShipSensorLevel(ship) < action.surveyLevel) return;
		if (action.commandId) completeFleetSurveyLeg(ship, action.commandId);
		if (entity.survey.surveyLevel >= action.surveyLevel) return;
	}
	invalidateSurveyTargetCache();

	const [body, bodyFound] = findBody(bodyName);
	if (bodyFound && isSurveyable(body)) {
		completeSurveyBody(body);
	} else {
		completeSurveyAsteroid(bodyName);
	}

	pushResourceUpdate();
}

/** Compute AU of a body from its world position or data.distance. */
function getSurveyRoundTripBudget(ship: ShipEntry, target: BodyEntry): number | null {
	const [colony, found] = getNearestColonyForShip(ship);
	return found ? (estimateShipRoundTrip(ship, target, colony)?.outboundBudgetKg ?? null) : null;
}

/** Find a port that provides the specific service, not simply the nearest stockpile. */
function routeToColony(
	ship: ShipEntry,
	actionId: "refuel" | "shore-leave" | "overhaul" | "major-refit",
	strandedMsg: string,
	duration: () => number,
): string | null {
	const [port, found] = getNearestColonyForShip(ship, (name) => colonyOffersService(name, actionId));
	if (!found) {
		ship.action = noAction();
		return null;
	}
	const name = port.data.name;
	if (name === (ship.stationTarget ?? ship.hostPlanetName)) {
		ship.action = mkAction(actionId, actionId, state.simTime.days, duration());
		return name;
	}
	if (getDepartureWeatherHold(ship, name)) return null;
	if (!initiateTransfer(ship, port)) {
		addNotification("low-fuel", strandedMsg, { shipName: ship.data.name });
		ship.action = noAction();
		return null;
	}
	ship.action = mkAction(actionId, actionId);
	learnFromEmergencyReturn(ship);
	return name;
}

function handleSurveyMoonFirst(ship: ShipEntry): boolean {
	const [hostEntry, hostFound] = findBody(ship.hostPlanetName);
	const maxLevel = resolveShipSensorLevel(ship);
	const hostSurveyed =
		hostFound && isSurveyable(hostEntry) && hostEntry.survey.surveyLevel >= maxLevel;
	if (!hostSurveyed) return false;
	const unsurvevedMoons = getUnsurvevedMoonsOfHost(ship);
	if (unsurvevedMoons.length === 0) return false;
	const moon = unsurvevedMoons[0];
	if (moon.data.name === (ship.stationTarget ?? ship.hostPlanetName)) return false;
	const budget = getSurveyRoundTripBudget(ship, moon);
	if (budget === null) return false;
	handleSurveyTransfer(ship, moon.data.name, moon, budget);
	return true;
}

function handleSurveyAtLocation(ship: ShipEntry, target: string, targetMass: number): void {
	const [entity] = resolveEntity(target);
	const currentLevel = entity?.survey?.surveyLevel ?? 0;
	const dur = surveyDuration(targetMass, ship, currentLevel + 1);
	ship.action = mkAction("survey-nearest", "survey", state.simTime.days, dur, target);
	ship.action.surveyLevel = currentLevel + 1;
	resumeInterruptedScan(ship);
	publishIntent(ship.data.name, { type: "surveying", target, shipName: ship.data.name });
}

function handleSurveyLowFuel(ship: ShipEntry): void {
	const [colony, colonyFound] = getNearestColonyForShip(ship);
	if (colonyFound && colony.data.name !== (ship.stationTarget ?? ship.hostPlanetName)) {
		if (getDepartureWeatherHold(ship, colony.data.name)) return;
		if (initiateTransfer(ship, colony)) {
			ship.action = mkAction("refuel", "refuel");
		} else {
			addNotification("low-fuel", `Ship stranded at ${ship.hostPlanetName}`, {
				shipName: ship.data.name,
			});
			ship.action = noAction();
		}
	} else {
		ship.action = colonyFound ? mkAction("refuel", "refuel", state.simTime.days, 5) : noAction();
	}
}

function handleSurveyTransfer(
	ship: ShipEntry,
	target: string,
	targetBody: BodyEntry,
	fuelBudgetKg: number,
): void {
	if (getDepartureWeatherHold(ship, target)) {
		if (ship.surveyPlan && ship.surveyPlan.targets[0] !== target)
			ship.surveyPlan.targets.unshift(target);
		return;
	}
	gameLog(`[dispatch] ${ship.data.name}: initiating transfer to ${target}`);
	if (initiateTransfer(ship, targetBody, false, fuelBudgetKg)) {
		ship.action = mkAction("survey-nearest", "survey", 0, 0, target);
		ship.stationTarget = null;
		publishIntent(ship.data.name, {
			type: "transferring",
			destination: target,
			shipName: ship.data.name,
		});
	} else {
		ship.action = noAction();
	}
}

function handleSurveyCommand(ship: ShipEntry): void {
	if (resolveShipSensorLevel(ship) === 0) {
		ship.action = mkAction("idle", "idle");
		publishIntent(ship.data.name, {
			type: "idle",
			location: ship.hostPlanetName,
			shipName: ship.data.name,
		});
		return;
	}
	if (handleSurveyMoonFirst(ship)) return;

	// Use planned target if available, fall back to greedy nearest-neighbor
	const plannedTarget = advanceSurveyPlan(ship);
	const [target, hasTarget] = plannedTarget
		? ([plannedTarget, true] as const)
		: selectNextSurveyTarget(ship);
	if (!hasTarget) {
		addCoalescedNotification("mission-complete", "System survey complete -- all bodies surveyed");
		ship.action = mkAction("idle", "idle");
		publishIntent(ship.data.name, {
			type: "idle",
			location: ship.hostPlanetName,
			shipName: ship.data.name,
		});
		return;
	}

	const [resolved, resolvedFound] = resolveEntity(target);
	if (!resolvedFound) return;
	const targetBody =
		resolved.bodyEntry ??
		(resolved.asteroidHit
			? asteroidProxy(resolved.asteroidHit.asteroid, resolved.asteroidHit.beltEntry)
			: null);
	if (!targetBody) return;

	if (target === (ship.stationTarget ?? ship.hostPlanetName)) {
		handleSurveyAtLocation(ship, target, resolved.mass);
		return;
	}
	const budget = getSurveyRoundTripBudget(ship, targetBody);
	if (budget === null) handleSurveyLowFuel(ship);
	else handleSurveyTransfer(ship, target, targetBody, budget);
}

function handleTransferCommand(ship: ShipEntry, result: CommandResult): void {
	if (!result.target) return;
	const target = resolveTransferBody(result.target);
	if (!target || !initiateTransfer(ship, target)) return;
	publishIntent(ship.data.name, {
		type: "transferring",
		destination: result.target,
		shipName: ship.data.name,
	});
}

function handleRefuelCommand(ship: ShipEntry): void {
	const location = routeToColony(
		ship,
		"refuel",
		`Ship stranded at ${ship.hostPlanetName} -- insufficient fuel`,
		() => 5,
	);
	if (location)
		publishIntent(ship.data.name, { type: "refueling", location, shipName: ship.data.name });
}

function handleShoreLeaveCommand(ship: ShipEntry): void {
	if (!shipUsesCrewMorale(ship)) return;
	const location = routeToColony(
		ship,
		"shore-leave",
		`Ship stranded at ${ship.hostPlanetName} -- insufficient fuel for shore leave`,
		() => 30,
	);
	if (location)
		publishIntent(ship.data.name, { type: "shore-leave", location, shipName: ship.data.name });
}

function handleOverhaulCommand(ship: ShipEntry): void {
	const location = routeToColony(
		ship,
		"overhaul",
		`Ship stranded at ${ship.hostPlanetName} -- insufficient fuel for overhaul`,
		() => computeOverhaulDuration(ship),
	);
	if (location)
		publishIntent(ship.data.name, { type: "overhauling", location, shipName: ship.data.name });
}

function computeRefitDuration(ship: ShipEntry): number {
	const ageDays = ship.maintenance.totalAge * 0.01;
	const techFactor = hasEmpireEffect(state.researchedTechs, "rapid-refit")?.refitTime ?? 1;
	const baseDays = (REFIT_BASE_DAYS + ageDays) * techFactor;
	return Math.max(
		30,
		Math.ceil((baseDays / getServiceQualityForShip(ship)) * state.repairMultiplier),
	);
}

function handleMajorRefitCommand(ship: ShipEntry): void {
	const location = routeToColony(
		ship,
		"major-refit",
		`Ship stranded at ${ship.hostPlanetName} -- insufficient fuel for major refit`,
		() => computeRefitDuration(ship),
	);
	if (location)
		publishIntent(ship.data.name, { type: "refitting", location, shipName: ship.data.name });
}

function computeRefuelShipDuration(ship: ShipEntry, target: ShipEntry): number {
	const deficit = target.fuelCapacityKg - target.fuelKg;
	return Math.max(1, Math.ceil(deficit / tankerTransferRate(ship)));
}

function handleRefuelShipCommand(ship: ShipEntry): void {
	const [targetName, hasTarget] = selectNextRefuelTarget(ship);
	if (!hasTarget) {
		// No ships need fuel -- idle (will re-evaluate next frame)
		ship.action = noAction();
		publishIntent(ship.data.name, {
			type: "idle",
			location: ship.hostPlanetName,
			shipName: ship.data.name,
		});
		return;
	}

	const [targetShip, targetShipFound] = findShip(targetName);
	if (!targetShipFound) return;

	publishIntent(ship.data.name, {
		type: "tanking",
		target: targetName,
		shipName: ship.data.name,
	});

	const targetLocation = targetShip.stationTarget ?? targetShip.hostPlanetName;
	if (targetLocation === (ship.stationTarget ?? ship.hostPlanetName)) {
		// Already at the same body -- start refueling immediately
		const duration = computeRefuelShipDuration(ship, targetShip);
		ship.action = mkAction("refuel-ship", "refuel-fleet", state.simTime.days, duration, targetName);
	} else {
		const hostBody = resolveTransferBody(targetLocation);
		if (hostBody && initiateTransfer(ship, hostBody, false, tankerLegBudget(ship))) {
			ship.action = mkAction("refuel-ship", "refuel-fleet", 0, 0, targetName);
		} else {
			ship.action = noAction();
			publishIntent(ship.data.name, {
				type: "idle",
				location: ship.hostPlanetName,
				shipName: ship.data.name,
			});
		}
	}
}

const _lastCommandEval = new Map<string, number>();
const _missionCargoRunning = new Set<string>();

let _dispatchDepth = 0;
function dispatchCommand(ship: ShipEntry, result: CommandResult): void {
	if (result.action === "transfer" && getDepartureWeatherHold(ship, result.target)) return;
	_dispatchDepth++;
	if (_dispatchDepth > 5) {
		console.error(
			"dispatchCommand recursion detected",
			ship.data.name,
			result.action,
			_dispatchDepth,
		);
		_dispatchDepth = 0;
		return;
	}
	gameLog(
		`[dispatch] ${ship.data.name}: ${result.action}${result.target ? ` → ${result.target}` : ""}`,
	);

	// Clear one-shot immediate command on ANY dispatch (not just transfer)
	ship.immediateCommand = null;

	// Invalidate survey plan when dispatching a non-survey action
	if (result.action !== "survey" && ship.surveyPlan) {
		clearSurveyPlan(ship);
	}

	switch (result.action) {
		case "survey":
			handleSurveyCommand(ship);
			break;
		case "investigate":
			if (startInvestigation(ship, result.target, getSurveySpeedMultiplier())) {
				publishIntent(ship.data.name, {
					type: "idle",
					location: ship.action.target ?? ship.hostPlanetName,
					shipName: ship.data.name,
				});
			}
			break;
		case "transfer":
			handleTransferCommand(ship, result);
			break;
		case "refuel":
			handleRefuelCommand(ship);
			break;
		case "shore-leave":
			handleShoreLeaveCommand(ship);
			break;
		case "overhaul":
			handleOverhaulCommand(ship);
			break;
		case "major-refit":
			handleMajorRefitCommand(ship);
			break;
		case "refuel-ship":
			handleRefuelShipCommand(ship);
			break;
		case "load-cargo":
		case "unload-cargo":
			// Cargo loading/unloading is handled by tickMissionOrders; set idle action
			ship.action = noAction();
			break;
		case "idle":
			ship.action = noAction();
			publishIntent(ship.data.name, {
				type: "idle",
				location: ship.hostPlanetName,
				shipName: ship.data.name,
			});
			break;
	}

	_dispatchDepth = 0;
}

function completeAction(ship: ShipEntry, day = state.simTime.days): void {
	gameLog(`[completeAction] ${ship.data.name}: ${ship.action.type} completed`);
	incrementExperience(ship);
	_lastCommandEval.delete(ship.data.name);

	const actionType = ship.action.type;
	if (actionType === "survey-nearest") {
		completeSurvey(ship);
	} else if (actionType === "investigate") {
		completeInvestigation(ship, day);
		ship.action = noAction();
		invalidateSurveyTargetCache();
		pushResourceUpdate();
	} else if (actionType === "shore-leave") {
		ship.crew.lastShoreLeave = state.simTime.days;
		ship.crew.leadershipDaysSaved = 0;
		ship.crew.hibernationDaysSaved = 0;
		ship.action = noAction();
		addCoalescedNotification("action-complete", `${ship.data.name}: Shore leave completed`, {
			shipName: ship.data.name,
			cause: actionType,
		});
	} else if (actionType === "overhaul") {
		ship.maintenance.age = 0;
		// Partial ceiling recovery: close 40% of the gap, scaled by depot quality
		const dq = getServiceQualityForShip(ship);
		const gap = getHullWearAge(ship) - ship.maintenance.lastRefitAge;
		ship.maintenance.lastRefitAge += gap * OVERHAUL_CEILING_RECOVERY * dq;
		ship.action = noAction();
		addCoalescedNotification("action-complete", `${ship.data.name}: Overhaul completed`, {
			shipName: ship.data.name,
			cause: actionType,
		});
	} else if (actionType === "major-refit") {
		ship.maintenance.age = 0;
		ship.maintenance.lastRefitAge = getHullWearAge(ship);
		ship.action = noAction();
		addCoalescedNotification("action-complete", `${ship.data.name}: Major refit completed`, {
			shipName: ship.data.name,
			cause: actionType,
		});
	} else if (actionType === "refuel") {
		ship.action = noAction();
		addCoalescedNotification("action-complete", `${ship.data.name}: Refueling completed`, {
			shipName: ship.data.name,
			cause: actionType,
		});
	} else if (actionType === "refuel-ship") {
		ship.action = noAction();
		addCoalescedNotification("action-complete", `${ship.data.name}: Fleet refueling completed`, {
			shipName: ship.data.name,
			cause: actionType,
		});
	}
}

/** Tick the active action timer for a ship. Returns true if action completed or still running. */
function tickActionTimer(ship: ShipEntry, simDt: number): boolean {
	// Ship-to-ship fuel transfer: pump fuel each frame
	if (ship.action.type === "refuel-ship") {
		if (tickTankerTransfer(ship, simDt)) {
			completeAction(ship);
			return true;
		}
	}
	const type = ship.action.type;
	if (type === "survey-nearest" || type === "investigate") {
		const day = advanceScanAction(ship, simDt, state.simTime.days);
		if (day !== undefined) completeAction(ship, day);
		return true;
	}
	if (
		(type === "shore-leave" || type === "overhaul" || type === "major-refit") &&
		!colonyOffersService(ship.stationTarget ?? ship.hostPlanetName, type)
	) {
		ship.action = noAction();
		return true;
	}
	const elapsed = state.simTime.days - ship.action.startTime;
	ship.action.progress = Math.min(1, elapsed / ship.action.duration);
	if (ship.action.progress >= 1) {
		completeAction(ship);
	}
	return true;
}

/** Throttle decision selection, never the simulation delta for a running cargo step. */
function tickIdleCommander(ship: ShipEntry, simDt: number): void {
	const name = ship.data.name;
	const lastEval = _lastCommandEval.get(name) ?? -Infinity;
	if (
		!ship.immediateCommand?.enabled &&
		!getFleetDirective(ship) &&
		state.simTime.days - lastEval < 0.5
	) {
		if (_missionCargoRunning.has(name)) tickIdleMissionCargo(ship, simDt);
		return;
	}
	_lastCommandEval.set(name, state.simTime.days);
	_missionCargoRunning.delete(name);
	const directive = resolveShipDirective(ship, getCommanderOrders(ship));
	if (directive.source === "physical" || directive.source === "fleet") return;
	if (directive.source === "mission") {
		const target = getMissionTransferTarget(ship);
		if (target) handleMissionTransfer(ship, target);
		else {
			_missionCargoRunning.add(name);
			tickIdleMissionCargo(ship, simDt);
		}
		return;
	}
	dispatchResolvedCommand(ship, directive);
}

function dispatchResolvedCommand(
	ship: ShipEntry,
	directive: { source: "safety" | "immediate" | "standing"; command: CommandResult },
): void {
	if (directive.command.holdReason === "solar-flare") return;
	if (directive.source === "safety" || directive.source === "immediate") {
		const action = directive.command.action;
		const reason =
			directive.source === "immediate"
				? `immediate order (${action.replaceAll("-", " ")})`
				: action === "idle"
					? "an inbound tanker"
					: action.replaceAll("-", " ");
		suspendFleetShip(ship, directive.source === "safety", reason);
		const step = ship.missionOrders[ship.missionOrderIndex];
		if (step) step.holdReason = `Paused for ${reason}`;
	}
	prepareCommanderAction(ship, directive.command);
	dispatchCommand(ship, directive.command);
}

/** Plan the whole dispatch batch after ship simulation and before any fleet member departs. */
function tickFleetSimulation(simDtDays: number): void {
	tickFleets(simDtDays);
	for (const fleet of state.fleets.values()) {
		const ready = getFleetDispatchCandidates(fleet).map((ship) => ({
			ship,
			directive: resolveShipDirective(ship, getCommanderOrders(ship)),
		}));
		for (const { ship, directive } of ready) {
			if (directive.source === "safety" || directive.source === "immediate")
				dispatchResolvedCommand(ship, directive);
		}
		if (!ready.length || fleet.paused || !readyFleetPreflight(fleet)) continue;
		for (const { ship, directive } of ready) {
			if (directive.source === "fleet") {
				clearSurveyPlan(ship);
				dispatchFleetOrder(ship, directive.command);
			}
		}
	}
}

function tickIdleMissionCargo(ship: ShipEntry, simDt: number): void {
	const stepIndex = ship.missionOrderIndex;
	tickMissionOrders(ship, simDt);
	if (stepIndex !== ship.missionOrderIndex) {
		_lastCommandEval.delete(ship.data.name);
		_missionCargoRunning.delete(ship.data.name);
	}
}

/** Initiate a mission-order transfer to a named target. */
function handleMissionTransfer(ship: ShipEntry, targetName: string): void {
	const step = ship.missionOrders[ship.missionOrderIndex];
	const target = resolveTransferBody(targetName);
	if (!target) {
		step.holdReason = `Transfer target ${targetName} is unavailable`;
		return;
	}
	const origin = resolveTransferBody(ship.stationTarget ?? ship.hostPlanetName);
	if (!origin) {
		step.holdReason = `No departure body for transfer to ${targetName}`;
		return;
	}
	if (distanceKmBetween(origin, target) < 1) {
		step.holdReason = `Transfer to ${targetName} needs at least 1 km of separation`;
		return;
	}
	const hold = getDepartureWeatherHold(ship, targetName);
	if (hold) {
		step.holdReason = hold;
		return;
	}
	if (!initiateTransfer(ship, target)) {
		step.holdReason = `Insufficient fuel for transfer to ${targetName}`;
		return;
	}
	delete step.holdReason;
	if (step.rescueReturn) step.target = targetName;
	ship.missionTransferStepId = step.id;
	ship.action = mkAction("transfer-to", step.id, 0, 0, targetName);
	publishIntent(ship.data.name, {
		type: "transferring",
		destination: targetName,
		shipName: ship.data.name,
	});
}

/** Called each frame for every ship. Handles simulation + action timers. */
function tickShip(ship: ShipEntry, simDt: number): void {
	tickShipSimulation(ship, simDt, state.simTime.days);
	if (ship.maintenance.hullIntegrity <= 0) return;

	// Check action timer (only while orbiting with active timed action)
	const hasActiveAction =
		ship.shipState === "orbiting" && ship.action.type && ship.action.duration > 0;
	if (hasActiveAction) {
		tickActionTimer(ship, simDt);
		return;
	}

	// Auto-evaluate command tree when idle and orbiting (kicks off autonomous behavior)
	// Skip until positions have been computed (simTime > 0.1 ensures at least a few frames)
	const ready =
		!ship.action.type ||
		(ship.action.type === "idle" &&
			(ship.immediateCommand?.enabled ||
				ship.missionOrders[ship.missionOrderIndex] ||
				getFleetDirective(ship)));
	if (ship.shipState === "orbiting" && ready && state.simTime.days > 0.1) {
		tickIdleCommander(ship, simDt);
	}
}

function startActionTimer(ship: ShipEntry, duration: number): void {
	ship.action.startTime = state.simTime.days;
	ship.action.duration = duration;
	ship.action.progress = 0;
}

function computeOverhaulDuration(ship: ShipEntry): number {
	const dq = getServiceQualityForShip(ship);
	// Project the post-overhaul ceiling (overhaul recovers 40% of refit gap)
	const gap = getHullWearAge(ship) - ship.maintenance.lastRefitAge;
	const projectedRefitAge = ship.maintenance.lastRefitAge + gap * OVERHAUL_CEILING_RECOVERY * dq;
	const ceiling = getShipHullCeiling(ship, projectedRefitAge);
	const hullDeficit = Math.max(0, ceiling - ship.maintenance.hullIntegrity);
	const supplyDeficit = ship.maintenance.maxSupplies - ship.maintenance.supplies;
	const hullDays = hullDeficit / ((HULL_REPAIR_PER_DAY * dq) / state.repairMultiplier);
	const supplyDays = supplyDeficit / ((SUPPLY_RESTOCK_PER_DAY * dq) / state.supplyMultiplier);
	return Math.max(1, Math.ceil(Math.max(hullDays, supplyDays)));
}

function startSurveyOnArrival(ship: ShipEntry): void {
	const surveyTarget = ship.action.target;
	const [resolvedVal, resolvedFound] = surveyTarget
		? resolveEntity(surveyTarget)
		: ([null, false] as const);
	const resolved = resolvedFound ? resolvedVal : null;
	const targetBody = resolved?.bodyEntry ?? null;

	// Determine current survey level and ship's max sensor level
	const bodyCurrentLevel =
		targetBody && isSurveyable(targetBody) ? targetBody.survey.surveyLevel : 0;
	const asteroidCurrentLevel = resolved?.asteroidHit?.asteroid.survey.surveyLevel ?? 0;
	const currentLevel = Math.max(bodyCurrentLevel, asteroidCurrentLevel);
	const maxLevel = resolveShipSensorLevel(ship);

	// Guard: skip if target is already surveyed to the ship's sensor capability
	if (currentLevel >= maxLevel) {
		ship.action = noAction();
		return;
	}

	const targetLevel = currentLevel + 1;
	const mass = resolved?.mass ?? EARTH_MASS_KG;
	startActionTimer(ship, surveyDuration(mass, ship, targetLevel));
	ship.action.surveyLevel = targetLevel;
	resumeInterruptedScan(ship);
	publishIntent(ship.data.name, {
		type: "surveying",
		target: surveyTarget ?? ship.hostPlanetName,
		shipName: ship.data.name,
	});
	// Station-keeping only for comets (moons orbit parent planet normally)
	if (targetBody && isCometEntry(targetBody)) {
		ship.stationTarget = surveyTarget ?? null;
		updateCaptainLocation(ship);
	}
}

/** Called when a ship arrives at a planet after transfer. */
function startArrivalAction(ship: ShipEntry): void {
	const action = ship.action.type;
	switch (action) {
		case "survey-nearest":
			startSurveyOnArrival(ship);
			return;
		case "refuel":
		case "shore-leave":
		case "overhaul":
		case "major-refit": {
			const station = ship.stationTarget ?? ship.hostPlanetName;
			if (action === "shore-leave" && !shipUsesCrewMorale(ship)) break;
			if (!colonyOffersService(station, action)) break;
			const days = {
				refuel: () => 5,
				"shore-leave": () => 30,
				overhaul: () => computeOverhaulDuration(ship),
				"major-refit": () => computeRefitDuration(ship),
			}[action];
			startActionTimer(ship, days());
			return;
		}
		case "refuel-ship": {
			const [target] = findShip(ship.action.target ?? undefined);
			if (!target) break;
			startActionTimer(ship, computeRefuelShipDuration(ship, target));
			return;
		}
	}
	ship.action = noAction();
}

export function onTransferComplete(ship: ShipEntry, targetBodyName: string): void {
	if (ship.status || ship.maintenance.hullIntegrity <= 0) return;
	_lastCommandEval.delete(ship.data.name);
	invalidateSurveyTargetCache();
	invalidateRefuelTargetCache();
	gameLog(
		`[transferComplete] ${ship.data.name}: arrived at ${targetBodyName}`,
		`action=${ship.action.type} target=${ship.action.target}`,
	);
	addCoalescedNotification("transfer-complete", `${ship.data.name} arrived at ${targetBodyName}`, {
		shipName: ship.data.name,
		cause: targetBodyName,
	});

	// Clear survey plan when arriving at a colony (plan was for the previous sortie)
	if (isAtColony(ship) && ship.action.type !== "survey-nearest") {
		clearSurveyPlan(ship);
	}

	// Advance mission order if this transfer was driven by a mission step
	completeMissionTransfer(ship, targetBodyName);
	completeFleetTransfer(ship, targetBodyName);

	if (startFleetSurveyOnArrival(ship, targetBodyName)) resumeInterruptedScan(ship);
	else startArrivalAction(ship);
}

// ---------------------------------------------------------------------------
// Animation loop
// ---------------------------------------------------------------------------
const timer = new THREE.Timer();
let cachedCamDist = 300;
const _perfTimings: PerfTimings = {
	positions: 0,
	asteroids: 0,
	labels: 0,
	hud: 0,
	render: 0,
	total: 0,
};

const FRAME_INTERVAL = 1000 / 30; // 30fps cap
const OPERATIONS_REFRESH_INTERVAL = 160;
let nextOperationsRefresh = 0;
let lastOperationsSelection: BodyEntry | null = null;
let colonyBadgesDirty = true;
let lastFrameTime = 0;
let rafId = 0;
let loopRunning = false;

// Mark scene dirty so next frame renders (used when paused)
function markDirty(): void {
	state.renderNeeded = true;
	if (!loopRunning) startLoop();
}

// Inputs that dirty the scene while paused
controls.addEventListener("change", markDirty);
window.addEventListener("resize", markDirty);
window.addEventListener("wake-render", markDirty);

// Background simulation — keeps sim running without animations when tab is hidden
const BG_TICK_MS = 500;
let _bgIntervalId: ReturnType<typeof setInterval> | null = null;
let _bgLastTickMs = 0;

function startBackgroundTick(): void {
	if (_bgIntervalId !== null) return;
	_bgLastTickMs = performance.now();
	_bgIntervalId = setInterval(runBackgroundTick, BG_TICK_MS);
}

function stopBackgroundTick(): void {
	if (_bgIntervalId === null) return;
	clearInterval(_bgIntervalId);
	_bgIntervalId = null;
}

function advanceColoniesAndCommission(simDt: number): void {
	const fromDay = state.simTime.days;
	state.simTime.advanceDays(simDt);
	decayWreckSalvage(fromDay, state.simTime.days);
	tickColonies(simDt);
	colonyBadgesDirty = true;
	const ships = commissionCompletedShipbuilds();
	if (ships.length > 0) buildBodyList();
}

/** Both clocks process casualties before any arrival callback can run. */
function tickShips(simDt: number, afterTick?: (ship: ShipEntry) => void): void {
	const incidentCount = state.lostShips.length;
	for (const ship of state.bodyMeshes) {
		if (!isShipEntry(ship) || ship.status) continue;
		tickShip(ship, simDt);
		if (!ship.status) afterTick?.(ship);
	}
	if (state.lostShips.length === incidentCount) return;
	state.bodyMeshes = state.bodyMeshes.filter((entry) => {
		if (!isShipEntry(entry) || entry.status !== "lost") return true;
		if (state.selectedBody === entry) {
			state.selectedBody = null;
			state.flyTo = null;
			document.getElementById("info-panel")?.classList.add("hidden");
		}
		disposeBodyEntry(entry);
		return false;
	});
	for (const incident of state.lostShips.slice(incidentCount)) {
		_lastCommandEval.delete(incident.shipName);
		_missionCargoRunning.delete(incident.shipName);
		if (state.selectedBody?.data.name === incident.shipName && isShipEntry(state.selectedBody)) {
			const commands = document.getElementById("command-tree-container");
			if (commands) commands.textContent = "Derelict ships cannot accept orders.";
			document.getElementById("info-burn-mode")?.classList.add("hidden");
		}
	}
	rebuildEntityMaps();
	buildBodyList();
}

function runBackgroundTick(): void {
	const now = performance.now();
	const realDt = (now - _bgLastTickMs) / 1000;
	_bgLastTickMs = now;
	const simDt = realDt * state.timeSpeed;
	if (simDt <= 0) return;

	advanceColoniesAndCommission(simDt);
	tickShips(simDt);
	for (const entry of state.bodyMeshes) {
		if (isShipEntry(entry) && entry.shipState === "transferring" && isShipTransferDue(entry))
			completeTransferState(entry);
	}
	tickFleetSimulation(simDt);
	settleWrecks(state.simTime.days);
	tickCharterMilestones();
}

// Pause or background-tick when tab is hidden
let _speedBeforeHide = 0;
document.addEventListener("visibilitychange", () => {
	if (document.hidden) {
		_speedBeforeHide = state.backgroundSim ? 0 : state.timeSpeed;
		if (state.backgroundSim && state.timeSpeed !== 0) {
			startBackgroundTick();
		} else if (state.timeSpeed !== 0) {
			state.timeSpeed = 0;
			window.dispatchEvent(new Event("wake-render"));
		}
	} else {
		stopBackgroundTick();
		if (_speedBeforeHide !== 0 && state.timeSpeed === 0) {
			state.timeSpeed = _speedBeforeHide;
			window.dispatchEvent(new Event("wake-render"));
		}
		// Reset the clock delta so returning to the tab doesn't produce a giant dt
		timer.update();
		startLoop();
	}
});

function startLoop(): void {
	if (loopRunning) return;
	loopRunning = true;
	lastFrameTime = performance.now();
	rafId = requestAnimationFrame(animate);
}

function stopLoop(): void {
	if (!loopRunning) return;
	loopRunning = false;
	cancelAnimationFrame(rafId);
}

function tickDebugStep(): void {
	if (state.debugStepFrames <= 0) return;
	state.debugStepFrames--;
	if (state.debugStepFrames !== 0) return;
	state.timeSpeed = 0;
	window.dispatchEvent(new Event("debug-step-done"));
	const [ship, shipDbgFound] = findShip();
	if (shipDbgFound) {
		const elapsed: number = state.simTime.days - ship.transferStartTime;
		const t: number = ship.transferTimeDays > 0 ? elapsed / ship.transferTimeDays : 0;
		gameLog("DEBUG STEP PAUSED:", {
			simTime: state.simTime.days.toFixed(3),
			shipState: ship.shipState,
			t: t.toFixed(4),
			shipPos: `(${ship.mesh.position.x.toFixed(2)}, ${ship.mesh.position.z.toFixed(2)})`,
			elapsed: elapsed.toFixed(3),
		});
	}
}

/** Returns [t0, t1, t2] perf timestamps after ticking sim + positions + asteroids. */
function tickSimulation(dt: number, simActive: boolean): [number, number, number] {
	const t0 = performance.now();
	if (simActive) {
		const simDt = dt * state.timeSpeed;
		advanceColoniesAndCommission(simDt);
		tickShips(simDt, (entry) => {
			if (Number.isNaN(entry.mesh.position.x)) {
				console.error("[SHIP NaN]", entry.data.name, {
					state: entry.shipState,
					host: entry.hostPlanetName,
					action: entry.action.type,
					fuel: entry.fuelKg,
				});
			}
		});
		updatePositions(dt, cachedCamDist, false, simDt);
		tickFleetSimulation(simDt);
		settleWrecks(state.simTime.days);
		tickCharterMilestones();
	}
	const t1 = performance.now();
	if (simActive) updateAsteroids(dt);
	const t2 = performance.now();
	return [t0, t1, t2];
}

function refreshOperations(now: number, simActive: boolean): void {
	if (now < nextOperationsRefresh && simActive && state.selectedBody === lastOperationsSelection)
		return;
	nextOperationsRefresh = now + OPERATIONS_REFRESH_INTERVAL;
	lastOperationsSelection = state.selectedBody;
	const data = readOperationsMap();
	operationsOverlay?.refresh(data);
	refreshContactBadges(data.contacts);
	if (colonyBadgesDirty) {
		refreshColonyBottleneckBadges();
		colonyBadgesDirty = false;
	}
}

function tickCameraAndLabels(dt: number): [number, number] {
	if (Number.isNaN(camera.position.x) || Number.isNaN(controls.target.x)) {
		console.error("[CAMERA NaN]", {
			camPos: `${camera.position.x},${camera.position.y},${camera.position.z}`,
			target: `${controls.target.x},${controls.target.y},${controls.target.z}`,
			flyTo: state.flyTo?.entry.data.name,
			selectedBody: state.selectedBody?.data.name,
		});
	}
	updateFlyTo();
	updateFollow(dt);
	controls.update();
	cachedCamDist = camera.position.distanceTo(controls.target);
	updateLabels(cachedCamDist);
	const t3 = performance.now();
	updateSelectedBody();
	updateAllPinnedPanels();
	updateHUD(cachedCamDist);
	const t4 = performance.now();
	return [t3, t4];
}

function tickRenderAndPerf(t0: number, t1: number, t2: number, t3: number, t4: number): void {
	if (starEntry && (starEntry.mesh.material as THREE.ShaderMaterial).uniforms) {
		(starEntry.mesh.material as THREE.ShaderMaterial).uniforms.uTime.value = timer.getElapsed();
	}
	operationsOverlay?.update(timer.getElapsed(), renderer.domElement.clientHeight);
	renderer.render(scene, camera);
	const t5 = performance.now();

	_perfTimings.positions = t1 - t0;
	_perfTimings.asteroids = t2 - t1;
	_perfTimings.labels = t3 - t2;
	_perfTimings.hud = t4 - t3;
	_perfTimings.render = t5 - t4;
	_perfTimings.total = t5 - t0;
	if (_perfTimings.total > 100) {
		gameWarn("[SLOW FRAME]", {
			total: `${_perfTimings.total.toFixed(1)}ms`,
			positions: `${_perfTimings.positions.toFixed(1)}ms`,
			asteroids: `${_perfTimings.asteroids.toFixed(1)}ms`,
			labels: `${_perfTimings.labels.toFixed(1)}ms`,
			render: `${_perfTimings.render.toFixed(1)}ms`,
		});
	}
	updatePerfDisplay(_perfTimings);
}

function animate(now: number): void {
	rafId = requestAnimationFrame(animate);

	// 30fps throttle
	const elapsed = now - lastFrameTime;
	if (elapsed < FRAME_INTERVAL) return;
	lastFrameTime = now - (elapsed % FRAME_INTERVAL);

	timer.update();
	const dt: number = timer.getDelta();
	const simActive = state.timeSpeed !== 0;
	const hasActiveCamera = !!state.flyTo;

	if (!simActive && !hasActiveCamera && !state.renderNeeded && operationsOverlay?.pulsing) {
		// Keep only the distress animation running while the simulation and camera are paused.
		operationsOverlay.update(timer.getElapsed(), renderer.domElement.clientHeight);
		renderer.render(scene, camera);
		return;
	}

	tickDebugStep();
	const [t0, t1, t2] = tickSimulation(dt, simActive);
	refreshOperations(now, simActive);
	const [t3, t4] = tickCameraAndLabels(dt);
	tickRenderAndPerf(t0, t1, t2, t3, t4);

	state.renderNeeded = false;
	if (!simActive && !hasActiveCamera && !operationsOverlay?.pulsing) stopLoop();
}

setupUI(loadSystem, continueGame, startFleetDemo);
setupClickHandlers();
if (new URLSearchParams(location.search).get("start") === "fleet-demo") startFleetDemo();
else loadSystem(sol);
startLoop();
