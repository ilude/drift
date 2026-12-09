import { orderInvestigation } from "../core/commands";
import { findShip, listShipsAtBody } from "../core/entities";
import {
	anomalyAt,
	availableFieldScientist,
	CHARTER,
	FIELD_SUPPLIES_PER_DAY,
	getFieldExpeditionStatus,
	orbitalInvestigationTarget,
	orbitalInvestigator,
	startFieldExpedition,
} from "../core/frontier";
import { resolveShipArmor } from "../core/ship-utils";
import { getSiteWeather, isSheltered } from "../core/site-profiles";
import { simTimeToDate, state } from "../core/state";
import { ANOMALIES } from "../data/anomalies";
import { LIGHT_SHIELDING_HP } from "../math/hazards";
import type { AnomalyState, CharterMilestone, ShipEntry } from "../types";

export function siteWeatherLines(bodyName: string): string[] {
	const { flare, radiation } = getSiteWeather(bodyName);
	const starts = (day: number) => Math.max(1, Math.ceil(day - state.simTime.days));
	const lines: string[] = [];
	if (flare)
		lines.push(
			flare.active
				? "☀ Solar Flare active (Light Shielding or shelter protects scans)"
				: `☀ Solar Flare Watch: starts in ${starts(flare.start)}d (8d window)`,
		);
	if (radiation)
		lines.push(
			radiation.active
				? "☢ Radiation Spike active (Heavy Shielding immune)"
				: `☢ Radiation Spike Watch: starts in ${starts(radiation.start)}d (3d window)`,
		);
	return lines;
}

const lastRender = new WeakMap<HTMLElement, string>();

export function renderCharter(container: HTMLElement | null): void {
	if (!container) return;
	const milestones = state.frontier.milestones;
	const rows = (Object.keys(CHARTER) as CharterMilestone[]).map((id) => ({
		...CHARTER[id],
		day: milestones?.[id],
	}));
	const key = JSON.stringify(rows.map(({ day }) => day));
	if (lastRender.get(container) === key) return;
	lastRender.set(container, key);
	const summary = document.createElement("summary");
	summary.textContent = `Frontier Charter · ${rows.filter(({ day }) => day !== undefined).length}/${rows.length}`;
	container.replaceChildren(summary);
	for (const { name, goal, reward, day } of rows) {
		const row = document.createElement("div");
		row.className = "charter-milestone";
		addText(
			row,
			day === undefined ? name : `✓ ${name} · ${simTimeToDate(day).toLocaleDateString()}`,
			"colony-card-value",
		);
		addText(row, day === undefined ? goal : reward);
		container.append(row);
	}
}

export function renderWeather(container: HTMLElement | null, lines: string[]): void {
	if (!container) return;
	const key = JSON.stringify(lines);
	if (lastRender.get(container) === key) return;
	lastRender.set(container, key);
	container.classList.toggle("hidden", lines.length === 0);
	container.replaceChildren();
	for (const line of lines) addText(container, line);
}

function addText(container: HTMLElement, text: string, className = "colony-project-meta"): void {
	const row = document.createElement("div");
	row.className = className;
	row.textContent = text;
	container.append(row);
}

function addButton(container: HTMLElement, label: string, act: () => boolean): void {
	const button = document.createElement("button");
	button.type = "button";
	button.className = "colony-btn";
	button.textContent = label;
	button.onclick = () => {
		if (!act()) return;
		state.renderNeeded = true;
		window.dispatchEvent(new Event("wake-render"));
	};
	container.append(button);
}

function describeOrbitalWork(anomaly: AnomalyState, ship?: ShipEntry) {
	const { bodyName } = anomaly;
	const investigating = orbitalInvestigator(anomaly);
	if (investigating) {
		const blocked =
			resolveShipArmor(investigating) < LIGHT_SHIELDING_HP &&
			!isSheltered(bodyName) &&
			getSiteWeather(bodyName).flare?.active;
		const stalled = (investigating.action.stalledUntilDay ?? 0) > state.simTime.days;
		const status = blocked ? "Paused by solar flare" : stalled ? "Probe stalled" : "Investigating";
		return {
			status: `${investigating.data.name} · ${status}`,
			progress: investigating.action.progress,
		};
	}
	const candidates = (ship ? [ship] : listShipsAtBody(bodyName)).filter((entry) =>
		orbitalInvestigationTarget(entry, bodyName),
	);
	const pending = candidates.find((entry) => entry.immediateCommand?.command === "investigate");
	return pending
		? { status: `${pending.data.name} · Investigation queued` }
		: { candidate: candidates[0] };
}

function describeCard(anomaly: AnomalyState, ship?: ShipEntry) {
	const { resolution } = ANOMALIES[anomaly.id];
	const orbital = describeOrbitalWork(anomaly, ship);
	const scientist = ship ? undefined : availableFieldScientist(anomaly);
	const field = anomaly.status === "expedition";
	const progress = field ? anomaly.progress / resolution.days : orbital.progress;
	return {
		field,
		status: field ? getFieldExpeditionStatus(anomaly) : orbital.status,
		pct: progress == null ? undefined : Math.round(progress * 100),
		orbitalShip: orbital.candidate,
		scientist,
	};
}

function renderWorkDetails(
	container: HTMLElement,
	anomaly: AnomalyState,
	card: ReturnType<typeof describeCard>,
	ship?: ShipEntry,
): void {
	const { name, resolution } = ANOMALIES[anomaly.id];
	const fieldText = `Field expedition: Habitat Pod population, an available local scientist, and ${FIELD_SUPPLIES_PER_DAY} supplies/day.`;
	const orbitalText = `Orbital investigation: ship with a survey sensor${resolution.method === "either" ? " and Heavy Shielding" : ""}.`;
	addText(
		container,
		[
			resolution.method !== "orbital" && fieldText,
			resolution.method !== "field" && orbitalText,
			`${resolution.days} nominal workdays.`,
		]
			.filter(Boolean)
			.join(" "),
	);
	if (card.status) addText(container, card.status);
	if (card.pct !== undefined) {
		const bar = document.createElement("progress");
		bar.max = 100;
		bar.value = card.pct;
		bar.setAttribute("aria-label", `${name}: ${card.pct}% complete`);
		container.append(bar, ` ${card.pct}%`);
	}
	const { orbitalShip, scientist } = card;
	const { bodyName } = anomaly;
	if (orbitalShip) {
		const shipName = orbitalShip.data.name;
		addButton(container, `Investigate ${name}${ship ? "" : ` (${shipName})`}`, () => {
			const [liveShip] = findShip(shipName);
			return !!liveShip && orderInvestigation(liveShip, bodyName);
		});
	}
	if (scientist)
		addButton(
			container,
			`${card.field ? "Reassign Field Expedition" : "Start Field Expedition"} (${scientist.name})`,
			() => startFieldExpedition(bodyName),
		);
}

export function clearFrontierCard(container: HTMLElement | null): void {
	if (!container) return;
	lastRender.delete(container);
	container.classList.add("hidden");
	container.replaceChildren();
}

export function renderFrontierCard(
	container: HTMLElement | null,
	bodyName?: string,
	ship?: ShipEntry,
): void {
	if (!container) return;
	const anomaly = bodyName && anomalyAt(bodyName);
	if (!anomaly || anomaly.status === "hidden") {
		clearFrontierCard(container);
		return;
	}
	const card = describeCard(anomaly, ship);
	const key = JSON.stringify([
		bodyName,
		anomaly.id,
		anomaly.status,
		anomaly.result,
		ship?.id,
		card.orbitalShip?.id,
		card.scientist?.id,
		card.status,
		card.pct,
	]);
	if (lastRender.get(container) === key) return;
	lastRender.set(container, key);
	container.classList.remove("hidden");
	container.replaceChildren();
	addText(container, card.field ? "Field Site Expedition" : "Anomaly", "colony-subheader");
	const { name, description, revealLevel } = ANOMALIES[anomaly.id];
	if (anomaly.status === "signature") {
		addText(container, `Observatory signature at ${anomaly.bodyName}`, "colony-card-value");
		addText(container, `Complete a level ${revealLevel} survey to identify the signal.`);
		return;
	}
	addText(container, name, "colony-card-value");
	addText(container, description);
	if (anomaly.status === "resolved")
		addText(container, `Resolved · ${anomaly.result ?? "Reward claimed."}`);
	else renderWorkDetails(container, anomaly, card, ship);
}
