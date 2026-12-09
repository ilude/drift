import {
	cargoItemName,
	getCargoCapacityKg,
	getCargoWeightKg,
	hasMissionOrders,
	OUTPOST_CARGO_KG,
	planDeployOutpost,
	planHaulLoop,
	planRescue,
	planSalvage,
} from "../core/cargo";
import { canPlanOutpost } from "../core/colonies";
import { PRODUCTION_DEFS } from "../core/colony-economy";
import {
	addCommand,
	checkCondition,
	removeCommand,
	reorderCommand,
	setCommandThreshold,
	setImmediateCommand,
	toggleCommand,
} from "../core/commands";
import { findBody, findShip, listRouteBodyNames, listShips } from "../core/entities";
import { getFleetDirective } from "../core/fleets";
import { addNotification } from "../core/notifications";
import { getDepartureWeatherHold } from "../core/site-profiles";
import { state } from "../core/state";
import { estimateShipLeg, quoteWreckMission, resolveTransferBody } from "../core/transfers";
import { type WreckState, wreckHasSurvivors, wrecksAt } from "../core/wrecks";
import { RESOURCES } from "../data/resources";
import { initiateTransfer } from "../rendering/rendering";
import type {
	CommandCondition,
	CommandEntry,
	CommandType,
	MissionStep,
	MissionStepType,
	ShipEntry,
} from "../types";

import { siteWeatherLines } from "./frontier-panel";

const COMMAND_NAMES: Record<CommandType, string> = {
	investigate: "Investigate",
	"survey-nearest": "Survey nearest",
	"transfer-to": "Transfer to",
	refuel: "Refuel",
	"refuel-ship": "Refuel ship",
	"shore-leave": "Shore leave",
	overhaul: "Overhaul",
	"major-refit": "Major refit",
	"return-to-base": "Return to base",
	"load-cargo": "Load cargo",
	"unload-cargo": "Unload cargo",
	idle: "Hold position",
};

const CONDITION_LABELS: Record<string, string> = {
	"fuel-below": "fuel",
	"morale-below": "morale",
	"hull-below": "hull",
	"supplies-below": "supplies",
};

type ThresholdCondition = Extract<CommandCondition, { threshold: number }>;

function isThresholdCondition(c: CommandCondition): c is ThresholdCondition {
	return c.type !== "always";
}

// Immediate order options shown in "Give Order" dropdown
const IMMEDIATE_ORDERS: Array<{ label: string; command: CommandType }> = [
	{ label: "Survey Nearest", command: "survey-nearest" },
	{ label: "Refuel", command: "refuel" },
	{ label: "Shore Leave", command: "shore-leave" },
	{ label: "Overhaul", command: "overhaul" },
	{ label: "Major Refit", command: "major-refit" },
	{ label: "Idle", command: "idle" },
];

const TRANSFER_CATEGORIES: Array<{ type: string; label: string }> = [
	{ type: "Planet", label: "Planets" },
	{ type: "Moon", label: "Moons" },
	{ type: "Comet", label: "Comets" },
	{ type: "Dwarf Planet", label: "Dwarf Planets" },
	{ type: "Centaur", label: "Centaurs" },
	{ type: "Asteroid", label: "Asteroids" },
];

function transferDestinations(type: string): string[] {
	return listRouteBodyNames().filter((name) => findBody(name)[0]?.data.type === type);
}

function transferOptionLabel(ship: ShipEntry, name: string): string {
	if (ship.shipState !== "orbiting") return `${name} (ship in transit)`;
	if (name === (ship.stationTarget ?? ship.hostPlanetName)) return `${name} (here)`;
	const target = resolveTransferBody(name);
	const leg = target && estimateShipLeg(ship, target);
	const weather = siteWeatherLines(name);
	const hold = getDepartureWeatherHold(ship, name);
	if (hold) weather.push(hold);
	const suffix = weather.length ? ` · ${weather.join(" · ")}` : "";
	if (!leg) return `${name} (unreachable on current fuel)${suffix}`;
	const { transferDays } = leg;
	const time =
		transferDays < 1 ? `${Math.round(transferDays * 24)}h` : `${transferDays.toFixed(1)}d`;
	return `${name} (${time} · ${leg.accelG.toFixed(3)}g · ${Math.round(leg.totalFuelKg).toLocaleString()} kg fuel)${suffix}`;
}

function buildTransferBodyList(
	ship: ShipEntry,
	container: HTMLElement,
	parentDropdown: HTMLDivElement,
	categoryType: string,
	onBack: () => void,
): void {
	parentDropdown.innerHTML = "";

	const backItem = document.createElement("div");
	backItem.className = "cmd-preset-item";
	backItem.textContent = "\u25c2 Back";
	backItem.addEventListener("click", onBack);
	parentDropdown.appendChild(backItem);

	for (const name of transferDestinations(categoryType)) {
		const item = document.createElement("div");
		item.className = "cmd-preset-item";
		item.textContent = transferOptionLabel(ship, name);
		item.addEventListener("click", () => {
			const target = resolveTransferBody(name);
			if (target && name !== (ship.stationTarget ?? ship.hostPlanetName)) {
				if (getFleetDirective(ship) || getDepartureWeatherHold(ship, name))
					setImmediateCommand(ship, "transfer-to", name);
				else initiateTransfer(ship, target, true);
			}
			parentDropdown.remove();
			renderCommandTree(ship, container);
		});
		parentDropdown.appendChild(item);
	}
}

function buildTransferSubMenu(
	ship: ShipEntry,
	container: HTMLElement,
	parentDropdown: HTMLDivElement,
	onBack: () => void,
): void {
	parentDropdown.innerHTML = "";

	const backItem = document.createElement("div");
	backItem.className = "cmd-preset-item";
	backItem.textContent = "\u25c2 Back";
	backItem.addEventListener("click", onBack);
	parentDropdown.appendChild(backItem);

	for (const cat of TRANSFER_CATEGORIES) {
		const count = transferDestinations(cat.type).length;
		if (count === 0) continue;

		const item = document.createElement("div");
		item.className = "cmd-preset-item";
		item.textContent = `${cat.label} (${count}) \u25b8`;
		item.addEventListener("click", () => {
			buildTransferBodyList(ship, container, parentDropdown, cat.type, () => {
				buildTransferSubMenu(ship, container, parentDropdown, onBack);
			});
		});
		parentDropdown.appendChild(item);
	}
}

function buildGiveOrderButton(ship: ShipEntry, container: HTMLElement): HTMLDivElement {
	const wrapper = document.createElement("div");
	wrapper.style.position = "relative";
	wrapper.style.marginBottom = "4px";

	const btn = document.createElement("button");
	btn.type = "button";
	btn.className = "cmd-add-btn";
	btn.textContent = "Give Order \u25be";

	let dropdown: HTMLDivElement | null = null;

	btn.addEventListener("click", () => {
		if (dropdown) {
			dropdown.remove();
			dropdown = null;
			return;
		}

		dropdown = document.createElement("div");
		dropdown.className = "cmd-preset-list";

		// Transfer to... option with category sub-menu
		const transferItem = document.createElement("div");
		transferItem.className = "cmd-preset-item";
		transferItem.textContent = "Transfer to... \u25b8";
		transferItem.addEventListener("click", () => {
			if (!dropdown) return;
			buildTransferSubMenu(ship, container, dropdown, () => {
				if (dropdown) {
					dropdown.remove();
					dropdown = null;
				}
				btn.click();
			});
		});
		dropdown.appendChild(transferItem);

		for (const opt of IMMEDIATE_ORDERS) {
			const item = document.createElement("div");
			item.className = "cmd-preset-item";
			item.textContent = opt.label;
			item.addEventListener("click", () => {
				setImmediateCommand(ship, opt.command);
				state.renderNeeded = true;
				if (dropdown) {
					dropdown.remove();
					dropdown = null;
				}
				renderCommandTree(ship, container);
			});
			dropdown.appendChild(item);
		}

		wrapper.appendChild(dropdown);
	});

	wrapper.appendChild(btn);
	return wrapper;
}

export function renderCommandTree(ship: ShipEntry, container: HTMLElement): void {
	if (ship.status || ship.maintenance.hullIntegrity <= 0) {
		container.textContent = "Derelict ships cannot accept orders.";
		return;
	}
	container.innerHTML = "";

	// Heading
	const heading = document.createElement("div");
	heading.className = "cmd-heading";
	heading.textContent = "Standing Orders";
	container.appendChild(heading);

	// Give Order button
	container.appendChild(buildGiveOrderButton(ship, container));

	const tree = document.createElement("div");
	tree.className = "cmd-tree";

	const entries = ship.commandTree.entries;

	for (let i = 0; i < entries.length; i++) {
		const entry = entries[i];
		const row = buildRow(ship, container, entries, i, entry);
		tree.appendChild(row);
	}

	container.appendChild(tree);

	// Add Order button
	const addBtn = document.createElement("button");
	addBtn.type = "button";
	addBtn.className = "cmd-add-btn";
	addBtn.textContent = "+ Add Order";

	let presetList: HTMLDivElement | null = null;

	addBtn.addEventListener("click", () => {
		if (presetList) {
			presetList.remove();
			presetList = null;
			return;
		}

		presetList = buildPresetList(ship, container);
		container.appendChild(presetList);
	});

	container.appendChild(addBtn);

	// Mission Orders section
	renderMissionOrders(ship, container);
}

function buildRow(
	ship: ShipEntry,
	container: HTMLElement,
	entries: CommandEntry[],
	i: number,
	entry: CommandEntry,
): HTMLDivElement {
	const row = document.createElement("div");
	row.className = "cmd-row";

	// Up button
	const upBtn = document.createElement("button");
	upBtn.type = "button";
	upBtn.className = "cmd-btn";
	upBtn.textContent = "▲";
	upBtn.disabled = i === 0;
	upBtn.addEventListener("click", () => {
		reorderCommand(ship, i, "up");
		state.renderNeeded = true;
		renderCommandTree(ship, container);
	});

	// Down button
	const downBtn = document.createElement("button");
	downBtn.type = "button";
	downBtn.className = "cmd-btn";
	downBtn.textContent = "▼";
	downBtn.disabled = i === entries.length - 1;
	downBtn.addEventListener("click", () => {
		reorderCommand(ship, i, "down");
		state.renderNeeded = true;
		renderCommandTree(ship, container);
	});

	// Condition status indicator: green if condition currently met, gray otherwise
	const condMet = entry.enabled && checkCondition(entry.condition, ship);
	const statusDot = document.createElement("span");
	statusDot.className = "cmd-cond-indicator";
	statusDot.textContent = "●";
	statusDot.style.color = condMet ? "#4a8a4a" : "#3a3a3a";
	statusDot.title = condMet ? "Condition met" : "Condition not met";

	// Condition display
	const condSpan = document.createElement("span");
	condSpan.className = "cmd-condition";

	if (isThresholdCondition(entry.condition)) {
		const label = CONDITION_LABELS[entry.condition.type] ?? entry.condition.type;
		const prefix = document.createTextNode(`IF ${label}<`);
		condSpan.appendChild(prefix);

		const threshSpan = document.createElement("span");
		threshSpan.textContent = `${entry.condition.threshold}%`;
		threshSpan.style.cursor = "pointer";
		threshSpan.style.textDecoration = "underline dotted";

		threshSpan.addEventListener("click", () => {
			const input = document.createElement("input");
			input.type = "number";
			input.min = "1";
			input.max = "99";
			input.value = String("threshold" in entry.condition ? entry.condition.threshold : 0);
			input.style.width = "36px";
			input.style.fontSize = "9px";
			input.style.background = "#141420";
			input.style.border = "1px solid #4a6a4a";
			input.style.color = "#99aa99";
			input.style.fontFamily = "'Exo 2', sans-serif";
			input.style.padding = "0 2px";

			const commit = () => {
				const val = Number.parseInt(input.value, 10);
				if (!Number.isNaN(val) && val >= 1 && val <= 99) {
					setCommandThreshold(ship, i, val);
				}
				state.renderNeeded = true;
				renderCommandTree(ship, container);
			};

			input.addEventListener("blur", commit);
			input.addEventListener("keydown", (e) => {
				if (e.key === "Enter") {
					e.preventDefault();
					commit();
				}
			});

			threshSpan.replaceWith(input);
			input.focus();
			input.select();
		});

		condSpan.appendChild(threshSpan);
	} else {
		condSpan.textContent = "ALWAYS";
	}

	// Arrow separator
	const arrow = document.createElement("span");
	arrow.textContent = " → ";
	arrow.style.color = "#4a5a4a";

	// Command display
	const cmdSpan = document.createElement("span");
	cmdSpan.className = "cmd-command";
	cmdSpan.textContent = COMMAND_NAMES[entry.command] ?? entry.command;

	// Enabled toggle
	const toggleSpan = document.createElement("span");
	toggleSpan.className = `cmd-toggle ${entry.enabled ? "cmd-toggle-on" : "cmd-toggle-off"}`;
	toggleSpan.textContent = entry.enabled ? "●" : "○";
	toggleSpan.title = entry.enabled ? "Disable" : "Enable";
	toggleSpan.addEventListener("click", () => {
		toggleCommand(ship, i);
		state.renderNeeded = true;
		renderCommandTree(ship, container);
	});

	// Remove button
	const removeBtn = document.createElement("button");
	removeBtn.type = "button";
	removeBtn.className = "cmd-btn";
	removeBtn.textContent = "✕";
	removeBtn.title = "Remove";
	removeBtn.addEventListener("click", () => {
		removeCommand(ship, i);
		state.renderNeeded = true;
		renderCommandTree(ship, container);
	});

	row.appendChild(upBtn);
	row.appendChild(downBtn);
	row.appendChild(statusDot);
	row.appendChild(condSpan);
	row.appendChild(arrow);
	row.appendChild(cmdSpan);

	// Spacer
	const spacer = document.createElement("span");
	spacer.style.flex = "1";
	row.appendChild(spacer);

	row.appendChild(toggleSpan);
	row.appendChild(removeBtn);

	return row;
}

interface Preset {
	label: string;
	command: CommandType;
	condition: CommandCondition;
}

const PRESETS: Preset[] = [
	{
		label: "Survey nearest body",
		command: "survey-nearest",
		condition: { type: "always" },
	},
	{
		label: "Refuel when fuel < 20%",
		command: "refuel",
		condition: { type: "fuel-below", threshold: 20 },
	},
	{
		label: "Shore leave when morale < 40%",
		command: "shore-leave",
		condition: { type: "morale-below", threshold: 40 },
	},
	{
		label: "Overhaul when hull < 30%",
		command: "overhaul",
		condition: { type: "hull-below", threshold: 30 },
	},
	{
		label: "Major refit when hull < 60%",
		command: "major-refit",
		condition: { type: "hull-below", threshold: 60 },
	},
	{
		label: "Refuel fleet ships",
		command: "refuel-ship",
		condition: { type: "always" },
	},
	{
		label: "Return to base",
		command: "return-to-base",
		condition: { type: "always" },
	},
	{
		label: "Hold position",
		command: "idle",
		condition: { type: "always" },
	},
];

function buildPresetList(ship: ShipEntry, container: HTMLElement): HTMLDivElement {
	const list = document.createElement("div");
	list.className = "cmd-preset-list";

	for (const preset of PRESETS) {
		const item = document.createElement("div");
		item.className = "cmd-preset-item";
		item.textContent = preset.label;
		item.addEventListener("click", () => {
			const newEntry: CommandEntry = {
				id: `cmd-${++state.idCounters.command}`,
				command: preset.command,
				condition: { ...preset.condition } as CommandCondition,
				enabled: true,
				origin: "ship",
			};
			addCommand(ship, newEntry);
			state.renderNeeded = true;
			renderCommandTree(ship, container);
		});
		list.appendChild(item);
	}

	return list;
}

function pickWreckShip(wreck: WreckState, candidates: ShipEntry[], rescue: boolean) {
	return candidates
		.flatMap((ship) => {
			const quote = quoteWreckMission(ship, wreck, rescue);
			return quote ? [{ shipName: ship.data.name, days: quote.days }] : [];
		})
		.sort((a, b) => a.days - b.days || a.shipName.localeCompare(b.shipName))[0];
}

const wreckRefresh = new WeakMap<HTMLElement, { context: string; until: number }>();

export function clearWreckCard(container: HTMLElement | null): void {
	if (!container) return;
	wreckRefresh.delete(container);
	delete container.dataset.wreckKey;
	container.classList.add("hidden");
	container.replaceChildren();
}

function wreckPlanButton(
	container: HTMLElement,
	wreckId: string,
	rescue: boolean,
	choice?: ReturnType<typeof pickWreckShip>,
): HTMLButtonElement {
	const button = document.createElement("button");
	button.type = "button";
	button.className = "colony-btn";
	const label = rescue ? "Plan Rescue" : "Plan Salvage";
	button.textContent = choice
		? `${label} · ${choice.shipName} (${choice.days ? `~${Math.ceil(choice.days)}d` : "on site"})`
		: label;
	button.title = choice
		? "Fuel checked for both legs"
		: "No eligible ship can arrive in time and return to port.";
	button.disabled = !choice;
	button.onclick = () => {
		if (!choice) return;
		const [ship] = findShip(choice.shipName);
		const wreck = state.frontier.wrecks?.find(({ id }) => id === wreckId);
		const quote = ship && wreck && quoteWreckMission(ship, wreck, rescue);
		if (ship && wreck && quote) (rescue ? planRescue : planSalvage)(ship, wreck, quote.port);
		wreckRefresh.delete(container);
		state.renderNeeded = true;
		window.dispatchEvent(new Event("wake-render"));
	};
	return button;
}

function wreckOrderRow(wreck: WreckState, ships: ShipEntry[]) {
	return {
		wreck,
		rescue: pickWreckShip(wreck, ships, true),
		salvage: pickWreckShip(wreck, ships, false),
		remaining: wreckHasSurvivors(wreck)
			? Math.ceil((wreck.rescueDeadlineDay ?? 0) - state.simTime.days)
			: 0,
		units: Math.ceil(Object.values(wreck.salvage).reduce((sum, quantity) => sum + quantity, 0)),
	};
}

export function renderWreckOrders(
	container: HTMLElement | null,
	bodyName?: string,
	ship?: ShipEntry,
): void {
	if (!container) return;
	const wrecks = bodyName ? wrecksAt(bodyName) : ship ? (state.frontier.wrecks ?? []) : [];
	const context = JSON.stringify([
		bodyName,
		ship?.id ?? ship?.data.name,
		wrecks.map(({ id }) => id),
	]);
	const now = performance.now();
	const last = wreckRefresh.get(container);
	if (last?.context === context && now < last.until) return;
	wreckRefresh.set(container, { context, until: now + 500 });
	const ships = ship ? [ship] : wrecks.length ? listShips() : [];
	const rows = wrecks.map((wreck) => wreckOrderRow(wreck, ships));
	const key = JSON.stringify(
		rows.map(({ wreck, rescue, salvage, remaining, units }) => [
			wreck.id,
			rescue?.shipName,
			Math.ceil(rescue?.days ?? 0),
			salvage?.shipName,
			Math.ceil(salvage?.days ?? 0),
			remaining,
			units,
			wreck.strandedPersonIds.length,
		]),
	);
	if (container.dataset.wreckKey === key) return;
	container.dataset.wreckKey = key;
	container.classList.toggle("hidden", rows.length === 0);
	container.replaceChildren();
	for (const row of rows) appendWreckRow(container, row);
}

function appendWreckRow(
	container: HTMLElement,
	{ wreck, rescue, salvage, remaining, units }: ReturnType<typeof wreckOrderRow>,
): void {
	const heading = document.createElement("div");
	heading.className = "colony-subheader";
	heading.textContent = `${wreck.name} · ${wreck.bodyName}`;
	const status = document.createElement("div");
	status.className = "colony-project-meta";
	status.textContent = `${units} salvage units${remaining ? ` · ${wreck.strandedPersonIds.length} stranded · ${remaining}d left` : ""}`;
	container.append(heading, status);
	if (remaining) container.append(wreckPlanButton(container, wreck.id, true, rescue));
	if (units) container.append(wreckPlanButton(container, wreck.id, false, salvage));
}

// --- Mission Orders UI ---

const MISSION_STEP_LABELS: Record<MissionStepType, string> = {
	"transfer-to": "Transfer",
	"load-cargo": "Load",
	"unload-cargo": "Unload",
	repeat: "Repeat",
};

function missionStepId(): string {
	return `mstep-${++state.idCounters.command}`;
}

function formatMissionStep(step: MissionStep): string {
	const label = MISSION_STEP_LABELS[step.type];
	switch (step.type) {
		case "transfer-to":
			return `${label} \u2192 ${step.target ?? "?"}`;
		case "load-cargo":
		case "unload-cargo": {
			const qty = step.quantity != null && step.quantity > 0 ? ` \u00d7${step.quantity}` : "";
			const id = step.itemId ?? "?";
			const port = step.targetBodyName ? ` at ${step.targetBodyName}` : "";
			return `${step.deploy ? "Deploy" : label} ${cargoItemName(id)}${qty}${port}`;
		}
		case "repeat":
			return `${label} \u21ba`;
	}
}

function buildMissionTransferPicker(
	ship: ShipEntry,
	container: HTMLElement,
	wrapper: HTMLElement,
): void {
	const dropdown = document.createElement("div");
	dropdown.className = "cmd-preset-list";

	const showCategories = () => {
		dropdown.innerHTML = "";
		for (const cat of TRANSFER_CATEGORIES) {
			const count = transferDestinations(cat.type).length;
			if (count === 0) continue;
			const item = document.createElement("div");
			item.className = "cmd-preset-item";
			item.textContent = `${cat.label} (${count}) \u25b8`;
			item.addEventListener("click", () => showBodies(cat.type));
			dropdown.appendChild(item);
		}
	};

	const showBodies = (categoryType: string) => {
		dropdown.innerHTML = "";
		const backItem = document.createElement("div");
		backItem.className = "cmd-preset-item";
		backItem.textContent = "\u25c2 Back";
		backItem.addEventListener("click", showCategories);
		dropdown.appendChild(backItem);

		for (const name of transferDestinations(categoryType)) {
			const item = document.createElement("div");
			item.className = "cmd-preset-item";
			item.textContent = transferOptionLabel(ship, name);
			item.addEventListener("click", () => {
				ship.missionOrders.push({
					id: missionStepId(),
					type: "transfer-to",
					target: name,
				});
				ship.missionOrderIndex = 0;
				dropdown.remove();
				renderMissionOrders(ship, container);
			});
			dropdown.appendChild(item);
		}
	};

	showCategories();
	wrapper.appendChild(dropdown);
}

function buildItemPicker(
	ship: ShipEntry,
	container: HTMLElement,
	wrapper: HTMLElement,
	stepType: "load-cargo" | "unload-cargo",
	deploy = false,
): void {
	const dropdown = document.createElement("div");
	dropdown.className = "cmd-preset-list";
	dropdown.style.maxHeight = "200px";
	dropdown.style.overflowY = "auto";

	const packs = PRODUCTION_DEFS.map((pack) => ({
		id: pack.id,
		label: `${pack.name} (${pack.massKg} kg)`,
	}));
	const items = deploy
		? packs
		: [
				{ id: "*raw", label: "All raw minerals (*raw)" },
				...(stepType === "load-cargo" ? [{ id: "*salvage", label: "Wreck salvage" }] : []),
				{ id: "supplies", label: "Colony supplies (0.2 kg/unit)" },
				{ id: "fuel", label: "Fuel (kg)" },
				...packs,
				...RESOURCES.map((res) => ({ id: res.id, label: `${res.symbol} ${res.name}` })),
			];
	for (const choice of items) {
		const item = document.createElement("div");
		item.className = "cmd-preset-item";
		item.textContent = choice.label;
		item.addEventListener("click", () => {
			ship.missionOrders.push({
				id: missionStepId(),
				type: stepType,
				itemId: choice.id,
				deploy,
				targetBodyName:
					[...ship.missionOrders].reverse().find((step) => step.type === "transfer-to")?.target ??
					ship.stationTarget ??
					ship.hostPlanetName,
			});
			ship.missionOrderIndex = 0;
			dropdown.remove();
			renderMissionOrders(ship, container);
		});
		dropdown.appendChild(item);
	}

	wrapper.appendChild(dropdown);
}

function buildMissionStepRow(
	ship: ShipEntry,
	container: HTMLElement,
	index: number,
): HTMLDivElement {
	const step = ship.missionOrders[index];
	const row = document.createElement("div");
	row.className = "cmd-row";
	if (index === ship.missionOrderIndex) {
		row.style.borderLeft = "2px solid #4a8a4a";
		row.style.paddingLeft = "4px";
	}

	const upBtn = document.createElement("button");
	upBtn.type = "button";
	upBtn.className = "cmd-btn";
	upBtn.textContent = "\u25b2";
	upBtn.disabled = index === 0;
	upBtn.addEventListener("click", () => {
		const arr = ship.missionOrders;
		[arr[index - 1], arr[index]] = [arr[index], arr[index - 1]];
		ship.missionOrderIndex = 0;
		renderMissionOrders(ship, container);
	});

	const downBtn = document.createElement("button");
	downBtn.type = "button";
	downBtn.className = "cmd-btn";
	downBtn.textContent = "\u25bc";
	downBtn.disabled = index === ship.missionOrders.length - 1;
	downBtn.addEventListener("click", () => {
		const arr = ship.missionOrders;
		[arr[index], arr[index + 1]] = [arr[index + 1], arr[index]];
		ship.missionOrderIndex = 0;
		renderMissionOrders(ship, container);
	});

	const indexSpan = document.createElement("span");
	indexSpan.style.color = index === ship.missionOrderIndex ? "#4a8a4a" : "#555";
	indexSpan.style.fontSize = "9px";
	indexSpan.style.minWidth = "14px";
	indexSpan.textContent = `${index + 1}.`;

	const labelSpan = document.createElement("span");
	labelSpan.className = "cmd-command";
	const active = index === ship.missionOrderIndex;
	const status =
		step.holdReason ?? (active && ship.transferTarget ? `En route to ${ship.transferTarget}` : "");
	labelSpan.textContent = status
		? `${formatMissionStep(step)} · ${status}`
		: formatMissionStep(step);

	const spacer = document.createElement("span");
	spacer.style.flex = "1";

	const removeBtn = document.createElement("button");
	removeBtn.type = "button";
	removeBtn.className = "cmd-btn";
	removeBtn.textContent = "\u2715";
	removeBtn.title = "Remove";
	removeBtn.addEventListener("click", () => {
		ship.missionOrders.splice(index, 1);
		ship.missionOrderIndex = 0;
		renderMissionOrders(ship, container);
	});

	row.appendChild(upBtn);
	row.appendChild(downBtn);
	row.appendChild(indexSpan);
	row.appendChild(labelSpan);
	row.appendChild(spacer);
	row.appendChild(removeBtn);

	return row;
}

function missionTargetPicker(label: string, values: string[]): HTMLSelectElement {
	const select = document.createElement("select");
	select.setAttribute("aria-label", label);
	select.add(new Option(label, ""));
	for (const value of values) select.add(new Option(value, value));
	return select;
}

function frontierTargets(ship: ShipEntry) {
	if (getCargoCapacityKg(ship) <= 0 || hasMissionOrders(ship)) return null;
	const homes = [...state.colonies.values()]
		.filter((colony) => colony.population > 0)
		.map((colony) => colony.bodyName);
	const candidates = listRouteBodyNames().filter((name) => {
		const [body] = findBody(name);
		return body && !state.colonies.has(name) && canPlanOutpost(body);
	});
	const frontiers = [...state.colonies.keys()];
	return homes.length && (candidates.length || frontiers.length > 1)
		? { homes, candidates, frontiers }
		: null;
}

function renderFrontierMacros(
	ship: ShipEntry,
	container: HTMLElement,
	{ homes, candidates, frontiers }: NonNullable<ReturnType<typeof frontierTargets>>,
) {
	const row = document.createElement("div");
	row.className = "colony-form";
	const home = missionTargetPicker("Home colony", homes);
	const station = ship.stationTarget ?? ship.hostPlanetName;
	home.value = homes.includes(station) ? station : homes[0];
	row.append(home);
	for (const [label, targets, plan] of [
		["Deploy Outpost", candidates, planDeployOutpost],
		["Haul Loop", frontiers.length > 1 ? frontiers : [], planHaulLoop],
	] as const) {
		if (!targets.length) continue;
		const destination = missionTargetPicker(
			label === "Deploy Outpost" ? "Surveyed body" : "Mining site",
			targets,
		);
		if (targets.length === 1) destination.value = targets[0];
		const button = document.createElement("button");
		button.type = "button";
		button.className = "cmd-add-btn";
		button.textContent = label;
		button.addEventListener("click", () => {
			if (plan(ship, home.value, destination.value)) renderMissionOrders(ship, container);
			else addNotification("info", "Choose valid destinations and make room in the cargo hold.");
		});
		row.append(destination, button);
	}
	return row;
}

function renderMissionOrders(ship: ShipEntry, container: HTMLElement): void {
	let section = container.querySelector(".mission-orders-section") as HTMLElement | null;
	if (section) section.remove();

	section = document.createElement("div");
	section.className = "mission-orders-section";

	const heading = document.createElement("div");
	heading.className = "cmd-heading";
	heading.textContent = "Mission Orders";
	section.appendChild(heading);

	// Add Step + Clear All buttons
	const btnRow = document.createElement("div");
	btnRow.style.display = "flex";
	btnRow.style.gap = "4px";
	btnRow.style.marginBottom = "4px";

	const addWrapper = document.createElement("div");
	addWrapper.style.position = "relative";

	const addBtn = document.createElement("button");
	addBtn.type = "button";
	addBtn.className = "cmd-add-btn";
	addBtn.textContent = "+ Add Step \u25be";

	let addDropdown: HTMLDivElement | null = null;

	addBtn.addEventListener("click", () => {
		const openPicker = addWrapper.querySelector(".cmd-preset-list");
		if (openPicker) {
			openPicker.remove();
			addDropdown = null;
			return;
		}

		addDropdown = document.createElement("div");
		addDropdown.className = "cmd-preset-list";

		const transferItem = document.createElement("div");
		transferItem.className = "cmd-preset-item";
		transferItem.textContent = "Transfer to... \u25b8";
		transferItem.addEventListener("click", () => {
			if (addDropdown) {
				addDropdown.remove();
				addDropdown = null;
			}
			buildMissionTransferPicker(ship, container, addWrapper);
		});
		addDropdown.appendChild(transferItem);

		const loadItem = document.createElement("div");
		loadItem.className = "cmd-preset-item";
		loadItem.textContent = "Load cargo...";
		loadItem.addEventListener("click", () => {
			if (addDropdown) {
				addDropdown.remove();
				addDropdown = null;
			}
			buildItemPicker(ship, container, addWrapper, "load-cargo");
		});
		addDropdown.appendChild(loadItem);

		const unloadItem = document.createElement("div");
		unloadItem.className = "cmd-preset-item";
		unloadItem.textContent = "Unload cargo...";
		unloadItem.addEventListener("click", () => {
			if (addDropdown) {
				addDropdown.remove();
				addDropdown = null;
			}
			buildItemPicker(ship, container, addWrapper, "unload-cargo");
		});
		addDropdown.appendChild(unloadItem);

		const deployItem = document.createElement("div");
		deployItem.className = "cmd-preset-item";
		deployItem.textContent = "Deploy flat-pack...";
		deployItem.addEventListener("click", () => {
			addDropdown?.remove();
			addDropdown = null;
			buildItemPicker(ship, container, addWrapper, "unload-cargo", true);
		});
		addDropdown.appendChild(deployItem);

		const repeatItem = document.createElement("div");
		repeatItem.className = "cmd-preset-item";
		repeatItem.textContent = "Repeat \u21ba";
		repeatItem.addEventListener("click", () => {
			ship.missionOrders.push({ id: missionStepId(), type: "repeat" });
			ship.missionOrderIndex = 0;
			if (addDropdown) {
				addDropdown.remove();
				addDropdown = null;
			}
			renderMissionOrders(ship, container);
		});
		addDropdown.appendChild(repeatItem);

		addWrapper.appendChild(addDropdown);
	});

	addWrapper.appendChild(addBtn);
	btnRow.appendChild(addWrapper);

	if (ship.missionOrders.length > 0) {
		const clearBtn = document.createElement("button");
		clearBtn.type = "button";
		clearBtn.className = "cmd-add-btn";
		clearBtn.textContent = "Clear All";
		clearBtn.addEventListener("click", () => {
			ship.missionOrders = [];
			ship.missionOrderIndex = 0;
			renderMissionOrders(ship, container);
		});
		btnRow.appendChild(clearBtn);
	}

	section.appendChild(btnRow);
	for (const name of ["macros", "list", "hold"]) {
		const content = document.createElement("div");
		content.dataset.mission = name;
		section.appendChild(content);
	}
	container.appendChild(section);
	refreshMissionOrders(ship, container);
	window.dispatchEvent(new Event("wake-render"));
}

function refreshMacros(ship: ShipEntry, container: HTMLElement, macros: HTMLElement): void {
	const targets = frontierTargets(ship);
	const key = JSON.stringify(targets);
	if (macros.dataset.targets !== key && !macros.contains(document.activeElement)) {
		const selected = new Map(
			Array.from(macros.querySelectorAll("select"), (picker) => [picker.ariaLabel, picker.value]),
		);
		macros.replaceChildren(...(targets ? [renderFrontierMacros(ship, container, targets)] : []));
		for (const picker of macros.querySelectorAll("select")) {
			const prior = selected.get(picker.ariaLabel);
			if (Array.from(picker.options).some((option) => option.value === prior))
				picker.value = prior ?? "";
		}
		macros.dataset.targets = key;
	}
	const freeKg = getCargoCapacityKg(ship) - getCargoWeightKg(ship);
	for (const button of macros.querySelectorAll("button")) {
		button.disabled =
			hasMissionOrders(ship) ||
			freeKg < (button.textContent === "Deploy Outpost" ? OUTPOST_CARGO_KG : 1);
	}
}

export function refreshMissionOrders(ship: ShipEntry, container: HTMLElement): void {
	const macros = container.querySelector<HTMLElement>('[data-mission="macros"]');
	const list = container.querySelector<HTMLElement>('[data-mission="list"]');
	const hold = container.querySelector<HTMLElement>('[data-mission="hold"]');
	if (!macros || !list || !hold) return;
	if (ship.status || ship.maintenance.hullIntegrity <= 0) {
		container.textContent = "Derelict ships cannot accept orders.";
		return;
	}
	refreshMacros(ship, container, macros);
	const key = JSON.stringify([ship.missionOrderIndex, ship.transferTarget, ship.missionOrders]);
	if (list.dataset.orders !== key) {
		list.dataset.orders = key;
		list.className = "cmd-tree";
		list.replaceChildren(
			...ship.missionOrders.map((_, i) => buildMissionStepRow(ship, container, i)),
		);
		if (ship.missionOrders.length && !hasMissionOrders(ship)) list.append("Mission complete");
	}
	const items = Object.entries(ship.cargoHold)
		.filter(([, qty]) => qty > 0)
		.map(([id, qty]) => `${cargoItemName(id)} ×${qty.toLocaleString()}`)
		.join(", ");
	const text = items ? `Cargo: ${items}` : "";
	if (hold.textContent !== text) {
		hold.style.cssText = "font-size:10px;color:#888;margin-top:4px";
		hold.textContent = text;
	}
}
