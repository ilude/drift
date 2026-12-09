// Ship design interfaces — pure data shapes, no logic, no state.

import type { HullMaterialId } from "./components";

export interface EngineDesign {
	id: string;
	name: string;
	tierId: string;
	powerPct: number;
	sizeHS: number;
	fuelMod: number;
	accelG: number;
	ispS: number;
	massKg: number;
	/** Drive controls and auxiliaries in transit. Old designs derive this from their specs. */
	powerDrawMW?: number;
	isCommercial: boolean;
}

export interface ShipDesignComponent {
	readonly componentId: string;
	readonly count: number;
}

export type DesignRole = "surveyor" | "freighter" | "tanker" | "custom";

export interface OperationalProfile {
	readonly wearMultiplier: number;
	readonly malfunctionMultiplier: number;
	readonly transitMalfunctionMultiplier: number;
	readonly malfDamageMultiplier: number;
	readonly deploymentDays: number;
	/** Null means unmanned and uncapped; safe to round-trip through JSON. */
	readonly effectiveCrewGCap: number | null;
	readonly boilOffPctPerDay: number;
	readonly selfRepairPctPerDay: number;
	readonly navFuelBonus: number;
	readonly surveyLevel: number;
	readonly sensorSpeedBonus: number;
	readonly neuralCopilot: boolean;
	readonly positronicBridge: boolean;
	readonly autonomousCore: boolean;
	readonly hibernation: boolean;
	readonly reactorFuelKgPerDay: number;
	readonly hasRepairPower: boolean;
	readonly replenishmentMultiplier: number;
}

export interface ShipDesign extends Readonly<ShipStats> {
	readonly presetId?: string;
	readonly hullMaterial?: HullMaterialId;
	readonly role?: DesignRole;
	readonly id: string;
	readonly name: string;
	readonly engineDesignId: string;
	readonly engineCount: number;
	readonly components: readonly ShipDesignComponent[];
	readonly familyId: string;
	readonly parentId: string | null;
	readonly revision: number;
	readonly obsolete?: boolean;
}

export const STARTER_ENGINE = {
	name: "Kouri Mark I",
	tierId: "conventional",
	powerPct: 100,
	sizeHS: 10,
};

export const STARTER_HULLS: readonly {
	name: string;
	role: DesignRole;
	components: readonly ShipDesignComponent[];
}[] = [
	{
		name: "Explorer",
		role: "surveyor",
		components: [
			{ componentId: "bridge-standard", count: 1 },
			{ componentId: "reactor-fission", count: 1 },
			{ componentId: "crew-standard", count: 1 },
			{ componentId: "fuel-standard", count: 1 },
			{ componentId: "maint-basic", count: 1 },
			{ componentId: "sensor-basic", count: 1 },
		],
	},
	{
		name: "Tanker",
		role: "tanker",
		components: [
			{ componentId: "bridge-standard", count: 1 },
			{ componentId: "reactor-fission", count: 1 },
			{ componentId: "crew-small", count: 1 },
			{ componentId: "fuel-standard", count: 3 },
			{ componentId: "cargo-standard", count: 2 },
			{ componentId: "maint-basic", count: 1 },
		],
	},
];

export interface ShipStats {
	readonly operationalProfile?: OperationalProfile;
	dryMassKg: number;
	fuelCapacityKg: number;
	cargoCapacityKg: number;
	crewCapacity: number;
	crewRequired: number;
	maxSupplies: number;
	sensorMultiplier: number;
	accelG: number;
	ispS: number;
	armorHp: number;
}
