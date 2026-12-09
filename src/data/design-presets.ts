import type { CommandCondition, CommandEntry, CommandType } from "../types";
import type { ComponentCategory } from "./components";
import type { DesignRole } from "./ship-designs";

export interface MissionPreset {
	id: string;
	role: DesignRole;
	label: string;
	drive: { priority: "thrust" | "efficiency"; powerPct: number; sizeHS: number; tierId?: string };
	systems: readonly (
		| { category: ComponentCategory; count: number }
		| { componentId: string; count: number }
	)[];
	goals: readonly (
		| { metric: "surveyLevel" | "cargoCapacityKg" | "fuelCapacityKg"; min: number; warning: string }
		| { metric: "roundTrip"; warning: string }
		| { metric: "endurance"; warning: string }
	)[];
}

function standingOrder(
	id: string,
	command: CommandType,
	condition: CommandCondition,
): CommandEntry {
	return { id, command, condition, enabled: true, origin: "ship" };
}

const safetyOrders = (fuel: number, hull: number, morale: number) => [
	standingOrder("fuel-check", "return-to-base", { type: "fuel-below", threshold: fuel }),
	standingOrder("hull-check", "overhaul", { type: "hull-below", threshold: hull }),
	standingOrder("morale-check", "shore-leave", { type: "morale-below", threshold: morale }),
];
const idleOrder = standingOrder("idle", "idle", { type: "always" });

export const ROLE_STANDING_ORDERS: Readonly<Record<DesignRole, readonly CommandEntry[]>> = {
	surveyor: [
		...safetyOrders(35, 60, 50),
		standingOrder("survey", "survey-nearest", { type: "always" }),
	],
	tanker: [
		standingOrder("fuel-check", "return-to-base", { type: "fuel-below", threshold: 20 }),
		standingOrder("tanker", "refuel-ship", { type: "always" }),
	],
	freighter: [...safetyOrders(20, 30, 40), idleOrder],
	custom: [...safetyOrders(20, 30, 40), idleOrder],
};

export const ROLE_LAUNCH_GUIDANCE: Readonly<Record<DesignRole, string>> = {
	surveyor: "Select ship to review autonomous survey orders.",
	tanker: "Select ship to review refueling orders and its return reserve.",
	freighter: "Select ship to assign a haul route or mission macro.",
	custom: "Select ship to give it a mission or standing orders.",
};

const coreSystems = [
	{ category: "bridge", count: 1 },
	{ category: "crew-quarters", count: 1 },
	{ category: "maintenance-bay", count: 1 },
] as const;

const openingSystems = (ids: readonly string[]) =>
	["bridge-standard", "reactor-fission", "sensor-basic", ...ids].map((componentId) => ({
		componentId,
		count: 1,
	}));
const openingGoals: MissionPreset["goals"] = [
	{ metric: "surveyLevel", min: 1, warning: "Mount a survey suite to discover deposits." },
	{ metric: "roundTrip", warning: "Aim for a return without refueling, even at opposition." },
	{
		metric: "endurance",
		warning: "Allow time to survey and return before the crew's deployment limit.",
	},
];

export const OPENING_PRESETS = [
	{
		id: "local-hopper",
		role: "surveyor",
		label: "Local Hopper",
		description: "Survey the local moon and haul kits or ore.",
		drive: { priority: "thrust", tierId: "conventional", powerPct: 100, sizeHS: 5 },
		systems: openingSystems(["crew-small", "fuel-small", "cargo-small"]),
		goals: openingGoals,
	},
	{
		id: "system-surveyor",
		role: "surveyor",
		label: "System Surveyor",
		description: "Chart distant planets, belts and outer moons early.",
		drive: { priority: "thrust", tierId: "conventional", powerPct: 100, sizeHS: 15 },
		systems: openingSystems(["crew-standard", "fuel-standard", "maint-basic"]),
		goals: openingGoals,
	},
] as const satisfies readonly (MissionPreset & { description: string })[];

export const DESIGN_PRESETS: readonly MissionPreset[] = [
	{
		id: "surveyor",
		role: "surveyor",
		label: "Surveyor",
		drive: { priority: "thrust", powerPct: 100, sizeHS: 10 },
		systems: [
			...coreSystems,
			{ category: "fuel-tank", count: 1 },
			{ category: "sensor-suite", count: 1 },
		],
		goals: [
			{ metric: "surveyLevel", min: 1, warning: "Mount a survey suite to discover deposits." },
			{ metric: "roundTrip", warning: "Aim for a return without refueling, even at opposition." },
		],
	},
	{
		id: "freighter",
		role: "freighter",
		label: "Freighter",
		drive: { priority: "efficiency", powerPct: 50, sizeHS: 25 },
		systems: [
			...coreSystems,
			{ category: "fuel-tank", count: 2 },
			{ category: "cargo-bay", count: 2 },
		],
		goals: [
			{ metric: "cargoCapacityKg", min: 50_000, warning: "Aim for at least 50 t of cargo space." },
			{ metric: "roundTrip", warning: "Aim for a return without refueling, even at opposition." },
		],
	},
	{
		id: "tanker",
		role: "tanker",
		label: "Tanker",
		drive: { priority: "efficiency", powerPct: 50, sizeHS: 25 },
		systems: [...coreSystems, { category: "fuel-tank", count: 3 }],
		goals: [
			{ metric: "fuelCapacityKg", min: 150_000, warning: "Aim for at least 150 t of fuel storage." },
			{ metric: "roundTrip", warning: "Reserve enough fuel to return after delivering fuel." },
		],
	},
	{
		id: "custom",
		role: "custom",
		label: "Custom",
		drive: { priority: "thrust", powerPct: 100, sizeHS: 10 },
		systems: [...coreSystems, { category: "fuel-tank", count: 1 }],
		goals: [],
	},
	...OPENING_PRESETS,
];
