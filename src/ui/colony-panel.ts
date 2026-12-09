import {
	addConstructionProject,
	addProductionProject,
	addShipbuildProject,
	CONSTRUCTION_DEFS,
	cancelConstructionProject,
	cancelProductionProject,
	cancelShipbuildProject,
	computeColonyQualities,
	computeColonyWorkforce,
	getAcademyTraining,
	getColony,
	getColonyBuildPointsPerDay,
	getConstructionProjectEtaDays,
	getIndustryAllocations,
	getIndustryBottleneck,
	getProductionDef,
	getProductionProjectEtaDays,
	getShipbuildBpPerDay,
	getSurveySpeedMultiplier,
	PRODUCTION_DEFS,
	pauseProductionProject,
	pauseShipbuildProject,
	previewQueuedShipbuild,
	previewShipbuild,
	setMassDriverRoute,
	toggleConstructionProjectPaused,
} from "../core/colonies";
import { computeColonySupplies } from "../core/colony-economy";
import {
	createShipDesign,
	deleteShipDesign,
	getPresetDraft,
	previewShipDesign,
} from "../core/designs";
import { findBody, findShip, listShips } from "../core/entities";
import { isScientistFieldAssigned } from "../core/frontier";
import { getGovernorBonuses, previewGovernorDecision } from "../core/governor";
import { addNotification } from "../core/notifications";
import {
	ACADEMY_TRACK_LABELS,
	ACADEMY_TRACKS,
	assignAcademyInstructor,
	assignAdministrator,
	boardPersonnel,
	describeCommandCandidate,
	describePersonnelDuty,
	getAcademyInstructor,
	getAcademyInstructorCandidates,
	getAdministratorCandidates,
	getColonyAdministrator,
	getDeadheadBerths,
	getFreeResearchLabs,
	getInstructorFocus,
	getInstructorSkillBonus,
	getPersonnelAtColony,
	getPersonnelDestinations,
	getPersonnelTransports,
	INSTRUCTOR_FOCUS,
	setAcademyTrack,
} from "../core/personnel";
import {
	describeGovernorSiteImpact,
	getBestSites,
	getColonyEnvironment,
	getConstructionBpMultiplier,
	getSiteProfileAt,
	SITE_USES,
} from "../core/site-profiles";
import { state } from "../core/state";
import { OPENING_PRESETS } from "../data/design-presets";
import { getMinableResources } from "../data/resources";
import { formatMass } from "../math/ship-design-calc";
import type {
	AcademyTrack,
	BodyEntry,
	ColonyConstructionProject,
	ColonyInstallationId,
	ColonyProductionProject,
	ColonyShipbuildProject,
	ColonyState,
	GovernorPolicy,
	PlanetEntry,
	ShipDesign,
} from "../types";

import { renderCharter, renderFrontierCard } from "./frontier-panel";

function getSection(): HTMLElement | null {
	return document.getElementById("info-colony-section");
}

function formatPercent(value: number): string {
	return `${Math.round(value * 100)}%`;
}

function renderOverview(entry: PlanetEntry): string {
	const [colony, found] = getColony(entry.data.name);
	if (!found) return "";
	const workforce = computeColonyWorkforce(colony);
	const qualities = computeColonyQualities(colony);
	return `
		<div class="colony-grid">
			<div class="colony-card"><span class="colony-card-label">${colony.population === 0 ? "Unmanned Outpost" : "Population"}</span><span class="colony-card-value">${colony.population.toLocaleString()}</span></div>
			<div class="colony-card"><span class="colony-card-label">Workforce</span><span class="colony-card-value">${workforce.usedWorkers.toLocaleString()} / ${workforce.availableWorkers.toLocaleString()}</span></div>
			<div class="colony-card"><span class="colony-card-label">Staffing</span><span class="colony-card-value">${formatPercent(workforce.staffingRatio)}</span></div>
			<div class="colony-card"><span class="colony-card-label">Construction</span><span class="colony-card-value" id="colony-construction-quality">${formatPercent(qualities.construction)}</span></div>
			<div class="colony-card"><span class="colony-card-label">Research</span><span class="colony-card-value" id="colony-research-quality">${formatPercent(qualities.research)}</span></div>
			<div class="colony-card"><span class="colony-card-label">Survey Speed</span><span class="colony-card-value">x${(1 / getSurveySpeedMultiplier()).toFixed(2)}</span></div>
		</div>
		<div class="colony-stockpile">
			<div class="colony-subheader">Stockpiles</div>
			<div class="info-row"><span class="info-label">Fuel</span><span id="colony-fuel-stock"></span></div>
			<div class="info-row"><span class="info-label">Supplies</span><span id="colony-supply-stock"></span></div>
			<div class="info-row"><span class="info-label">Supply balance</span><span id="colony-supply-balance"></span></div>
			<div class="info-row"><span class="info-label">Raw minerals</span><span id="colony-mineral-stock"></span></div>
			<div class="info-row"><span class="info-label">Flat-packs</span><span id="colony-pack-stock"></span></div>
			<div class="info-row"><span class="info-label">Research Generated</span><span>${Math.floor(colony.researchPoints).toLocaleString()} RP</span></div>
			<div class="info-row"><span class="info-label">Installations</span><span id="colony-installation-counts"></span></div>
		</div>
	`;
}

function renderInstitutions(): string {
	return `
		<div class="colony-stockpile">
			<div class="colony-subheader">Education &amp; Research</div>
			<div class="info-row"><span class="info-label">Schools</span><span id="colony-school-count"></span></div>
			<div class="info-row"><label class="info-label" for="colony-academy-track">Academies</label>
				<div><span id="colony-academy-count"></span>
				<select id="colony-academy-track" title="Changing the track restarts graduation progress">
					${ACADEMY_TRACKS.map((track) => `<option value="${track}">${ACADEMY_TRACK_LABELS[track]}</option>`).join("")}
				</select></div>
			</div>
			<div class="info-row"><progress id="colony-academy-progress" max="1" value="0" aria-label="Graduation progress"></progress> <span id="colony-academy-eta"></span></div>
			<div class="colony-project-meta" id="colony-academy-warning" role="status"></div>
			<div class="colony-project-meta" id="colony-training-quality"></div>
			<div class="colony-project-meta" id="colony-harsh-training"></div>
			<div class="info-row" id="colony-instructor">
				<label>Instructor: <select id="colony-instructor-select"></select></label>
				<label>Focus: <select id="colony-instructor-focus">
					${INSTRUCTOR_FOCUS.map((skill) => `<option value="${skill}">${skill}</option>`).join("")}
				</select></label>
			</div>
			<div class="colony-project-meta" id="colony-instructor-impact"></div>
			<div class="info-row"><span class="info-label">Research Labs</span><span id="colony-research-labs"></span></div>
			<div class="colony-subheader">Personnel at Colony</div>
			<div class="colony-project-meta" id="colony-personnel-summary"></div>
		</div>
	`;
}

const GOVERNOR_DOMAINS = {
	construction: "Construction",
	mining: "Mining/Fuel",
	infrastructure: "Infrastructure",
	education: "Schools/Academies",
} satisfies Record<keyof GovernorPolicy["domains"], string>;

function renderGovernorCard(): string {
	return `
		<div class="colony-card">
			<div class="info-row"><label for="colony-admin-select">Governor</label>
				<div><select id="colony-admin-select"></select> <button type="button" class="ctrl-btn" id="colony-admin-auto">Auto-fill</button></div>
			</div>
			<div class="effect-chips" id="governor-effects"></div>
			<div class="colony-subheader">Auto-Build Policy</div>
			<label><input type="checkbox" id="governor-enabled"> Enable Auto-Build</label>
			<div id="governor-domains">${Object.entries(GOVERNOR_DOMAINS)
				.map(
					([domain, label]) =>
						`<label><input type="checkbox" id="governor-domain-${domain}"> ${label}</label>`,
				)
				.join(" ")}</div>
			<div class="info-row"><label for="governor-cap">Max share of factory output (%)</label><input type="number" id="governor-cap" min="0" max="100" step="1"></div>
			<div class="colony-help">Passive bonuses apply even with Auto-Build off. Player jobs always go first. Turning automation off keeps queued jobs available to pause or cancel.</div>
			<button type="button" class="ctrl-btn" id="governor-preview-button">Preview Next Action</button>
			<div class="colony-project-meta" id="governor-preview" role="status"></div>
			<div class="colony-subheader">Governor Decision Log</div>
			<div class="colony-project-meta" id="governor-log"></div>
		</div>
	`;
}

function bindGovernorPolicy(bodyName: string): void {
	const getLivePolicy = () => state.colonies.get(bodyName)?.governorPolicy;
	const policy = getLivePolicy();
	if (!policy) return;
	bindGovernorCheckbox("governor-enabled", policy.enabled, (value) => {
		const live = getLivePolicy();
		if (live) live.enabled = value;
	});
	for (const domain of Object.keys(GOVERNOR_DOMAINS) as (keyof GovernorPolicy["domains"])[]) {
		bindGovernorCheckbox(`governor-domain-${domain}`, policy.domains[domain], (value) => {
			const live = getLivePolicy();
			if (live) live.domains[domain] = value;
		});
	}
	const cap = document.querySelector<HTMLInputElement>("#governor-cap");
	if (cap) {
		cap.value = String(policy.allocationCapPct);
		cap.onchange = () => {
			const colony = state.colonies.get(bodyName);
			if (!colony) return;
			const live = colony.governorPolicy;
			if (Number.isFinite(cap.valueAsNumber))
				live.allocationCapPct = Math.min(100, Math.max(0, Math.round(cap.valueAsNumber)));
			cap.value = String(live.allocationCapPct);
			refreshColonyInstitutions(colony, true);
		};
	}
	const button = document.getElementById("governor-preview-button");
	if (button)
		button.onclick = () => {
			const colony = state.colonies.get(bodyName);
			const preview = document.getElementById("governor-preview");
			if (!colony || !preview) return;
			const { decision, reason } = previewGovernorDecision(
				colony,
				state,
				getColonyEnvironment(colony),
			);
			const installation = CONSTRUCTION_DEFS.find((def) => def.id === decision?.installationType);
			preview.textContent = decision
				? `${installation?.name ?? decision.installationType} × ${decision.quantity} at up to ${decision.allocationPct}% industry. ${reason}`
				: reason;
		};
}

function bindGovernorCheckbox(id: string, value: boolean, update: (value: boolean) => void): void {
	const input = document.querySelector<HTMLInputElement>(`#${id}`);
	if (!input) return;
	input.checked = value;
	input.onchange = () => update(input.checked);
}

function refreshGovernorSummary(colony: ColonyState): void {
	const effects = document.getElementById("governor-effects");
	const { construction, logistics, science } = getGovernorBonuses(colony, state);
	const labels = getColonyAdministrator(colony.bodyName)
		? [
				`+${formatPercent(construction)} Construction and shipbuilding`,
				`+${formatPercent(logistics)} Logistics (mining, repair and refueling)`,
				`+${formatPercent(science)} Research output`,
			]
		: ["Vacant · no quality bonuses"];
	const key = labels.join("|");
	if (effects && effects.dataset.labels !== key) {
		effects.dataset.labels = key;
		effects.replaceChildren(
			...labels.map((label) => {
				const chip = document.createElement("span");
				chip.textContent = label;
				return chip;
			}),
		);
	}
	const log = document.getElementById("governor-log");
	if (log) {
		const message =
			[...colony.governorPolicy.log]
				.reverse()
				.map(({ day, action, reason }) => `Day ${Math.floor(day)}: ${action}. ${reason}`)
				.join("\n") || "No reviews yet.";
		if (log.textContent !== message) log.textContent = message;
	}
}

function refreshAdministrator(colony: ColonyState): void {
	const { bodyName } = colony;
	const select = document.querySelector<HTMLSelectElement>("#colony-admin-select");
	const auto = document.querySelector<HTMLButtonElement>("#colony-admin-auto");
	if (!select || !auto) return;
	const current = getColonyAdministrator(bodyName);
	const available = getAdministratorCandidates(bodyName);
	const choices = current ? [current, ...available] : available;
	const labels = choices.map((person) => {
		const impact = describeGovernorSiteImpact(colony, person);
		return [
			person.id,
			`${describeCommandCandidate(person)}${impact ? ` · ${impact}` : ""}${person === current ? "" : ` · Leaves ${bodyName}'s idle roster`}`,
		] as const;
	});
	const key = JSON.stringify(labels);
	if (select.dataset.choices !== key) {
		const vacancyImpact = describeGovernorSiteImpact(colony, null);
		select.replaceChildren(
			new Option(vacancyImpact ? `Vacant · ${vacancyImpact}` : "Vacant", ""),
			...labels.map(([id, label]) => new Option(label, id)),
		);
		select.dataset.choices = key;
	}
	select.value = current?.id ?? "";
	select.disabled = choices.length === 0;
	auto.disabled = !!current || available.length === 0;
	select.onchange = () => {
		assignAdministrator(bodyName, select.value || null);
		const colony = state.colonies.get(bodyName);
		if (colony) refreshColonyInstitutions(colony, true);
	};
	auto.onclick = () => {
		const best = getAdministratorCandidates(bodyName)[0];
		if (!getColonyAdministrator(bodyName) && best) assignAdministrator(bodyName, best.id);
		const colony = state.colonies.get(bodyName);
		if (colony) refreshColonyInstitutions(colony, true);
	};
}

function refreshInstructor(colony: ColonyState): void {
	const row = document.getElementById("colony-instructor");
	const select = document.querySelector<HTMLSelectElement>("#colony-instructor-select");
	const focus = document.querySelector<HTMLSelectElement>("#colony-instructor-focus");
	const impact = document.getElementById("colony-instructor-impact");
	if (!row || !select || !focus || !impact) return;
	const hidden = colony.installations.academy <= 0;
	row.classList.toggle("hidden", hidden);
	impact.classList.toggle("hidden", hidden);
	if (hidden) return;
	const current = getAcademyInstructor(colony);
	const choices = [...(current ? [current] : []), ...getAcademyInstructorCandidates(colony)];
	const label = (person: (typeof choices)[number]) =>
		`${describeCommandCandidate(person)}${person === current ? "" : " · leaves command pool"}`;
	const key = JSON.stringify(choices.map((person) => [person.id, label(person)]));
	if (select.dataset.choices !== key) {
		select.replaceChildren(
			new Option("None", ""),
			...choices.map((person) => new Option(label(person), person.id)),
		);
		select.dataset.choices = key;
	}
	select.value = current?.id ?? "";
	focus.disabled = !current;
	const skill = current && (colony.instructorFocus ?? getInstructorFocus(current));
	if (skill) focus.value = skill;
	impact.textContent =
		current && skill
			? `Naval graduates inherit +${formatPercent(getInstructorSkillBonus(current, skill))} ${skill}; ${current.name} is unavailable for ship or fleet command.`
			: "Naval graduates inherit 30% of the chosen skill; instructors leave the local command pool.";
	select.onchange = () => {
		assignAcademyInstructor(colony, select.value || null);
		refreshColonyInstitutions(colony, true);
	};
	focus.onchange = () => {
		const chosen = INSTRUCTOR_FOCUS.find((name) => name === focus.value);
		if (current && chosen) assignAcademyInstructor(colony, current.id, chosen);
		refreshColonyInstitutions(colony, true);
	};
}

function personnelTransferNote(destinations: number, people: number): string {
	if (!destinations) return "Deploy a Habitat Pod to populate another colony first";
	return people
		? "No ships with free passenger berths at this colony."
		: "No local personnel to transfer.";
}

function refreshPersonnelTransport(
	bodyName: string,
	roster: ReturnType<typeof getPersonnelAtColony>,
): void {
	const block = document.getElementById("colony-personnel-transport");
	if (!block) return;
	const destinations = getPersonnelDestinations(bodyName);
	const ships = getPersonnelTransports(bodyName);
	const groups = [
		["Scientists", roster.scientists],
		["Officers", roster.officers],
		["Administrators", roster.administrators],
	] as const;
	const people = groups.flatMap(([, group]) => [...group]);
	const key = JSON.stringify([
		people.map((person) => [person.id, describePersonnelDuty(person)]),
		ships.map((ship) => [ship.id, getDeadheadBerths(ship)]),
		destinations.map((other) => other.bodyName),
	]);
	if (block.dataset.choices === key) return;
	block.dataset.choices = key;
	block.innerHTML = `
		<div class="colony-subheader">Personnel Transfers</div>
		${
			people.length && ships.length && destinations.length
				? `
			<form class="colony-form">
				<select name="person" aria-label="Passenger">${groups
					.filter(([, group]) => group.length)
					.map(
						([role, group]) =>
							`<optgroup label="${role}">${group.map((person) => `<option value="${escapeHtml(person.id)}">${escapeHtml(person.name)} · ${escapeHtml(describePersonnelDuty(person))}</option>`).join("")}</optgroup>`,
					)
					.join("")}</select>
				<select name="transport" aria-label="Transport ship">${ships.map((ship) => `<option value="${escapeHtml(ship.id)}">${escapeHtml(ship.data.name)} (${getDeadheadBerths(ship)} free)</option>`).join("")}</select>
				<select name="destination" aria-label="Destination colony">${destinations.map((other) => `<option value="${escapeHtml(other.bodyName)}">${escapeHtml(other.name)}</option>`).join("")}</select>
				<button type="submit" class="ctrl-btn">Board ship</button>
				<div class="colony-project-meta" id="colony-transit-impact"></div>
			</form>`
				: `<div class="colony-project-meta">${personnelTransferNote(destinations.length, people.length)}</div>`
		}
	`;
	const form = block.querySelector("form");
	form?.addEventListener("change", () => updateTransitImpact(form, bodyName, people, ships));
	if (form) updateTransitImpact(form, bodyName, people, ships);
	form?.addEventListener("submit", (event) => {
		event.preventDefault();
		const data = new FormData(form);
		const colony = state.colonies.get(bodyName);
		if (!colony) return;
		const ship = getPersonnelTransports(bodyName).find(
			(candidate) => candidate.id === data.get("transport"),
		);
		const person = data.get("person");
		const destination = data.get("destination");
		if (
			!ship ||
			typeof person !== "string" ||
			typeof destination !== "string" ||
			!boardPersonnel(person, ship, destination)
		) {
			addNotification("info", "Unable to board. Check port, assignment and free berths.");
		}
		refreshColonyInstitutions(colony, true);
	});
}

function updateTransitImpact(
	form: HTMLFormElement,
	bodyName: string,
	people: ReturnType<typeof getPersonnelAtColony>[keyof ReturnType<
		typeof getPersonnelAtColony
	>][number][],
	ships: ReturnType<typeof getPersonnelTransports>,
): void {
	const impact = form.querySelector("#colony-transit-impact");
	if (!impact) return;
	const data = new FormData(form);
	const person = people.find(({ id }) => id === data.get("person"));
	const ship = ships.find(({ id }) => id === data.get("transport"));
	const destination = state.colonies.get(String(data.get("destination")));
	const origin = state.colonies.get(bodyName);
	if (!person || !ship || !destination || !origin) return;
	const governor =
		"assignment" in person && !("rank" in person) && person.assignment?.kind === "colony"
			? person
			: null;
	const originEffect = governor ? describeGovernorDeparture(origin) : "";
	const targetEffect = governor ? describeGovernorSiteImpact(destination, governor) : "";
	impact.textContent = [
		`${bodyName}: ${describePersonnelDuty(person)}${originEffect ? `; ${originEffect}` : ""}`,
		`Uses one berth on ${ship.data.name}; unavailable until arrival`,
		`${destination.bodyName}: joins local roster; appoint after arrival${targetEffect ? ` (${targetEffect})` : ""}`,
	].join(" · ");
}

function describeGovernorDeparture(colony: ColonyState): string {
	const { construction, logistics, science } = getGovernorBonuses(colony, state);
	return [
		`loses +${formatPercent(construction)} construction, +${formatPercent(logistics)} logistics and +${formatPercent(science)} research`,
		describeGovernorSiteImpact(colony, null),
	]
		.filter(Boolean)
		.join("; ");
}

function describeAcademyEnvironment(harsh: ReturnType<typeof getAcademyTraining>["harsh"]): string {
	return harsh.skill
		? `Harsh-world training: slower (${harsh.rate.toFixed(2)}×), Hardened graduates (+${formatPercent(harsh.skill)} starting skill), extra supplies.`
		: "Comfortable site: full-speed graduation.";
}

let lastInstitutionRefresh = 0;

export function refreshColonyInstitutions(colony: ColonyState, force = false): void {
	renderFrontierCard(document.getElementById("colony-frontier-card"), colony.bodyName);
	if (colony.bodyName === state.homeworldBodyName)
		renderCharter(document.getElementById("colony-charter"));
	const now = performance.now();
	if (!force && now - lastInstitutionRefresh < 250) return;
	lastInstitutionRefresh = now;
	const { school, academy, lab } = colony.installations;
	const training = getAcademyTraining(colony);
	const roster = getPersonnelAtColony(colony.bodyName);
	const summary = (label: string, total: number, assigned: number) =>
		`${label} ${total} (${total - assigned} idle, ${assigned} assigned)`;
	const textById = {
		...stockpileReadout(colony),
		"colony-school-count": String(school),
		"colony-academy-count": String(academy),
		"colony-academy-eta":
			training.daysRemaining === null
				? academy
					? "Training paused"
					: "No academy"
				: `${formatPercent(colony.academyProgress)} · ${Math.ceil(training.daysRemaining)} days to graduate at current rate`,
		"colony-academy-warning":
			academy > 0 && colony.academyProgress > 0
				? "Switching tracks resets current graduation progress."
				: "",
		"colony-training-quality": `School +${formatPercent(training.schoolBonus)} speed & starting skills · Shipyard / repair yard +${formatPercent(training.navalBonus)} Naval speed · Effective ${formatPercent(training.quality)}`,
		"colony-harsh-training": academy ? describeAcademyEnvironment(training.harsh) : "",
		"colony-research-labs": `${lab} (${getFreeResearchLabs(colony)} free)`,
		"colony-personnel-summary": [
			summary(
				"Scientists",
				roster.scientists.length,
				roster.scientists.filter(
					(person) =>
						person.activeProjectTechId || person.assignedLabs > 0 || isScientistFieldAssigned(person.id),
				).length,
			),
			summary(
				"Officers",
				roster.officers.length,
				roster.officers.filter((person) => person.assignment).length,
			),
			summary(
				"Administrators",
				roster.administrators.length,
				roster.administrators.filter((person) => person.assignment).length,
			),
		].join(" · "),
	};
	for (const [id, value] of Object.entries(textById)) {
		const node = document.getElementById(id);
		if (node && node.textContent !== value) node.textContent = value;
	}
	const progress = document.querySelector<HTMLProgressElement>("#colony-academy-progress");
	if (progress) progress.value = colony.academyProgress;
	const track = document.querySelector<HTMLSelectElement>("#colony-academy-track");
	if (track) {
		track.disabled = academy === 0;
		track.value = colony.academyTrack;
		const bodyName = colony.bodyName;
		track.onchange = () => {
			const live = state.colonies.get(bodyName);
			if (!live) return;
			const value = ACADEMY_TRACKS.find((item): item is AcademyTrack => item === track.value);
			if (
				value &&
				value !== live.academyTrack &&
				(live.academyProgress <= 0 ||
					window.confirm("Switch academy tracks? Current graduation progress will be lost."))
			)
				setAcademyTrack(live, value);
			refreshColonyInstitutions(live, true);
		};
	}
	refreshAdministrator(colony);
	refreshInstructor(colony);
	refreshGovernorSummary(colony);
	refreshConstruction(colony);
	refreshMassDriver(colony);
	refreshPersonnelTransport(colony.bodyName, roster);
	refreshShipyardReadout(colony);
	refreshBestSites();
}

function stockpileReadout(colony: ColonyState): Record<string, string> {
	const { production, consumption, net, runway } = computeColonySupplies(
		colony,
		state.supplyMultiplier,
		getColonyEnvironment(colony),
	);
	const format = (value: number) => Math.round(value).toLocaleString();
	const stock = (items: Record<string, number>, units: string) =>
		Object.entries(items)
			.filter(([, amount]) => amount >= 0.01)
			.map(([id, amount]) => `${id}: ${format(amount)}${units}`)
			.join(" · ") || "None";
	const { constructionFactory, mine, automatedMine, shipyard, hydroponics, fuelDepot, massDriver } =
		colony.installations;
	const netRunway = Number.isFinite(runway) ? `${runway.toFixed(1)} days runway` : "No deficit";
	return {
		"colony-fuel-stock": `${format(colony.stockpile.fuelKg)} kg`,
		"colony-supply-stock": format(colony.stockpile.supplies),
		"colony-supply-balance": `${format(production)}/d produced · ${format(consumption)}/d used · ${net >= 0 ? "+" : ""}${format(net)}/d net · ${netRunway}`,
		"colony-mineral-stock": stock(colony.stockpile.resources, " kg"),
		"colony-pack-stock": stock(colony.stockpile.flatPacked, ""),
		"colony-installation-counts": `CF ${constructionFactory} · Mines ${mine} · Auto mines ${automatedMine} · Yards ${shipyard} · Hydroponics ${hydroponics} · Depots ${fuelDepot} · Drivers ${massDriver}`,
	};
}

function refreshMassDriver(colony: ColonyState): void {
	const container = document.getElementById("colony-driver");
	if (!container) return;
	container.hidden = colony.installations.massDriver <= 0;
	if (container.hidden) return;
	const targets = [...state.colonies.values()].filter(
		(entry) => entry.bodyName !== colony.bodyName && entry.installations.massDriver > 0,
	);
	const target = container.querySelector<HTMLSelectElement>("#colony-driver-target");
	const resource = container.querySelector<HTMLSelectElement>("#colony-driver-resource");
	if (!target || !resource) return;
	updateMarkup(
		target,
		'<option value="">No destination</option>' +
			targets
				.map(
					(entry) =>
						`<option value="${escapeHtml(entry.bodyName)}">${escapeHtml(entry.bodyName)}</option>`,
				)
				.join(""),
	);
	target.value = colony.massDriverTarget ?? "";
	resource.value = colony.massDriverResource ?? "";
	target.onchange = resource.onchange = () => {
		setMassDriverRoute(colony, target.value || null, resource.value || null);
	};
}

function renderMassDriver(): string {
	return `<div id="colony-driver" class="colony-stockpile" hidden>
		<div class="colony-subheader">Mass Driver</div>
		<div class="colony-form">
			<label>Destination <select id="colony-driver-target"></select></label>
			<label>Ore <select id="colony-driver-resource"><option value="">No ore selected</option>${getMinableResources()
				.map((entry) => `<option value="${entry.id}">${entry.name}</option>`)
				.join("")}</select></label>
		</div>
		<div class="colony-help">500 kg/day per driver before gravity bonuses and distance loss beyond 1 AU. Both colonies need a driver.</div>
	</div>`;
}

function updateIndustryUnlocks(): void {
	for (const selector of ["#colony-build-installation", "#colony-prod-item"]) {
		const input = document.querySelector<HTMLSelectElement>(selector);
		if (!input) continue;
		for (const option of input.options) {
			const tech = option.dataset.tech;
			option.disabled = !!tech && !state.researchedTechs.has(tech);
		}
	}
}

function industryShareLabel(
	colony: ColonyState,
	project: ColonyConstructionProject | ColonyProductionProject,
): string {
	const total = getColonyBuildPointsPerDay(colony);
	const used = getIndustryAllocations(colony).get(project.id) ?? 0;
	return `${total > 0 ? formatPercent(used / total) : "0%"} effective (req ${project.allocationPct}%)`;
}

function renderProjectRow(project: ColonyConstructionProject, colony: ColonyState): string {
	const def = CONSTRUCTION_DEFS.find((item) => item.id === project.installationId);
	const percentDone =
		project.totalQuantity <= 0
			? 0
			: Math.round(
					((project.totalQuantity - project.quantityRemaining + project.progressBp / project.totalBp) /
						project.totalQuantity) *
						100,
				);
	const etaDays = getConstructionProjectEtaDays(colony, project);
	const etaText = project.paused ? "Paused" : etaDays === null ? "—" : `${Math.ceil(etaDays)} days`;
	return `
		<div class="colony-project">
			<div>
				<div class="colony-project-title">${def?.name ?? project.installationId} × ${project.quantityRemaining}${project.owner === "governor" ? ' <span class="gov-badge">Gov</span>' : ""}</div>
				<div class="colony-project-meta">${industryShareLabel(colony, project)} • ${percentDone}% complete • ETA: ${etaText}</div>
				<div class="colony-project-meta">${escapeHtml(getIndustryBottleneck(colony, project) ?? "")}</div>
			</div>
			<div class="colony-project-actions">
				<button type="button" class="ctrl-btn colony-project-toggle" data-project-id="${project.id}">${project.paused ? "Resume" : "Pause"}</button>
				<button type="button" class="ctrl-btn colony-project-cancel" data-project-id="${project.id}">Cancel</button>
			</div>
		</div>
	`;
}

function renderIndustryCapacity(colony: ColonyState): string {
	const bpPerDay = getColonyBuildPointsPerDay(colony);
	const allocatedBpPerDay = [...getIndustryAllocations(colony).values()].reduce(
		(sum, rate) => sum + rate,
		0,
	);
	const freeBpPerDay = Math.max(0, bpPerDay - allocatedBpPerDay);
	const barPct = bpPerDay > 0 ? Math.round((100 * allocatedBpPerDay) / bpPerDay) : 0;

	return `
		<div class="colony-capacity">
			<div class="colony-capacity-stats">
				<span>Total: <b>${bpPerDay.toFixed(1)} BP/day</b></span>
				<span>Allocated: <b>${allocatedBpPerDay.toFixed(1)} BP/day</b></span>
				<span>Free: <b>${freeBpPerDay.toFixed(1)} BP/day</b></span>
			</div>
			<div class="colony-capacity-bar-track">
				<div class="colony-capacity-bar-fill" style="width:${barPct}%"></div>
			</div>
		</div>
	`;
}

function renderConstructionQueue(colony: ColonyState): string {
	return colony.constructionProjects.length === 0
		? '<div class="colony-empty">No construction projects queued.</div>'
		: colony.constructionProjects.map((project) => renderProjectRow(project, colony)).join("");
}

function updateMarkup(element: HTMLElement, markup: string): void {
	if (element.dataset.markup === markup) return;
	element.innerHTML = markup;
	element.dataset.markup = markup;
}

function refreshConstruction(colony: ColonyState): void {
	const select = document.querySelector<HTMLSelectElement>("#colony-build-installation");
	if (select) {
		const current = select.value;
		updateMarkup(select, constructionOptions(colony));
		if (current) select.value = current;
	}
	updateIndustryUnlocks();
	for (const [id, markup] of [
		["colony-construction-queue", renderConstructionQueue(colony)],
		["colony-production-queue", renderProductionQueue(colony)],
		["colony-industry-capacity", renderIndustryCapacity(colony)],
	]) {
		const container = document.getElementById(id);
		if (container) updateMarkup(container, markup);
	}
	const qualities = computeColonyQualities(colony);
	const build = document.getElementById("colony-construction-quality");
	const research = document.getElementById("colony-research-quality");
	if (build) build.textContent = formatPercent(qualities.construction);
	if (research) research.textContent = formatPercent(qualities.research);
}

function constructionBenefit(id: ColonyInstallationId, site: ReturnType<typeof getSiteProfileAt>) {
	if (!site) return 1;
	switch (id) {
		case "construction-factory":
		case "fuel-refinery":
			return site.multipliers.industry;
		case "shipyard":
			return site.multipliers.shipyard;
		case "mine":
		case "automated-mine":
			return site.multipliers.mining;
		case "research-lab":
			return site.multipliers.research;
		case "mass-driver":
			return site.multipliers.massDriver;
		default:
			return 1;
	}
}

function constructionBenefitLabel(id: ColonyInstallationId): string {
	if (id === "research-lab") return "cold-site RP";
	return id === "construction-factory" || id === "fuel-refinery" ? "Solar" : "output";
}

function constructionOptions(colony: ColonyState): string {
	const site = getSiteProfileAt(colony.bodyName);
	const cost = getConstructionBpMultiplier(colony);
	return CONSTRUCTION_DEFS.map((def) => {
		const benefit = constructionBenefit(def.id, site);
		const verdicts = [];
		if (benefit > 1)
			verdicts.push(`★ +${formatPercent(benefit - 1)} ${constructionBenefitLabel(def.id)}`);
		else if (benefit < 1) verdicts.push(`⚠ −${formatPercent(1 - benefit)} output`);
		if (cost > 1) verdicts.push(`⚠ +${formatPercent(cost - 1)} BP`);
		const verdict = verdicts.join(" · ") || "Neutral";
		return `<option value="${def.id}" data-tech="${def.prerequisiteTech ?? ""}">${def.name} (${Number((def.bpCost * cost).toFixed(1))} BP) · ${verdict}</option>`;
	}).join("");
}

function renderConstruction(colony: ColonyState): string {
	const options = constructionOptions(colony);

	return `
		<div class="colony-section-block">
			<div class="colony-subheader">Industry</div>
			<div id="colony-industry-capacity"></div>
			<div class="colony-form">
				<select id="colony-build-installation">${options}</select>
				<input id="colony-build-qty" type="number" min="1" max="99" value="1">
				<select id="colony-build-allocation">
					<option value="10">10%</option>
					<option value="20" selected>20%</option>
					<option value="30">30%</option>
					<option value="50">50%</option>
					<option value="100">100%</option>
				</select>
				<button type="button" class="ctrl-btn" id="colony-build-add">Add Project</button>
			</div>
			<div class="colony-help" id="colony-build-description"></div>
			<div class="colony-help">Jobs claim up to their requested share in queue order, player construction and production first. Paused or blocked jobs claim nothing.</div>
			<div id="colony-construction-queue" class="colony-project-list"></div>
		</div>
	`;
}

function renderProductionRow(project: ColonyProductionProject, colony: ColonyState): string {
	const def = getProductionDef(project.itemId);
	const percentDone =
		project.totalQuantity <= 0
			? 0
			: Math.round(
					((project.totalQuantity - project.quantityRemaining + project.progressBp / project.totalBp) /
						project.totalQuantity) *
						100,
				);
	const etaDays = getProductionProjectEtaDays(colony, project);
	const etaText = project.paused ? "Paused" : etaDays === null ? "—" : `${Math.ceil(etaDays)} days`;
	return `
		<div class="colony-project">
			<div>
				<div class="colony-project-title">${def?.name ?? project.itemId} × ${project.quantityRemaining}</div>
				<div class="colony-project-meta">${industryShareLabel(colony, project)} • ${percentDone}% complete • ETA: ${etaText}</div>
				<div class="colony-project-meta">${escapeHtml(getIndustryBottleneck(colony, project) ?? "")}</div>
			</div>
			<div class="colony-project-actions">
				<button type="button" class="ctrl-btn colony-prod-toggle" data-project-id="${project.id}">${project.paused ? "Resume" : "Pause"}</button>
				<button type="button" class="ctrl-btn colony-prod-cancel" data-project-id="${project.id}">Cancel</button>
			</div>
		</div>
	`;
}

function renderProductionQueue(colony: ColonyState): string {
	return colony.productionProjects.length
		? colony.productionProjects.map((p) => renderProductionRow(p, colony)).join("")
		: '<div class="colony-empty">No production projects queued.</div>';
}

function renderProduction(colony: ColonyState): string {
	if (colony.installations.constructionFactory <= 0) return "";

	const options = PRODUCTION_DEFS.map(
		(def) =>
			`<option value="${def.id}" data-tech="${def.prerequisiteTech ?? ""}">${def.name} (${def.bpCost} BP)</option>`,
	).join("");

	return `
		<div class="colony-section-block">
			<div class="colony-subheader">Production</div>
			<div class="colony-form">
				<select id="colony-prod-item">${options}</select>
				<input id="colony-prod-qty" type="number" min="1" max="99" value="1">
				<select id="colony-prod-allocation">
					<option value="10">10%</option>
					<option value="20" selected>20%</option>
					<option value="30">30%</option>
					<option value="50">50%</option>
					<option value="100">100%</option>
				</select>
				<button type="button" class="ctrl-btn" id="colony-prod-add">Add Project</button>
			</div>
			<div id="colony-production-queue" class="colony-project-list"></div>
		</div>
	`;
}

function yardFinishLabel(preview: ReturnType<typeof previewShipbuild>): string {
	if (preview.aheadBlocked) return "Blocked by a build ahead";
	if (preview.materials.some((item) => item.shortfall > 0)) return "Depends on deliveries";
	return preview.finishDays === null ? "No build capacity" : `${preview.finishDays.toFixed(2)} d`;
}

function renderYardPreview(colony: ColonyState, design: ShipDesign): string {
	const preview = previewShipbuild(colony, design);
	const cost = preview.materials
		.map(
			({ id, required, shortfall }) =>
				`<span class="${shortfall ? "colony-cost-short" : "colony-cost-ok"}">${id} ${required.toLocaleString()}${shortfall ? ` (${shortfall.toLocaleString()} short)` : ""}</span>`,
		)
		.join(" ");
	return `<div class="colony-cost-preview">
		<span>Cost after earlier builds: </span>${cost}
		<span> · Build: ${preview.totalBp.toFixed(1)} BP · ETA: ${yardFinishLabel(preview)}</span>
		<div>${escapeHtml(preview.bottleneck ?? "")}</div>
	</div>`;
}

function renderShipbuildRow(
	project: ColonyShipbuildProject,
	colony: ColonyState,
	designName: string,
): string {
	const pct = project.totalBp <= 0 ? 0 : Math.round((project.progressBp / project.totalBp) * 100);
	const preview = previewQueuedShipbuild(colony, project);
	const etaText = project.paused ? "Paused" : yardFinishLabel(preview);
	return `
		<div class="colony-project">
			<div style="flex:1">
				<div class="colony-project-title">${escapeHtml(project.shipName)} <span style="color:#6a8a6a">(${escapeHtml(designName)})</span></div>
				<div class="colony-project-meta">${pct}% complete • ETA: ${etaText}</div>
				<div class="colony-project-meta">${escapeHtml(preview.bottleneck ?? "")}</div>
				<div class="colony-project-bar-track" style="height:4px;background:#1a2a1a;border-radius:2px;margin-top:4px">
					<div style="width:${pct}%;height:100%;background:#446644;border-radius:2px"></div>
				</div>
			</div>
			<div class="colony-project-actions">
				<button type="button" class="ctrl-btn colony-ship-toggle" data-project-id="${project.id}">${project.paused ? "Resume" : "Pause"}</button>
				<button type="button" class="ctrl-btn colony-ship-cancel" data-project-id="${project.id}">Cancel</button>
			</div>
		</div>
	`;
}

function getDesignDisplayName(design: ShipDesign): string {
	const mass = formatMass(design.dryMassKg);
	const accel = Math.min(
		design.accelG,
		design.operationalProfile?.effectiveCrewGCap ?? Infinity,
	).toFixed(3);
	const cargo = design.cargoCapacityKg > 0 ? ` · ${formatMass(design.cargoCapacityKg)} cargo` : "";
	return `${design.name} v${design.revision} (${mass} · ${accel}G${cargo})`;
}

function escapeHtml(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

function generateShipName(designName: string): string {
	const used = new Set(state.bodyMeshes.map((entry) => entry.data.name.toLowerCase()));
	for (const colony of state.colonies.values()) {
		for (const project of colony.shipbuildProjects) used.add(project.shipName.toLowerCase());
	}
	for (let i = 1; ; i++) {
		const name = `ISS ${designName}-${String(i).padStart(3, "0")}`;
		if (!used.has(name.toLowerCase())) return name;
	}
}

function renderShipyardQueue(colony: ColonyState): string {
	return colony.shipbuildProjects.length === 0
		? `<div class="colony-empty">No ships under construction.</div>`
		: colony.shipbuildProjects
				.map((p) => {
					const design = state.shipDesigns.get(p.designId);
					return renderShipbuildRow(
						p,
						colony,
						design ? `${design.name} v${design.revision}` : "Unknown design",
					);
				})
				.join("");
}

function refreshShipyardReadout(colony: ColonyState): void {
	refreshOpeningCard(colony);
	const yard = document.getElementById("colony-shipyard");
	if (!yard) return;
	const capacity = document.getElementById("colony-ship-capacity");
	if (!capacity && colony.installations.shipyard > 0) {
		refreshColonyShipyard(colony.bodyName);
		return;
	}
	if (capacity) capacity.textContent = `${getShipbuildBpPerDay(colony).toFixed(1)} BP/day`;
	const designId = document.querySelector<HTMLSelectElement>("#colony-ship-design")?.value ?? "";
	const design = state.shipDesigns.get(designId);
	const queue = document.getElementById("colony-ship-queue");
	const cost = document.getElementById("colony-ship-cost");
	if (queue) updateMarkup(queue, renderShipyardQueue(colony));
	if (cost) updateMarkup(cost, design ? renderYardPreview(colony, design) : "");
}

function canLaunchProgram(colony: ColonyState): boolean {
	return (
		colony.bodyName === state.homeworldBodyName &&
		colony.installations.shipyard > 0 &&
		colony.shipbuildProjects.length === 0 &&
		!findShip()[1]
	);
}

function openingPreset(designId: string | null) {
	const presetId = designId && state.shipDesigns.get(designId)?.presetId;
	return OPENING_PRESETS.find(({ id }) => id === presetId);
}

function openingHandoff(colony: ColonyState): string {
	const queued = colony.shipbuildProjects.find(({ designId }) => openingPreset(designId));
	const ship = listShips().find((entry) => !entry.status && openingPreset(entry.designId));
	const preset = openingPreset(queued?.designId ?? ship?.designId ?? null);
	if (!preset) return "";
	const label = preset.id === "local-hopper" ? "Hopper" : "Surveyor";
	const days = queued ? previewQueuedShipbuild(colony, queued).finishDays : null;
	const lead = state.frontier.anomalies?.find(({ id }) => id === "sealed-lava-tube");
	return `<section class="colony-opening-card" aria-label="Program handoff">
		<div class="colony-subheader">${
			queued
				? `${label} queued${days != null && Number.isFinite(days) ? ` (~${Math.ceil(days)}d)` : ""} · Press Play to advance`
				: `${label} commissioned`
		}</div>
		<button type="button" class="colony-btn" data-opening-target="${escapeHtml(ship?.data.name ?? "")}"
			${!ship ? 'disabled title="Available after commissioning"' : ""}>Select ship</button>
		${lead ? `<button type="button" class="colony-btn" data-opening-target="${escapeHtml(lead.bodyName)}">Inspect local signature</button>` : ""}
	</section>`;
}

function renderOpeningCard(colony: ColonyState): string {
	if (colony.bodyName !== state.homeworldBodyName || state.isSandboxDemo) return "";
	if (!canLaunchProgram(colony)) return openingHandoff(colony);
	return `<section class="colony-opening-card" aria-label="Launch Your Program">
		<div class="colony-subheader">Launch Your Program</div>
		<div class="colony-opening-choices">${OPENING_PRESETS.map(({ id, label }) => {
			const draft = getPresetDraft(id);
			const { stats, engine } = previewShipDesign(draft);
			const yard =
				stats && engine ? previewShipbuild(colony, { ...stats, engineDesign: engine }) : null;
			const days = yard?.finishDays;
			const eta = days != null && Number.isFinite(days) ? ` (~${Math.ceil(days)}d)` : "";
			const reach =
				id === "local-hopper"
					? "Luna/inner moons · 10 t cargo"
					: "Mars, Belt &amp; outer moons · 180 d endurance";
			return `<button type="button" class="colony-opening-choice" data-opening-preset="${id}">
				<strong>Build ${label}${eta}</strong><span>${reach}</span>
			</button>`;
		}).join("")}</div>
	</section>`;
}

const openingMarkup = new WeakMap<HTMLElement, string>();

export function clearOpeningCard(): void {
	const container = document.getElementById("colony-opening");
	if (!container) return;
	container.replaceChildren();
	container.onclick = null;
	openingMarkup.delete(container);
}

function refreshOpeningCard(colony: ColonyState): void {
	const container = document.getElementById("colony-opening");
	if (!container) return;
	const markup =
		canLaunchProgram(colony) && container.querySelector("[data-opening-preset]")
			? (openingMarkup.get(container) ?? "")
			: renderOpeningCard(colony);
	if (openingMarkup.get(container) === markup) return;
	openingMarkup.set(container, markup);
	container.innerHTML = markup;
}

function bindOpeningCard(bodyName: string, select?: (body: BodyEntry) => void): void {
	const container = document.getElementById("colony-opening");
	if (!container) return;
	container.onclick = (event) => {
		if (!(event.target instanceof Element)) return;
		const button = event.target.closest<HTMLButtonElement>("button");
		const target = button?.dataset.openingTarget;
		if (target) {
			const [body] = findBody(target);
			if (body) select?.(body);
			return;
		}
		const preset = OPENING_PRESETS.find(({ id }) => id === button?.dataset.openingPreset);
		const colony = state.colonies.get(bodyName);
		if (preset && colony && canLaunchProgram(colony)) queueOpeningDesign(colony, preset.id);
	};
}

function queueOpeningDesign(colony: ColonyState, id: string): void {
	const draft = getPresetDraft(id);
	const design = createShipDesign(draft);
	if (design.ok) {
		if (addShipbuildProject(colony, design.value.id, generateShipName(draft.name))) {
			refreshColonyShipyard(colony.bodyName, false);
			return;
		}
		deleteShipDesign(design.value.id);
		if (draft.engineSpec) state.engineDesigns.delete(design.value.engineDesignId);
	}
	addNotification("info", "This opening design could not be queued at the homeworld.");
}

function renderShipyard(colony: ColonyState): string {
	if (colony.installations.shipyard <= 0) return "";

	const bpPerDay = getShipbuildBpPerDay(colony);
	const designs = Array.from(state.shipDesigns.values()).filter((design) => !design.obsolete);

	const designOptions =
		designs.length === 0
			? `<option value="">No designs available</option>`
			: designs
					.map(
						(d) => `<option value="${escapeHtml(d.id)}">${escapeHtml(getDesignDisplayName(d))}</option>`,
					)
					.join("");

	const firstDesign = designs[0];
	const costPreview = firstDesign ? renderYardPreview(colony, firstDesign) : "";
	const defaultShipName = firstDesign ? generateShipName(firstDesign.name) : "";

	return `
		<div class="colony-section-block">
			<div class="colony-subheader">Shipyard</div>
			<div class="colony-capacity-stats" style="margin-bottom:6px">
				<span>Capacity: <b id="colony-ship-capacity">${bpPerDay.toFixed(1)} BP/day</b></span>
			</div>
			<div class="colony-form">
				<select id="colony-ship-design" style="flex:1">${designOptions}</select>
				<input id="colony-ship-name" type="text" placeholder="Ship name" style="width:140px" value="${escapeHtml(defaultShipName)}">
				<button type="button" class="ctrl-btn" id="colony-ship-build">Queue at Shipyard</button>
			</div>
			<div id="colony-ship-cost">${costPreview}</div>
			<div id="colony-ship-queue" class="colony-project-list">${renderShipyardQueue(colony)}</div>
		</div>
	`;
}

function onShipDesignChange(
	bodyName: string,
	designEl: HTMLSelectElement,
	nameEl: HTMLInputElement,
	costDiv: HTMLElement,
): void {
	const [colony, found] = getColony(bodyName);
	if (!found) return;
	const design = state.shipDesigns.get(designEl.value);
	if (!design) {
		updateMarkup(costDiv, "");
		return;
	}
	updateMarkup(costDiv, renderYardPreview(colony, design));
	// Auto-fill name if empty or still matches the auto-generated pattern
	const autoName = generateShipName(design.name);
	if (!nameEl.value || /^ISS .+-\d{3}$/.test(nameEl.value)) {
		nameEl.value = autoName;
	}
}

function attachIndustryEvents(bodyName: string): void {
	const installation = document.querySelector<HTMLSelectElement>("#colony-build-installation");
	const description = document.getElementById("colony-build-description");
	const chosenInstallation = () => CONSTRUCTION_DEFS.find((def) => def.id === installation?.value);
	const updateDescription = () => {
		if (description) description.textContent = chosenInstallation()?.description ?? "";
	};
	installation?.addEventListener("change", updateDescription);
	updateDescription();

	document.getElementById("colony-build-add")?.addEventListener("click", () => {
		const colony = state.colonies.get(bodyName);
		const def = chosenInstallation();
		const qty = document.querySelector<HTMLInputElement>("#colony-build-qty");
		const allocation = document.querySelector<HTMLSelectElement>("#colony-build-allocation");
		if (!colony || !def || !qty || !allocation) return;
		addConstructionProject(
			bodyName,
			def.id,
			Math.max(1, Number(qty.value) || 1),
			Math.max(1, Number(allocation.value) || 20),
		);
		refreshConstruction(colony);
	});

	document.getElementById("colony-construction-queue")?.addEventListener("click", (event) => {
		if (!(event.target instanceof Element)) return;
		const button = event.target.closest<HTMLButtonElement>("button[data-project-id]");
		const id = button?.dataset.projectId;
		const colony = state.colonies.get(bodyName);
		if (!id || !colony) return;
		if (button.classList.contains("colony-project-toggle"))
			toggleConstructionProjectPaused(bodyName, id);
		else cancelConstructionProject(bodyName, id);
		refreshConstruction(colony);
	});

	document.getElementById("colony-prod-add")?.addEventListener("click", () => {
		const colony = state.colonies.get(bodyName);
		const item = document.querySelector<HTMLSelectElement>("#colony-prod-item");
		const qty = document.querySelector<HTMLInputElement>("#colony-prod-qty");
		const allocation = document.querySelector<HTMLSelectElement>("#colony-prod-allocation");
		if (!colony || !item || !qty || !allocation) return;
		addProductionProject(
			colony,
			item.value,
			Math.max(1, Number(qty.value) || 1),
			Math.max(1, Number(allocation.value) || 20),
		);
		refreshConstruction(colony);
	});

	document.getElementById("colony-production-queue")?.addEventListener("click", (event) => {
		if (!(event.target instanceof Element)) return;
		const button = event.target.closest<HTMLButtonElement>("button[data-project-id]");
		const id = button?.dataset.projectId;
		const colony = state.colonies.get(bodyName);
		if (!id || !colony) return;
		if (button.classList.contains("colony-prod-toggle")) pauseProductionProject(colony, id);
		else cancelProductionProject(colony, id);
		refreshConstruction(colony);
	});
}

function bindShipyard(bodyName: string): void {
	const designEl = document.querySelector<HTMLSelectElement>("#colony-ship-design");
	const nameEl = document.querySelector<HTMLInputElement>("#colony-ship-name");
	const costDiv = document.getElementById("colony-ship-cost");
	if (!designEl || !nameEl || !costDiv) return;
	designEl.addEventListener("change", () => onShipDesignChange(bodyName, designEl, nameEl, costDiv));

	document.getElementById("colony-ship-build")?.addEventListener("click", () => {
		const colony = state.colonies.get(bodyName);
		if (!colony) return;
		if (!addShipbuildProject(colony, designEl.value, nameEl.value.trim())) {
			addNotification(
				"info",
				"Choose an active design and an unused ship name at a colony with a shipyard.",
			);
			return;
		}
		refreshColonyShipyard(bodyName, false);
	});

	document.getElementById("colony-ship-queue")?.addEventListener("click", (event) => {
		if (!(event.target instanceof Element)) return;
		const button = event.target.closest<HTMLButtonElement>("button[data-project-id]");
		const id = button?.dataset.projectId;
		const colony = state.colonies.get(bodyName);
		if (!colony || !id) return;
		if (button.classList.contains("colony-ship-toggle")) pauseShipbuildProject(colony, id);
		else cancelShipbuildProject(colony, id);
		refreshColonyShipyard(bodyName);
	});
}

export function refreshColonyShipyard(bodyName: string, preserveName = true): void {
	const section = getSection();
	const colony = state.colonies.get(bodyName);
	const yard = document.getElementById("colony-shipyard");
	if (!colony || !yard || section?.dataset.body !== bodyName || section.classList.contains("hidden"))
		return;
	const selected = document.querySelector<HTMLSelectElement>("#colony-ship-design")?.value;
	const name = document.querySelector<HTMLInputElement>("#colony-ship-name")?.value;
	yard.innerHTML = renderShipyard(colony);
	refreshOpeningCard(colony);
	const designEl = document.querySelector<HTMLSelectElement>("#colony-ship-design");
	const nameEl = document.querySelector<HTMLInputElement>("#colony-ship-name");
	const costDiv = document.getElementById("colony-ship-cost");
	if (designEl && nameEl && costDiv && selected) {
		if ([...designEl.options].some((option) => option.value === selected)) designEl.value = selected;
		onShipDesignChange(bodyName, designEl, nameEl, costDiv);
		if (preserveName && name !== undefined && !/^ISS .+-\d{3}$/.test(name)) nameEl.value = name;
	}
	bindShipyard(bodyName);
}

function renderBestSites(): string {
	return `<details id="colony-best-sites" class="colony-stockpile">
		<summary>Best Sites For…</summary>
		<select aria-label="Best sites for">${SITE_USES.map((use) => `<option>${use}</option>`).join("")}</select>
		<ol></ol>
	</details>`;
}

function refreshBestSites(): void {
	const details = document.querySelector<HTMLDetailsElement>("#colony-best-sites[open]");
	const select = details?.querySelector("select");
	const list = details?.querySelector("ol");
	if (!select || !list) return;
	const use = SITE_USES.find((candidate) => candidate === select.value);
	if (!use) return;
	const sites = getBestSites(use);
	updateMarkup(
		list,
		sites.length
			? sites
					.map(
						({ name, reason, needsHabitatPod }) =>
							`<li><strong>${escapeHtml(name)}</strong>${needsHabitatPod ? " (needs Habitat Pod)" : ""} · ${reason}</li>`,
					)
					.join("")
			: "<li>No surveyed solid bodies yet.</li>",
	);
}

function bindBestSites(): void {
	const details = document.querySelector<HTMLDetailsElement>("#colony-best-sites");
	const select = details?.querySelector("select");
	if (!details || !select) return;
	select.onchange = refreshBestSites;
	details.ontoggle = refreshBestSites;
}

export function renderColonyPanel(entry: PlanetEntry, select?: (body: BodyEntry) => void): void {
	const section = getSection();
	const [colony, found] = getColony(entry.data.name);
	if (!section) return;
	if (!found) {
		clearOpeningCard();
		section.classList.add("hidden");
		section.innerHTML = "";
		return;
	}
	section.dataset.body = colony.bodyName;
	section.dataset.staffed = String(colony.population > 0);
	section.classList.remove("hidden");
	section.innerHTML = `
		<div id="colony-frontier-card" class="colony-stockpile hidden"></div>
		${colony.bodyName === state.homeworldBodyName ? '<details id="colony-charter" class="colony-stockpile"></details>' : ""}
		${renderOverview(entry)}
		${renderBestSites()}
		${renderMassDriver()}
		${colony.population > 0 ? `${renderGovernorCard()}${renderInstitutions()}${renderConstruction(colony)}` : ""}
		<div class="colony-stockpile" id="colony-personnel-transport"></div>
		${renderProduction(colony)}
		<div id="colony-shipyard">${renderShipyard(colony)}</div>
	`;
	bindOpeningCard(colony.bodyName, select);
	bindBestSites();
	attachIndustryEvents(colony.bodyName);
	bindShipyard(colony.bodyName);
	bindGovernorPolicy(colony.bodyName);
	refreshColonyInstitutions(colony, true);
}
