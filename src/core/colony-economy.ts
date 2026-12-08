import type {
	ColonyInstallationId,
	ColonyInstallations,
	ColonyState,
	ColonyWorkforce,
} from "../types";

const WORKFORCE_RATIO = 0.45;
const SCHOOL_SUPPLIES_PER_DAY = 25;
const SUPPLY_CONSUMPTION_RATE = 0.001;

export interface ConstructionDefinition {
	id: ColonyInstallationId;
	name: string;
	bpCost: number;
	description: string;
	resourceCost?: Record<string, number>;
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
		resourceCost: { iron: 1000, copper: 300, aluminum: 200, silicon: 100 },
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
};

export const INSTALLATION_WORKERS: Record<keyof ColonyInstallations, number> = {
	constructionFactory: 50_000,
	repairYard: 50_000,
	fuelDepot: 25_000,
	mine: 50_000,
	lab: 100_000,
	school: 25_000,
	academy: 50_000,
	storage: 10_000,
	shipyard: 250_000,
	automatedMine: 0,
	massDriver: 10_000,
	fuelRefinery: 50_000,
};

export function computeColonyWorkforce(colony: ColonyState): ColonyWorkforce {
	const availableWorkers = Math.floor(colony.population * WORKFORCE_RATIO * colony.habitability);
	const usedWorkers =
		colony.installations.constructionFactory * INSTALLATION_WORKERS.constructionFactory +
		colony.installations.repairYard * INSTALLATION_WORKERS.repairYard +
		colony.installations.fuelDepot * INSTALLATION_WORKERS.fuelDepot +
		colony.installations.mine * INSTALLATION_WORKERS.mine +
		colony.installations.lab * INSTALLATION_WORKERS.lab +
		colony.installations.school * INSTALLATION_WORKERS.school +
		colony.installations.academy * INSTALLATION_WORKERS.academy +
		colony.installations.storage * INSTALLATION_WORKERS.storage +
		colony.installations.shipyard * INSTALLATION_WORKERS.shipyard +
		(colony.installations.fuelRefinery ?? 0) * INSTALLATION_WORKERS.fuelRefinery;
	const staffingRatio =
		usedWorkers <= 0 ? 1 : Math.max(0, Math.min(1, availableWorkers / usedWorkers));
	return {
		totalPopulation: colony.population,
		workforceRatio: WORKFORCE_RATIO,
		habitability: colony.habitability,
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

export function getColonyDailySupplyDrain(colony: ColonyState, supplyMultiplier: number): number {
	return (
		computeSupplyDrain(colony.population, supplyMultiplier, 1) +
		colony.installations.school * SCHOOL_SUPPLIES_PER_DAY * supplyMultiplier
	);
}

export function getConstructionDef(installationId: ColonyInstallationId): ConstructionDefinition {
	const def = CONSTRUCTION_DEFS.find((entry) => entry.id === installationId);
	if (!def) throw new Error(`Unknown construction installation: ${installationId}`);
	return def;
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
