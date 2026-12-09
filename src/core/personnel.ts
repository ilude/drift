import { findResearch, RESEARCH_CATEGORIES } from "../data/research";
import { getHarshTraining } from "../math/site";
import type {
	AcademyTrack,
	AdministratorState,
	ColonyState,
	OfficerSkills,
	OfficerState,
	PersonnelState,
	ScientistState,
	ShipEntry,
} from "../types";
import { findShip, listShips, listShipsAtBody } from "./entities";
import { getGovernor } from "./governor";
import { addCoalescedNotification } from "./notifications";
import { resolveOperationalProfile, resolveShipSensorLevel } from "./ship-utils";
import { getColonyHabitability } from "./site-profiles";
import { PERSONNEL_HISTORY_LIMIT, state } from "./state";

export const ACADEMY_TRACKS = ["science", "naval", "administration"] as const;
export const ACADEMY_TRACK_LABELS: Record<AcademyTrack, string> = {
	science: "Science → Scientists",
	naval: "Naval → Ship & Fleet Officers",
	administration: "Administration → Colony Governors",
};
const ACADEMY_BASE_RATE = 0.001;
const MAX_SCIENTIST_LABS = 8;

const SCIENTIST_NAMES = [
	"John Doe",
	"Maya Ivanova",
	"Victor Hale",
	"Elena Park",
	"Darius Quinn",
	"Rina Solberg",
	"Anika Rao",
	"Thomas Vale",
	"Nadia Ilyin",
	"Sara Kincaid",
	"Haruto Sato",
	"Milo Graves",
];
const OFFICER_NAMES = [
	"Avery Chen",
	"Leila Okafor",
	"Mateo Reyes",
	"Ren Ito",
	"Inez Haddad",
	"Samir Marin",
];
const ADMIN_NAMES = ["Priya Desai", "Amara Kwon", "Lucia Moreau", "Tariq Rossi"];

type Person = ScientistState | OfficerState | AdministratorState;

function random(): number {
	if (!state.masterRng) return 0.5;
	state.personnelRngDraws++;
	return state.masterRng();
}

function createPerson(
	kind: "scientist" | "officer" | "administrator",
	bodyName: string,
	names: readonly string[],
	traits: string[],
): PersonnelState {
	const index = state.idCounters[kind]++;
	const cycle = Math.floor(index / names.length);
	return {
		id: `${kind}-${index}`,
		name: `${names[index % names.length]}${cycle > 0 ? ` ${cycle + 1}` : ""}`,
		colonyBodyName: bodyName,
		traits,
		experience: 0,
		graduatedDay: state.simTime.days,
		history: [],
	};
}

export function recordPersonnelHistory(person: PersonnelState, text: string): void {
	person.history.push({ day: state.simTime.days, text });
	if (person.history.length > PERSONNEL_HISTORY_LIMIT)
		person.history.splice(0, person.history.length - PERSONNEL_HISTORY_LIMIT);
}

function startingSkill(schoolBonus: number): number {
	return Math.min(0.5, (0.05 + random() * 0.15) * (1 + schoolBonus));
}

function createScientist(bodyName: string, schoolBonus: number, starter = false): ScientistState {
	const category = Math.floor(random() * RESEARCH_CATEGORIES.length);
	const primaryCategory = RESEARCH_CATEGORIES[category];
	const secondaryCategory =
		RESEARCH_CATEGORIES[
			(category + 1 + Math.floor(random() * (RESEARCH_CATEGORIES.length - 1))) %
				RESEARCH_CATEGORIES.length
		];
	const baseAdminCap = starter ? 1 + Math.floor(random() * 5) : 1;
	const scientist: ScientistState = {
		...createPerson("scientist", bodyName, SCIENTIST_NAMES, ["Specialist"]),
		primaryCategory,
		secondaryCategory,
		activeProjectTechId: null,
		projectQueue: [],
		assignedLabs: 0,
		baseAdminCap,
		adminCap: baseAdminCap,
		categoryBonuses: {
			[primaryCategory]: starter ? 0.15 + random() * 0.35 : startingSkill(schoolBonus),
			[secondaryCategory]: starter ? 0.05 + random() * 0.2 : startingSkill(schoolBonus) / 2,
		},
		completedProjects: [],
		experienceByCategory: {},
	};
	state.scientists.set(scientist.id, scientist);
	return scientist;
}

export function recordService(
	person: PersonnelState,
	event: string,
	shipName?: string,
	day = state.simTime.days,
): void {
	person.serviceRecord = [...(person.serviceRecord ?? []).slice(-19), { day, event, shipName }];
}

export function grantTrait(person: PersonnelState, trait: string): void {
	if (!person.traits.includes(trait)) person.traits.push(trait);
}

export function getOfficerCautionLabel(caution: number): string {
	return caution >= 0.6 ? "Cautious" : caution <= 0.35 ? "Bold" : "Measured";
}

function createOfficer(bodyName: string, schoolBonus: number): OfficerState {
	const caution = random();
	const initiative = random();
	const officer: OfficerState = {
		...createPerson("officer", bodyName, OFFICER_NAMES, [getOfficerCautionLabel(caution)]),
		rank: "lieutenant",
		caution,
		initiative,
		skills: {
			navigation: startingSkill(schoolBonus),
			survey: startingSkill(schoolBonus),
			engineering: startingSkill(schoolBonus),
			leadership: startingSkill(schoolBonus),
		},
		assignment: null,
	};
	state.officers.set(officer.id, officer);
	return officer;
}

export function createRelicPilot(bodyName: string): OfficerState {
	const officer = createOfficer(bodyName, 0.5);
	officer.name = "Relic Pilot";
	officer.rank = "captain";
	officer.colonyBodyName = null;
	officer.stranded = true;
	return officer;
}

export function graduateCharterCommodore(bodyName: string): OfficerState {
	const officer = createOfficer(bodyName, 1);
	officer.rank = "captain";
	officer.experience = 30;
	promoteToCommodore(officer);
	recordPersonnelHistory(officer, "Graduated under the Frontier Charter");
	return officer;
}

function createAdministrator(bodyName: string, schoolBonus: number): AdministratorState {
	const administrator: AdministratorState = {
		...createPerson("administrator", bodyName, ADMIN_NAMES, ["Organizer"]),
		skills: {
			construction: startingSkill(schoolBonus),
			logistics: startingSkill(schoolBonus),
			science: startingSkill(schoolBonus),
		},
		assignment: null,
	};
	state.administrators.set(administrator.id, administrator);
	return administrator;
}

export function seedPersonnel(
	bodyName: string,
	scientistCount: number,
	includeCommandStaff: boolean,
): void {
	for (let i = 0; i < scientistCount; i++) createScientist(bodyName, 0, true);
	if (includeCommandStaff) seedCommandStaff(bodyName, true, true);
}

export function seedCommandStaff(
	bodyName: string,
	officers: boolean,
	administrator: boolean,
): void {
	const veterans: Pick<
		OfficerState,
		"rank" | "experience" | "caution" | "initiative" | "skills" | "traits"
	>[] = [
		{
			rank: "commodore",
			experience: 40,
			caution: 0.63,
			initiative: 0.55,
			skills: { navigation: 0.1, survey: 0.08, engineering: 0.12, leadership: 0.28 },
			traits: ["Cautious", "Veteran"],
		},
		{
			rank: "captain",
			experience: 8,
			caution: 0.25,
			initiative: 0.8,
			skills: { navigation: 0.1, survey: 0.16, engineering: 0.05, leadership: 0.06 },
			traits: ["Bold", "Pathfinder"],
		},
		{
			rank: "captain",
			experience: 10,
			caution: 0.76,
			initiative: 0.32,
			skills: { navigation: 0.2, survey: 0.04, engineering: 0.24, leadership: 0.1 },
			traits: ["Cautious", "Mechanic"],
		},
	];
	if (officers) for (const veteran of veterans) Object.assign(createOfficer(bodyName, 0), veteran);
	if (administrator) createAdministrator(bodyName, 0);
}

export function setAcademyTrack(colony: ColonyState, track: AcademyTrack): void {
	if (colony.installations.academy <= 0 || colony.academyTrack === track) return;
	colony.academyTrack = track;
	colony.academyProgress = 0;
}

export function computeAcademyProgress(
	academyCount: number,
	trainingQuality: number,
	simDtDays: number,
): number {
	return (ACADEMY_BASE_RATE * academyCount * trainingQuality * simDtDays) / state.trainingMultiplier;
}

export const INSTRUCTOR_FOCUS = ["navigation", "survey", "engineering", "leadership"] as const;

export function getAcademyInstructor(colony: ColonyState): OfficerState | undefined {
	const officer = state.officers.get(colony.instructorId ?? "");
	return officer &&
		!officer.deceased &&
		officer.colonyBodyName === colony.bodyName &&
		officer.assignment?.kind === "academy" &&
		officer.assignment.bodyName === colony.bodyName
		? officer
		: undefined;
}

export function getAcademyInstructorCandidates(colony: ColonyState): OfficerState[] {
	return [...state.officers.values()].filter(
		(officer) =>
			!officer.deceased && !officer.assignment && officer.colonyBodyName === colony.bodyName,
	);
}

export function getInstructorFocus(officer: OfficerState): keyof OfficerSkills {
	return INSTRUCTOR_FOCUS.reduce((best, skill) =>
		officer.skills[skill] > officer.skills[best] ? skill : best,
	);
}

export function getInstructorSkillBonus(officer: OfficerState, focus: keyof OfficerSkills): number {
	return Math.min(0.5, Math.max(0, officer.skills[focus])) * 0.3;
}

export function assignAcademyInstructor(
	colony: ColonyState,
	officerId: string | null,
	focus?: keyof OfficerSkills,
): boolean {
	if (state.colonies.get(colony.bodyName) !== colony) return false;
	const previous = getAcademyInstructor(colony);
	const next =
		officerId &&
		(previous?.id === officerId
			? previous
			: getAcademyInstructorCandidates(colony).find((officer) => officer.id === officerId));
	if (officerId !== null && (!next || !colony.installations.academy)) return false;
	if (previous && previous !== next) {
		previous.assignment = null;
		recordPersonnelHistory(previous, `Relieved as academy instructor at ${colony.bodyName}`);
	}
	colony.instructorId = next ? next.id : null;
	colony.instructorFocus = next
		? (focus ?? (previous === next ? colony.instructorFocus : null) ?? getInstructorFocus(next))
		: null;
	if (next && next !== previous) {
		next.assignment = { kind: "academy", bodyName: colony.bodyName };
		recordPersonnelHistory(next, `Assigned as academy instructor at ${colony.bodyName}`);
	}
	return true;
}

function applyGraduateBonuses(graduate: Person, colony: ColonyState, harshSkill: number): void {
	if (harshSkill > 0) {
		graduate.traits.push("Hardened");
		const skills = "skills" in graduate ? graduate.skills : graduate.categoryBonuses;
		for (const [key, current] of Object.entries(skills))
			Object.assign(skills, { [key]: Math.min(0.5, current + harshSkill) });
	}
	if (!("rank" in graduate)) return;
	const instructor = getAcademyInstructor(colony);
	if (!instructor) return;
	const focus = colony.instructorFocus ?? getInstructorFocus(instructor);
	graduate.skills[focus] = Math.min(
		0.5,
		graduate.skills[focus] + getInstructorSkillBonus(instructor, focus),
	);
	recordPersonnelHistory(graduate, `Trained under ${instructor.name} (${focus})`);
}

export function tickAcademyTraining(
	colony: ColonyState,
	simDtDays: number,
	trainingQuality: number,
	schoolBonus: number,
): void {
	const harsh = getHarshTraining(getColonyHabitability(colony));
	colony.academyProgress += computeAcademyProgress(
		colony.installations.academy,
		trainingQuality * harsh.rate,
		simDtDays,
	);
	while (colony.academyProgress >= 1) {
		colony.academyProgress -= 1;
		const track = colony.academyTrack;
		const graduate =
			track === "naval"
				? createOfficer(colony.bodyName, schoolBonus)
				: track === "administration"
					? createAdministrator(colony.bodyName, schoolBonus)
					: createScientist(colony.bodyName, schoolBonus);
		recordPersonnelHistory(
			graduate,
			`Graduated from the ${colony.name} academy (${ACADEMY_TRACK_LABELS[track]})`,
		);
		applyGraduateBonuses(graduate, colony, harsh.skill);
		const role =
			track === "naval" ? "naval officer" : track === "administration" ? "administrator" : "scientist";
		addCoalescedNotification(
			track === "science" ? "scientist-graduated" : "personnel-graduated",
			`New ${role} graduated at ${colony.name}`,
			{ bodyName: colony.bodyName, cause: track },
			60_000,
		);
	}
}

export function recordResearchCompletion(
	scientist: ScientistState,
	techId: string,
	title: string,
): void {
	scientist.completedProjects.push(techId);
	scientist.adminCap = Math.min(
		MAX_SCIENTIST_LABS,
		scientist.baseAdminCap + Math.floor(scientist.completedProjects.length / 3),
	);
	recordPersonnelHistory(scientist, `Completed ${title}`);
}

export function recordOfficerService(officer: OfficerState): void {
	officer.experience++;
	if (officer.rank === "lieutenant" && officer.experience >= 5) {
		officer.rank = "captain";
		recordPersonnelHistory(officer, "Promoted to captain");
	}
	promoteToCommodore(officer);
}

export function promoteToCommodore(officer: OfficerState): boolean {
	if (officer.rank !== "captain" || officer.experience < 30) return false;
	officer.rank = "commodore";
	recordPersonnelHistory(officer, "Promoted to commodore");
	return true;
}

export function getPersonnelAtColony(bodyName: string) {
	return {
		scientists: getScientistsAtColony(bodyName),
		officers: [...state.officers.values()].filter((person) => person.colonyBodyName === bodyName),
		administrators: [...state.administrators.values()].filter(
			(person) => person.colonyBodyName === bodyName,
		),
	};
}

export function getScientistsAtColony(bodyName: string): ScientistState[] {
	return [...state.scientists.values()].filter(
		(person) => !person.deceased && person.colonyBodyName === bodyName,
	);
}

function remainingResearchLabs(colony: ColonyState): number {
	const used = getScientistsAtColony(colony.bodyName).reduce(
		(sum, person) => sum + person.assignedLabs,
		0,
	);
	return colony.installations.lab - used;
}

export function getFreeResearchLabs(colony: ColonyState): number {
	return Math.max(0, remainingResearchLabs(colony));
}

export function canAssignLabs(scientist: ScientistState, requestedLabs: number): boolean {
	const colony = scientist.colonyBodyName && state.colonies.get(scientist.colonyBodyName);
	if (
		!colony ||
		!Number.isSafeInteger(requestedLabs) ||
		requestedLabs < 0 ||
		requestedLabs > Math.min(scientist.adminCap, MAX_SCIENTIST_LABS)
	)
		return false;
	return requestedLabs <= remainingResearchLabs(colony) + scientist.assignedLabs;
}

export function setScientistLabs(scientistId: string, requestedLabs: number): boolean {
	const scientist = state.scientists.get(scientistId);
	if (!scientist || !canAssignLabs(scientist, requestedLabs)) return false;
	scientist.assignedLabs = requestedLabs;
	const project = state.researchProjects.get(scientist.activeProjectTechId ?? "");
	if (project) project.assignedLabs = requestedLabs;
	return true;
}

export function getPersonnelPort(ship: ShipEntry): string | null {
	const station = ship.stationTarget ?? ship.hostPlanetName;
	return !ship.status &&
		ship.maintenance.hullIntegrity > 0 &&
		ship.shipState === "orbiting" &&
		state.colonies.has(station)
		? station
		: null;
}

function isPopulatedPort(bodyName: string): boolean {
	return (state.colonies.get(bodyName)?.population ?? 0) > 0;
}

export function getPersonnelDestinations(origin: string): ColonyState[] {
	return [...state.colonies.values()].filter(
		(colony) => colony.bodyName !== origin && isPopulatedPort(colony.bodyName),
	);
}

export function canReassignCommand(officer: OfficerState, port: string): boolean {
	const assignment = officer.assignment;
	if (!assignment) return true;
	if (assignment.kind === "ship") {
		const [origin] = findShip(assignment.shipName);
		return !!origin && origin.captainId === officer.id && getPersonnelPort(origin) === port;
	}
	if (assignment.kind !== "fleet") return false;
	const fleet = state.fleets.get(assignment.fleetId);
	const [flagship] = fleet?.flagshipName ? findShip(fleet.flagshipName) : [null];
	return !!flagship && fleet?.captainId === officer.id && getPersonnelPort(flagship) === port;
}

function canHaveCaptain(ship: ShipEntry): boolean {
	return ship.crew.count !== 0 && !resolveOperationalProfile(ship)?.positronicBridge;
}

export function getCaptainCandidates(ship: ShipEntry, allowReassignment = false): OfficerState[] {
	if (!canHaveCaptain(ship)) return [];
	const port = getPersonnelPort(ship);
	if (!port) return [];
	const design = ship.designId ? state.shipDesigns.get(ship.designId) : undefined;
	const surveyWeight = resolveShipSensorLevel(ship) > 0 ? 3 : 0;
	const navigationWeight = (design?.cargoCapacityKg ?? 0) > 0 ? 3 : 1.5;
	const score = ({ skills, experience }: OfficerState) =>
		skills.survey * surveyWeight +
		skills.navigation * navigationWeight +
		skills.engineering +
		skills.leadership +
		Math.min(30, experience) / 300;
	return [...state.officers.values()]
		.filter(
			(person) =>
				!person.deceased &&
				!person.stranded &&
				(person.groundedUntilDay ?? 0) <= state.simTime.days &&
				person.colonyBodyName === port &&
				(!person.assignment ||
					(allowReassignment && person.id !== ship.captainId && canReassignCommand(person, port))),
		)
		.sort((a, b) => score(b) - score(a) || a.id.localeCompare(b.id));
}

export function getAutoFillCaptain(ship: ShipEntry): OfficerState | undefined {
	const candidates = getCaptainCandidates(ship);
	return candidates.find((person) => person.rank !== "commodore") ?? candidates[0];
}

const SKILL_LABELS = {
	navigation: "Nav",
	survey: "Survey",
	engineering: "Engineering",
	leadership: "Leadership",
	construction: "Construction",
	logistics: "Logistics",
	science: "Science",
};

export function describeCommandCandidate(person: OfficerState | AdministratorState): string {
	const topSkills = Object.entries(person.skills)
		.sort(([, a], [, b]) => b - a)
		.slice(0, 2)
		.map(
			([skill, value]) =>
				`${SKILL_LABELS[skill as keyof typeof SKILL_LABELS]} +${Math.round(value * 100)}%`,
		)
		.join(", ");
	const rank =
		"rank" in person
			? { lieutenant: "Lt", captain: "Capt", commodore: "Commodore" }[person.rank]
			: "Administrator";
	const traits =
		"caution" in person
			? [
					getOfficerCautionLabel(person.caution),
					...person.traits.filter((trait) => !["Cautious", "Measured", "Bold"].includes(trait)),
				].join(", ")
			: person.traits.join(", ");
	return `${person.name} · ${rank} · ${topSkills}${traits ? ` · ${traits}` : ""}`;
}

export function describePersonnelDuty(person: Person): string {
	if ("activeProjectTechId" in person) {
		if (person.activeProjectTechId) {
			const name = findResearch(person.activeProjectTechId)?.name ?? person.activeProjectTechId;
			return `Boarding pauses ${name} and frees ${person.assignedLabs} lab(s)`;
		}
		if (person.assignedLabs) return `Boarding frees ${person.assignedLabs} lab(s)`;
		if (person.projectQueue.length) return "Queued projects wait until reassigned to labs";
		return "Idle";
	}
	const assignment = person.assignment;
	switch (assignment?.kind) {
		case "academy":
			return `Instructor at ${assignment.bodyName} (boarding vacates billet)`;
		case "colony":
			return `Governor of ${assignment.bodyName} (boarding unassigns)`;
		case "ship":
			return `Captain of ${assignment.shipName} (boarding unassigns)`;
		case "fleet": {
			const fleet = state.fleets.get(assignment.fleetId);
			return `Fleet Captain${fleet ? ` of ${fleet.name}` : ""} (boarding unassigns)`;
		}
		default:
			return "Idle";
	}
}

export function describeCommandOrigin(officer: OfficerState): string {
	const assignment = officer.assignment;
	if (assignment?.kind === "ship")
		return `Reassigns from ${assignment.shipName}; it loses its captain`;
	if (assignment?.kind === "fleet") {
		const fleet = state.fleets.get(assignment.fleetId);
		return `Reassigns from ${fleet?.name ?? "fleet command"}; its fleet bonuses are lost`;
	}
	return `From the idle roster at ${officer.colonyBodyName ?? "port"}`;
}

export function releaseCommandForReassignment(officer: OfficerState, port: string): boolean {
	if (!canReassignCommand(officer, port)) return false;
	const assignment = officer.assignment;
	if (assignment?.kind === "ship") {
		const [origin] = findShip(assignment.shipName);
		return !!origin && assignCaptain(origin, null);
	}
	if (assignment?.kind === "fleet") {
		const fleet = state.fleets.get(assignment.fleetId);
		if (!fleet) return false;
		fleet.captainId = null;
		officer.assignment = null;
		recordPersonnelHistory(officer, `Relieved of command of ${fleet.name}`);
	}
	return true;
}

/** Clearing or changing captains is only possible at a colony. */
export function assignCaptain(
	ship: ShipEntry,
	officerId: string | null,
	allowReassignment = false,
): boolean {
	const port = getPersonnelPort(ship);
	if (!port || ship.maintenance.hullIntegrity <= 0) return false;
	if (officerId === ship.captainId) return true;
	const next = officerId === null ? undefined : state.officers.get(officerId);
	if (
		officerId !== null &&
		(!canHaveCaptain(ship) ||
			!next ||
			next.deceased ||
			next.stranded ||
			(next.groundedUntilDay ?? 0) > state.simTime.days ||
			next.colonyBodyName !== port ||
			(next.assignment && (!allowReassignment || !releaseCommandForReassignment(next, port))))
	)
		return false;
	const previous = state.officers.get(ship.captainId ?? "");
	if (previous?.assignment?.kind === "ship" && previous.assignment.shipName === ship.data.name) {
		previous.assignment = null;
		recordPersonnelHistory(previous, `Relieved of command of ${ship.data.name}`);
	}
	ship.captainId = next?.id ?? null;
	ship.surveyPlan = null;
	if (next) {
		next.assignment = { kind: "ship", shipName: ship.data.name };
		recordPersonnelHistory(next, `Assigned to command ${ship.data.name}`);
	}
	return true;
}

export function getColonyAdministrator(bodyName: string): AdministratorState | undefined {
	const colony = state.colonies.get(bodyName);
	return colony ? getGovernor(colony, state) : undefined;
}

export function getAdministratorCandidates(bodyName: string): AdministratorState[] {
	const score = ({ skills }: AdministratorState) =>
		skills.construction + skills.logistics + skills.science;
	return [...state.administrators.values()]
		.filter((person) => !person.deceased && person.colonyBodyName === bodyName && !person.assignment)
		.sort((a, b) => score(b) - score(a) || a.id.localeCompare(b.id));
}

export function assignAdministrator(bodyName: string, administratorId: string | null): boolean {
	const colony = state.colonies.get(bodyName);
	if (!colony) return false;
	const previous = getGovernor(colony, state);
	if ((colony.governorId ?? null) === administratorId) return administratorId === null || !!previous;
	const next = administratorId === null ? undefined : state.administrators.get(administratorId);
	if (
		administratorId !== null &&
		(colony.population <= 0 ||
			!next ||
			next.deceased ||
			next.assignment ||
			next.colonyBodyName !== bodyName)
	)
		return false;
	if (previous) {
		previous.assignment = null;
		recordPersonnelHistory(previous, `Relieved as Governor of ${bodyName}`);
	}
	colony.governorId = next?.id ?? null;
	if (next) {
		next.assignment = { kind: "colony", bodyName };
		recordPersonnelHistory(next, `Assigned as Governor of ${bodyName}`);
	}
	return true;
}

export function getPersonnelVacancies() {
	return {
		ships: listShips().filter(
			(ship) => !ship.captainId && ship.maintenance.hullIntegrity > 0 && canHaveCaptain(ship),
		),
		colonies: [...state.colonies.values()].filter(
			(colony) => colony.population > 0 && !getGovernor(colony, state),
		),
		fleets: [...state.fleets.values()].filter((fleet) => !fleet.captainId),
	};
}

export function getDeadheadBerths(ship: ShipEntry): number {
	const design = state.shipDesigns.get(ship.designId ?? "");
	return design
		? Math.max(0, design.crewCapacity - design.crewRequired - ship.passengers.length)
		: 0;
}

export function getPersonnelTransports(bodyName: string): ShipEntry[] {
	return listShipsAtBody(bodyName).filter(
		(ship) =>
			getPersonnelPort(ship) === bodyName &&
			ship.maintenance.hullIntegrity > 0 &&
			getDeadheadBerths(ship) > 0,
	);
}

export function findPerson(personId: string): Person | undefined {
	return (
		state.scientists.get(personId) ??
		state.officers.get(personId) ??
		state.administrators.get(personId)
	);
}

function releaseAssignment(person: Person): boolean {
	if ("assignedLabs" in person) {
		for (const project of state.researchProjects.values()) {
			if (project.leadScientistId !== person.id) continue;
			project.paused = true;
			project.leadScientistId = null;
			project.assignedLabs = 0;
			delete project.resumeLabs;
		}
		person.assignedLabs = 0;
		person.activeProjectTechId = null;
	} else if (person.assignment?.kind === "ship") {
		const [ship] = findShip(person.assignment.shipName);
		return !!ship && ship.captainId === person.id && assignCaptain(ship, null);
	} else if (person.assignment?.kind === "colony") {
		return assignAdministrator(person.assignment.bodyName, null);
	} else if (person.assignment?.kind === "academy") {
		const colony = state.colonies.get(person.assignment.bodyName);
		return !!colony && colony.instructorId === person.id && assignAcademyInstructor(colony, null);
	} else if ("rank" in person && person.assignment?.kind === "fleet") {
		return !!person.colonyBodyName && releaseCommandForReassignment(person, person.colonyBodyName);
	}
	return true;
}

/** Board now; the player still sets the ship's route. Disembarkation is arrival-driven. */
export function boardPersonnel(
	personId: string,
	ship: ShipEntry,
	destinationBodyName: string,
): boolean {
	const person = findPerson(personId);
	const port = getPersonnelPort(ship);
	if (
		!person ||
		person.deceased ||
		person.stranded ||
		!port ||
		person.colonyBodyName !== port ||
		destinationBodyName === port ||
		!isPopulatedPort(destinationBodyName) ||
		ship.maintenance.hullIntegrity <= 0 ||
		getDeadheadBerths(ship) <= 0 ||
		!releaseAssignment(person)
	)
		return false;
	ship.passengers.push({ personId, destinationBodyName });
	person.colonyBodyName = null;
	recordPersonnelHistory(person, `Boarded ${ship.data.name} for ${destinationBodyName}`);
	return true;
}

function finishRescue(person: Person, ship: ShipEntry, wreckName: string): void {
	delete person.stranded;
	grantTrait(person, "Survivor");
	recordService(person, `Rescued from ${wreckName} by ${ship.data.name}`, ship.data.name);
}

function recordCasualty(
	person: Person,
	ship: ShipEntry,
	location: string,
	rescuePort: string | null,
	rescuedFrom?: string,
): void {
	person.colonyBodyName = rescuePort;
	if (rescuePort && rescuedFrom) finishRescue(person, ship, rescuedFrom);
	else if (rescuePort) recordService(person, `Rescued at ${rescuePort}`, ship.data.name);
	else {
		delete person.stranded;
		person.deceased = true;
		recordService(person, `Died at ${location}`, ship.data.name);
	}
}

/** Resolve the roster before clearing the ship. Only a remote orbital loss leaves survivors in a wreck. */
export function recordShipLossPersonnel(
	ship: ShipEntry,
	location: string,
	rescuePort: string | null,
	wreck?: import("./wrecks").WreckState,
) {
	const captain = state.officers.get(ship.captainId ?? "");
	const passengers = new Map(
		(ship.passengers ?? []).map((passenger) => [passenger.personId, passenger]),
	);
	const roster = new Set(passengers.keys());
	if (captain) roster.add(captain.id);
	for (const id of roster) {
		const person = findPerson(id);
		if (!person || person.deceased) continue;
		if (wreck) {
			person.colonyBodyName = null;
			person.stranded = true;
			wreck.strandedPersonIds.push(id);
			recordService(person, `Stranded in ${wreck.name} at ${location}`, ship.data.name);
		} else recordCasualty(person, ship, location, rescuePort, passengers.get(id)?.rescuedFrom);
	}
	if (captain?.assignment?.kind === "ship") captain.assignment = null;
	ship.captainId = null;
	ship.passengers = [];
	return {
		captainName: captain?.name ?? null,
		passengerNames: [...passengers.keys()].flatMap((id) => findPerson(id)?.name ?? []),
	};
}

export function updateCaptainLocation(ship: ShipEntry): void {
	const captain = state.officers.get(ship.captainId ?? "");
	if (captain?.assignment?.kind === "ship" && captain.assignment.shipName === ship.data.name) {
		captain.colonyBodyName = getPersonnelPort(ship);
	}
}

export function disembarkArrivingPersonnel(ship: ShipEntry, arrivalTarget: string): void {
	updateCaptainLocation(ship);
	if (
		!isPopulatedPort(arrivalTarget) ||
		getPersonnelPort(ship) !== arrivalTarget ||
		!ship.passengers?.length
	)
		return;
	ship.passengers = ship.passengers.filter((passenger) => {
		if (!passenger.rescuedFrom && passenger.destinationBodyName !== arrivalTarget) return true;
		const person = findPerson(passenger.personId);
		if (person && !person.deceased) {
			person.colonyBodyName = arrivalTarget;
			if (passenger.rescuedFrom) finishRescue(person, ship, passenger.rescuedFrom);
			recordPersonnelHistory(person, `Disembarked at ${arrivalTarget} from ${ship.data.name}`);
		}
		return false;
	});
}
