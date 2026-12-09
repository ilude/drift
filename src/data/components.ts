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

export interface OperationalHooks {
	readonly wearMultiplier?: number;
	readonly malfunctionMultiplier?: number;
	readonly transitMalfunctionMultiplier?: number;
	readonly deploymentDays?: number;
	readonly crewMultiplier?: number;
	readonly crewGCap?: number;
	readonly boilOffPctPerDay?: number;
	readonly selfRepairPctPerDay?: number;
	readonly sensorSpeedBonus?: number;
	readonly navFuelBonus?: number;
	readonly malfDamageMultiplier?: number;
	readonly neuralCopilot?: boolean;
	readonly positronicBridge?: boolean;
	readonly autonomousCore?: boolean;
	readonly hibernation?: boolean;
	readonly materials?: Readonly<Record<string, number>>;
}

export interface EngineTierDef extends OperationalHooks {
	readonly auxPowerMultiplier?: number;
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
		wearMultiplier: 1.6,
		malfunctionMultiplier: 1.35,
		materials: { caritene: 1 },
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
		auxPowerMultiplier: 4,
		materials: { palladium: 2 },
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
		auxPowerMultiplier: 3,
		materials: { nemorin: 2 },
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
		wearMultiplier: 1.1,
		malfunctionMultiplier: 1.1,
		materials: { heliate: 1 },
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
		wearMultiplier: 1.15,
		malfunctionMultiplier: 1.15,
		materials: { heliate: 2 },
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
		wearMultiplier: 1.25,
		malfunctionMultiplier: 1.2,
		materials: { heliate: 3 },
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
	| "armor"
	| "life-support"
	| "logistics"
	| "computing";

export interface ComponentDef extends OperationalHooks {
	readonly prerequisiteFind?: "sensor-ribbon";
	readonly transitDrawMW?: number;
	readonly replenishmentMultiplier?: number;
	readonly additionalTechs?: readonly string[];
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
		massKg: 600,
		crewRequired: 2,
		powerDrawMW: 0,
		powerMW: 12,
		fuelKgPerDay: 8,
		wearMultiplier: 1.3,
		malfunctionMultiplier: 1.25,
		prerequisiteTech: "compact-fission",
		description: "High output for its mass, with higher fuel burn and wear.",
	},
	{
		id: "reactor-fusion",
		materials: { heliate: 30 },
		name: "Fusion Power Plant",
		category: "reactor",
		massKg: 1_500,
		crewRequired: 6,
		powerDrawMW: 0,
		powerMW: 64,
		fuelKgPerDay: 6,
		prerequisiteTech: "fusion-power",
		description: "High-output plant for fast drives and power-hungry suites.",
	},

	// Crew Quarters
	{
		id: "crew-small",
		crewRequired: 0,
		powerDrawMW: 0.25,
		name: "Spartan Bunks",
		category: "crew-quarters",
		massKg: 400,
		deploymentDays: 90,
		crewGCap: 0.2,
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
		deploymentDays: 180,
		crewGCap: 0.25,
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
		deploymentDays: 270,
		crewGCap: 0.25,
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
		id: "sensor-ribbon",
		name: "Ribbon-Tuned Sensor",
		category: "sensor-suite",
		massKg: 800,
		crewRequired: 2,
		powerDrawMW: 4,
		surveyLevel: 2,
		surveySpeed: 1.5,
		prerequisiteTech: null,
		prerequisiteFind: "sensor-ribbon",
		description: "Resonant detector tuned using the Magnetospheric Ribbon field data.",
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
		surveySpeed: 0.8,
	},

	// Armor
	{
		id: "armor-light",
		crewRequired: 0,
		powerDrawMW: 0,
		name: "Light Shielding",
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
		name: "Heavy Shielding",
		category: "armor",
		massKg: 3_000,
		description: "Nano-manufactured high-density armor for ships operating in hostile environments.",
		prerequisiteTech: "nano-manufacturing",
		armorHp: 40,
		materials: { caritene: 15 },
	},
	{
		id: "reactor-breeder",
		name: "Thorium Breeder",
		category: "reactor",
		massKg: 1600,
		crewRequired: 3,
		powerDrawMW: 0,
		powerMW: 10,
		fuelKgPerDay: 0.5,
		wearMultiplier: 0.8,
		malfunctionMultiplier: 0.65,
		prerequisiteTech: "applied-physics",
		description: "Heavy endurance plant for long deployments.",
	},
	{
		id: "reactor-rtg",
		name: "Radioisotope Power",
		category: "reactor",
		massKg: 400,
		crewRequired: 0,
		powerDrawMW: 0,
		powerMW: 2.5,
		fuelKgPerDay: 0,
		wearMultiplier: 0.7,
		malfunctionMultiplier: 0.35,
		prerequisiteTech: "radioisotope-power",
		description: "Low output, no upkeep fuel or operators.",
	},
	{
		id: "reactor-sc-fusion",
		name: "Superconducting Fusion",
		category: "reactor",
		massKg: 1100,
		crewRequired: 4,
		powerDrawMW: 0,
		powerMW: 95,
		fuelKgPerDay: 5,
		wearMultiplier: 1.25,
		malfunctionMultiplier: 1.45,
		materials: {
			heliate: 30,
			nemorin: 35,
		},
		prerequisiteTech: "unified-field-theory",
		description: "Peak output for its mass at the cost of reliability.",
	},
	{
		id: "crew-crash-couches",
		name: "Crash Couches",
		category: "crew-quarters",
		massKg: 2600,
		crewRequired: 0,
		crewCapacity: 50,
		powerDrawMW: 1,
		deploymentDays: 120,
		crewGCap: 0.6,
		prerequisiteTech: "fabrication-methods",
		description: "High-G couches trade comfort and mass for safer burns.",
	},
	{
		id: "inertial-compensator",
		name: "Inertial Compensator",
		category: "life-support",
		massKg: 2200,
		crewRequired: 0,
		powerDrawMW: 0,
		transitDrawMW: 14,
		crewGCap: 2,
		prerequisiteTech: "unified-field-theory",
		description: "Cancel most thrust loads at high electrical cost in transit.",
	},
	{
		id: "closed-loop-recycler",
		name: "Closed-Loop Recycler",
		category: "life-support",
		massKg: 1200,
		crewRequired: 0,
		powerDrawMW: 2,
		deploymentDays: 540,
		malfunctionMultiplier: 1.1,
		prerequisiteTech: "closed-cycle-life-support",
		description: "Extends deployments at the cost of more equipment to maintain.",
	},
	{
		id: "hibernation-bay",
		name: "Hibernation Bay",
		category: "life-support",
		massKg: 2000,
		crewRequired: 0,
		powerDrawMW: 4,
		hibernation: true,
		transitMalfunctionMultiplier: 1.3,
		materials: {
			nemorin: 20,
		},
		prerequisiteTech: "crew-hibernation",
		description: "The crew rests in transit, but the extra systems raise failure risk.",
	},
	{
		id: "fuel-cryo",
		name: "Cryo Fuel Tank",
		category: "fuel-tank",
		massKg: 1200,
		crewRequired: 0,
		powerDrawMW: 1.5,
		fuelCapacityKg: 100000,
		boilOffPctPerDay: 0.03,
		materials: {
			nemorin: 15,
		},
		prerequisiteTech: "supply-optimization",
		description: "Light large tank that loses a little fuel every day.",
	},
	{
		id: "replenishment-rig",
		name: "Replenishment Rig",
		category: "logistics",
		massKg: 600,
		crewRequired: 0,
		powerDrawMW: 1,
		replenishmentMultiplier: 3,
		prerequisiteTech: "fleet-logistics",
		description: "Triples fuel delivery to ships alongside.",
	},
	{
		id: "sensor-wide-field",
		name: "Wide-Field Array",
		category: "sensor-suite",
		massKg: 500,
		crewRequired: 2,
		powerDrawMW: 7,
		surveyLevel: 1,
		sensorSpeedBonus: 2,
		materials: {
			palladium: 8,
		},
		prerequisiteTech: "predictive-analysis",
		description: "Fast wide-area coverage, surface deposits only.",
	},
	{
		id: "sensor-neural-copilot",
		name: "Neural Survey Copilot",
		category: "sensor-suite",
		massKg: 450,
		crewRequired: 2,
		powerDrawMW: 6,
		surveyLevel: 2,
		sensorSpeedBonus: 1.2,
		neuralCopilot: true,
		prerequisiteTech: "predictive-analysis",
		additionalTechs: ["basic-automation"],
		description: "Applies the named captain’s survey skill twice without increasing scan depth.",
	},
	{
		id: "sensor-cryo-optics",
		name: "Cryo Optics",
		category: "sensor-suite",
		massKg: 650,
		crewRequired: 3,
		powerDrawMW: 3,
		surveyLevel: 2,
		sensorSpeedBonus: 1.65,
		malfunctionMultiplier: 1.4,
		materials: {
			nemorin: 15,
		},
		prerequisiteTech: "sensor-theory",
		description: "Fast, low-power optics with a fragile cryogenic loop.",
	},
	{
		id: "nanomatrix-skin",
		name: "Nanomatrix Self-Repair Skin",
		category: "maintenance-bay",
		massKg: 900,
		crewRequired: 0,
		powerDrawMW: 3,
		selfRepairPctPerDay: 0.5,
		prerequisiteTech: "nano-manufacturing",
		description: "Burns fuel to mend hull on station, but cannot undo wear.",
	},
	{
		id: "nav-coprocessor",
		name: "Nav Co-processor",
		category: "computing",
		massKg: 180,
		crewRequired: 0,
		powerDrawMW: 2,
		navFuelBonus: 0.1,
		materials: {
			palladium: 8,
		},
		prerequisiteTech: "applied-physics",
		description: "More efficient burns, at the cost of power and Palladium.",
	},
	{
		id: "diagnostic-coprocessor",
		name: "Diagnostic Co-processor",
		category: "computing",
		massKg: 150,
		crewRequired: 0,
		powerDrawMW: 1.5,
		malfDamageMultiplier: 0.75,
		prerequisiteTech: "applied-physics",
		description: "Limits hull damage when equipment fails.",
	},
	{
		id: "automation-suite",
		name: "Automation Suite",
		category: "computing",
		massKg: 250,
		crewRequired: 0,
		powerDrawMW: 3,
		crewMultiplier: 0.6,
		malfunctionMultiplier: 1.25,
		prerequisiteTech: "basic-automation",
		description: "Cuts non-bridge staff by 40%; more systems can fail.",
	},
	{
		id: "bridge-positronic",
		name: "Three Laws Positronic Bridge",
		category: "computing",
		massKg: 700,
		crewRequired: 0,
		powerDrawMW: 5,
		positronicBridge: true,
		materials: {
			palladium: 12,
		},
		prerequisiteTech: "basic-automation",
		additionalTechs: ["applied-physics"],
		description:
			"Fixed bridge skills and maximum caution. Human crew outside the bridge still need shore leave.",
	},
	{
		id: "autonomous-ai-core",
		name: "Autonomous AI Core",
		category: "computing",
		massKg: 850,
		crewRequired: 0,
		powerDrawMW: 12,
		autonomousCore: true,
		malfunctionMultiplier: 1.6,
		materials: {
			nemorin: 25,
			palladium: 15,
		},
		prerequisiteTech: "ship-ai",
		description: "Runs every station unmanned; power-hungry and failure-prone.",
	},
];

export type HullMaterialId =
	| "steel"
	| "titanium"
	| "carbon-composite"
	| "caritene-lattice"
	| "terminus-miniaturized";

export interface HullMaterialDef extends OperationalHooks {
	readonly id: HullMaterialId;
	readonly name: string;
	readonly prerequisiteTech: string | null;
	readonly massMultiplier: number;
	readonly systemPowerMultiplier: number;
	readonly bpMultiplier: number;
	/** Structural bill in kg per 1,000 kg of dry mass; electronics are billed separately. */
	readonly materials: Readonly<Record<string, number>>;
}

export const HULL_MATERIALS: readonly HullMaterialDef[] = [
	{
		id: "steel",
		name: "Steel-Aluminium",
		prerequisiteTech: null,
		massMultiplier: 1,
		systemPowerMultiplier: 1,
		bpMultiplier: 1,
		materials: { iron: 200, aluminum: 50 },
	},
	{
		id: "titanium",
		name: "Titanium Alloy",
		prerequisiteTech: "advanced-metallurgy",
		massMultiplier: 0.92,
		systemPowerMultiplier: 1,
		bpMultiplier: 1,
		wearMultiplier: 0.85,
		materials: { titanium: 200, aluminum: 25 },
	},
	{
		id: "carbon-composite",
		name: "Carbon Composite",
		prerequisiteTech: "fabrication-methods",
		massMultiplier: 0.8,
		systemPowerMultiplier: 1,
		bpMultiplier: 1,
		wearMultiplier: 1.55,
		materials: { carbon: 180 },
	},
	{
		id: "caritene-lattice",
		name: "Caritene Lattice",
		prerequisiteTech: "nano-manufacturing",
		massMultiplier: 1.08,
		systemPowerMultiplier: 1,
		bpMultiplier: 1,
		wearMultiplier: 0.55,
		malfunctionMultiplier: 0.85,
		materials: { iron: 120, caritene: 12 },
	},
	{
		id: "terminus-miniaturized",
		name: "Terminus Miniaturized",
		prerequisiteTech: "miniaturization",
		massMultiplier: 0.65,
		systemPowerMultiplier: 0.75,
		bpMultiplier: 1.5,
		materials: { palladium: 25 },
	},
];

export function getHullMaterial(id?: HullMaterialId): HullMaterialDef {
	return HULL_MATERIALS.find((material) => material.id === id) ?? HULL_MATERIALS[0];
}

export function isComponentUnlocked(
	def: ComponentDef,
	techs: ReadonlySet<string>,
	finds: readonly string[] = [],
): boolean {
	return (
		(!def.prerequisiteFind || finds.includes(def.prerequisiteFind)) &&
		(def.prerequisiteTech === null || techs.has(def.prerequisiteTech)) &&
		(def.additionalTechs?.every((id) => techs.has(id)) ?? true)
	);
}

export function isBridge(def: ComponentDef): boolean {
	return def.category === "bridge" || !!def.positronicBridge || !!def.autonomousCore;
}

export function getUnlockedEngineTiers(researchedTechs: ReadonlySet<string>): EngineTierDef[] {
	return ENGINE_TIER_DEFS.filter(
		(t) => t.prerequisiteTech === null || researchedTechs.has(t.prerequisiteTech),
	);
}

export function getUnlockedComponents(
	researchedTechs: ReadonlySet<string>,
	finds?: readonly string[],
): ComponentDef[] {
	return COMPONENT_DEFS.filter((c) => isComponentUnlocked(c, researchedTechs, finds));
}

export function findEngineTier(tierId: string): EngineTierDef | undefined {
	return ENGINE_TIER_DEFS.find((t) => t.id === tierId);
}

export function findComponent(componentId: string): ComponentDef | undefined {
	return COMPONENT_DEFS.find((c) => c.id === componentId);
}
