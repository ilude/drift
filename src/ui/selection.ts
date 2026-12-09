import * as THREE from "three";
import { getCargoWeightKg } from "../core/cargo";
import {
	canPlanOutpost,
	computeColonyWorkforce,
	getColony,
	hasStockpile,
	projectAutomatedMine,
} from "../core/colonies";
import { getShipHullCeiling } from "../core/commands";
import { CRISES, getPendingCrisis } from "../core/crises";
import { findAsteroidEntity, findBody, findShip, findStar } from "../core/entities";
import { currentFleetOrder } from "../core/fleets";
import {
	assignCaptain,
	describeCommandCandidate,
	describeCommandOrigin,
	getAutoFillCaptain,
	getCaptainCandidates,
	getOfficerCautionLabel,
	getPersonnelPort,
} from "../core/personnel";
import {
	getCrewDaysAway,
	getShipFleet,
	resolveAssignedCaptain,
	shipUsesCrewMorale,
} from "../core/ship-utils";
import { getDepartureWeatherHold, getSiteProfile } from "../core/site-profiles";
import { MAX_CLICK_DIST, simTimeToDate, state } from "../core/state";
import { getResourceDef } from "../data/resources";
import { formatMass } from "../math/ship-design-calc";
import { ENGINE_TYPES } from "../math/ship-physics";
import { easeOutCubic } from "../math/visual";
import {
	COMET_ORBIT_OPACITY,
	COMET_ORBIT_SELECTED_OPACITY,
	operationsOverlay,
} from "../rendering/rendering";
import { camera, controls, renderer, ZOOM_BASE } from "../rendering/scene";
import type {
	AsteroidBeltData,
	AsteroidInfo,
	BodyEntry,
	FlyToState,
	OfficerState,
	ResourceDeposit,
	ShipEntry,
} from "../types";
import { isCometEntry, isPlanetEntry, isShipEntry, isSurveyable } from "../types";
import { clearOpeningCard, refreshColonyInstitutions, renderColonyPanel } from "./colony-panel";
import {
	clearWreckCard,
	refreshMissionOrders,
	renderCommandTree,
	renderWreckOrders,
} from "./commands";
import { fleetOrderLabel, openFleetPanel } from "./fleet-panel";
import {
	clearFrontierCard,
	renderFrontierCard,
	renderWeather,
	siteWeatherLines,
} from "./frontier-panel";
import { pushBodySelected } from "./resource-viewer";

/** Format a ship's orbiting action as display text. */
function formatOrbitingAction(action: import("../types").ShipAction): string {
	switch (action.type) {
		case "survey-nearest":
			return action.duration > 0
				? `Surveying ${action.target ?? "?"}`
				: `En route to ${action.target ?? "?"}`;
		case "investigate":
			return `Investigating ${action.target ?? "anomaly"}`;
		case "shore-leave":
			return "Shore Leave";
		case "overhaul":
			return "Overhaul";
		case "major-refit":
			return "Major Refit";
		case "refuel":
			return "Refueling";
		case "refuel-ship":
			return action.startTime > 0
				? `Refueling ${action.target ?? "ship"}`
				: `En route to refuel ${action.target ?? "ship"}`;
		default:
			return "Idle";
	}
}

/** Format a ship's current action as display text. Single source of truth for action display. */
export function formatShipAction(entry: import("../types").ShipEntry): string {
	if (entry.status) return entry.status === "derelict" ? "Derelict" : "Lost in transit";
	if (entry.shipState === "transferring") {
		return `In transit to ${entry.transferTarget}`;
	}
	return formatOrbitingAction(entry.action);
}

function formatDays(d: number): string {
	return d < 1 ? `${d.toFixed(1)}d` : `${Math.floor(d)}d`;
}

/**
 * Format accessibility as a 5-character ASCII bar.
 * Converts a 0-1 accessibility value to a bar like [====.] or [.....]
 */
export function formatAccessibilityBar(accessibility: number): string {
	const filled = Math.round(accessibility * 5);
	return `[${"=".repeat(filled)}${".".repeat(5 - filled)}]`;
}

/**
 * Classify the mining value of a deposit list based on accessible quantity.
 * Returns score, label, and color for UI display.
 */
interface MiningValueScore {
	score: number;
	label: string;
	color: string;
}

export function classifyMiningValue(
	deposits: ResourceDeposit[],
	surveyLevel: number,
): MiningValueScore {
	const score = deposits
		.filter((d) => d.minSurveyLevel <= surveyLevel)
		.reduce((sum, d) => sum + d.quantity * d.accessibility, 0);

	let label: string;
	let color: string;

	if (score > 100000) {
		label = "High";
		color = "#4a6a4a";
	} else if (score > 10000) {
		label = "Medium";
		color = "#aaaa44";
	} else if (score > 0) {
		label = "Low";
		color = "#888888";
	} else {
		label = "None";
		color = "#666666";
	}

	return { score, label, color };
}

export function formatShipDuration(entry: import("../types").ShipEntry): string {
	if (entry.shipState === "transferring") {
		const elapsed = Math.max(0, state.simTime.days - entry.transferDisplayStart);
		const remaining = Math.max(0, entry.transferDisplayDays - elapsed);
		const total = entry.transferDisplayDays;
		return `${formatDays(remaining)} / ${formatDays(total)}`;
	}
	const action = entry.action;
	if (action.duration > 0) {
		const elapsed = action.progress * action.duration;
		const remaining = Math.max(0, action.duration - elapsed);
		return `${formatDays(remaining)} / ${formatDays(action.duration)}`;
	}
	return "";
}

const slotAssignments = new Map<string, HTMLElement>();

function getShipPanelSlots(): HTMLElement[] {
	return [...document.querySelectorAll<HTMLElement>(".ship-panel")];
}

function getFreeSlot(): HTMLElement | null {
	return getShipPanelSlots().find((s) => !s.dataset.shipName) ?? null;
}

function buildPinnedBodyHTML(entry: ShipEntry): string {
	const ceiling = getShipHullCeiling(entry);
	const hullCurrent = Math.round(entry.maintenance.hullIntegrity);
	const hullCap = Math.round(ceiling);
	const hullText = hullCap < 100 ? `${hullCurrent}% / ${hullCap}%` : `${hullCurrent}%`;
	const fuelPct =
		entry.fuelCapacityKg > 0 ? Math.round((entry.fuelKg / entry.fuelCapacityKg) * 100) : 0;
	const morale = Math.round(entry.crew.morale);
	const moraleColor = morale > 70 ? "#4a6a4a" : morale > 40 ? "#aaaa44" : "#aa4444";
	const hullColor = hullCurrent > 70 ? "#4a6a4a" : hullCurrent > 40 ? "#aaaa44" : "#aa4444";
	const duration = formatShipDuration(entry);
	const holdEntries = Object.entries(entry.cargoHold).filter(([, qty]) => qty > 0);
	let cargoRow: [string, string][] = [];
	if (holdEntries.length > 0) {
		const items = holdEntries.map(([id, qty]) => `${id} \u00d7${qty}`).join(", ");
		const weightKg = getCargoWeightKg(entry);
		cargoRow = [["Cargo", `${items} (${weightKg.toLocaleString()} kg)`]];
	}

	const rows: [string, string][] = [
		["Action", formatShipAction(entry)],
		...(duration ? ([["Duration", duration]] as [string, string][]) : []),
		["Fuel", `${fuelPct}%`],
		["Hull", `<span style="color:${hullColor}">${hullText}</span>`],
		[
			"Morale",
			shipUsesCrewMorale(entry) ? `<span style="color:${moraleColor}">${morale}%</span>` : "N/A",
		],
		["Supplies", `${Math.round(entry.maintenance.supplies)}/${entry.maintenance.maxSupplies}`],
		...cargoRow,
	];
	return rows
		.map(
			([label, value]) =>
				`<div class="info-row"><span class="info-label">${label}</span><span>${value}</span></div>`,
		)
		.join("");
}

function attachPanelDrag(el: HTMLElement, onMove?: (x: number, y: number) => void): void {
	const header = el.querySelector(".panel-header") as HTMLElement | null;
	if (!header) return;
	let startX = 0;
	let startY = 0;
	let startLeft = 0;
	let startTop = 0;

	function onMouseMove(e: MouseEvent): void {
		const left = startLeft + (e.clientX - startX);
		const top = startTop + (e.clientY - startY);
		el.style.left = `${left}px`;
		el.style.top = `${top}px`;
		onMove?.(left, top);
	}

	function onMouseUp(): void {
		document.removeEventListener("mousemove", onMouseMove);
		document.removeEventListener("mouseup", onMouseUp);
	}

	header.addEventListener("mousedown", (e: MouseEvent) => {
		if ((e.target as HTMLElement).tagName === "BUTTON") return;
		if (!el.style.left) {
			const rect = el.getBoundingClientRect();
			el.style.left = `${rect.left}px`;
			el.style.top = `${rect.top}px`;
			el.style.right = "auto";
		}
		startX = e.clientX;
		startY = e.clientY;
		startLeft = Number.parseFloat(el.style.left) || 0;
		startTop = Number.parseFloat(el.style.top) || 0;
		document.addEventListener("mousemove", onMouseMove);
		document.addEventListener("mouseup", onMouseUp);
		e.preventDefault();
	});
}

function assignSlot(entry: ShipEntry): void {
	if (slotAssignments.has(entry.data.name)) return;
	const slot = getFreeSlot();
	if (!slot) return;

	slot.dataset.shipName = entry.data.name;
	const nameEl = slot.querySelector(".ship-panel-name");
	if (nameEl) nameEl.textContent = entry.data.name;
	const body = slot.querySelector(".ship-panel-body");
	if (body) body.innerHTML = buildPinnedBodyHTML(entry);
	slot.classList.remove("hidden");
	slotAssignments.set(entry.data.name, slot);

	if (state.selectedBody) {
		(state.selectedBody.selRing.material as THREE.MeshBasicMaterial).opacity = 0;
		state.selectedBody = null;
	}
	document.getElementById("info-panel")?.classList.add("hidden");
}

function releaseSlot(shipName: string): void {
	const slot = slotAssignments.get(shipName);
	if (!slot) return;
	delete slot.dataset.shipName;
	slot.style.left = "";
	slot.style.top = "";
	slot.classList.add("hidden");
	slotAssignments.delete(shipName);
}

export function updateAllPinnedPanels(): void {
	for (const [shipName, slot] of slotAssignments) {
		const [entry, found] = findShip(shipName);
		if (!found || !entry) {
			releaseSlot(shipName);
			continue;
		}
		const body = slot.querySelector(".ship-panel-body");
		if (body) body.innerHTML = buildPinnedBodyHTML(entry);
	}
}

const ZOOM_DIST_RECENTER: number = ZOOM_BASE / 0.25;
const ZOOM_DIST_STAR: number = ZOOM_DIST_RECENTER;
const ZOOM_DIST_PLANET: number = 38;
const ZOOM_DIST_MOON: number = 20;

export function getZoomDistance(bodyType: string, isMoon: boolean): number {
	if (isMoon) return ZOOM_DIST_MOON;
	if (bodyType === "Star") return ZOOM_DIST_STAR;
	if (bodyType === "Moon") return ZOOM_DIST_MOON;
	return ZOOM_DIST_PLANET;
}

const flyEndTarget: THREE.Vector3 = new THREE.Vector3();
const flyEndCam: THREE.Vector3 = new THREE.Vector3();
const clickVec: THREE.Vector3 = new THREE.Vector3();
const INITIAL_CAM_DIR: THREE.Vector3 = new THREE.Vector3(0, ZOOM_BASE, 80).normalize();

function animateCameraTo(entry: BodyEntry, zoomDist: number, overrideOffset?: THREE.Vector3): void {
	const camOffset: THREE.Vector3 =
		overrideOffset || new THREE.Vector3().subVectors(camera.position, controls.target).normalize();

	state.flyTo = {
		entry,
		camOffset,
		zoomDist,
		startCam: camera.position.clone(),
		startTarget: controls.target.clone(),
		startTime: performance.now() / 1000,
		duration: 0.6,
	} as FlyToState;
	state.renderNeeded = true;
	window.dispatchEvent(new Event("wake-render"));
}

export function updateFlyTo(): void {
	if (!state.flyTo) return;
	const now: number = performance.now() / 1000;
	let t: number = (now - state.flyTo.startTime) / state.flyTo.duration;
	if (t >= 1) t = 1;

	const ease: number = easeOutCubic(t);

	const pos: THREE.Vector3 = state.flyTo.entry.mesh.position;
	flyEndTarget.set(pos.x, pos.y, pos.z);
	flyEndCam.copy(flyEndTarget).addScaledVector(state.flyTo.camOffset, state.flyTo.zoomDist);

	camera.position.lerpVectors(state.flyTo.startCam, flyEndCam, ease);
	controls.target.lerpVectors(state.flyTo.startTarget, flyEndTarget, ease);

	if (t >= 1) {
		state.flyTo = null;
	}
}

export function recenterOnStar(): void {
	const [star, starFound] = findStar();
	if (!starFound) return;
	if (state.selectedBody) {
		(state.selectedBody.selRing.material as THREE.MeshBasicMaterial).opacity = 0;
		state.selectedBody = null;
	}
	document.getElementById("info-panel")?.classList.add("hidden");
	animateCameraTo(star, ZOOM_DIST_RECENTER, INITIAL_CAM_DIR);
}

const SHIP_ROW_IDS = [
	"info-ship-engine",
	"info-ship-fuel",
	"info-crew-row",
	"info-captain-row",
	"info-fleet-row",
	"info-morale-row",
	"info-leave-row",
	"info-hull-row",
	"info-age-row",
	"info-keel-row",
	"info-supplies-row",
	"info-burn-mode",
	"info-action-row",
	"info-duration-row",
];

/** Set text and traffic-light color (green/yellow/red) on a DOM element by percentage value. */
function setColoredPct(id: string, pct: number): void {
	const el = document.getElementById(id);
	if (!el) return;
	el.textContent = `${pct}%`;
	el.style.color = pct > 70 ? "#4a6a4a" : pct > 40 ? "#aaaa44" : "#aa4444";
}

function setFuelText(entry: ShipEntry): void {
	const pct = entry.fuelCapacityKg > 0 ? Math.round((entry.fuelKg / entry.fuelCapacityKg) * 100) : 0;
	const el = document.getElementById("ship-fuel-value");
	if (el)
		el.textContent = `${(entry.fuelKg / 1000).toFixed(2)}t / ${(entry.fuelCapacityKg / 1000).toFixed(2)}t (${pct}%)`;
}

function deselectCurrentBody(): void {
	if (!state.selectedBody) return;
	(state.selectedBody.selRing.material as THREE.MeshBasicMaterial).opacity = 0;
	if (isCometEntry(state.selectedBody) && state.selectedBody.orbitLine) {
		(state.selectedBody.orbitLine.material as THREE.LineBasicMaterial).opacity = COMET_ORBIT_OPACITY;
	}
}

function updateBodyInfoTitle(entry: BodyEntry): void {
	document.getElementById("info-panel")?.classList.remove("hidden");

	const titleEl = document.getElementById("info-title");
	if (titleEl) titleEl.textContent = entry.data.name;

	const typeEl = document.getElementById("info-type");
	if (typeEl) {
		let text = entry.data.type;
		if (!isShipEntry(entry)) {
			const [colony, found] = getColony(entry.data.name);
			if (found && colony) {
				const workforce = computeColonyWorkforce(colony);
				text += ` — Colony • Pop ${colony.population.toLocaleString()} • Workforce ${workforce.usedWorkers.toLocaleString()}/${workforce.availableWorkers.toLocaleString()}`;
			}
		}
		typeEl.textContent = text;
	}

	document.querySelectorAll(".body-list-item").forEach((el) => {
		el.classList.toggle(
			"selected",
			el.querySelector(".body-list-name")?.textContent === entry.data.name,
		);
	});
}

function updateHullAndAge(entry: ShipEntry): void {
	const ceiling = getShipHullCeiling(entry);
	const hullEl = document.getElementById("info-hull-value");
	if (hullEl) {
		const current = Math.round(entry.maintenance.hullIntegrity);
		const cap = Math.round(ceiling);
		hullEl.textContent = cap < 100 ? `${current}% / ${cap}%` : `${current}%`;
		hullEl.className = current < 30 ? "critical" : current < 60 ? "warning" : "";
	}

	const ageEl = document.getElementById("info-age-value");
	if (ageEl) {
		const ageYears = (state.simTime.days - entry.keelDate) / 365;
		ageEl.textContent = `${ageYears.toFixed(2)}y`;
	}

	const keelEl = document.getElementById("info-keel-value");
	if (keelEl) {
		const d = simTimeToDate(entry.keelDate);
		const y = d.getFullYear();
		const mo = String(d.getMonth() + 1).padStart(2, "0");
		const day = String(d.getDate()).padStart(2, "0");
		keelEl.textContent = `${y}-${mo}-${day}`;
	}
}

function describeCaptain(captain: OfficerState | undefined): string[] {
	if (!captain) return ["Acting commander · no bonuses"];
	const { survey, navigation, engineering, leadership } = captain.skills;
	const labels = [
		[survey, "+", "Survey speed"],
		[navigation, "−", "Flight fuel"],
		[engineering, "−", "Wear & failure risk"],
		[leadership, "−", "Morale decay"],
	] as const;
	return [
		...labels
			.filter(([bonus]) => bonus > 0)
			.map(([bonus, sign, label]) => `${sign}${Math.round(bonus * 100)}% ${label}`),
		getOfficerCautionLabel(captain.caution),
		...captain.traits
			.filter((trait) => !["Cautious", "Bold", "Measured"].includes(trait))
			.map((trait) => (trait === "Hardened" ? "Hardened · +25% deployment endurance" : trait)),
	];
}

function renderCaptainEffects(container: HTMLElement, labels: string[]): void {
	const key = labels.join("|");
	if (container.dataset.effects === key) return;
	container.dataset.effects = key;
	container.replaceChildren(
		...labels.map((label) => {
			const chip = document.createElement("span");
			chip.textContent = label;
			return chip;
		}),
	);
}

function describePassengers(ship: ShipEntry): string {
	return (ship.passengers ?? [])
		.map(({ personId, destinationBodyName, rescuedFrom }) => {
			const person =
				state.scientists.get(personId) ??
				state.officers.get(personId) ??
				state.administrators.get(personId);
			return `${person?.name ?? personId}${rescuedFrom ? " (survivor)" : ""} → ${destinationBodyName}`;
		})
		.join(" · ");
}

let lastCaptainRefresh = 0;

function describeCaptainAvailability(
	ship: ShipEntry,
	atPort: boolean,
	canRecruit: boolean,
): string {
	if (!atPort) return ship.shipState === "transferring" ? "In transit" : "Away from port";
	return canRecruit ? "" : "No available local officers";
}

function attachCaptainControls(
	name: string,
	select: HTMLSelectElement,
	auto: HTMLButtonElement,
): void {
	select.onchange = () => {
		const [ship] = findShip(name);
		if (!ship) return;
		assignCaptain(ship, select.value || null, true);
		refreshCaptainRow(ship, true);
	};
	auto.onclick = () => {
		const [ship] = findShip(name);
		if (!ship) return;
		const best = getAutoFillCaptain(ship);
		if (!ship.captainId && best) assignCaptain(ship, best.id);
		refreshCaptainRow(ship, true);
	};
}

function refreshCaptainRow(ship: ShipEntry, force = false): void {
	const now = performance.now();
	if (!force && now - lastCaptainRefresh < 250) return;
	lastCaptainRefresh = now;
	const select = document.querySelector<HTMLSelectElement>("#info-captain-select");
	const auto = document.querySelector<HTMLButtonElement>("#info-captain-auto");
	const effects = document.getElementById("info-captain-effects");
	const passengers = document.getElementById("info-passengers");
	if (!select || !auto || !effects || !passengers) return;
	const captain = resolveAssignedCaptain(ship);
	const port = getPersonnelPort(ship);
	const candidates = getCaptainCandidates(ship, true);
	const choices = captain ? [captain, ...candidates] : candidates;
	const label = (person: OfficerState) =>
		person === captain
			? describeCommandCandidate(person)
			: `${person.name} · Ship gains ${describeCaptain(person).slice(0, 2).join(", ")} · ${describeCommandOrigin(person)}`;
	const key = JSON.stringify(choices.map((person) => [person.id, label(person)]));
	if (force || select.dataset.choices !== key) {
		select.replaceChildren(
			new Option("Vacant", ""),
			...choices.map((person) => new Option(label(person), person.id)),
		);
		select.dataset.choices = key;
	}
	select.value = captain?.id ?? "";
	select.disabled = !port || ship.maintenance.hullIntegrity <= 0;
	auto.disabled = select.disabled || !!captain || !getAutoFillCaptain(ship);
	const messages = describeCaptain(captain);
	const availability = describeCaptainAvailability(ship, !!port, !!captain || candidates.length > 0);
	if (availability) messages.push(availability);
	renderCaptainEffects(effects, messages);
	passengers.textContent = describePassengers(ship);
	if (force) attachCaptainControls(ship.data.name, select, auto);
}

function refreshShipFleet(ship: ShipEntry): void {
	const fleet = getShipFleet(ship);
	const step = fleet && currentFleetOrder(fleet);
	const role = fleet?.detachedShips.includes(ship.data.name)
		? " · Detached"
		: fleet?.flagshipName === ship.data.name
			? " · Flagship"
			: "";
	const text = fleet
		? `${fleet.name}${role}${step ? ` · ${fleetOrderLabel(step)}` : ""}`
		: "Unassigned";
	const status = document.getElementById("info-fleet-status");
	if (status && status.textContent !== text) status.textContent = text;
}

let decideCrisis: ((ship: ShipEntry, choice: "safe" | "push") => boolean) | undefined;

export function setCrisisChoiceHandler(handler: typeof decideCrisis): void {
	decideCrisis = handler;
}

function renderCrisis(ship?: ShipEntry): void {
	const card = document.getElementById("info-crisis-card");
	if (!card) return;
	const crisis = ship && getPendingCrisis(ship);
	const remaining = crisis ? Math.max(0, Math.ceil(crisis.expiresDay - state.simTime.days)) : 0;
	const key = remaining && crisis ? `${crisis.seedKey}:${remaining}` : "";
	if (card.dataset.crisisKey === key) return;
	card.dataset.crisisKey = key;
	card.classList.toggle("hidden", !key);
	card.replaceChildren();
	if (!crisis || !ship || !remaining) return;
	const def = CRISES[crisis.id];
	const { seedKey } = crisis;
	const shipName = ship.data.name;
	const heading = document.createElement("div");
	heading.className = "colony-subheader";
	heading.textContent = `${def.name} · ${remaining}d to decide`;
	card.append(heading);
	for (const choice of ["safe", "push"] as const) {
		const button = document.createElement("button");
		button.type = "button";
		button.className = "colony-btn";
		button.textContent =
			choice === "safe" ? def.safe : `${def.push} (${Math.round(crisis.pushOdds * 100)}% odds)`;
		button.onclick = () => {
			const [liveShip] = findShip(shipName);
			if (
				!liveShip ||
				getPendingCrisis(liveShip)?.seedKey !== seedKey ||
				!decideCrisis?.(liveShip, choice)
			)
				return;
			renderCrisis(liveShip);
			state.renderNeeded = true;
			window.dispatchEvent(new Event("wake-render"));
		};
		card.append(button);
	}
}

function renderShipFrontier(ship: ShipEntry): void {
	const orbit = ship.stationTarget ?? ship.hostPlanetName;
	const location = ship.shipState === "orbiting" ? orbit : undefined;
	renderFrontierCard(document.getElementById("info-frontier-card"), location, ship);
	renderCrisis(ship);
	const wreckCard = document.getElementById("info-wreck-card");
	if (ship.status) renderWreckOrders(wreckCard, orbit);
	else renderWreckOrders(wreckCard, undefined, ship);
	renderShipWeather(ship, location);
}

function renderShipWeather(ship: ShipEntry, location: string | undefined): void {
	const weather = document.getElementById("info-ship-weather");
	if (!weather) return;
	const order = ship.immediateCommand;
	const mission = ship.missionOrders[ship.missionOrderIndex];
	const fleet = getShipFleet(ship);
	const fleetOrder = fleet && currentFleetOrder(fleet);
	const destination =
		(order?.command === "transfer-to" ? order.target : undefined) ??
		(mission?.type === "transfer-to" ? mission.target : undefined) ??
		(fleetOrder && "target" in fleetOrder ? fleetOrder.target : undefined);
	const lines = location ? siteWeatherLines(location) : [];
	if (location && destination && destination !== location) {
		lines.push(...siteWeatherLines(destination).map((line) => `${destination}: ${line}`));
		const hold = getDepartureWeatherHold(ship, destination);
		if (hold) lines.push(hold);
	}
	if (ship.radiationDoseDays)
		lines.push(`Radiation exposure: ${ship.radiationDoseDays.toFixed(1)} dose-days`);
	renderWeather(weather, lines);
}

function showShipPanel(entry: ShipEntry): void {
	renderShipFrontier(entry);
	refreshCaptainRow(entry, true);
	refreshShipFleet(entry);
	const fleetButton = document.getElementById("info-fleet-open");
	const shipName = entry.data.name;
	if (fleetButton)
		fleetButton.onclick = () => {
			const [ship] = findShip(shipName);
			if (ship) openFleetPanel(getShipFleet(ship)?.id);
		};
	for (const id of SHIP_ROW_IDS) {
		document.getElementById(id)?.classList.remove("hidden");
	}
	document.getElementById("info-pin-btn")?.classList.remove("hidden");
	document.getElementById("info-resources-section")?.classList.add("hidden");

	const cmdContainer = document.getElementById("command-tree-container");
	if (cmdContainer) {
		cmdContainer.classList.remove("hidden");
		renderCommandTree(entry, cmdContainer);
	}
	renderBurnMode(entry);

	const engine = ENGINE_TYPES.find((e) => e.id === entry.engineId);
	const engineValueEl = document.getElementById("ship-engine-value");
	if (engineValueEl) engineValueEl.textContent = engine ? engine.name : entry.engineId;

	setFuelText(entry);

	const crewValueEl = document.getElementById("info-crew-value");
	if (crewValueEl) crewValueEl.textContent = `${entry.crew.count} crew`;

	updateShipMorale(entry);

	const leaveValueEl = document.getElementById("info-leave-value");
	if (leaveValueEl) leaveValueEl.textContent = crewAwayText(entry);

	updateHullAndAge(entry);

	const suppliesValueEl = document.getElementById("info-supplies-value");
	if (suppliesValueEl) {
		suppliesValueEl.textContent = `${Math.round(entry.maintenance.supplies)} / ${entry.maintenance.maxSupplies} MSP`;
	}

	const actionValueEl = document.getElementById("info-action-value");
	if (actionValueEl) actionValueEl.textContent = formatShipAction(entry);

	const durationValueEl = document.getElementById("info-duration-value");
	if (durationValueEl) durationValueEl.textContent = formatShipDuration(entry);
}

function renderBurnMode(ship: ShipEntry): void {
	const container = document.getElementById("info-burn-mode");
	if (!container) return;
	container.replaceChildren();
	container.classList.toggle("hidden", !!ship.status);
	if (ship.status) return;
	const label = document.createElement("label");
	label.textContent = "Burn Mode: ";
	const select = document.createElement("select");
	select.append(new Option("Cruise", "cruise"), new Option("Sprint", "sprint"));
	select.value = ship.burnMode ?? "cruise";
	select.onchange = () => {
		if (!ship.status) ship.burnMode = select.value === "sprint" ? "sprint" : "cruise";
	};
	label.append(select);
	const note = document.createElement("div");
	note.textContent =
		"Sprint: faster transfers, higher hull wear when above cruise. Applies to the next leg.";
	label.append(note);
	container.prepend(label);
}

function hideShipPanel(): void {
	for (const id of SHIP_ROW_IDS) {
		document.getElementById(id)?.classList.add("hidden");
	}
	document.getElementById("info-pin-btn")?.classList.add("hidden");
	document.getElementById("command-tree-container")?.classList.add("hidden");
}

function buildDepositRow(deposit: ResourceDeposit): HTMLElement | null {
	const def = getResourceDef(deposit.resourceId);
	if (!def) return null;

	const categoryColors: Record<string, string> = {
		metal: "#aaccaa",
		volatile: "#88aacc",
		industrial: "#ccaa88",
		radioactive: "#cc8888",
		umbral: "#aa88cc",
	};

	const row = document.createElement("div");
	row.style.cssText = "display:flex;gap:6px;align-items:baseline;font-size:11px;padding:1px 0;";

	const symbolEl = document.createElement("span");
	symbolEl.textContent = def.symbol;
	symbolEl.style.cssText = `color:${categoryColors[def.category] ?? "#aaaaaa"};font-weight:bold;min-width:28px;`;

	const nameEl = document.createElement("span");
	nameEl.textContent = def.name;
	nameEl.style.cssText =
		"flex:1;color:#cccccc;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";

	const qtyEl = document.createElement("span");
	qtyEl.textContent = formatMass(deposit.quantity);
	qtyEl.style.cssText = "color:#aaaaaa;white-space:nowrap;";

	const barEl = document.createElement("span");
	barEl.textContent = formatAccessibilityBar(deposit.accessibility);
	barEl.style.cssText = "color:#888888;font-family:monospace;white-space:nowrap;";

	row.appendChild(symbolEl);
	row.appendChild(nameEl);
	row.appendChild(qtyEl);
	row.appendChild(barEl);
	return row;
}

let displayedSurvey: import("../types").SurveyState | undefined;

function updateResourcePanel(entry: BodyEntry): void {
	displayedSurvey = isSurveyable(entry) ? entry.survey : undefined;
	const resourcesSection = document.getElementById("info-resources-section");
	if (!isSurveyable(entry)) {
		resourcesSection?.classList.add("hidden");
		return;
	}
	if (entry.survey.surveyLevel === 0) {
		resourcesSection?.classList.remove("hidden");
		const surveyStatusEl = document.getElementById("info-survey-status");
		if (surveyStatusEl) surveyStatusEl.textContent = "Unsurveyed";
		const resourcesList = document.getElementById("info-resources-list");
		if (resourcesList) resourcesList.innerHTML = "";
		return;
	}

	resourcesSection?.classList.remove("hidden");

	const surveyStatusEl = document.getElementById("info-survey-status");
	if (surveyStatusEl) surveyStatusEl.textContent = `Surveyed (Lv.${entry.survey.surveyLevel})`;

	const resourcesList = document.getElementById("info-resources-list");
	if (!resourcesList) return;

	resourcesList.innerHTML = "";

	const visibleDeposits = entry.survey.deposits
		.filter((deposit) => deposit.minSurveyLevel <= entry.survey.surveyLevel && deposit.quantity > 0)
		.sort((a, b) => b.quantity - a.quantity);

	for (const deposit of visibleDeposits) {
		const row = buildDepositRow(deposit);
		if (row) resourcesList.appendChild(row);
	}

	const miningValue = classifyMiningValue(visibleDeposits, entry.survey.surveyLevel);
	const scoreRow = document.createElement("div");
	scoreRow.style.cssText =
		"padding:4px 0 2px;font-size:11px;border-top:1px solid #333;margin-top:2px;";
	scoreRow.innerHTML = `Mining Value: <span style="color:${miningValue.color}">${miningValue.label}</span>`;
	resourcesList.appendChild(scoreRow);
	if (canPlanOutpost(entry) && !hasStockpile(entry.data.name))
		renderOutpostPlan(entry, resourcesList);
}

function renderOutpostPlan(entry: BodyEntry, container: HTMLElement): void {
	const plan = document.createElement("div");
	plan.className = "colony-stockpile";
	const heading = document.createElement("div");
	heading.className = "colony-subheader";
	heading.textContent = "Plan Outpost";
	const requirements = document.createElement("div");
	requirements.textContent =
		"Needs 1 Outpost Kit + Automated Mines. Use Deploy Outpost in a freighter’s Mission Orders.";
	plan.append(heading, requirements);
	const deposits = projectAutomatedMine(entry);
	if (!deposits.length) plan.append("No revealed, unmined ore at this survey depth.");
	for (const { id, rate, remaining } of deposits) {
		const row = document.createElement("div");
		row.textContent = `${getResourceDef(id)?.name ?? id}: ${formatMass(remaining)} · ${formatMass(Number(rate.toFixed(1)))}/day per automated mine`;
		plan.appendChild(row);
	}
	container.appendChild(plan);
}

let lastRenderedSite: ReturnType<typeof getSiteProfile> | undefined;

function renderSiteProfile(entry: BodyEntry | null): void {
	const section = document.getElementById("info-site-profile");
	if (!section) return;
	if (!entry || !isPlanetEntry(entry) || entry.data.type === "Star") {
		section.classList.add("hidden");
		return;
	}
	section.classList.remove("hidden");
	const site = getSiteProfile(entry);
	const weatherLines = siteWeatherLines(entry.data.name);
	if (lastRenderedSite === site && section.childElementCount > 0) {
		renderWeather(section.querySelector(".site-weather"), weatherLines);
		return;
	}
	lastRenderedSite = site;
	const heading = document.createElement("div");
	heading.className = "colony-subheader";
	heading.textContent = "Site Profile";
	const lines = site.tags.map(({ label, effect }) => {
		const line = document.createElement("div");
		const tag = document.createElement("strong");
		tag.textContent = label;
		line.append(tag, ` · ${effect}`);
		return line;
	});
	const details = document.createElement("details");
	details.className = "colony-help";
	const summary = document.createElement("summary");
	summary.textContent = "Physical data";
	details.append(
		summary,
		`S ${site.insolation.toFixed(2)} · g ${site.surfaceGravityG.toFixed(2)} · v_esc ${site.escapeVelocityKmS.toFixed(2)} km/s · T_eq ${Math.round(site.equilibriumTempK)} K`,
	);
	const weather = document.createElement("div");
	weather.className = "site-weather";
	renderWeather(weather, weatherLines);
	section.replaceChildren(heading, ...lines, weather, details);
}

let wreckAsteroid: string | undefined;

export function clearSelectionCards(): void {
	wreckAsteroid = undefined;
	const crisis = document.getElementById("info-crisis-card");
	if (crisis) {
		delete crisis.dataset.crisisKey;
		crisis.classList.add("hidden");
		crisis.replaceChildren();
	}
	clearWreckCard(document.getElementById("info-wreck-card"));
	clearFrontierCard(document.getElementById("info-frontier-card"));
	clearFrontierCard(document.getElementById("colony-frontier-card"));
	clearOpeningCard();
}

export function selectBody(entry: BodyEntry): void {
	if (state.selectedBody !== entry) {
		const panel = document.getElementById("info-panel");
		if (panel) panel.scrollTop = 0;
	}
	clearOpeningCard();
	deselectCurrentBody();
	wreckAsteroid = undefined;

	state.selectedBody = entry;
	pushBodySelected(entry.data.name);
	if (isCometEntry(entry) && entry.orbitLine) {
		(entry.orbitLine.material as THREE.LineBasicMaterial).opacity = COMET_ORBIT_SELECTED_OPACITY;
	}
	animateCameraTo(entry, getZoomDistance(entry.data.type, entry.isMoon));

	updateBodyInfoTitle(entry);
	renderSiteProfile(entry);

	if (isShipEntry(entry)) {
		showShipPanel(entry);
		document.getElementById("info-colony-section")?.classList.add("hidden");
	} else {
		hideShipPanel();
		renderCrisis();
		renderWreckOrders(document.getElementById("info-wreck-card"), entry.data.name);
		renderWeather(document.getElementById("info-ship-weather"), []);
		renderFrontierCard(
			document.getElementById("info-frontier-card"),
			state.colonies.has(entry.data.name) ? undefined : entry.data.name,
		);
		updateResourcePanel(entry);
		if (isPlanetEntry(entry)) {
			renderColonyPanel(entry, selectBody);
		}
	}
}

export function selectAsteroid(hit: {
	belt: AsteroidBeltData;
	asteroid: AsteroidInfo;
	index: number;
}): void {
	if (state.selectedBody) {
		(state.selectedBody.selRing.material as THREE.MeshBasicMaterial).opacity = 0;
		state.selectedBody = null;
	}
	document.querySelectorAll(".body-list-item").forEach((el) => {
		el.classList.remove("selected");
	});

	hideShipPanel();
	renderWeather(document.getElementById("info-ship-weather"), []);
	renderFrontierCard(document.getElementById("info-frontier-card"));
	renderSiteProfile(null);
	clearOpeningCard();
	document.getElementById("info-colony-section")?.classList.add("hidden");
	document.getElementById("info-resources-section")?.classList.add("hidden");
	const { belt, asteroid } = hit;
	wreckAsteroid = asteroid.designation;
	renderCrisis();
	renderWreckOrders(document.getElementById("info-wreck-card"), asteroid.designation);
	const panel: HTMLElement | null = document.getElementById("info-panel");
	panel?.classList.remove("hidden");
	const titleEl = document.getElementById("info-title");
	if (titleEl) {
		titleEl.textContent = asteroid.designation;
	}
	const typeEl = document.getElementById("info-type");
	if (typeEl) {
		typeEl.textContent = `Asteroid (${belt.name})`;
	}
	window.dispatchEvent(new Event("wake-render"));
}

export function updateFollow(dt = 0.033): void {
	if (!state.selectedBody || state.flyTo) return;
	const pos: THREE.Vector3 = state.selectedBody.mesh.position;
	const dx: number = pos.x - controls.target.x;
	const dy: number = pos.y - controls.target.y;
	const dz: number = pos.z - controls.target.z;
	const damping = 12;
	const factor = 1 - Math.exp(-damping * dt);
	// Snap when factor is effectively 1 to avoid floating point drift
	if (factor >= 0.99) {
		controls.target.x += dx;
		controls.target.y += dy;
		controls.target.z += dz;
		camera.position.x += dx;
		camera.position.y += dy;
		camera.position.z += dz;
	} else {
		controls.target.x += dx * factor;
		controls.target.y += dy * factor;
		controls.target.z += dz * factor;
		camera.position.x += dx * factor;
		camera.position.y += dy * factor;
		camera.position.z += dz * factor;
	}
}

function updateShipMorale(entry: ShipEntry): void {
	if (shipUsesCrewMorale(entry)) {
		setColoredPct("info-morale-value", Math.round(entry.crew.morale));
		return;
	}
	const value = document.getElementById("info-morale-value");
	if (value) {
		value.textContent = "N/A";
		value.style.color = "";
	}
}

function crewAwayText(entry: ShipEntry): string {
	return shipUsesCrewMorale(entry)
		? `${Math.round(getCrewDaysAway(entry, state.simTime.days))}d`
		: "N/A";
}

function updateShipStatus(entry: ShipEntry): void {
	renderShipFrontier(entry);
	const commandTree = document.getElementById("command-tree-container");
	if (commandTree) refreshMissionOrders(entry, commandTree);
	refreshCaptainRow(entry);
	refreshShipFleet(entry);
	updateShipMorale(entry);

	const leaveEl = document.getElementById("info-leave-value");
	if (leaveEl) leaveEl.textContent = crewAwayText(entry);

	updateHullAndAge(entry);

	const suppliesEl = document.getElementById("info-supplies-value");
	if (suppliesEl) {
		suppliesEl.textContent = `${Math.round(entry.maintenance.supplies)} / ${entry.maintenance.maxSupplies} MSP`;
	}

	setFuelText(entry);

	const actionEl = document.getElementById("info-action-value");
	if (actionEl) actionEl.textContent = formatShipAction(entry);

	const durationEl = document.getElementById("info-duration-value");
	if (durationEl) durationEl.textContent = formatShipDuration(entry);

	// Hide transfer status row during normal operation (only used for error flashes)
	const transferStatusRow = document.getElementById("info-transfer-status");
	if (transferStatusRow && entry.shipState === "transferring") {
		transferStatusRow.classList.add("hidden");
	}
}

function updateSelectedSite(entry: import("../types").PlanetEntry): void {
	renderSiteProfile(entry);
	const colony = state.colonies.get(entry.data.name);
	renderFrontierCard(
		document.getElementById("info-frontier-card"),
		colony ? undefined : entry.data.name,
	);
	if (isSurveyable(entry) && displayedSurvey !== entry.survey) updateResourcePanel(entry);
	const panel = document.getElementById("info-colony-section");
	if (
		colony &&
		(panel?.classList.contains("hidden") || panel?.dataset.staffed !== String(colony.population > 0))
	) {
		updateResourcePanel(entry);
		renderColonyPanel(entry, selectBody);
	} else if (colony) refreshColonyInstitutions(colony);
}

export function updateSelectedBody(): void {
	const entry = state.selectedBody;
	if (
		!entry &&
		(!wreckAsteroid || document.getElementById("info-panel")?.classList.contains("hidden"))
	)
		return;
	if (entry && isShipEntry(entry)) {
		updateShipStatus(entry);
		return;
	}
	renderWreckOrders(document.getElementById("info-wreck-card"), entry?.data.name ?? wreckAsteroid);
	if (entry && isPlanetEntry(entry)) updateSelectedSite(entry);
}

export function selectOperationContact(name: string): boolean {
	const [body] = findBody(name);
	if (body) {
		selectBody(body);
		return true;
	}
	const [hit] = findAsteroidEntity(name);
	if (!hit) return false;
	selectAsteroid({
		belt: hit.beltEntry.belt,
		asteroid: hit.asteroid,
		index: hit.asteroid.beltIndex ?? 0,
	});
	return true;
}

function onCanvasClick(event: MouseEvent): void {
	const mx: number = event.clientX;
	const my: number = event.clientY;
	const ping = operationsOverlay?.hitTest(
		mx,
		my,
		camera,
		renderer.domElement.getBoundingClientRect(),
	);
	if (ping && selectOperationContact(ping)) return;

	let closest: BodyEntry | null = null;
	let closestDist: number = Infinity;
	let closestAsteroid: {
		belt: AsteroidBeltData;
		asteroid: AsteroidInfo;
		index: number;
	} | null = null;

	state.bodyMeshes.forEach((entry) => {
		clickVec.copy(entry.mesh.position);
		clickVec.project(camera);
		if (clickVec.z > 1) return;

		const sx: number = (clickVec.x * 0.5 + 0.5) * window.innerWidth;
		const sy: number = (-clickVec.y * 0.5 + 0.5) * window.innerHeight;
		const dist: number = Math.hypot(mx - sx, my - sy);

		if (dist < closestDist) {
			closestDist = dist;
			closest = entry;
			closestAsteroid = null;
		}
	});

	const asteroidClickDist: number = 20;
	state.asteroidBelts.forEach((beltEntry) => {
		const { positions, asteroids, count } = beltEntry;
		for (let i = 0; i < count; i++) {
			clickVec.set(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
			clickVec.project(camera);
			if (clickVec.z > 1) continue;

			const sx: number = (clickVec.x * 0.5 + 0.5) * window.innerWidth;
			const sy: number = (-clickVec.y * 0.5 + 0.5) * window.innerHeight;
			const dist: number = Math.hypot(mx - sx, my - sy);

			if (dist < closestDist && dist < asteroidClickDist) {
				closestDist = dist;
				closest = null;
				closestAsteroid = {
					belt: beltEntry.belt,
					asteroid: asteroids[i],
					index: i,
				};
			}
		}
	});

	if (closestAsteroid && closestDist < asteroidClickDist) {
		selectAsteroid(closestAsteroid);
	} else if (closest && closestDist < MAX_CLICK_DIST) {
		selectBody(closest);
	}
}

export function setupClickHandlers(): void {
	renderer.domElement.addEventListener("click", onCanvasClick);

	// Re-attach click handler when renderer is recreated (antialias toggle)
	window.addEventListener("renderer-replaced", () => {
		renderer.domElement.addEventListener("click", onCanvasClick);
	});

	const infoPanel = document.getElementById("info-panel");
	if (infoPanel)
		attachPanelDrag(infoPanel, (_, top) =>
			infoPanel.style.setProperty("--selection-top", `${top}px`),
		);

	document.getElementById("info-pin-btn")?.addEventListener("click", () => {
		if (state.selectedBody && isShipEntry(state.selectedBody)) {
			assignSlot(state.selectedBody);
		}
	});

	for (const slot of getShipPanelSlots()) {
		slot.querySelector(".ship-panel-close")?.addEventListener("click", () => {
			const name = slot.dataset.shipName;
			if (name) releaseSlot(name);
		});
		attachPanelDrag(slot);
	}

	const closeBtn = document.getElementById("info-close");
	if (closeBtn) {
		closeBtn.addEventListener("click", () => {
			wreckAsteroid = undefined;
			const infoPanel = document.getElementById("info-panel");
			if (infoPanel) {
				infoPanel.classList.add("hidden");
			}
			if (state.selectedBody) {
				(state.selectedBody.selRing.material as THREE.MeshBasicMaterial).opacity = 0;
				if (isCometEntry(state.selectedBody) && state.selectedBody.orbitLine) {
					(state.selectedBody.orbitLine.material as THREE.LineBasicMaterial).opacity =
						COMET_ORBIT_OPACITY;
				}
				state.selectedBody = null;
			}
			window.dispatchEvent(new Event("wake-render"));
		});
	}
}
