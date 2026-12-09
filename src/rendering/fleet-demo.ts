import { state } from "../core/state";
import type { CommandTree } from "../types";
import { createShip } from "./ship-transfer";

const TANKER_ORDERS: CommandTree = {
	entries: [
		{
			id: "fuel-check",
			command: "refuel",
			condition: { type: "fuel-below", threshold: 30 },
			enabled: true,
			origin: "ship",
		},
		{
			id: "hull-check",
			command: "overhaul",
			condition: { type: "hull-below", threshold: 30 },
			enabled: true,
			origin: "ship",
		},
		{
			id: "morale-check",
			command: "shore-leave",
			condition: { type: "morale-below", threshold: 40 },
			enabled: true,
			origin: "ship",
		},
		{
			id: "refuel-fleet",
			command: "refuel-ship",
			condition: { type: "always" },
			enabled: true,
			origin: "ship",
		},
		{ id: "idle", command: "idle", condition: { type: "always" }, enabled: true, origin: "ship" },
	],
};

/** Place the original Sol sandbox fleet on a freshly initialized homeworld. */
export function placeFleetDemo(): void {
	state.isSandboxDemo = true;
	const designs = [...state.shipDesigns.values()];
	const explorer = designs.find((d) => d.name === "Explorer");
	const tanker = designs.find((d) => d.name === "Tanker");
	for (const [name, hostPlanetName] of [
		["Explorer", state.homeworldBodyName],
		["Magellan", "Mars"],
		["Kepler", "Jupiter"],
		["Vespucci", "Saturn"],
		["Zheng He", "Venus"],
		["Shackleton", state.homeworldBodyName],
	]) {
		createShip({ name: `ISS ${name}`, hostPlanetName, designId: explorer?.id });
	}
	for (const [name, hostPlanetName] of [
		["Sheetz", state.homeworldBodyName],
		["Wawa", "Jupiter"],
	]) {
		createShip({
			name: `ISS ${name}`,
			hostPlanetName,
			color: "#ffaa33",
			designId: tanker?.id,
			commandTree: structuredClone(TANKER_ORDERS),
		});
	}
}
