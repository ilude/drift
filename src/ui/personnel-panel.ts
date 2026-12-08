import { canResearchTech, queueResearchProjectForScientist, RESEARCH_DEFS } from "../core/colonies";
import { findShip } from "../core/entities";
import { assignFleetCaptain, getFleetCaptainCandidates } from "../core/fleets";
import {
	assignAdministrator,
	assignCaptain,
	canAssignLabs,
	getAcademyInstructor,
	getAdministratorCandidates,
	getAutoFillCaptain,
	getInstructorFocus,
	getPersonnelVacancies,
	getScientistsAtColony,
} from "../core/personnel";
import { simTimeToDate, state } from "../core/state";

interface Vacancy {
	label: string;
	candidate?: string;
	fill: () => void;
}

function getScientistVacancyCandidate(techId: string) {
	const project = state.researchProjects.get(techId);
	const tech = RESEARCH_DEFS.find((def) => def.id === techId);
	if (!project || project.leadScientistId || !tech || !canResearchTech(techId)) return;
	return getScientistsAtColony(project.colonyBodyName)
		.filter(
			(person) =>
				!person.activeProjectTechId &&
				!person.projectQueue.length &&
				canAssignLabs(person, Math.max(1, person.assignedLabs)),
		)
		.sort(
			(a, b) =>
				(b.categoryBonuses[tech.category] ?? 0) - (a.categoryBonuses[tech.category] ?? 0) ||
				a.id.localeCompare(b.id),
		)[0];
}

function getScientistVacancies(): Vacancy[] {
	return [...state.researchProjects.values()]
		.filter((project) => !project.leadScientistId)
		.map(({ techId, colonyBodyName }) => ({
			label: `Scientist · ${RESEARCH_DEFS.find((def) => def.id === techId)?.name ?? techId} at ${colonyBodyName}`,
			candidate: getScientistVacancyCandidate(techId)?.name,
			fill: () => {
				const candidate = getScientistVacancyCandidate(techId);
				if (candidate)
					queueResearchProjectForScientist(candidate.id, techId, Math.max(1, candidate.assignedLabs));
			},
		}));
}

function getVacancies(): Vacancy[] {
	const { ships, colonies, fleets } = getPersonnelVacancies();
	return [
		...ships.map((ship) => {
			const name = ship.data.name;
			return {
				label: `Ship Captain · ${name}`,
				candidate: getAutoFillCaptain(ship)?.name,
				fill: () => {
					const [live] = findShip(name);
					if (!live || live.captainId) return;
					const best = getAutoFillCaptain(live);
					if (best) assignCaptain(live, best.id);
				},
			};
		}),
		...colonies.map(({ bodyName, name }) => ({
			label: `Governor · ${name}`,
			candidate: getAdministratorCandidates(bodyName)[0]?.name,
			fill: () => {
				const colony = state.colonies.get(bodyName);
				if (!colony || colony.governorId) return;
				const best = getAdministratorCandidates(bodyName)[0];
				if (best) assignAdministrator(bodyName, best.id);
			},
		})),
		...fleets.map((fleet) => {
			const { id, name } = fleet;
			return {
				label: `Fleet Captain · ${name}`,
				candidate: getFleetCaptainCandidates(fleet)[0]?.name,
				fill: () => {
					const live = state.fleets.get(id);
					if (!live || live.captainId) return;
					const best = getFleetCaptainCandidates(live)[0];
					if (best) assignFleetCaptain(live, best.id);
				},
			};
		}),
		...getScientistVacancies(),
	];
}

function vacancyRow(vacancy: Vacancy): HTMLElement {
	const row = document.createElement("div");
	row.className = "info-row";
	const label = document.createElement("span");
	label.textContent = vacancy.label;
	const button = document.createElement("button");
	button.type = "button";
	button.className = "ctrl-btn";
	button.textContent = "Auto-fill";
	button.disabled = !vacancy.candidate;
	button.title = vacancy.candidate ? `Assign ${vacancy.candidate}` : "No eligible local personnel";
	button.onclick = () => {
		vacancy.fill();
		openPersonnelPanel();
	};
	row.append(label, button);
	return row;
}

function renderIncidents(): HTMLElement {
	const section = document.createElement("section");
	const heading = document.createElement("h3");
	heading.textContent = "Incidents / Lost Ships";
	section.append(heading);
	for (const incident of [...state.lostShips].reverse()) {
		const row = document.createElement("p");
		const date = simTimeToDate(incident.day).toLocaleDateString();
		row.textContent = `${date} · ${incident.shipName} (${incident.status}) · ${incident.location}: ${incident.cause}. Commander: ${incident.captainName ?? "Acting crew"}.`;
		if (incident.passengerNames.length)
			row.append(` Passengers: ${incident.passengerNames.join(", ")}.`);
		section.append(row);
	}
	return section;
}

function renderInstructorBillets(): HTMLElement {
	const section = document.createElement("section");
	const heading = document.createElement("h3");
	heading.textContent = "Academy Instructor Billets";
	section.append(heading);
	for (const colony of state.colonies.values()) {
		if (!colony.installations.academy) continue;
		const instructor = getAcademyInstructor(colony);
		const row = document.createElement("p");
		row.textContent = instructor
			? `${colony.bodyName}: ${instructor.name} · ${colony.instructorFocus ?? getInstructorFocus(instructor)} · unavailable for command`
			: `${colony.bodyName}: vacant · appoint a local officer in the Colony Academy card`;
		section.append(row);
	}
	section.hidden = section.childElementCount === 1;
	return section;
}

export function openPersonnelPanel(): void {
	const dialog = document.querySelector<HTMLDialogElement>("#personnel-panel");
	const content = dialog?.querySelector(".operations-content");
	if (!dialog || !content) return;
	const vacancies = getVacancies();
	content.replaceChildren(...vacancies.map(vacancyRow));
	if (!vacancies.length) content.textContent = "No open vacancies.";
	content.append(renderInstructorBillets());
	if (state.lostShips.length) content.prepend(renderIncidents());
	if (!dialog.open) dialog.show();
}
