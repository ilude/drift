// Static component catalog and engine tier definitions.
// Pure data — no app imports, no state dependencies.

export interface EnginePowerOption {
	readonly label: string;
	readonly powerPct: number;
}

export interface EngineSizeOption {
	readonly sizeHS: number;
	readonly fuelReductionPct: number;
}

export interface EngineTierDef {
	readonly id: string;
	readonly name: string;
	readonly baseAccelG: number;
	readonly baseIspS: number;
	readonly baseMassPerHS: number;
	readonly prerequisiteTech: string | null;
	readonly powerOptions: readonly EnginePowerOption[];
	readonly sizeOptions: readonly EngineSizeOption[];
}

export function isCommercialDrive(powerPct: number, sizeHS: number): boolean {
	return sizeHS >= 25 && powerPct <= 50;
}

const STANDARD_POWER_OPTIONS: readonly EnginePowerOption[] = [
	10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 125, 150,
].map((powerPct) => ({ powerPct, label: `${powerPct}%` }));

const STANDARD_SIZE_OPTIONS: readonly EngineSizeOption[] = [1, 5, 10, 15, 20, 25, 30, 40, 50].map(
	(sizeHS) => ({ sizeHS, fuelReductionPct: sizeHS }),
);

export const ENGINE_TIER_DEFS: readonly EngineTierDef[] = [
	{
		id: "conventional",
		name: "Nuclear Thermal Engine",
		baseAccelG: 0.1,
		baseIspS: 1_000_000,
		baseMassPerHS: 60,
		prerequisiteTech: null,
		powerOptions: STANDARD_POWER_OPTIONS,
		sizeOptions: STANDARD_SIZE_OPTIONS,
	},
	{
		id: "nuclear-pulse",
		name: "Nuclear Pulse Engine",
		baseAccelG: 0.3,
		baseIspS: 800_000,
		baseMassPerHS: 70,
		prerequisiteTech: "nuclear-pulse-engine",
		powerOptions: STANDARD_POWER_OPTIONS,
		sizeOptions: STANDARD_SIZE_OPTIONS,
	},
	{
		id: "ion-drive",
		name: "Ion Drive",
		baseAccelG: 0.02,
		baseIspS: 5_000_000,
		baseMassPerHS: 40,
		prerequisiteTech: "ion-drive",
		powerOptions: STANDARD_POWER_OPTIONS,
		sizeOptions: STANDARD_SIZE_OPTIONS,
	},
	{
		id: "magneto-drive",
		name: "Magnetospheric Drive",
		baseAccelG: 0.08,
		baseIspS: 100_000_000,
		baseMassPerHS: 50,
		prerequisiteTech: "magneto-drive",
		powerOptions: STANDARD_POWER_OPTIONS,
		sizeOptions: STANDARD_SIZE_OPTIONS,
	},
	{
		id: "icf-drive",
		name: "ICF Drive",
		baseAccelG: 1.0,
		baseIspS: 3_000_000,
		baseMassPerHS: 75,
		prerequisiteTech: "icf-drive",
		powerOptions: STANDARD_POWER_OPTIONS,
		sizeOptions: STANDARD_SIZE_OPTIONS,
	},
	{
		id: "mcf-drive",
		name: "MCF Drive",
		baseAccelG: 2.0,
		baseIspS: 4_000_000,
		baseMassPerHS: 80,
		prerequisiteTech: "mcf-drive",
		powerOptions: STANDARD_POWER_OPTIONS,
		sizeOptions: STANDARD_SIZE_OPTIONS,
	},
	{
		id: "plasma-drive",
		name: "Plasma Drive",
		baseAccelG: 5.0,
		baseIspS: 6_000_000,
		baseMassPerHS: 90,
		prerequisiteTech: "plasma-drive",
		powerOptions: STANDARD_POWER_OPTIONS,
		sizeOptions: STANDARD_SIZE_OPTIONS,
	},
	{
		id: "am-solid",
		name: "AM Solid-Core Drive",
		baseAccelG: 10.0,
		baseIspS: 8_000_000,
		baseMassPerHS: 100,
		prerequisiteTech: "am-solid-drive",
		powerOptions: STANDARD_POWER_OPTIONS,
		sizeOptions: STANDARD_SIZE_OPTIONS,
	},
	{
		id: "am-gas",
		name: "AM Gas-Core Drive",
		baseAccelG: 20.0,
		baseIspS: 9_000_000,
		baseMassPerHS: 110,
		prerequisiteTech: "am-gas-drive",
		powerOptions: STANDARD_POWER_OPTIONS,
		sizeOptions: STANDARD_SIZE_OPTIONS,
	},
	{
		id: "am-plasma",
		name: "AM Plasma-Core Drive",
		baseAccelG: 40.0,
		baseIspS: 10_000_000,
		baseMassPerHS: 120,
		prerequisiteTech: "am-plasma-drive",
		powerOptions: STANDARD_POWER_OPTIONS,
		sizeOptions: STANDARD_SIZE_OPTIONS,
	},
	{
		id: "am-beam",
		name: "AM Beam-Core Drive",
		baseAccelG: 15.0,
		baseIspS: 15_000_000,
		baseMassPerHS: 95,
		prerequisiteTech: "am-beam-drive",
		powerOptions: STANDARD_POWER_OPTIONS,
		sizeOptions: STANDARD_SIZE_OPTIONS,
	},
	{
		id: "gravity-drive",
		name: "Gravity Drive",
		baseAccelG: 5.0,
		baseIspS: 100_000_000,
		baseMassPerHS: 100,
		prerequisiteTech: "gravity-drive",
		powerOptions: STANDARD_POWER_OPTIONS,
		sizeOptions: STANDARD_SIZE_OPTIONS,
	},
	{
		id: "photonic-drive",
		name: "Photonic Drive",
		baseAccelG: 0.5,
		baseIspS: 100_000_000,
		baseMassPerHS: 80,
		prerequisiteTech: "photonic-drive",
		powerOptions: STANDARD_POWER_OPTIONS,
		sizeOptions: STANDARD_SIZE_OPTIONS,
	},
];

export type ComponentCategory =
	| "bridge"
	| "reactor"
	| "crew-quarters"
	| "fuel-tank"
	| "cargo-bay"
	| "maintenance-bay"
	| "sensor-suite"
	| "armor";

export interface ComponentDef {
	readonly id: string;
	readonly name: string;
	readonly category: ComponentCategory;
	readonly massKg: number;
	readonly description: string;
	readonly prerequisiteTech: string | null;
	readonly fuelCapacityKg?: number;
	readonly cargoCapacityKg?: number;
	readonly crewCapacity?: number;
	readonly crewRequired: number;
	readonly powerDrawMW: number;
	readonly powerMW?: number;
	readonly fuelKgPerDay?: number;
	readonly suppliesCapacity?: number;
	readonly surveyLevel?: number;
	readonly surveySpeed?: number;
	readonly armorHp?: number;
}

export const COMPONENT_DEFS: readonly ComponentDef[] = [
	// Bridge
	{
		id: "bridge-standard",
		crewRequired: 10,
		powerDrawMW: 1,
		name: "Standard Bridge",
		category: "bridge",
		massKg: 500,
		description: "Command and control center required on every vessel.",
		prerequisiteTech: null,
	},

	// Power plants
	{
		id: "reactor-fission",
		name: "Baseline Fission Reactor",
		category: "reactor",
		massKg: 900,
		crewRequired: 2,
		powerDrawMW: 0,
		powerMW: 8,
		fuelKgPerDay: 4,
		prerequisiteTech: null,
		description: "Reliable starter plant for light ships.",
	},
	{
		id: "reactor-compact",
		name: "Compact Fission Reactor",
		category: "reactor",
		massKg: 700,
		crewRequired: 2,
		powerDrawMW: 0,
		powerMW: 16,
		fuelKgPerDay: 2,
		prerequisiteTech: "compact-fission",
		description: "More electrical output in less space, with lower fuel burn.",
	},
	{
		id: "reactor-fusion",
		name: "Fusion Power Plant",
		category: "reactor",
		massKg: 1_400,
		crewRequired: 4,
		powerDrawMW: 0,
		powerMW: 64,
		fuelKgPerDay: 5,
		prerequisiteTech: "fusion-power",
		description: "High-output plant for fast drives and power-hungry suites.",
	},

	// Crew Quarters
	{
		id: "crew-small",
		crewRequired: 0,
		powerDrawMW: 0.5,
		name: "Small Crew Quarters",
		category: "crew-quarters",
		massKg: 1_000,
		description: "Compact bunk arrangements for a small crew complement.",
		prerequisiteTech: null,
		crewCapacity: 25,
	},
	{
		id: "crew-standard",
		crewRequired: 0,
		powerDrawMW: 0.75,
		name: "Standard Crew Quarters",
		category: "crew-quarters",
		massKg: 2_000,
		description: "Full-sized quarters with mess and recreation space.",
		prerequisiteTech: null,
		crewCapacity: 50,
	},
	{
		id: "crew-large",
		crewRequired: 0,
		powerDrawMW: 1.25,
		name: "Large Crew Quarters",
		category: "crew-quarters",
		massKg: 4_000,
		description: "Extended habitat module with closed-cycle life support for long missions.",
		prerequisiteTech: "closed-cycle-life-support",
		crewCapacity: 100,
	},

	// Fuel Tanks
	{
		id: "fuel-small",
		crewRequired: 0,
		powerDrawMW: 0.25,
		name: "Small Fuel Tank",
		category: "fuel-tank",
		massKg: 500,
		description: "Compact trans-Newtonian fuel storage for short-range operations.",
		prerequisiteTech: null,
		fuelCapacityKg: 25_000,
	},
	{
		id: "fuel-standard",
		crewRequired: 0,
		powerDrawMW: 0.25,
		name: "Standard Fuel Tank",
		category: "fuel-tank",
		massKg: 1_000,
		description: "General-purpose fuel tank suitable for most mission profiles.",
		prerequisiteTech: null,
		fuelCapacityKg: 50_000,
	},
	{
		id: "fuel-large",
		crewRequired: 0,
		powerDrawMW: 0.5,
		name: "Large Fuel Tank",
		category: "fuel-tank",
		massKg: 2_000,
		description: "High-density storage tank enabling extended-range operations.",
		prerequisiteTech: "supply-optimization",
		fuelCapacityKg: 100_000,
	},
	{
		id: "fuel-massive",
		crewRequired: 0,
		powerDrawMW: 0.5,
		name: "Massive Fuel Tank",
		category: "fuel-tank",
		massKg: 3_500,
		description: "Fleet-scale fuel storage for tankers and long-duration expeditions.",
		prerequisiteTech: "fleet-logistics",
		fuelCapacityKg: 200_000,
	},

	// Cargo Bays
	{
		id: "cargo-small",
		crewRequired: 1,
		powerDrawMW: 0.25,
		name: "Small Cargo Bay",
		category: "cargo-bay",
		massKg: 500,
		description: "Basic pressurized hold for light cargo and consumables.",
		prerequisiteTech: null,
		cargoCapacityKg: 10_000,
	},
	{
		id: "cargo-standard",
		crewRequired: 2,
		powerDrawMW: 0.5,
		name: "Standard Cargo Bay",
		category: "cargo-bay",
		massKg: 1_000,
		description: "Modular cargo hold with standard pallet interfaces.",
		prerequisiteTech: null,
		cargoCapacityKg: 25_000,
	},
	{
		id: "cargo-large",
		crewRequired: 3,
		powerDrawMW: 0.75,
		name: "Large Cargo Bay",
		category: "cargo-bay",
		massKg: 2_000,
		description: "Oversized hold for bulk resource transport using advanced fabrication methods.",
		prerequisiteTech: "fabrication-methods",
		cargoCapacityKg: 50_000,
	},

	// Maintenance Bays
	{
		id: "maint-basic",
		crewRequired: 4,
		powerDrawMW: 0.75,
		name: "Basic Maintenance Bay",
		category: "maintenance-bay",
		massKg: 800,
		description: "Essential workshop and parts locker for routine crew-performed maintenance.",
		prerequisiteTech: null,
		suppliesCapacity: 50,
	},
	{
		id: "maint-advanced",
		crewRequired: 5,
		powerDrawMW: 1.25,
		name: "Advanced Maintenance Bay",
		category: "maintenance-bay",
		massKg: 1_500,
		description: "Expanded workshop with precision tooling for component-level repairs.",
		prerequisiteTech: "maintenance-doctrine",
		suppliesCapacity: 100,
	},
	{
		id: "maint-full",
		crewRequired: 6,
		powerDrawMW: 2,
		name: "Full Maintenance Bay",
		category: "maintenance-bay",
		massKg: 3_000,
		description: "Complete depot-level facility capable of rapid refit and deep overhaul.",
		prerequisiteTech: "rapid-refit",
		suppliesCapacity: 200,
	},

	// Sensor Suites
	{
		id: "sensor-basic",
		crewRequired: 2,
		powerDrawMW: 2,
		name: "Basic Survey Sensor",
		category: "sensor-suite",
		massKg: 300,
		description: "Standard-resolution active and passive sensors for surface surveys.",
		prerequisiteTech: null,
		surveyLevel: 1,
		surveySpeed: 1,
	},
	{
		id: "sensor-improved",
		crewRequired: 3,
		powerDrawMW: 5,
		name: "Improved Survey Sensor",
		category: "sensor-suite",
		massKg: 600,
		description: "Enhanced sensor array with improved spectral resolution and depth penetration.",
		prerequisiteTech: "advanced-telemetry",
		surveyLevel: 2,
		surveySpeed: 1.35,
	},
	{
		id: "sensor-deep",
		crewRequired: 4,
		powerDrawMW: 10,
		name: "Deep Scan Array",
		category: "sensor-suite",
		massKg: 1_200,
		description: "High-power synthetic aperture array capable of scanning deep subsurface deposits.",
		prerequisiteTech: "deep-scan-array",
		surveyLevel: 3,
		surveySpeed: 1.75,
	},

	// Armor
	{
		id: "armor-light",
		crewRequired: 0,
		powerDrawMW: 0,
		name: "Light Armor Plating",
		category: "armor",
		massKg: 1_500,
		description: "Advanced metallurgy composite panels providing basic hull reinforcement.",
		prerequisiteTech: "advanced-metallurgy",
		armorHp: 20,
	},
	{
		id: "armor-heavy",
		crewRequired: 0,
		powerDrawMW: 0,
		name: "Heavy Armor Plating",
		category: "armor",
		massKg: 3_000,
		description: "Nano-manufactured high-density armor for ships operating in hostile environments.",
		prerequisiteTech: "nano-manufacturing",
		armorHp: 40,
	},
];

export function getUnlockedEngineTiers(researchedTechs: ReadonlySet<string>): EngineTierDef[] {
	return ENGINE_TIER_DEFS.filter(
		(t) => t.prerequisiteTech === null || researchedTechs.has(t.prerequisiteTech),
	);
}

export function getUnlockedComponents(researchedTechs: ReadonlySet<string>): ComponentDef[] {
	return COMPONENT_DEFS.filter(
		(c) => c.prerequisiteTech === null || researchedTechs.has(c.prerequisiteTech),
	);
}

export function findEngineTier(tierId: string): EngineTierDef | undefined {
	return ENGINE_TIER_DEFS.find((t) => t.id === tierId);
}

export function findComponent(componentId: string): ComponentDef | undefined {
	return COMPONENT_DEFS.find((c) => c.id === componentId);
}
