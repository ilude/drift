import type { ShipDesignDraft } from "../core/designs";
import { isBridge, isCommercialDrive } from "../data/components";
import { getResourceDef } from "../data/resources";
import { STARTER_ENGINE } from "../data/ship-designs";
import { applyComponentFix, type DesignFix, formatMass } from "../math/ship-design-calc";
import { AU_TO_KM, G_ACCEL } from "../math/ship-physics";
import type { DesignerActionResult, DesignerPreview, DesignerSnapshot } from "./design-viewer";

export const DESIGN_BUILDER_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Drift: Ship Designer</title>
<style>
:root { color-scheme: dark; font: 14px/1.45 system-ui, sans-serif; background: #0d1215; color: #e3ece7; }
* { box-sizing: border-box; }
body { margin: 0; display: grid; grid-template-rows: auto minmax(0, 1fr); height: 100vh; }
header { display: flex; align-items: baseline; gap: 1rem; padding: .7rem 1rem; border-bottom: 1px solid #34434a; }
header h1 { margin: 0; font-size: 1.25rem; }
main { display: grid; grid-template-columns: minmax(12rem, .7fr) minmax(21rem, 1.5fr) minmax(19rem, 1.05fr); min-height: 0; }
.pane { padding: 1rem; overflow: auto; min-width: 0; }
.pane + .pane { border-left: 1px solid #34434a; }
h2 { margin: 0 0 .65rem; font-size: 1.1rem; }
h3 { margin: 0 0 .45rem; font-size: .95rem; }
h4 { margin: .75rem 0 .15rem; font-size: .8rem; color: #bfcac5; }
p { margin: .35rem 0; }
.card { padding: .7rem; margin-bottom: .65rem; border: 1px solid #34434a; border-radius: .45rem; background: #151d22; }
button, input, select { color: inherit; background: #202a30; border: 1px solid #53666c; border-radius: .3rem; padding: .35rem .5rem; font: inherit; min-width: 0; }
button { cursor: pointer; }
button:hover:not(:disabled) { border-color: #9bddbb; }
button[aria-pressed="true"], button.primary { background: #234d3d; border-color: #75c29b; }
button:disabled { opacity: .45; cursor: default; }
:focus-visible { outline: 2px solid #9bddbb; outline-offset: 2px; }
.row { display: flex; flex-wrap: wrap; gap: .35rem; align-items: center; }
.fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(8rem, 1fr)); gap: .4rem; }
label.field { display: grid; gap: .2rem; margin-bottom: .4rem; }
.muted, small { color: #afc1b9; }
.part { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: .5rem; border-top: 1px solid #34434a; padding: .4rem 0; }
.part small, #hull-materials small { display: block; }
#hull-materials button { text-align: left; }
.part .traits { margin-top: .2rem; }
.part button { min-width: 2rem; }
.part output { min-width: 1.4rem; text-align: center; }
.badge { padding: .12rem .38rem; border-radius: .3rem; background: #263841; font-size: .8rem; }
.good { color: #a3e7bc; }
.warning { color: #ffcf85; }
.error { color: #ffadad; }
dl { display: grid; grid-template-columns: 1fr auto; gap: .15rem .7rem; margin: .35rem 0; }
dd { margin: 0; text-align: right; }
ul { padding-left: 1.25rem; margin: .3rem 0; }
.save-actions { display: grid; gap: .4rem; position: sticky; bottom: 0; background: #0d1215; padding: .5rem 0; }
@media (max-width: 840px) {
  body { height: auto; }
  main { grid-template-columns: 1fr; }
  .pane { overflow: visible; }
  .pane + .pane { border-left: 0; border-top: 1px solid #34434a; }
}
</style>
</head>
<body>
<header><h1>Ship Designer</h1><span id="status" role="status" class="muted"></span></header>
<main>
  <aside class="pane" aria-labelledby="library-title">
    <h2 id="library-title">Design Library</h2>
    <label><input type="checkbox" id="show-archived"> Show archived revisions</label>
    <div id="library"></div>
  </aside>
  <section class="pane" aria-labelledby="builder-title">
    <h2 id="builder-title">Mission Builder</h2>
    <div class="card">
      <h3>Start a draft by mission</h3><div class="row" id="presets"></div>
      <p class="muted" id="revision-status"></p>
      <label class="field">Design name <input id="design-name" type="text"></label>
    </div>
    <div class="card">
      <h3>Propulsion</h3>
      <label class="field">Engine design <select id="engine"></select></label>
      <div class="fields" id="tuning">
        <label class="field">Drive tier <select id="tier"></select></label>
        <label class="field">Drive rating (%) <select id="rating"></select></label>
        <label class="field">Size class <select id="size"></select></label>
      </div>
      <small>Commercial configuration: size class 25 or larger at 50% rating or lower.</small>
      <label class="field">Engine count <input id="engine-count" type="number" min="1" step="1" value="1"></label>
      <p id="engine-summary" class="muted"></p>
      <small>Drives use electrical power in transit; the survey suite uses it on station.</small>
      <details id="locked-drives"><summary>Locked drive tiers</summary><div id="locked-drive-list"></div></details>
    </div>
    <div class="card"><h3>Hull Material</h3><div class="fields" id="hull-materials"></div></div>
    <div id="components"></div>
  </section>
  <section class="pane" aria-labelledby="check-title">
    <h2 id="check-title">Mission Report</h2>
    <div class="card"><h3>Endurance &amp; Risk</h3><div id="endurance"></div><div id="minerals"></div></div>
    <div class="card">
      <h3>Route Check</h3>
      <div class="fields">
        <label class="field">Origin <select id="origin"></select></label>
        <label class="field">Destination <select id="destination"></select></label>
      </div>
      <div id="route-report"></div>
      <small>Assumes full tank, empty cargo, no time on station, and no refueling. Current positions are held fixed; opposition puts the bodies on opposite sides at the same orbital radii.</small>
    </div>
    <div class="card"><h3>Ship Capabilities</h3><div id="capabilities"></div><small>A positive power margin is spare electrical capacity.</small></div>
    <div class="card" id="queue-card">
      <h3>Shipyard Queue</h3>
      <p id="queue-target" class="muted"></p>
      <div class="fields">
        <label class="field">Colony / yard <select id="yard"></select></label>
        <label class="field">Ship name <input id="ship-name" type="text" placeholder="e.g. ISS Kepler"></label>
      </div>
      <div id="yard-report"></div>
      <div class="row" id="existing-queue-actions" hidden>
        <button id="queue-existing" type="button" disabled>Queue Selected Revision</button>
        <button id="queue-draft" type="button">Use Draft</button>
      </div>
    </div>
    <div class="card">
      <h3>Blocking Issues</h3><div id="blocks"></div>
      <h4>Design Warnings</h4><div id="warnings"></div>
      <h4>Mission Goal Warnings</h4><div id="mission-warnings"></div>
      <h4>Shipyard / Queue Warnings</h4><div id="queue-warnings"></div>
    </div>
    <div class="save-actions">
      <button id="save" type="button" class="primary" disabled>Save Design Revision</button>
      <button id="save-queue" type="button" disabled>Save &amp; Queue at Shipyard</button>
    </div>
  </section>
</main>
<script>
// Dispatch from the popout realm so postMessage carries the actual sender window.
window.addEventListener('design-send', e => window.opener?.postMessage(e.detail, location.origin));
window.opener?.postMessage({ type: 'ready' }, location.origin);
</script>
</body>
</html>`;

type Part = DesignerSnapshot["components"][number];
type RouteCase = NonNullable<DesignerPreview["routeCheck"]>["current"];
type YardReport = NonNullable<DesignerPreview["queue"]>;
type DesignerMessage =
	| { type: "design-update"; data: DesignerSnapshot }
	| { type: "design-preview-result"; reqId: number; report: DesignerPreview }
	| { type: "design-action-result"; result: DesignerActionResult }
	| { type: "design-status"; message: string };

const GROUPS = [
	{
		title: "Core Systems",
		categories: [
			["bridge", "Bridge"],
			["reactor", "Reactor"],
			["crew-quarters", "Quarters"],
			["life-support", "Life Support"],
			["computing", "Computing & AI"],
		],
	},
	{
		title: "Mission Systems",
		categories: [
			["sensor-suite", "Survey Sensors"],
			["cargo-bay", "Cargo"],
			["fuel-tank", "Fuel Tanks"],
			["maintenance-bay", "Maintenance"],
			["armor", "Shielding"],
			["logistics", "Logistics"],
		],
	},
];
const DEPTH = ["None", "Surface", "Subsurface", "Deep"];
const NUMBER = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const FUEL_FACTOR = new Intl.NumberFormat(undefined, { maximumFractionDigits: 4 });

function escapeHTML(value: unknown): string {
	return String(value)
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

function details(rows: readonly [string, string][]): string {
	return `<dl>${rows.map(([label, value]) => `<dt>${escapeHTML(label)}</dt><dd>${escapeHTML(value)}</dd>`).join("")}</dl>`;
}

function messages(items: readonly string[], empty: string): string {
	return items.length
		? `<ul class="warning">${items.map((item) => `<li>${escapeHTML(item)}</li>`).join("")}</ul>`
		: `<small>${escapeHTML(empty)}</small>`;
}

function unitCapability(part: Part): string {
	if (part.powerMW) return `${part.fuelKgPerDay} kg fuel/day`;
	if (part.surveyLevel)
		return `${DEPTH[part.surveyLevel]} · ${part.sensorSpeedBonus ?? part.surveySpeed}× speed`;
	if (part.crewCapacity) return `${part.crewCapacity} berths`;
	if (part.cargoCapacityKg) return `${formatMass(part.cargoCapacityKg)} cargo`;
	if (part.fuelCapacityKg) return `${formatMass(part.fuelCapacityKg)} fuel`;
	if (part.suppliesCapacity) return `${part.suppliesCapacity} supplies`;
	return part.transitDrawMW ? `+${part.transitDrawMW} MW in transit` : "";
}

function traitLabel(value: number | undefined, label: string): string | null {
	return value !== undefined && value !== 1 ? `${value}× ${label}` : null;
}

function traitChips(part: Part): string {
	const minerals = Object.keys(part.materials ?? {}).map((id) => getResourceDef(id)?.name ?? id);
	const traits = [
		minerals.length ? `Needs ${minerals.join(" + ")}` : null,
		part.crewGCap ? `${part.crewGCap.toFixed(2)}g cap` : null,
		part.deploymentDays ? `${part.deploymentDays}d deployment` : null,
		part.crewRequired === 0 && (isBridge(part) || part.category === "reactor") ? "0-crew" : null,
		...specialTraits(part),
		traitLabel(part.wearMultiplier, "wear"),
		traitLabel(part.malfunctionMultiplier, "risk"),
		traitLabel(part.malfDamageMultiplier, "damage"),
		traitLabel(part.transitMalfunctionMultiplier, "transit risk"),
	];
	return traits
		.filter(Boolean)
		.slice(0, 3)
		.map((trait) => `<span class="badge">${escapeHTML(trait)}</span>`)
		.join("");
}

function specialTraits(part: Part): (string | null)[] {
	return [
		part.neuralCopilot ? "Doubles survey skill" : null,
		part.hibernation ? "Hibernates in transit" : null,
		part.selfRepairPctPerDay ? "Self-repair" : null,
		part.boilOffPctPerDay ? `${part.boilOffPctPerDay}%/day boil-off` : null,
		part.armorHp ? `${part.armorHp} armor` : null,
		(part.armorHp ?? 0) >= 30 ? "Radiation shielding" : null,
		part.navFuelBonus ? `−${part.navFuelBonus * 100}% leg fuel` : null,
		traitLabel(part.replenishmentMultiplier, "replenishment"),
		traitLabel(part.crewMultiplier, "non-bridge crew"),
	];
}

function hullCards(
	materials: DesignerSnapshot["hullMaterials"],
	active: ShipDesignDraft["hullMaterial"],
): string {
	return materials
		.map((hull) => {
			const minerals = Object.keys(hull.materials)
				.map((id) => getResourceDef(id)?.name ?? id)
				.join(" + ");
			const tradeoff = `${hull.massMultiplier.toFixed(2)}× structure · ${(hull.wearMultiplier ?? 1).toFixed(2)}× wear · ${minerals}`;
			const extra = hull.bpMultiplier !== 1 ? "<small>−25% system MW · +50% BP</small>" : "";
			const lock = hull.locked ? `<small>Requires ${escapeHTML(hull.research?.name)}</small>` : "";
			return `<button type="button" data-material="${hull.id}" aria-pressed="${hull.id === (active ?? "steel")}" ${hull.locked ? "disabled" : ""}>
			<strong>${escapeHTML(hull.name)}</strong><small>${escapeHTML(tradeoff)}</small>${extra}${lock}</button>`;
		})
		.join("");
}

function partRow(part: Part): string {
	const power = part.powerMW ? `+${part.powerMW}` : `−${part.powerDrawMW}`;
	const lock = part.research
		? `${part.research.name} · ${part.research.rpCost} RP`
		: "Resolve the Magnetospheric Ribbon";
	const controls = part.locked
		? part.research
			? `<button data-tech="${escapeHTML(part.research.id)}" type="button">View research</button>`
			: ""
		: `<div class="row"><button data-step="-1" type="button" aria-label="Remove ${escapeHTML(part.name)}">−</button><output>0</output><button data-step="1" type="button" aria-label="Add ${escapeHTML(part.name)}">+</button></div>`;
	return `<div class="part${part.locked ? " muted" : ""}" data-part="${escapeHTML(part.id)}">
		<div><strong>${escapeHTML(part.name)}</strong><small>${formatMass(part.massKg)} · ${power} MW · ${part.crewRequired} crew · ${escapeHTML(unitCapability(part))}</small>
		<small>${escapeHTML(part.locked ? lock : part.description)}</small><div class="row traits">${traitChips(part)}</div></div>${controls}</div>`;
}

function renderLockedDrives(tiers: DesignerSnapshot["lockedTiers"]): string {
	return tiers
		.map(
			({ name, research }) => `<div class="part muted">
		<div><strong>${escapeHTML(name)}</strong><small>Requires ${escapeHTML(research.name)} · ${research.rpCost} RP</small></div>
		<button data-tech="${escapeHTML(research.id)}" type="button">View research</button>
	</div>`,
		)
		.join("");
}

function renderCatalog(parts: DesignerSnapshot["components"]): string {
	return GROUPS.map(
		({ title, categories }) =>
			`<div class="card"><h3>${title}</h3>${categories
				.map(
					([category, label]) =>
						`<h4>${label}</h4>${parts
							.filter((part) => part.category === category)
							.map(partRow)
							.join("")}`,
				)
				.join("")}</div>`,
	).join("");
}

function signedPower(margin: number, draw: number, supply: number): string {
	return `${margin > 0 ? "+" : ""}${margin} MW (${draw} / ${supply} MW)`;
}

function capabilities(stats: DesignerPreview["stats"]): string {
	if (!stats) return "<small>Select a valid engine to see capabilities.</small>";
	return details([
		[
			"Transit power margin",
			signedPower(stats.transitMarginMW, stats.transitDrawMW, stats.powerSupplyMW),
		],
		[
			"Survey power margin",
			signedPower(stats.surveyMarginMW, stats.surveyDrawMW, stats.powerSupplyMW),
		],
		["Reactor fuel burn", `${stats.reactorFuelKgPerDay} kg/day`],
		["Crew req / cap", `${stats.crewRequired} / ${stats.crewCapacity}`],
		[
			"Survey depth & speed",
			stats.surveyLevel ? `${DEPTH[stats.surveyLevel]} · ${stats.surveySpeed}×` : "None",
		],
		["Cargo / fuel", `${formatMass(stats.cargoCapacityKg)} / ${formatMass(stats.fuelCapacityKg)}`],
		[
			"Dry / full-fuel mass",
			`${formatMass(stats.dryMassKg)} / ${formatMass(stats.dryMassKg + stats.fuelCapacityKg)}`,
		],
	]);
}

function enduranceReport(report: DesignerPreview): string {
	const p = report.stats?.operationalProfile;
	if (!p) return "<small>Select a valid engine to see endurance.</small>";
	const risk = p.malfunctionMultiplier * p.transitMalfunctionMultiplier;
	const riskLabel = risk < 0.9 ? "Low" : risk > 1.2 ? "High" : "Med";
	const wear = p.wearMultiplier < 0.9 ? "Durable" : p.wearMultiplier > 1.2 ? "Fast" : "Standard";
	const crew =
		p.effectiveCrewGCap === null
			? "Unmanned · No G-cap"
			: `Deployment ${report.deploymentDays}d · G-Cap ${p.effectiveCrewGCap.toFixed(2)}g`;
	return `<p>${crew} · Malfunction Risk: ${riskLabel} · Wear: ${wear}</p>`;
}

function mineralReport(problem: DesignerPreview["mineralBottleneck"]): string {
	if (!problem)
		return "<small><strong>Frontier Mineral Shortfall:</strong> None for this draft at the selected yard.</small>";
	const fix = problem.fix ? '<button type="button">Swap to domestic alternative</button>' : "";
	return `<p class="warning"><strong>Frontier Mineral Shortfall:</strong> ${escapeHTML(problem.minerals.join(", "))}</p>${fix}`;
}

function eta(days: number): string {
	return `${NUMBER.format(days)} d`;
}

function routeCase(label: string, route: RouteCase, tanker: boolean): string {
	const rows: [string, string][] = [];
	const leg = (value: RouteCase["outbound"]) =>
		value
			? `${eta(value.transferDays)} · ${formatMass(Math.round(value.totalFuelKg))}`
			: "Not feasible";
	rows.push(["Outbound ETA / fuel used", leg(route.outbound)]);
	if (route.arrivalFuelKg !== null)
		rows.push(["Fuel at destination", formatMass(Math.floor(route.arrivalFuelKg))]);
	rows.push(["Return ETA / fuel used", leg(route.returnLeg)]);
	if (route.remainingFuelKg !== null)
		rows.push([
			tanker ? "Usable delivery fuel (return reserved)" : "Fuel on return",
			formatMass(Math.floor(route.remainingFuelKg)),
		]);
	return `<h4>${label} · ${NUMBER.format(route.distanceKm / AU_TO_KM)} AU <span class="badge ${route.returnLeg ? "good" : "warning"}">${route.returnLeg ? "Round trip feasible" : "No round trip"}</span></h4>${details(rows)}`;
}

function yardReport(queue: YardReport | null): string {
	if (!queue) return "<small>Choose a yard and a hull to see its build estimate.</small>";
	return details([
		["Build points", String(queue.totalBp)],
		[
			"Projected start",
			queue.startDays === null
				? "Blocked"
				: queue.startDays === 0
					? "Now"
					: `in ${eta(queue.startDays)}`,
		],
		[
			"Projected finish",
			queue.finishDays === null ? "Not yet estimable" : `in ${eta(queue.finishDays)}`,
		],
		...(queue.bottleneck ? [["Mineral flow", queue.bottleneck] as [string, string]] : []),
		...queue.materials.map(({ id, required, shortfall }): [string, string] => [
			id,
			shortfall
				? `${NUMBER.format(required)} (${NUMBER.format(shortfall)} short)`
				: NUMBER.format(required),
		]),
	]);
}

function queueWarnings(report: DesignerPreview): string[] {
	const warnings = report.queueProblem ? [report.queueProblem] : [];
	const queue = report.queue;
	if (!queue) return warnings;
	if (queue.aheadBlocked) warnings.push("A build ahead in the queue needs materials.");
	if (queue.bpPerDay <= 0) warnings.push("The yard has no build capacity right now.");
	if (queue.materials.some((item) => item.shortfall > 0))
		warnings.push("The yard can queue this ship, but completion must wait for materials.");
	return warnings;
}

function engineSummary(engine: DesignerPreview["engine"]): string {
	if (!engine) return "Select a valid engine configuration.";
	const thrust = (engine.massKg * engine.accelG * G_ACCEL) / 1000;
	return `Per engine: ${formatMass(engine.massKg)} · ${NUMBER.format(thrust)} kN thrust · ${FUEL_FACTOR.format(engine.fuelMod)}× fuel factor · ${engine.powerDrawMW} MW auxiliary draw`;
}

function libraryRows(snapshot: DesignerSnapshot, archived: boolean): string {
	const sections = snapshot.presets
		.filter(({ id, role }) => id === role)
		.map(({ role, label }) => {
			const entries = snapshot.shipDesigns.filter(
				(design) => (design.role ?? "custom") === role && (archived || !design.obsolete),
			);
			if (!entries.length) return "";
			return `<h3>${label}</h3>${entries
				.map(
					(design) => `<article class="card" data-hull="${escapeHTML(design.id)}">
			<strong>${escapeHTML(design.name)}</strong> <span class="badge">v${design.revision}</span>${design.obsolete ? " <small>Archived</small>" : ""}
			<div class="row"><button data-library="revise" type="button">Revise</button>
			<button data-library="archive" type="button">${design.obsolete ? "Restore" : "Archive"}</button>
			<button data-library="queue" type="button" ${design.obsolete ? "disabled" : ""}>Queue at Yard</button></div></article>`,
				)
				.join("")}`;
		});
	return sections.join("") || '<p class="muted">No designs. Start with a mission preset.</p>';
}

function setOptions(
	select: HTMLSelectElement,
	options: readonly [string, string][],
	preferred?: string,
): void {
	const key = JSON.stringify(options);
	const previous = select.value;
	if (select.dataset.options !== key) {
		select.dataset.options = key;
		select.innerHTML = options
			.map(([value, label]) => `<option value="${escapeHTML(value)}">${escapeHTML(label)}</option>`)
			.join("");
	}
	const selected = preferred ?? previous;
	if (options.some(([value]) => value === selected)) select.value = selected;
}

export function mountDesignBuilder(popup: Window): void {
	const doc = popup.document;
	const get = <T extends HTMLElement = HTMLElement>(id: string) => doc.getElementById(id) as T;
	const select = (id: string) => get<HTMLSelectElement>(id);
	const input = (id: string) => get<HTMLInputElement>(id);
	const button = (id: string) => get<HTMLButtonElement>(id);
	const send = (message: object) =>
		popup.dispatchEvent(new CustomEvent("design-send", { detail: message }));
	const setHTML = (id: string, html: string) => {
		const element = get(id);
		if (element.dataset.rendered !== html) {
			element.dataset.rendered = html;
			element.innerHTML = html;
		}
	};
	const onClick = (id: string, handler: (target: HTMLElement) => void) => {
		get(id).addEventListener("click", (event) => {
			if (event.target instanceof Element || (event.target && "closest" in event.target)) {
				const clicked = (event.target as Element).closest<HTMLButtonElement>("button");
				if (clicked && !clicked.disabled) handler(clicked);
			}
		});
	};
	let snap: DesignerSnapshot | null = null;
	let draft: ShipDesignDraft | null = null;
	let parentId = "";
	let queueDesignId = "";
	let report: DesignerPreview | null = null;
	let reqId = 0;
	let busy = false;
	let savingDraft: ShipDesignDraft | null = null;

	function options() {
		return {
			origin: select("origin").value,
			destination: select("destination").value,
			colonyName: select("yard").value,
			shipName: input("ship-name").value,
			queueDesignId,
		};
	}

	function syncActions(): void {
		const valid = !!report?.stats && !report.issues.some((issue) => issue.severity === "block");
		button("save").disabled = busy || !valid;
		button("save-queue").disabled = busy || !valid || !!queueDesignId || !!report?.queueProblem;
		button("queue-existing").disabled = busy || !queueDesignId || !report || !!report.queueProblem;
	}

	function requestPreview(edited = true): void {
		if (!draft) return;
		if (edited) {
			report = null;
			syncActions();
		}
		send({ type: "design-preview-request", reqId: ++reqId, draft, options: options() });
	}

	function renderLibrary(): void {
		if (snap) setHTML("library", libraryRows(snap, input("show-archived").checked));
	}

	function updateHeader(): void {
		if (snap) setHTML("hull-materials", hullCards(snap.hullMaterials, draft?.hullMaterial));
		const parent = snap?.shipDesigns.find((design) => design.id === parentId);
		get("revision-status").textContent = parent
			? `Revising ${parent.name} v${parent.revision}. Saving creates a new revision.`
			: "New design. Saving publishes revision v1.";
		for (const element of get("presets").querySelectorAll("button")) {
			element.setAttribute(
				"aria-pressed",
				String(element.dataset.presetId === (draft?.presetId ?? draft?.role)),
			);
		}
		const queued = snap?.shipDesigns.find((design) => design.id === queueDesignId);
		get("queue-target").textContent = queued
			? `Building ${queued.name} v${queued.revision}`
			: "Build estimate for the current draft";
		get("existing-queue-actions").style.display = queueDesignId ? "flex" : "none";
		get("existing-queue-actions").hidden = !queueDesignId;
	}

	function partCount(id: string | undefined): number {
		return (
			draft?.components.reduce(
				(count, slot) => count + (slot.componentId === id ? slot.count : 0),
				0,
			) ?? 0
		);
	}

	function updateCounts(): void {
		for (const row of get("components").querySelectorAll<HTMLElement>("[data-part]")) {
			const count = partCount(row.dataset.part);
			const output = row.querySelector("output");
			const minus = row.querySelector<HTMLButtonElement>('[data-step="-1"]');
			if (output) output.textContent = String(count);
			if (minus) minus.disabled = !count;
		}
	}

	function updateTuning(preferred?: ShipDesignDraft["engineSpec"]): void {
		const tuning = !select("engine").value;
		get("tuning").hidden = !tuning;
		get("tuning").style.display = tuning ? "grid" : "none";
		if (!tuning || !snap) return;
		setOptions(
			select("tier"),
			snap.tiers.map((tier) => [tier.id, tier.name]),
			preferred?.tierId,
		);
		const tier = snap.tiers.find((entry) => entry.id === select("tier").value);
		if (!tier) return;
		const rating = preferred?.powerPct ?? Number(select("rating").value || 100);
		const size = preferred?.sizeHS ?? Number(select("size").value || 10);
		const hint = (powerPct: number, sizeHS: number) =>
			isCommercialDrive(powerPct, sizeHS) ? " (commercial: 10x fuel economy)" : "";
		setOptions(
			select("rating"),
			tier.powerOptions.map((opt) => [String(opt.powerPct), opt.label + hint(opt.powerPct, size)]),
			String(rating),
		);
		setOptions(
			select("size"),
			tier.sizeOptions.map((opt) => [
				String(opt.sizeHS),
				`Class ${opt.sizeHS} · ${formatMass(opt.sizeHS * tier.baseMassPerHS)}${hint(rating, opt.sizeHS)}`,
			]),
			String(size),
		);
	}

	function updateDraft(next: ShipDesignDraft, revision = ""): void {
		draft = next;
		parentId = revision;
		queueDesignId = "";
		input("design-name").value = draft.name;
		input("engine-count").value = String(draft.engineCount);
		select("engine").value = draft.engineDesignId;
		if (select("engine").selectedIndex < 0) select("engine").value = "";
		updateTuning(draft.engineSpec);
		updateCounts();
		updateHeader();
		requestPreview();
	}

	function syncRouteOptions(
		{ bodies: names, homeworldBodyName }: DesignerSnapshot,
		starting: boolean,
	): void {
		const bodies: [string, string][] = names.map((name) => [name, name]);
		const first = names.includes(homeworldBodyName) ? homeworldBodyName : names[0];
		const other = names.includes("Mars") ? "Mars" : names.find((name) => name !== first);
		setOptions(select("origin"), bodies, starting ? first : undefined);
		setOptions(select("destination"), bodies, starting ? other : undefined);
	}

	function applySnapshot(next: DesignerSnapshot): void {
		const starting = !snap;
		snap = next;
		renderLibrary();
		setHTML(
			"presets",
			next.presets
				.map(({ id, label }) => `<button data-preset-id="${id}" type="button">${label}</button>`)
				.join(""),
		);
		setHTML("components", renderCatalog(next.components));
		get("locked-drives").hidden = !next.lockedTiers.length;
		setHTML("locked-drive-list", renderLockedDrives(next.lockedTiers));
		setOptions(select("engine"), [
			["", "Tune a new configuration"],
			...next.engineDesigns.map((engine): [string, string] => [engine.id, engine.name]),
		]);
		setOptions(
			select("yard"),
			next.yards.length ? next.yards.map((name) => [name, name]) : [["", "No eligible shipyard"]],
		);
		syncRouteOptions(next, starting);
		if (!draft && next.presets[0]) updateDraft(next.presets[0].draft);
		else {
			updateTuning(draft?.engineSpec);
			updateCounts();
			updateHeader();
			requestPreview(false);
		}
	}

	function showReport(next: DesignerPreview): void {
		report = next;
		get("engine-summary").textContent = engineSummary(next.engine);
		setHTML("capabilities", capabilities(next.stats));
		setHTML("endurance", enduranceReport(next));
		setHTML("minerals", mineralReport(next.mineralBottleneck));
		const tanker = draft?.role === "tanker";
		const route = next.routeCheck;
		setHTML(
			"route-report",
			route
				? routeCase("Current", route.current, tanker) +
						routeCase("Opposition", route.opposition, tanker)
				: '<p class="muted">Choose two different bodies and resolve blocking issues to estimate a route.</p>',
		);
		setHTML("yard-report", yardReport(next.queue));
		const blocking = next.issues.flatMap((issue, index) =>
			issue.severity === "block"
				? [
						`<li>${escapeHTML(issue.message)} ${issue.fix ? `<button type="button" data-fix="${index}">Fix</button>` : ""}</li>`,
					]
				: [],
		);
		setHTML(
			"blocks",
			blocking.length
				? `<ul class="error">${blocking.join("")}</ul>`
				: '<small class="good">Ready to publish.</small>',
		);
		setHTML(
			"warnings",
			messages(
				next.issues.filter((issue) => issue.severity === "warn").map((issue) => issue.message),
				"None.",
			),
		);
		setHTML("mission-warnings", messages(next.missionWarnings, "None."));
		setHTML("queue-warnings", messages(queueWarnings(next), "None."));
		syncActions();
	}

	function editFields(): void {
		if (!draft) return;
		const engineDesignId = select("engine").value;
		draft = {
			...draft,
			name: input("design-name").value,
			engineCount: input("engine-count").valueAsNumber,
			engineDesignId,
			engineSpec: engineDesignId
				? undefined
				: {
						tierId: select("tier").value,
						powerPct: Number(select("rating").value),
						sizeHS: Number(select("size").value),
					},
		};
		queueDesignId = "";
		updateHeader();
		requestPreview();
	}

	function editParts(components: ShipDesignDraft["components"]): void {
		if (!draft) return;
		draft = { ...draft, components };
		queueDesignId = "";
		updateHeader();
		updateCounts();
		requestPreview();
	}

	function act(action: object): void {
		if (busy) return;
		busy = true;
		get("status").textContent = "";
		syncActions();
		send({ type: "design-action", ...action });
	}

	function saveDraft(queue: boolean): void {
		if (!draft) return;
		savingDraft = draft;
		act({ action: "save", draft, parentId, options: options(), queue });
	}

	onClick("presets", (target) => {
		const preset = snap?.presets.find(({ id }) => id === target.dataset.presetId);
		if (preset) updateDraft(preset.draft);
	});
	onClick("library", (target) => {
		const designId = target.closest<HTMLElement>("[data-hull]")?.dataset.hull;
		const design = snap?.shipDesigns.find((entry) => entry.id === designId);
		if (!design) return;
		switch (target.dataset.library) {
			case "revise":
				updateDraft(
					{
						name: design.name,
						role: design.role ?? "custom",
						presetId: design.presetId,
						engineCount: design.engineCount,
						engineDesignId: design.engineDesignId,
						components: design.components,
						hullMaterial: design.hullMaterial,
					},
					design.id,
				);
				break;
			case "archive":
				act({ action: "archive", designId: design.id, obsolete: !design.obsolete });
				break;
			case "queue":
				queueDesignId = design.id;
				updateHeader();
				requestPreview();
				input("ship-name").focus();
				break;
		}
	});
	onClick("locked-drive-list", (target) => {
		if (target.dataset.tech) send({ type: "view-research", techId: target.dataset.tech });
	});
	onClick("components", (target) => {
		if (target.dataset.tech) {
			send({ type: "view-research", techId: target.dataset.tech });
			return;
		}
		const id = target.closest<HTMLElement>("[data-part]")?.dataset.part;
		if (!draft || !id || !target.dataset.step) return;
		const count = partCount(id) + Number(target.dataset.step);
		editParts([
			...draft.components.filter((slot) => slot.componentId !== id),
			...(count > 0 ? [{ componentId: id, count }] : []),
		]);
	});
	function setHullMaterial(material: ShipDesignDraft["hullMaterial"]): void {
		if (!draft) return;
		draft = { ...draft, hullMaterial: material };
		editFields();
	}

	function applyFix(fix: DesignFix | undefined): void {
		if (!draft || !fix) return;
		switch (fix.field) {
			case "components":
				editParts(applyComponentFix(draft.components, fix));
				break;
			case "hullMaterial":
				setHullMaterial(fix.value);
				break;
			case "engineCount":
				input("engine-count").value = String(fix.value);
				editFields();
				break;
			case "engineDesignId":
			case "engineSpec":
				select("engine").value = "";
				updateTuning(fix.field === "engineSpec" ? fix.value : STARTER_ENGINE);
				editFields();
				break;
			case "name":
				input("design-name").focus();
				break;
		}
	}
	onClick("blocks", (target) => applyFix(report?.issues[Number(target.dataset.fix)]?.fix));
	onClick("minerals", () => applyFix(report?.mineralBottleneck?.fix));
	onClick("hull-materials", (target) => {
		const material = snap?.hullMaterials.find((hull) => hull.id === target.dataset.material);
		if (material && !material.locked) setHullMaterial(material.id);
	});
	input("show-archived").addEventListener("change", renderLibrary);
	for (const id of ["design-name", "engine-count"]) input(id).addEventListener("input", editFields);
	for (const id of ["engine", "tier", "rating", "size"])
		select(id).addEventListener("change", () => {
			updateTuning();
			editFields();
		});
	for (const id of ["yard", "origin", "destination"])
		select(id).addEventListener("change", () => requestPreview());
	input("ship-name").addEventListener("input", () => requestPreview());
	button("save").addEventListener("click", () => saveDraft(false));
	button("save-queue").addEventListener("click", () => saveDraft(true));
	button("queue-existing").addEventListener("click", () =>
		act({ action: "queue", options: options() }),
	);
	button("queue-draft").addEventListener("click", () => {
		queueDesignId = "";
		updateHeader();
		requestPreview();
	});
	popup.addEventListener("message", (event: MessageEvent<DesignerMessage>) => {
		if (event.source !== popup.opener || event.origin !== popup.location.origin || !event.data)
			return;
		const message = event.data;
		switch (message.type) {
			case "design-update":
				applySnapshot(message.data);
				break;
			case "design-preview-result":
				if (message.reqId === reqId) showReport(message.report);
				break;
			case "design-status":
				get("status").textContent = message.message;
				break;
			case "design-action-result":
				busy = false;
				get("status").textContent = message.result.message;
				if (message.result.ok && message.result.design && savingDraft === draft)
					parentId = message.result.design.id;
				savingDraft = null;
				requestPreview();
				break;
		}
	});
}
