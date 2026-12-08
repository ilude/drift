import type { ComponentCategory } from "./components";
import type { DesignRole } from "./ship-designs";

export interface MissionPreset {
	role: DesignRole;
	label: string;
	drive: { priority: "thrust" | "efficiency"; powerPct: number; sizeHS: number };
	systems: readonly { category: ComponentCategory; count: number }[];
	goals: readonly (
		| { metric: "surveyLevel" | "cargoCapacityKg" | "fuelCapacityKg"; min: number; warning: string }
		| { metric: "roundTrip"; warning: string }
	)[];
}

const coreSystems = [
	{ category: "bridge", count: 1 },
	{ category: "crew-quarters", count: 1 },
	{ category: "maintenance-bay", count: 1 },
] as const;

export const DESIGN_PRESETS: readonly MissionPreset[] = [
	{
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
		role: "custom",
		label: "Custom",
		drive: { priority: "thrust", powerPct: 100, sizeHS: 10 },
		systems: [...coreSystems, { category: "fuel-tank", count: 1 }],
		goals: [],
	},
];
