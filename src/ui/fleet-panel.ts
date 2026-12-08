import { findShip, listRouteBodyNames, listShips } from "../core/entities";
import {
	addFleetOrder,
	addFleetShip,
	assignFleetCaptain,
	createFleet,
	currentFleetOrder,
	detachFleetShip,
	disbandFleet,
	fleetOrderProblem,
	getFleetCaptainCandidates,
	preflightFleetOrder,
	rejoinFleetShip,
	removeFleetOrder,
	removeFleetShip,
	resumeFleet,
	setFleetFlagship,
} from "../core/fleets";
import { describeCommandCandidate, describeCommandOrigin } from "../core/personnel";
import { getFleetAura, getFleetCoordination, resolveFleetCaptain } from "../core/ship-utils";
import { state } from "../core/state";
import type { FleetOrderStep, FleetState } from "../types";

function el<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	label = "",
	className = "",
): HTMLElementTagNameMap[K] {
	const elem = document.createElement(tag);
	elem.textContent = label;
	elem.className = className;
	return elem;
}

function button(label: string, click: () => void, disabled = false): HTMLButtonElement {
	const elem = el("button", label, "ctrl-btn");
	elem.type = "button";
	elem.onclick = click;
	elem.disabled = disabled;
	return elem;
}

function picker(label: string, options: HTMLOptionElement[]): HTMLSelectElement {
	const select = el("select");
	select.setAttribute("aria-label", label);
	select.replaceChildren(...options);
	return select;
}

let focusedFleetId = "";
let lastRefresh = 0;
let dashboardKey = "";
const getPanel = () => document.querySelector<HTMLDialogElement>("#fleet-panel");

function withFleet(id: string, action: (fleet: FleetState) => void): () => void {
	return () => {
		const fleet = state.fleets.get(id);
		if (fleet) action(fleet);
	};
}

function renderCaptain(fleet: FleetState): HTMLElement {
	const box = el("div", "", "colony-card");
	const current = resolveFleetCaptain(fleet);
	const candidates = getFleetCaptainCandidates(fleet);
	const available = getFleetCaptainCandidates(fleet, true);
	const options = current ? [current, ...available] : available;
	const select = picker("Fleet Captain", [
		new Option("Vacant", ""),
		...options.map(
			(person) =>
				new Option(
					`${describeCommandCandidate(person)}${person === current ? "" : ` · Fleet gains ${Math.round(person.skills.leadership * 50)}% morale protection · ${describeCommandOrigin(person)}`}`,
					person.id,
				),
		),
	]);
	select.value = current?.id ?? "";
	select.onchange = withFleet(fleet.id, (live) => {
		assignFleetCaptain(live, select.value || null, true);
		renderFleetPanel();
	});
	const auto = button(
		"Auto-fill",
		withFleet(fleet.id, (live) => {
			const next = getFleetCaptainCandidates(live)[0];
			if (next && !live.captainId) assignFleetCaptain(live, next.id);
			renderFleetPanel();
		}),
		!!current || !candidates.length,
	);
	const row = el("div", "", "fleet-controls");
	row.append(el("span", "Fleet Captain:"), select, auto);
	const aura = getFleetAura(fleet);
	const pct = (value: number) => `${Math.round(value * 100)}%`;
	const effects = el("div", "", "effect-chips");
	for (const label of current
		? [
				`−${pct(aura.navigation)} Flight fuel`,
				`+${pct(aura.survey)} Survey speed`,
				`−${pct(aura.engineering)} Wear & failure risk`,
				`−${pct(aura.leadership)} Morale decay`,
				`−${pct(getFleetCoordination(fleet))} Fleet leg operational burn`,
			]
		: ["No aura · appoint an idle Commodore at the flagship's colony"])
		effects.append(el("span", label));
	box.append(row, effects);
	return box;
}

function renderMember(fleet: FleetState, name: string): HTMLElement {
	const row = el("div", "", "fleet-controls");
	const detached = fleet.detachedShips.includes(name);
	const status = name === fleet.flagshipName ? " · Flagship" : "";
	const reason = Object.hasOwn(fleet.diversionReasons, name) ? fleet.diversionReasons[name] : null;
	row.append(
		el("span", `${name}${status}${detached ? ` · Detached${reason ? `: ${reason}` : ""}` : ""}`),
	);
	row.append(
		button(
			detached ? "Rejoin" : "Detach",
			withFleet(fleet.id, (live) => {
				const changed = detached ? rejoinFleetShip(live, name) : detachFleetShip(live, name);
				if (changed) renderFleetPanel();
				else {
					const feedback = document.getElementById("fleet-feedback");
					if (feedback)
						feedback.textContent = `${name} cannot rejoin until idle and able to carry out the current step.`;
				}
			}),
		),
		button(
			"Remove",
			withFleet(fleet.id, (live) => {
				removeFleetShip(live, name);
				renderFleetPanel();
			}),
		),
	);
	return row;
}

function renderMembers(fleet: FleetState): HTMLElement {
	const box = el("section");
	const available = listShips().filter(
		(ship) => !ship.fleetId && ship.maintenance.hullIntegrity > 0,
	);
	const ships = picker("Ship to add", [
		new Option("Select an unassigned ship", ""),
		...available.map((ship) => new Option(ship.data.name)),
	]);
	const add = button(
		"Add Ship",
		withFleet(fleet.id, (live) => {
			const [ship] = findShip(ships.value);
			if (ship) addFleetShip(live, ship);
			renderFleetPanel();
		}),
		available.length === 0,
	);
	const flagship = picker(
		"Flagship",
		fleet.shipNames.length
			? fleet.shipNames.map((name) => new Option(name))
			: [new Option("None", "")],
	);
	flagship.value = fleet.flagshipName ?? "";
	flagship.onchange = withFleet(fleet.id, (live) => {
		setFleetFlagship(live, flagship.value);
		renderFleetPanel();
	});
	const controls = el("div", "", "fleet-controls");
	controls.append(ships, add, el("span", "Flagship:"), flagship);
	box.append(
		el("h3", "Members"),
		controls,
		...fleet.shipNames.map((name) => renderMember(fleet, name)),
	);
	return box;
}

export function fleetOrderLabel(step: FleetOrderStep): string {
	if (step.type === "hold")
		return step.days === null ? "Hold until resumed" : `Hold for ${step.days} days`;
	return step.type === "transfer" ? `Transfer & Regroup at ${step.target}` : `Survey ${step.target}`;
}

type OrderDraft = { type: string; target: string; days: string };
const orderDrafts = new Map<string, OrderDraft>();

function readOrderDraft(type: string, target: string, days: HTMLInputElement) {
	if (type !== "hold") return { type: type === "survey" ? "survey" : "transfer", target } as const;
	const duration = days.validity.badInput ? NaN : days.value === "" ? null : days.valueAsNumber;
	return { type: "hold", days: duration } as const;
}

function orderControls(fleetId: string): HTMLElement {
	const row = el("div", "", "fleet-controls");
	const draft = orderDrafts.get(fleetId) ?? { type: "transfer", target: "", days: "" };
	orderDrafts.set(fleetId, draft);
	const type = picker("Fleet order type", [
		new Option("Transfer & Regroup", "transfer"),
		new Option("Survey", "survey"),
		new Option("Hold", "hold"),
	]);
	type.value = draft.type;
	const target = picker("Target body", []);
	const days = el("input");
	days.type = "number";
	days.min = "0";
	days.step = "any";
	days.value = draft.days;
	days.placeholder = "Days (blank: until resumed)";
	days.setAttribute("aria-label", "Hold days, leave empty to hold until resumed");
	const refreshTargets = () => {
		days.hidden = type.value !== "hold";
		target.hidden = type.value === "hold";
		if (target.hidden) return;
		const orderType = type.value === "survey" ? "survey" : "transfer";
		const names = listRouteBodyNames(true).filter(
			(name) =>
				!fleetOrderProblem(
					{ type: orderType, target: name },
					state.fleets.get(fleetId)?.surveyDoctrine,
				),
		);
		target.replaceChildren(
			new Option("Select a target body", ""),
			...names.map((name) => new Option(name)),
		);
		target.value = names.includes(draft.target) ? draft.target : "";
	};
	type.onchange = () => {
		draft.type = type.value;
		refreshTargets();
	};
	target.onchange = () => {
		draft.target = target.value;
	};
	days.oninput = () => {
		draft.days = days.value;
	};
	refreshTargets();
	row.append(
		type,
		target,
		days,
		button(
			"Add Order",
			withFleet(fleetId, (fleet) => {
				const order = readOrderDraft(type.value, target.value, days);
				const problem = fleetOrderProblem(order, fleet.surveyDoctrine);
				if (!problem && addFleetOrder(fleet, order)) {
					orderDrafts.delete(fleetId);
					renderFleetPanel();
				} else {
					const feedback = document.getElementById("fleet-feedback");
					if (feedback) feedback.textContent = problem ?? "Unable to add the order.";
				}
			}),
		),
	);
	return row;
}

function renderOrderQueue(fleet: FleetState): HTMLOListElement {
	const queue = el("ol");
	for (const [index, order] of fleet.orders.entries()) {
		const status =
			index < fleet.orderIndex
				? " · Done"
				: index === fleet.orderIndex
					? fleet.activeOrderId
						? " · Active"
						: " · Next"
					: "";
		const item = el("li", `${fleetOrderLabel(order)}${status} `);
		if (index >= fleet.orderIndex && fleet.activeOrderId !== order.id)
			item.append(
				button(
					"Remove",
					withFleet(fleet.id, (live) => {
						removeFleetOrder(live, order.id);
						renderFleetPanel();
					}),
				),
			);
		queue.append(item);
	}
	return queue;
}

function renderOrders(fleet: FleetState): HTMLElement {
	const box = el("section");
	const step = currentFleetOrder(fleet);
	const canResume =
		fleet.paused ||
		(fleet.activeOrderId === step?.id &&
			step?.type === "hold" &&
			step.days === null &&
			fleet.holdDaysRemaining === null);
	const line = el("div", "", "fleet-controls");
	const wait = el("label", " Wait for detached ships after resuming");
	const check = el("input");
	check.type = "checkbox";
	check.checked = fleet.waitForDetached;
	check.onchange = withFleet(fleet.id, (live) => {
		live.waitForDetached = check.checked;
		refreshFleetStatus(live);
	});
	wait.prepend(check);
	line.append(
		button(
			canResume ? "Resume" : "Pause fleet",
			withFleet(fleet.id, (live) => {
				if (canResume) resumeFleet(live);
				else live.paused = true;
				renderFleetPanel();
			}),
		),
		wait,
	);
	const mode = el("label", "Survey mode: ");
	const doctrine = el("select");
	doctrine.append(
		new Option("Stay Together (fuel bonus)", "together"),
		new Option("Fan Out (parallel targets)", "fan-out"),
	);
	doctrine.value = fleet.surveyDoctrine;
	doctrine.disabled = fleet.activeOrderId !== null;
	doctrine.onchange = withFleet(fleet.id, (live) => {
		if (live.activeOrderId) return;
		live.surveyDoctrine = doctrine.value === "fan-out" ? "fan-out" : "together";
		renderFleetPanel();
	});
	mode.append(doctrine);
	const doctrineHelp = el(
		"div",
		"Stay Together shares a fuel bonus on fleet legs. Fan Out surveys separate targets on solo fuel, then regroups at the order target.",
		"colony-project-meta",
	);
	const preflight = el("div", "", "colony-project-meta");
	preflight.id = "fleet-preflight";
	box.append(
		el("h3", "Fleet Orders"),
		orderControls(fleet.id),
		mode,
		doctrineHelp,
		line,
		renderOrderQueue(fleet),
		preflight,
	);
	return box;
}

function refreshFleetStatus(fleet: FleetState): void {
	const node = document.getElementById("fleet-preflight");
	if (!node) return;
	const preflight = preflightFleetOrder(fleet);
	const lines = preflight.blockingShips.map(({ shipName, reason }) => `${shipName}: ${reason}`);
	if (preflight.skippedShips.length)
		lines.push(`Not participating (sensor): ${preflight.skippedShips.join(", ")}`);
	if (preflight.etaDays !== null) {
		const label = preflight.regroupEtaUnknown ? "Partial ETA (regroup unconfirmed)" : "Group ETA";
		lines.push(`${label}: ${preflight.etaDays.toFixed(1)} days`);
	}
	if (fleet.activeOrderId)
		lines.push(
			`Regrouping: ${fleet.participatingShips
				.map((name) => {
					const [ship] = findShip(name);
					return `${name} (${fleet.detachedShips.includes(name) ? "detached" : ship?.fleetCompletedOrderId === fleet.activeOrderId ? "done" : "pending"})`;
				})
				.join(", ")}`,
		);
	const status = describeFleetStatus(fleet);
	const text = [status, ...lines].join(" · ");
	if (node.textContent !== text) node.textContent = text;
}

function describeFleetStatus(fleet: FleetState): string {
	if (fleet.paused) return "Paused";
	const step = currentFleetOrder(fleet);
	if (!step) return "No orders";
	if (!fleet.activeOrderId) return "Preflight";
	if (step.type === "hold") return "Holding";
	const actions = fleet.participatingShips
		.filter((name) => !fleet.detachedShips.includes(name))
		.map((name) => findShip(name)[0]?.action)
		.filter((action) => action?.commandId === step.id);
	if (actions.some((action) => action?.type === "survey-nearest")) return "Surveying";
	if (actions.some((action) => action?.type === "transfer-to")) return "Transferring";
	return "Active";
}

function fleetDashboardKey(fleet: FleetState | undefined): string {
	return fleet
		? JSON.stringify([
				fleet.id,
				fleet.activeOrderId,
				fleet.orderIndex,
				fleet.detachedShips,
				fleet.diversionReasons,
				fleet.flagshipName,
				fleet.paused,
				fleet.captainId,
				getFleetCaptainCandidates(fleet, true).map((officer) => [
					officer.id,
					describeCommandCandidate(officer),
					describeCommandOrigin(officer),
				]),
				fleet.captainId && state.officers.get(fleet.captainId)?.caution,
			])
		: "";
}

function renderFleetPanel(): void {
	const panel = getPanel();
	const contents = panel?.querySelector(".operations-content");
	if (!contents) return;
	const fleets = [...state.fleets.values()];
	const fleet = state.fleets.get(focusedFleetId) ?? fleets[0];
	focusedFleetId = fleet?.id ?? "";
	const selector = picker(
		"Fleet",
		fleets.length
			? fleets.map((entry) => new Option(entry.name, entry.id))
			: [new Option("No fleets", "")],
	);
	selector.value = focusedFleetId;
	selector.onchange = () => {
		focusedFleetId = selector.value;
		renderFleetPanel();
	};
	const name = el("input");
	name.placeholder = "New fleet name";
	name.setAttribute("aria-label", "New fleet name");
	const feedback = el("div", "", "colony-project-meta");
	feedback.id = "fleet-feedback";
	feedback.setAttribute("role", "status");
	const header = el("div", "", "fleet-controls");
	header.append(
		selector,
		name,
		button("Create Fleet", () => {
			const created = createFleet(name.value);
			if (created) {
				focusedFleetId = created.id;
				renderFleetPanel();
			} else feedback.textContent = "Enter a unique fleet name.";
		}),
	);
	if (fleet)
		header.append(
			button(
				"Disband",
				withFleet(fleet.id, (live) => {
					disbandFleet(live);
					orderDrafts.delete(live.id);
					renderFleetPanel();
				}),
			),
		);
	contents.replaceChildren(header, feedback);
	if (fleet) {
		contents.append(renderCaptain(fleet), renderMembers(fleet), renderOrders(fleet));
		refreshFleetStatus(fleet);
	}
	dashboardKey = fleetDashboardKey(fleet);
}

export function openFleetPanel(fleetId?: string): void {
	const panel = getPanel();
	if (!panel) return;
	if (fleetId) focusedFleetId = fleetId;
	renderFleetPanel();
	if (!panel.open) panel.show();
}

export function closeFleetPanel(): void {
	const panel = getPanel();
	if (panel?.open) panel.close();
	panel?.querySelector(".operations-content")?.replaceChildren();
	focusedFleetId = "";
	orderDrafts.clear();
}

export function updateFleetPanel(): void {
	if (!getPanel()?.open || performance.now() - lastRefresh < 500) return;
	lastRefresh = performance.now();
	const fleet = state.fleets.get(focusedFleetId);
	if (dashboardKey !== fleetDashboardKey(fleet)) renderFleetPanel();
	else if (fleet) refreshFleetStatus(fleet);
}
