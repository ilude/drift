import { getHarshTraining } from "../math/site";
import type {
	ColonyInstallationId,
	ColonyInstallations,
	ColonyState,
	ColonyWorkforce,
	MineralProject,
} from "../types";

const WORKFORCE_RATIO = 0.45;
const SCHOOL_SUPPLIES_PER_DAY = 25;
const SUPPLY_CONSUMPTION_RATE = 0.001;
const HOMEWORLD_CIVILIAN_AGRICULTURE = 4.999e9;
const HYDROPONICS_SUPPLIES_PER_DAY = 600;
export const SUPPLIES_KG_PER_UNIT = 0.2;
const SHIPYARD_RESOURCE_COST = { iron: 1000, copper: 300, aluminum: 200, silicon: 100 };

export interface ConstructionDefinition {
	id: ColonyInstallationId;
	name: string;
	bpCost: number;
	description: string;
	resourceCost?: Record<string, number>;
	prerequisiteTech?: string;
}

export const CONSTRUCTION_DEFS: ConstructionDefinition[] = [
	{
		id: "construction-factory",
		name: "Construction Factory",
		bpCost: 120,
		description: "Adds colony build capacity for new installations.",
		resourceCost: { iron: 500, copper: 150, aluminum: 100 },
	},
	{
		id: "mine",
		name: "Mine",
		bpCost: 80,
		description: "Extracts surveyed deposits into colony stockpiles.",
		resourceCost: { iron: 200, copper: 50 },
	},
	{
		id: "research-lab",
		name: "Research Lab",
		bpCost: 120,
		description: "Provides one local lab slot for a scientist-led research project.",
		resourceCost: { iron: 400, copper: 200, silicon: 100 },
	},
	{
		id: "repair-yard",
		name: "Repair Yard",
		bpCost: 90,
		description: "Improves overhaul and refit throughput for ships in port.",
		resourceCost: { iron: 350, copper: 100, aluminum: 100 },
	},
	{
		id: "fuel-depot",
		name: "Fuel Depot",
		bpCost: 70,
		description: "Improves refueling throughput and expands local fuel handling.",
		resourceCost: { iron: 300, copper: 100, aluminum: 50 },
	},
	{
		id: "school",
		name: "School",
		bpCost: 80,
		description:
			"Boosts Academy training speed and graduate skills with diminishing returns. Requires an Academy for the bonus. Uses 25 supplies/day.",
		resourceCost: { iron: 200, copper: 100, silicon: 50 },
	},
	{
		id: "academy",
		name: "Academy",
		bpCost: 100,
		description: "Trains scientists, naval officers or administrators on the selected track.",
		resourceCost: { iron: 300, copper: 100 },
	},
	{
		id: "storage",
		name: "Storage",
		bpCost: 60,
		description: "Increases stockpile capacity and logistics slack.",
		resourceCost: { iron: 150, aluminum: 50 },
	},
	{
		id: "shipyard",
		name: "Shipyard",
		bpCost: 180,
		description: "Builds ships from saved designs and adds capacity for naval training and refits.",
		resourceCost: SHIPYARD_RESOURCE_COST,
	},
	{
		id: "automated-mine",
		name: "Automated Mine",
		bpCost: 120,
		description: "Robotic mining installation. No workforce required.",
		resourceCost: { iron: 400, copper: 150, aluminum: 100, silicon: 50 },
	},
	{
		id: "mass-driver",
		name: "Mass Driver",
		bpCost: 200,
		description: "Electromagnetic launcher for shipping resources to other colonies.",
		resourceCost: { iron: 800, copper: 300, aluminum: 200, silicon: 150 },
	},
	{
		id: "hydroponics",
		name: "Hydroponics",
		bpCost: 80,
		description: "Produces 600 strategic supplies/day at full staffing.",
		resourceCost: { iron: 200, aluminum: 100, silicon: 50 },
		prerequisiteTech: "basic-hydroponics",
	},
	{
		id: "fuel-refinery",
		name: "Fuel Refinery",
		bpCost: 100,
		description: "Converts methane from stockpile into ship fuel.",
		resourceCost: { iron: 400, copper: 150, methane: 200 },
	},
];

export const INSTALLATION_KEYS: Record<ColonyInstallationId, keyof ColonyInstallations> = {
	"construction-factory": "constructionFactory",
	"repair-yard": "repairYard",
	"fuel-depot": "fuelDepot",
	mine: "mine",
	"research-lab": "lab",
	school: "school",
	academy: "academy",
	storage: "storage",
	shipyard: "shipyard",
	"automated-mine": "automatedMine",
	"mass-driver": "massDriver",
	"fuel-refinery": "fuelRefinery",
	hydroponics: "hydroponics",
};

export const INSTALLATION_WORKERS: Record<keyof ColonyInstallations, number> = {
	constructionFactory: 50_000,
	repairYard: 50_000,
	fuelDepot: 0,
	mine: 50_000,
	lab: 100_000,
	school: 25_000,
	academy: 50_000,
	storage: 0,
	shipyard: 25_000,
	automatedMine: 0,
	massDriver: 0,
	fuelRefinery: 50_000,
	hydroponics: 2_000,
};

export function normalizeInstallations(installations: ColonyInstallations): ColonyInstallations {
	const normalized = { ...installations };
	for (const key of Object.values(INSTALLATION_KEYS)) normalized[key] ??= 0;
	return normalized;
}

export function computeColonyWorkforce(
	colony: ColonyState,
	habitability = colony.habitability,
): ColonyWorkforce {
	const availableWorkers = Math.floor(colony.population * WORKFORCE_RATIO * habitability);
	const usedWorkers = Object.values(INSTALLATION_KEYS).reduce(
		(total, key) => total + (colony.installations[key] ?? 0) * INSTALLATION_WORKERS[key],
		0,
	);
	const staffingRatio =
		usedWorkers <= 0 ? 1 : Math.max(0, Math.min(1, availableWorkers / usedWorkers));
	return {
		totalPopulation: colony.population,
		workforceRatio: WORKFORCE_RATIO,
		habitability,
		availableWorkers,
		usedWorkers,
		staffingRatio,
	};
}

export function computeSupplyDrain(
	population: number,
	supplyMultiplier: number,
	simDtDays: number,
): number {
	return population * SUPPLY_CONSUMPTION_RATE * supplyMultiplier * simDtDays;
}

export interface ColonyEnvironment {
	habitability?: number;
	supplyUpkeep?: number;
	isHomeworld?: boolean;
}

export function getColonyDailySupplyDrain(
	colony: ColonyState,
	supplyMultiplier: number,
	{
		habitability = colony.habitability,
		supplyUpkeep = 1,
		isHomeworld = false,
	}: ColonyEnvironment = {},
): number {
	if (colony.population <= 0) return 0;
	const dependentPopulation = isHomeworld
		? Math.max(0, colony.population - HOMEWORLD_CIVILIAN_AGRICULTURE)
		: colony.population / Math.max(0.1, habitability);
	return (
		computeSupplyDrain(dependentPopulation, supplyMultiplier, 1) * supplyUpkeep +
		((colony.installations.school ?? 0) * SCHOOL_SUPPLIES_PER_DAY +
			(colony.installations.academy ?? 0) * getHarshTraining(habitability).extraSuppliesPerAcademy) *
			supplyMultiplier
	);
}

export function computeColonySupplies(
	colony: ColonyState,
	supplyMultiplier: number,
	environment: ColonyEnvironment = {},
) {
	const consumption = getColonyDailySupplyDrain(colony, supplyMultiplier, environment);
	// Production does not depend on reserve-based quality, so recovery is possible at zero stock.
	const production =
		(colony.installations.hydroponics ?? 0) *
		HYDROPONICS_SUPPLIES_PER_DAY *
		computeColonyWorkforce(colony, environment.habitability).staffingRatio;
	const net = production - consumption;
	const deficit = Math.max(0, -net);
	return {
		production,
		consumption,
		net,
		deficit,
		runway: deficit > 0 ? colony.stockpile.supplies / deficit : Infinity,
	};
}

export interface ProductionDefinition {
	id: string;
	name: string;
	bpCost: number;
	description: string;
	resourceCost: Record<string, number>;
	massKg: number;
	installation?: keyof ColonyInstallations;
	prerequisiteTech?: string;
}

export const PRODUCTION_DEFS: readonly ProductionDefinition[] = [
	{
		id: "flat-outpost-kit",
		name: "Outpost Kit",
		bpCost: 120,
		massKg: 2_000,
		description: "Founds an unmanned outpost with one storage installation.",
		resourceCost: { iron: 400, aluminum: 200, copper: 100 },
	},
	{
		id: "flat-habitat-pod",
		name: "Habitat Pod",
		bpCost: 150,
		massKg: 4_000,
		description:
			"Transfers 250,000 settlers + starter supplies to populate an outpost, unlocking staffed labs, yards, refineries, governors, and academies",
		resourceCost: { iron: 500, aluminum: 300, copper: 150 },
	},
	{
		id: "flat-hydroponics",
		name: "Hydroponics (flat-packed)",
		bpCost: 80,
		massKg: 500,
		description: "Produces strategic supplies at a staffed colony.",
		resourceCost: { iron: 200, aluminum: 100, silicon: 50 },
		installation: "hydroponics",
		prerequisiteTech: "basic-hydroponics",
	},
	{
		id: "flat-refinery",
		name: "Fuel Refinery (flat-packed)",
		bpCost: 100,
		massKg: 500,
		description: "Converts methane into ship fuel at a staffed colony.",
		resourceCost: { iron: 400, copper: 150, methane: 200 },
		installation: "fuelRefinery",
	},
	{
		id: "flat-mine",
		massKg: 500,
		installation: "automatedMine",
		name: "Automated Mine (flat-packed)",
		bpCost: 100,
		description: "Flat-packed automated mine for deployment at remote bodies.",
		resourceCost: { iron: 300, copper: 100, aluminum: 50 },
	},
	{
		id: "flat-mass-driver",
		massKg: 500,
		installation: "massDriver",
		name: "Mass Driver (flat-packed)",
		bpCost: 150,
		description: "Flat-packed mass driver for launching resources to other colonies.",
		resourceCost: { iron: 500, copper: 200, aluminum: 100, silicon: 50 },
	},
	{
		id: "flat-shipyard",
		name: "Shipyard (flat-packed)",
		bpCost: 180,
		massKg: 2000,
		installation: "shipyard",
		description: "Flat-packed shipyard for building ships at a staffed colony.",
		resourceCost: SHIPYARD_RESOURCE_COST,
	},
	{
		id: "flat-fuel-depot",
		massKg: 500,
		installation: "fuelDepot",
		name: "Fuel Depot (flat-packed)",
		bpCost: 80,
		description: "Flat-packed fuel depot for remote refueling.",
		resourceCost: { iron: 300, copper: 100, aluminum: 50 },
	},
];

export function getProductionDef(itemId: string): ProductionDefinition | undefined {
	const id = itemId === "flat-automated-mine" ? "flat-mine" : itemId;
	return PRODUCTION_DEFS.find((entry) => entry.id === id);
}

export function getConstructionDef(installationId: ColonyInstallationId): ConstructionDefinition {
	const def = CONSTRUCTION_DEFS.find((entry) => entry.id === installationId);
	if (!def) throw new Error(`Unknown construction installation: ${installationId}`);
	return def;
}

/** One project's material settlement and affordable work for this tick, without mutation. */
export function planMineralSpend(
	project: MineralProject,
	stock: Readonly<Record<string, number>>,
	allocatedBp: number,
) {
	const remaining = Math.max(0, project.totalBp - project.progressBp);
	const requestedBp = Math.min(remaining, allocatedBp);
	const bill = Object.entries(project.resourceCost).map(([id, total]) => {
		const perBp = project.totalBp > 0 ? total / project.totalBp : 0;
		const due = remaining === 0 ? total : perBp * project.progressBp;
		const debt = Math.max(0, due - (project.consumed[id] ?? 0));
		return { id, perBp, debt, total, available: Math.max(0, stock[id] ?? 0) };
	});
	let debtFraction = 1;
	let bp = requestedBp;
	let limiting: string | undefined;
	for (const { id, perBp, debt, available, total } of bill) {
		// Repeated fractional debits can accumulate sub-microgram roundoff.
		// Allow that residue in affordability, never in the actual debit.
		const tolerance = total * 1e-10;
		const paidFraction = debt > available + tolerance ? available / debt : 1;
		if (paidFraction < debtFraction) {
			debtFraction = paidFraction;
			limiting = id;
		}
		const affordable =
			perBp > 0 && debt + bp * perBp > available + tolerance
				? Math.max(0, (available - debt) / perBp)
				: bp;
		if (affordable < bp) {
			bp = affordable;
			if (debtFraction === 1) limiting = id;
		}
	}
	const complete = debtFraction === 1 && bp === remaining;
	const payments = bill.map(({ id, perBp, debt, total, available }) => {
		const due = complete ? total - (project.consumed[id] ?? 0) : debt * debtFraction + perBp * bp;
		return [id, Math.max(0, Math.min(due, available))] as const;
	});
	return { bp, payments, complete, limiting };
}

export function spendMinerals(
	project: MineralProject,
	stock: Record<string, number>,
	allocatedBp: number,
) {
	const plan = planMineralSpend(project, stock, allocatedBp);
	for (const [id, amount] of plan.payments) {
		if (amount <= 0) continue;
		project.consumed[id] = (project.consumed[id] ?? 0) + amount;
		stock[id] = Math.max(0, stock[id] - amount);
	}
	project.progressBp = plan.complete ? project.totalBp : project.progressBp + plan.bp;
	return plan;
}

export function spendColonyMinerals(
	colony: ColonyState,
	project: MineralProject,
	allocatedBp: number,
) {
	const spend = spendMinerals(project, colony.stockpile.resources, allocatedBp);
	if (colony.localMethane !== undefined) {
		const methane = spend.payments.find(([id]) => id === "methane")?.[1] ?? 0;
		colony.localMethane = Math.max(0, colony.localMethane - methane);
	}
	return spend;
}

export function canAffordConstruction(
	colony: ColonyState,
	installationId: ColonyInstallationId,
): boolean {
	const def = getConstructionDef(installationId);
	if (!def.resourceCost) return true;
	for (const [resourceId, amount] of Object.entries(def.resourceCost)) {
		if ((colony.stockpile.resources[resourceId] ?? 0) < amount) return false;
	}
	return true;
}
