import {
	addCommand,
	checkCondition,
	removeCommand,
	reorderCommand,
	setCommandThreshold,
	setImmediateCommand,
	toggleCommand,
} from "../core/commands";
import { findBody } from "../core/entities";
import { getFleetDirective } from "../core/fleets";
import { state } from "../core/state";
import { RESOURCES } from "../data/resources";
import {
	brachistochroneDeltaV,
	brachistochroneTime,
	ENGINE_TYPES,
	G_ACCEL,
} from "../math/ship-physics";
import { initiateTransfer } from "../rendering/rendering";
import type {
	CommandCondition,
	CommandEntry,
	CommandType,
	MissionStep,
	MissionStepType,
	ShipEntry,
} from "../types";
import { isShipEntry } from "../types";

const COMMAND_NAMES: Record<CommandType, string> = {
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
	{ type: "Dwarf Planet", label: "Dwarf Planets" },
	{ type: "Centaur", label: "Centaurs" },
	{ type: "Asteroid", label: "Asteroids" },
];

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

	const engine = ENGINE_TYPES.find((e) => e.id === ship.engineId);
	const hostEntry = state.bodyMeshes.find(
		(e) => e.data.name === ship.hostPlanetName && !e.isMoon && !isShipEntry(e),
	);
	const r1 = hostEntry ? hostEntry.data.distance : ship.data.distance;
	const accelMS2 = engine ? engine.accelG * G_ACCEL : 0;

	const destinations = state.bodyMeshes.filter((e) => e.data.type === categoryType);
	for (const dest of destinations) {
		const item = document.createElement("div");
		item.className = "cmd-preset-item";

		if (dest.data.distance !== r1 && accelMS2 > 0) {
			const dv = brachistochroneDeltaV(r1, dest.data.distance, accelMS2);
			const days = brachistochroneTime(r1, dest.data.distance, accelMS2);
			const timeStr = days < 1 ? `${Math.round(days * 24)}h` : `${days.toFixed(1)}d`;
			item.textContent = `${dest.data.name} (${Math.round(dv)} km/s, ${timeStr})`;
		} else {
			item.textContent = `${dest.data.name} (here)`;
		}

		item.addEventListener("click", () => {
			const [targetEntry, targetEntryFound] = findBody(dest.data.name);
			if (targetEntryFound) {
				if (getFleetDirective(ship)) setImmediateCommand(ship, "transfer-to", dest.data.name);
				else initiateTransfer(ship, targetEntry, true);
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
		const count = state.bodyMeshes.filter((e) => e.data.type === cat.type).length;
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
			return `${label} ${step.itemId ?? "?"}${qty}`;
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
			const count = state.bodyMeshes.filter((e) => e.data.type === cat.type).length;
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

		const destinations = state.bodyMeshes.filter((e) => e.data.type === categoryType);
		for (const dest of destinations) {
			const item = document.createElement("div");
			item.className = "cmd-preset-item";
			item.textContent = dest.data.name;
			item.addEventListener("click", () => {
				ship.missionOrders.push({
					id: missionStepId(),
					type: "transfer-to",
					target: dest.data.name,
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
): void {
	const dropdown = document.createElement("div");
	dropdown.className = "cmd-preset-list";
	dropdown.style.maxHeight = "200px";
	dropdown.style.overflowY = "auto";

	for (const res of RESOURCES) {
		const item = document.createElement("div");
		item.className = "cmd-preset-item";
		item.textContent = `${res.symbol} ${res.name}`;
		item.addEventListener("click", () => {
			ship.missionOrders.push({
				id: missionStepId(),
				type: stepType,
				itemId: res.id,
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
	labelSpan.textContent = formatMissionStep(step);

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
		if (addDropdown) {
			addDropdown.remove();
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

	// Step list
	if (ship.missionOrders.length > 0) {
		const list = document.createElement("div");
		list.className = "cmd-tree";
		for (let i = 0; i < ship.missionOrders.length; i++) {
			list.appendChild(buildMissionStepRow(ship, container, i));
		}
		section.appendChild(list);
	}

	// Cargo hold contents
	const holdEntries = Object.entries(ship.cargoHold).filter(([, qty]) => qty > 0);
	if (holdEntries.length > 0) {
		const cargoDiv = document.createElement("div");
		cargoDiv.style.fontSize = "10px";
		cargoDiv.style.color = "#888";
		cargoDiv.style.marginTop = "4px";
		const items = holdEntries.map(([id, qty]) => `${id} \u00d7${qty}`).join(", ");
		cargoDiv.textContent = `Cargo: ${items}`;
		section.appendChild(cargoDiv);
	}

	container.appendChild(section);
}
