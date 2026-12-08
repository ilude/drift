export const RESEARCH_CATEGORIES = [
	"industry",
	"survey",
	"logistics",
	"research",
	"biology",
	"propulsion",
] as const;
export type ResearchCategory = (typeof RESEARCH_CATEGORIES)[number];

export interface ResearchDefinition {
	id: string;
	name: string;
	category: ResearchCategory;
	rpCost: number;
	difficulty: number;
	description: string;
	effectText: string;
	prerequisites: string[];
}

export const RESEARCH_DEFS: ResearchDefinition[] = [
	// --- Survey ---
	{
		id: "survey-automation",
		name: "Survey Automation",
		category: "survey",
		rpCost: 120,
		difficulty: 1.1,
		description: "Refines mission-planning and scan interpretation routines.",
		effectText: "Empire-wide: +15% survey speed.",
		prerequisites: [],
	},
	{
		id: "advanced-telemetry",
		name: "Advanced Telemetry",
		category: "survey",
		rpCost: 250,
		difficulty: 1.2,
		description:
			"Higher-fidelity sensor arrays and real-time data compression improve scan resolution.",
		effectText: "Mountable: Improved Survey Sensor (subsurface deposits, 1.35× scan speed).",
		prerequisites: ["survey-automation"],
	},
	{
		id: "predictive-analysis",
		name: "Predictive Analysis",
		category: "survey",
		rpCost: 500,
		difficulty: 1.35,
		description:
			"Statistical modelling of geological strata lets survey crews target deposits proactively.",
		effectText: "Wide-area scanning and neural survey interpretation.",
		prerequisites: ["advanced-telemetry"],
	},
	{
		id: "deep-scan-array",
		name: "Deep Scan Array",
		category: "survey",
		rpCost: 1000,
		difficulty: 1.5,
		description: "Penetrating gravimetric sensors capable of mapping deep subsurface structure.",
		effectText: "Mountable: Deep Scan Array (deep deposits, 0.8× scan speed).",
		prerequisites: ["predictive-analysis"],
	},
	// --- Industry ---
	{
		id: "mining-drills",
		name: "Improved Mining Drills",
		category: "industry",
		rpCost: 120,
		difficulty: 1.2,
		description: "Better extraction tooling and haul discipline for frontier colonies.",
		effectText: "Empire-wide: +25% mine output.",
		prerequisites: [],
	},
	{
		id: "fabrication-methods",
		name: "Fabrication Methods",
		category: "industry",
		rpCost: 160,
		difficulty: 1.4,
		description: "Improves construction planning and line efficiency for installation builds.",
		effectText: "Mountable: Large Cargo Bay. Empire-wide: +25% construction BP.",
		prerequisites: ["mining-drills"],
	},
	{
		id: "advanced-metallurgy",
		name: "Advanced Metallurgy",
		category: "industry",
		rpCost: 500,
		difficulty: 1.45,
		description:
			"High-temperature alloy processing and vacuum casting unlock superior structural materials.",
		effectText: "Titanium hulls and light shielding.",
		prerequisites: ["fabrication-methods"],
	},
	{
		id: "nano-manufacturing",
		name: "Nano-Manufacturing",
		category: "industry",
		rpCost: 1000,
		difficulty: 1.6,
		description: "Molecular-scale assembly lines produce components with near-zero tolerance error.",
		effectText: "Caritene hulls, heavy shielding, and self-repairing skins.",
		prerequisites: ["advanced-metallurgy"],
	},
	// --- Logistics ---
	{
		id: "maintenance-doctrine",
		name: "Maintenance Doctrine",
		category: "logistics",
		rpCost: 140,
		difficulty: 1.3,
		description: "Standardized service routines for yard crews and depot handling.",
		effectText: "Mountable: Advanced Maintenance Bay. Empire-wide: +15% repair and refuel quality.",
		prerequisites: [],
	},
	{
		id: "supply-optimization",
		name: "Supply Optimization",
		category: "logistics",
		rpCost: 250,
		difficulty: 1.35,
		description:
			"Inventory forecasting and route compression reduce waste across the logistics chain.",
		effectText: "Large and cryogenic fuel tanks.",
		prerequisites: ["maintenance-doctrine"],
	},
	{
		id: "fleet-logistics",
		name: "Fleet Logistics",
		category: "logistics",
		rpCost: 500,
		difficulty: 1.4,
		description: "Multi-ship resupply coordination and underway replenishment protocols.",
		effectText: "Massive fuel tanks and faster ship-to-ship replenishment.",
		prerequisites: ["supply-optimization"],
	},
	{
		id: "rapid-refit",
		name: "Rapid Refit",
		category: "logistics",
		rpCost: 1000,
		difficulty: 1.5,
		description: "Modular ship architecture and pre-staged component bundles cut major refit time.",
		effectText: "Full maintenance bays; cuts major refit time by 40%.",
		prerequisites: ["fleet-logistics"],
	},
	// --- Research ---
	{
		id: "lab-instrumentation",
		name: "Lab Instrumentation",
		category: "research",
		rpCost: 150,
		difficulty: 1.35,
		description: "Denser instrumentation packages for better throughput per active lab.",
		effectText: "Empire-wide: +20% research output per lab.",
		prerequisites: [],
	},
	{
		id: "sensor-theory",
		name: "Sensor Theory",
		category: "research",
		rpCost: 250,
		difficulty: 1.4,
		description: "Unified mathematical framework for passive and active sensor interpretation.",
		effectText: "Fast low-power cryogenic survey optics.",
		prerequisites: ["lab-instrumentation"],
	},
	{
		id: "applied-physics",
		name: "Applied Physics",
		category: "research",
		rpCost: 500,
		difficulty: 1.45,
		description:
			"Practical derivations from theoretical physics yield breakthroughs in materials and propulsion.",
		effectText: "Thorium breeders and navigation, diagnostic, and positronic systems.",
		prerequisites: ["sensor-theory"],
	},
	{
		id: "unified-field-theory",
		name: "Unified Field Theory",
		category: "research",
		rpCost: 1000,
		difficulty: 1.6,
		description:
			"A coherent model of fundamental forces enables a new generation of energy and propulsion systems.",
		effectText: "Superconducting fusion and inertial compensation.",
		prerequisites: ["applied-physics"],
	},
	// --- Biology ---
	{
		id: "basic-hydroponics",
		name: "Basic Hydroponics",
		category: "biology",
		rpCost: 120,
		difficulty: 1.15,
		description:
			"Closed-cycle nutrient delivery and growth lighting for food production in any environment.",
		effectText: "Build or flat-pack Hydroponics: 600 strategic supplies/day at full staffing.",
		prerequisites: [],
	},
	{
		id: "genetic-medicine",
		name: "Genetic Medicine",
		category: "biology",
		rpCost: 250,
		difficulty: 1.3,
		description: "Targeted gene therapies and population health monitoring improve colony longevity.",
		effectText: "Waives microgravity penalties and extends crew deployment by 25%.",
		prerequisites: ["basic-hydroponics"],
	},
	{
		id: "closed-cycle-life-support",
		name: "Closed-Cycle Life Support",
		category: "biology",
		rpCost: 250,
		difficulty: 1.3,
		description:
			"Atmospheric recycling and water reclamation reduce crew supply requirements on long deployments.",
		effectText: "Halves environmental supply-upkeep surcharges. Mountable: Large Crew Quarters.",
		prerequisites: ["basic-hydroponics"],
	},
	{
		id: "xenobiology",
		name: "Xenobiology",
		category: "biology",
		rpCost: 500,
		difficulty: 1.45,
		description:
			"Study of non-terrestrial biochemistry and atmospheric chemistry enables biosphere classification.",
		effectText: "Increases habitability on moons and dwarf planets by 0.1.",
		prerequisites: ["genetic-medicine", "closed-cycle-life-support"],
	},
	{
		id: "radioisotope-power",
		name: "Radioisotope Power",
		category: "propulsion",
		rpCost: 180,
		difficulty: 1.2,
		description: "Long-lived decay heat provides power without consuming ship fuel.",
		effectText: "Long-lived decay heat provides power without consuming ship fuel.",
		prerequisites: [],
	},
	{
		id: "basic-automation",
		name: "Basic Automation",
		category: "research",
		rpCost: 240,
		difficulty: 1.25,
		description: "Automation assists scientists and replaces repetitive shipboard work.",
		effectText: "Automation assists scientists and replaces repetitive shipboard work.",
		prerequisites: ["lab-instrumentation"],
	},
	{
		id: "ship-ai",
		name: "Ship AI",
		category: "research",
		rpCost: 1450,
		difficulty: 1.65,
		description: "An autonomous core replaces all shipboard operators.",
		effectText: "An autonomous core replaces all shipboard operators.",
		prerequisites: ["basic-automation", "applied-physics"],
	},
	{
		id: "crew-hibernation",
		name: "Crew Hibernation",
		category: "biology",
		rpCost: 650,
		difficulty: 1.4,
		description: "Long voyages no longer count against the sleeping crew’s deployment.",
		effectText: "Long voyages no longer count against the sleeping crew’s deployment.",
		prerequisites: ["genetic-medicine", "closed-cycle-life-support"],
	},
	{
		id: "miniaturization",
		name: "Miniaturization",
		category: "industry",
		rpCost: 650,
		difficulty: 1.45,
		description: "Dense shipbuilding substitutes Palladium for bulk metal and yard work for mass.",
		effectText: "Dense shipbuilding substitutes Palladium for bulk metal and yard work for mass.",
		prerequisites: ["fabrication-methods"],
	},
	// --- Propulsion & Power ---
	{
		id: "compact-fission",
		name: "Compact Fission",
		category: "propulsion",
		rpCost: 240,
		difficulty: 1.25,
		description: "Efficient reactor cooling allows lighter power plants.",
		effectText: "Mountable: Compact Fission Reactor (12 MW, 8 kg fuel/day).",
		prerequisites: [],
	},
	{
		id: "fusion-power",
		name: "Fusion Power",
		category: "propulsion",
		rpCost: 850,
		difficulty: 1.5,
		description: "Confined fusion delivers high electrical output for large ships.",
		effectText:
			"Removes weak-sunlight industry and refining penalties. Mountable: Fusion Power Plant (64 MW, 6 kg fuel/day).",
		prerequisites: ["compact-fission"],
	},
	{
		id: "nuclear-pulse-engine",
		name: "Nuclear Pulse Engine",
		category: "propulsion",
		rpCost: 200,
		difficulty: 1.2,
		description:
			"Directional nuclear detonations against a pusher plate. Extreme thrust, very poor efficiency.",
		effectText: "Engine tier: Nuclear Pulse. Tune and mount it in the ship designer.",
		prerequisites: [],
	},
	{
		id: "ion-drive",
		name: "Ion Drive",
		category: "propulsion",
		rpCost: 300,
		difficulty: 1.3,
		description: "Electrostatic ion acceleration. Extremely fuel-efficient but very low thrust.",
		effectText: "Engine tier: Ion Drive. Tune and mount it in the ship designer.",
		prerequisites: [],
	},
	{
		id: "magneto-drive",
		name: "Magnetospheric Drive",
		category: "propulsion",
		rpCost: 500,
		difficulty: 1.4,
		description:
			"Uses fusion reactor magnetic field to accelerate solar wind plasma. Near-zero fuel in inner system.",
		effectText: "Engine tier: Magnetospheric Drive. Tune and mount it in the ship designer.",
		prerequisites: ["ion-drive"],
	},
	{
		id: "icf-drive",
		name: "ICF Drive",
		category: "propulsion",
		rpCost: 500,
		difficulty: 1.4,
		description:
			"Fusion pellet detonations for thrust. First engine competitive on both thrust and efficiency.",
		effectText: "Engine tier: ICF Drive. Tune and mount it in the ship designer.",
		prerequisites: ["nuclear-pulse-engine"],
	},
	{
		id: "mcf-drive",
		name: "MCF Drive",
		category: "propulsion",
		rpCost: 800,
		difficulty: 1.5,
		description: "Sustained fusion exhaust via magnetic nozzle. Best all-rounder in fusion era.",
		effectText: "Engine tier: MCF Drive. Tune and mount it in the ship designer.",
		prerequisites: ["icf-drive"],
	},
	{
		id: "plasma-drive",
		name: "Plasma Drive",
		category: "propulsion",
		rpCost: 1200,
		difficulty: 1.6,
		description:
			"TN field-shaped plasma exhaust. Step change in efficiency over conventional drives.",
		effectText: "Engine tier: Plasma Drive. Tune and mount it in the ship designer.",
		prerequisites: ["mcf-drive"],
	},
	{
		id: "am-solid-drive",
		name: "AM Solid-Core Drive",
		category: "propulsion",
		rpCost: 2000,
		difficulty: 1.7,
		description: "Antimatter heats solid-core heat exchanger. Reliable antimatter propulsion.",
		effectText: "Engine tier: AM Solid-Core Drive. Tune and mount it in the ship designer.",
		prerequisites: ["plasma-drive"],
	},
	{
		id: "am-gas-drive",
		name: "AM Gas-Core Drive",
		category: "propulsion",
		rpCost: 3000,
		difficulty: 1.8,
		description:
			"Antihydrogen annihilates in gaseous uranium core. Very hot, high thermal signature.",
		effectText: "Engine tier: AM Gas-Core Drive. Tune and mount it in the ship designer.",
		prerequisites: ["am-solid-drive"],
	},
	{
		id: "am-plasma-drive",
		name: "AM Plasma-Core Drive",
		category: "propulsion",
		rpCost: 4000,
		difficulty: 1.9,
		description:
			"Direct plasma exhaust from matter-antimatter annihilation. Fastest engine in the game.",
		effectText: "Engine tier: AM Plasma-Core Drive. Tune and mount it in the ship designer.",
		prerequisites: ["am-gas-drive"],
	},
	{
		id: "am-beam-drive",
		name: "AM Beam-Core Drive",
		category: "propulsion",
		rpCost: 3500,
		difficulty: 1.85,
		description: "Charged pion beam exhaust. Maximum propulsive efficiency, moderate thrust.",
		effectText: "Engine tier: AM Beam-Core Drive. Tune and mount it in the ship designer.",
		prerequisites: ["am-plasma-drive"],
	},
	{
		id: "gravity-drive",
		name: "Gravity Drive",
		category: "propulsion",
		rpCost: 5000,
		difficulty: 2.0,
		description: "TN field spacetime gradient manipulation. No propellant, no exhaust signature.",
		effectText: "Engine tier: Gravity Drive. Tune and mount it in the ship designer.",
		prerequisites: ["plasma-drive"],
	},
	{
		id: "photonic-drive",
		name: "Photonic Drive",
		category: "propulsion",
		rpCost: 8000,
		difficulty: 2.2,
		description: "Pure photon exhaust powered by vacuum energy. No fuel, infinite endurance.",
		effectText: "Engine tier: Photonic Drive. Tune and mount it in the ship designer.",
		prerequisites: ["am-beam-drive", "gravity-drive"],
	},
];

// Numeric and boolean effects are read by the simulation; labels project the same rules in the tech tree.
export const TECH_EFFECTS = {
	"survey-automation": { label: "+15% survey speed", survey: 1.15 },
	"mining-drills": { label: "+25% mine output", mining: 1.25 },
	"fabrication-methods": { label: "+25% construction BP", construction: 1.25 },
	"maintenance-doctrine": { label: "+15% repair and refuel quality", repair: 1.15, refuel: 1.15 },
	"lab-instrumentation": { label: "+20% research output per lab", research: 1.2 },
	"basic-automation": { label: "Enables AI-assisted research", aiResearch: true },
	"genetic-medicine": {
		label: "+25% crew deployment; waives microgravity penalties",
		deployment: 1.25,
		microgravityWaiver: true,
	},
	xenobiology: { label: "+0.1 habitability on moons and dwarf planets", habitability: 0.1 },
	"closed-cycle-life-support": {
		label: "Halves environmental supply upkeep surcharges",
		supplySurcharge: 0.5,
	},
	"fusion-power": {
		label: "Removes weak-sunlight industry and refining penalties",
		dimIndustryWaiver: true,
	},
	"rapid-refit": { label: "−40% major refit time", refitTime: 0.6 },
} as const;

export type EmpireTech = keyof typeof TECH_EFFECTS;

export function hasEmpireEffect<K extends EmpireTech>(
	techs: ReadonlySet<string> | undefined,
	id: K,
): (typeof TECH_EFFECTS)[K] | undefined {
	return techs?.has(id) ? TECH_EFFECTS[id] : undefined;
}

export function crewDeploymentDays(crew: number, base: number, techs: ReadonlySet<string>): number {
	return crew === 0 ? 0 : base * (hasEmpireEffect(techs, "genetic-medicine")?.deployment ?? 1);
}

export function findResearch(techId: string | null): ResearchDefinition | undefined {
	return RESEARCH_DEFS.find((entry) => entry.id === techId);
}
