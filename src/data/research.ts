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
		effectText: "Research prerequisite for Deep Scan Array. No direct fleet bonus.",
		prerequisites: ["advanced-telemetry"],
	},
	{
		id: "deep-scan-array",
		name: "Deep Scan Array",
		category: "survey",
		rpCost: 1000,
		difficulty: 1.5,
		description: "Penetrating gravimetric sensors capable of mapping deep subsurface structure.",
		effectText: "Mountable: Deep Scan Array (deep deposits, 1.75× scan speed).",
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
		effectText:
			"Research prerequisite for Nano-Manufacturing. Light armor is reserved for future gameplay.",
		prerequisites: ["fabrication-methods"],
	},
	{
		id: "nano-manufacturing",
		name: "Nano-Manufacturing",
		category: "industry",
		rpCost: 1000,
		difficulty: 1.6,
		description: "Molecular-scale assembly lines produce components with near-zero tolerance error.",
		effectText: "Heavy armor is reserved for future gameplay. No direct empire-wide bonus.",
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
		effectText: "Mountable: Large Fuel Tank.",
		prerequisites: ["maintenance-doctrine"],
	},
	{
		id: "fleet-logistics",
		name: "Fleet Logistics",
		category: "logistics",
		rpCost: 500,
		difficulty: 1.4,
		description: "Multi-ship resupply coordination and underway replenishment protocols.",
		effectText: "Mountable: Massive Fuel Tank.",
		prerequisites: ["supply-optimization"],
	},
	{
		id: "rapid-refit",
		name: "Rapid Refit",
		category: "logistics",
		rpCost: 1000,
		difficulty: 1.5,
		description: "Modular ship architecture and pre-staged component bundles cut major refit time.",
		effectText: "Mountable: Full Maintenance Bay.",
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
		effectText: "Research prerequisite for Applied Physics. No direct empire-wide bonus.",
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
		effectText: "Research prerequisite for Unified Field Theory. No direct empire-wide bonus.",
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
		effectText: "Theoretical research. No direct empire-wide bonus.",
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
		effectText: "Unlocks hydroponics installation. Colony food production enables population growth.",
		prerequisites: [],
	},
	{
		id: "genetic-medicine",
		name: "Genetic Medicine",
		category: "biology",
		rpCost: 250,
		difficulty: 1.3,
		description: "Targeted gene therapies and population health monitoring improve colony longevity.",
		effectText: "Research prerequisite for Xenobiology. No direct empire-wide bonus.",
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
		effectText: "Mountable: Large Crew Quarters.",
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
		effectText: "Research prerequisite for Terraforming. No direct fleet bonus.",
		prerequisites: ["genetic-medicine", "closed-cycle-life-support"],
	},
	{
		id: "terraforming",
		name: "Terraforming",
		category: "biology",
		rpCost: 1000,
		difficulty: 1.6,
		description:
			"Long-duration atmospheric seeding, ice delivery, and microorganism introduction can transform a hostile world over decades.",
		effectText:
			"Terraforming projects are reserved for future gameplay. No direct empire-wide bonus.",
		prerequisites: ["xenobiology"],
	},
	// --- Propulsion & Power ---
	{
		id: "compact-fission",
		name: "Compact Fission",
		category: "propulsion",
		rpCost: 240,
		difficulty: 1.25,
		description: "Efficient reactor cooling allows lighter power plants.",
		effectText: "Mountable: Compact Fission Reactor (16 MW, 2 kg fuel/day).",
		prerequisites: [],
	},
	{
		id: "fusion-power",
		name: "Fusion Power",
		category: "propulsion",
		rpCost: 850,
		difficulty: 1.5,
		description: "Confined fusion delivers high electrical output for large ships.",
		effectText: "Mountable: Fusion Power Plant (64 MW, 5 kg fuel/day).",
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

export function findResearch(techId: string | null): ResearchDefinition | undefined {
	return RESEARCH_DEFS.find((entry) => entry.id === techId);
}
