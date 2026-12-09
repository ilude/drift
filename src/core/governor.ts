import type { AppState, ColonyInstallationId, ColonyState, GovernorPolicy } from "../types";
import {
	type ColonyEnvironment,
	canAffordConstruction,
	computeColonySupplies,
	computeColonyWorkforce,
	INSTALLATION_KEYS,
	INSTALLATION_WORKERS,
} from "./colony-economy";

export const GOVERNOR_REVIEW_DAYS = 20;
export const GOVERNOR_LOG_LIMIT = 8;

export function defaultGovernorPolicy(): GovernorPolicy {
	return {
		enabled: false,
		domains: { construction: false, mining: false, infrastructure: false, education: false },
		allocationCapPct: 30,
		lastReviewDay: -GOVERNOR_REVIEW_DAYS,
		log: [],
	};
}

type GovernorContext = Pick<
	AppState,
	"administrators" | "scientists" | "supplyMultiplier" | "homeworldBodyName"
>;

export function getGovernor(colony: ColonyState, game: Pick<AppState, "administrators">) {
	const person = game.administrators.get(colony.governorId ?? "");
	return !person?.deceased &&
		person?.assignment?.bodyName === colony.bodyName &&
		person.colonyBodyName === colony.bodyName
		? person
		: undefined;
}

export function getGovernorBonuses(colony: ColonyState, game: Pick<AppState, "administrators">) {
	const skills = getGovernor(colony, game)?.skills;
	const bonus = (skill = 0) => Math.min(0.25, Math.max(0, skill));
	return {
		construction: bonus(skills?.construction),
		logistics: bonus(skills?.logistics),
		science: bonus(skills?.science),
	};
}

export function mitigateSiteSurcharge(penalty: number, skill = 0, hardened = false): number {
	const mitigation = Math.min(0.5, 2 * Math.max(0, skill) + (hardened ? 0.1 : 0));
	return 1 + (penalty - 1) * (1 - mitigation);
}

interface GovernorDecision {
	installationType: ColonyInstallationId;
	quantity: number;
	allocationPct: number;
	reason: string;
}

type Proposal = [ColonyInstallationId, string];

function miningProposal(colony: ColonyState): Proposal | null {
	const { stockpile, installations } = colony;
	if (
		stockpile.fuelKg < 25_000 &&
		!installations.fuelRefinery &&
		(stockpile.resources.methane ?? 0) >= 400
	)
		return ["fuel-refinery", "Fuel reserves are low and the colony has methane to refine."];
	if (
		installations.mine > 0 &&
		installations.mine < installations.constructionFactory &&
		(stockpile.resources.iron ?? 0) < 1_000
	)
		return ["mine", "Iron reserves are low and mines trail factory capacity."];
	return null;
}

function infrastructureProposal(
	colony: ColonyState,
	unassigned: number,
	freeLabs: number,
): Proposal | null {
	const { installations, stockpile } = colony;
	if (stockpile.fuelKg > 0 && !installations.fuelDepot)
		return ["fuel-depot", "The colony has fuel but no dedicated refueling facilities."];
	if (!installations.repairYard && installations.shipyard > 0)
		return ["repair-yard", "The shipyard has no dedicated repair facilities."];
	if (freeLabs <= 0 && unassigned > 0)
		return [
			"research-lab",
			"Local scientists are waiting for lab space; no research orders will change.",
		];
	return null;
}

function educationProposal(
	colony: ColonyState,
	supplyDays: number,
	unassigned: number,
	freeLabs: number,
): Proposal | null {
	if (supplyDays < 90) return null;
	const { academy, school } = colony.installations;
	if (!academy && (school || (freeLabs > 0 && unassigned === 0)))
		return [
			"academy",
			"The colony can support an academy and lacks a local officer and scientist training program.",
		];
	if (academy && !school)
		return ["school", "The academy lacks a school to improve graduation speed and starting skills."];
	return null;
}

function constructionProposal(colony: ColonyState): Proposal | null {
	const queuedPct = [...colony.constructionProjects, ...colony.productionProjects]
		.filter((project) => !project.paused)
		.reduce((total, project) => total + project.allocationPct, 0);
	return queuedPct >= 90 && colony.installations.constructionFactory < 6
		? ["construction-factory", "Existing player jobs request at least 90% of industry capacity."]
		: null;
}

function getGovernorProposals(
	colony: ColonyState,
	game: GovernorContext,
	environment: ColonyEnvironment,
) {
	const { domains } = colony.governorPolicy;
	const scientists = [...game.scientists.values()].filter(
		(person) => person.colonyBodyName === colony.bodyName,
	);
	const freeLabs =
		colony.installations.lab - scientists.reduce((sum, person) => sum + person.assignedLabs, 0);
	const unassigned = scientists.filter((person) => !person.assignedLabs).length;
	const { runway: supplyDays } = computeColonySupplies(colony, game.supplyMultiplier, environment);
	return [
		domains.mining && miningProposal(colony),
		domains.infrastructure && infrastructureProposal(colony, unassigned, freeLabs),
		domains.education && educationProposal(colony, supplyDays, unassigned, freeLabs),
		domains.construction && constructionProposal(colony),
	].filter((proposal): proposal is Proposal => !!proposal);
}

function governorPolicyBlock(colony: ColonyState, game: GovernorContext, allocationPct: number) {
	if (!getGovernor(colony, game)) return "Appoint a Governor to preview Auto-Build.";
	if (!Object.values(colony.governorPolicy.domains).some(Boolean))
		return "Enable at least one Auto-Build domain.";
	if (!allocationPct) return "Set the factory output share above 0%.";
	if (!colony.installations.constructionFactory) return "This colony has no construction factories.";
	if (colony.constructionProjects.some((project) => project.owner === "governor"))
		return "A governor job is already in progress.";
	return null;
}

/** Pure dry run, intentionally independent of the enabled toggle and review timer. */
export function previewGovernorDecision(
	colony: ColonyState,
	game: GovernorContext,
	environment: ColonyEnvironment = { isHomeworld: colony.bodyName === game.homeworldBodyName },
): { decision: GovernorDecision | null; reason: string } {
	const allocationPct = Math.max(0, Math.min(100, colony.governorPolicy.allocationCapPct));
	const blocked = governorPolicyBlock(colony, game, allocationPct);
	if (blocked) return { decision: null, reason: blocked };
	const proposals = getGovernorProposals(colony, game, environment);
	const { availableWorkers, usedWorkers } = computeColonyWorkforce(colony, environment.habitability);
	for (const [installationType, reason] of proposals) {
		const workers = INSTALLATION_WORKERS[INSTALLATION_KEYS[installationType]];
		if (usedWorkers + workers > availableWorkers || !canAffordConstruction(colony, installationType))
			continue;
		if (colony.constructionProjects.some((project) => project.installationId === installationType))
			continue;
		return { decision: { installationType, quantity: 1, allocationPct, reason }, reason };
	}
	return {
		decision: null,
		reason: proposals.length
			? "Proposed jobs are already queued or need more workers or materials."
			: "No shortages in enabled domains.",
	};
}

export function governorDecide(
	colony: ColonyState,
	game: GovernorContext,
	environment?: ColonyEnvironment,
): GovernorDecision | null {
	return colony.governorPolicy.enabled
		? previewGovernorDecision(colony, game, environment).decision
		: null;
}

export function governorSkillFor(installation: ColonyInstallationId) {
	switch (installation) {
		case "school":
		case "academy":
		case "research-lab":
			return "science";
		case "fuel-refinery":
		case "fuel-depot":
		case "repair-yard":
		case "mine":
			return "logistics";
		default:
			return "construction";
	}
}
