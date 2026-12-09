import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { computeColonySupplies } from "../core/colony-economy";
import { defaultGovernorPolicy } from "../core/governor";
import {
	CONTACT_COLORS,
	type ContactPing,
	getColonyBottleneckBadge,
	getOperationContacts,
	getOperationHazards,
	getOperationRoutes,
	MAX_OPERATION_LEGS,
	type OperationHazards,
	ROUTE_COLORS,
} from "../core/operations-map";
import { getColonyEnvironment } from "../core/site-profiles";
import { state } from "../core/state";
import type { WreckState } from "../core/wrecks";
import { weatherWindows } from "../math/hazards";
import { OperationsOverlay } from "../rendering/operations-overlay";
import type { AnomalyState, ColonyState, MissionStep, ShipEntry } from "../types";

function ship(name: string, orders: Omit<MissionStep, "id">[], overrides: Partial<ShipEntry> = {}) {
	return {
		data: { name, type: "Ship" },
		maintenance: { hullIntegrity: 100 },
		hostPlanetName: "Home",
		shipState: "orbiting",
		fuelKg: 500,
		missionOrders: orders.map((step, index) => ({ ...step, id: `${name}-${index}` })),
		missionOrderIndex: 0,
		...overrides,
	} as ShipEntry;
}

function wreck(bodyName: string, overrides: Partial<WreckState> = {}): WreckState {
	return {
		id: bodyName,
		bodyName,
		name: `${bodyName} derelict`,
		source: "contact",
		salvage: { iron: 100 },
		strandedPersonIds: [],
		rescueDeadlineDay: null,
		createdDay: 1,
		decayEndDay: 181,
		...overrides,
	};
}

function anomaly(bodyName: string, status: AnomalyState["status"]): AnomalyState {
	return { bodyName, status, progress: 0, id: "sealed-lava-tube" };
}

const quiet: OperationHazards = { flare: undefined, radiation: [] };

function sceneFixture() {
	const source = new THREE.Vector3();
	const moon = new THREE.Vector3();
	const behind = new THREE.Vector3(0, 0, 12);
	const scene = new THREE.Scene();
	const texture = new THREE.Texture();
	const anchors: Record<string, THREE.Vector3> = { Source: source, Moon: moon, Behind: behind };
	const overlay = new OperationsOverlay(
		(name) => {
			const position = anchors[name];
			return position && { readPosition: (out) => out.copy(position) };
		},
		{ readPosition: (out) => out.copy(source) },
		texture,
	);
	scene.add(overlay.group);
	return { overlay, scene, source, moon, texture };
}

describe("Operations routes", () => {
	it("shows the next haul leg, kit hold, exhausted load wait, and fuel-blocked departure", () => {
		const haul = [
			{ type: "load-cargo", targetBodyName: "Home", itemId: "*raw", maxWaitDays: 7 },
			{ type: "transfer-to", target: "Market" },
			{ type: "repeat" },
		] satisfies Omit<MissionStep, "id">[];
		const carrier = ship("Carrier", haul);
		const waiting = ship("Waiting", haul, {
			cargoTransfer: { stepId: "Waiting-0", carryKg: 100, movedUnits: 0, elapsedDays: 7 },
		});
		const deployment = ship("Deployment", [
			{
				type: "load-cargo",
				targetBodyName: "Home",
				itemId: "flat-outpost-kit",
				holdReason: "Waiting for Outpost Kit",
			},
			{ type: "transfer-to", target: "Frontier" },
			{ type: "unload-cargo", targetBodyName: "Frontier", itemId: "flat-outpost-kit", deploy: true },
		]);
		const empty = ship("Empty", haul, { fuelKg: 0, missionOrderIndex: 1 });
		const legs = getOperationRoutes([carrier, waiting, deployment, empty], new Map(), new Set(), 20);
		expect(legs).toEqual([
			{ shipName: "Waiting", targetName: "Market", status: "stalled" },
			{ shipName: "Deployment", targetName: "Frontier", status: "stalled" },
			{ shipName: "Empty", targetName: "Market", status: "stalled" },
			{ shipName: "Carrier", targetName: "Market", status: "healthy" },
		]);
		expect(legs.map(({ status }) => ROUTE_COLORS[status])).toEqual([
			"#e0a030",
			"#e0a030",
			"#e0a030",
			"#3fb6a8",
		]);
	});

	it("prioritizes rescue legs with under 10 days or negative ETA slack across the cap", () => {
		const rescue = (name: string, target: string, transferTimeDays: number) =>
			ship(
				name,
				[
					{ type: "transfer-to", target },
					{ type: "transfer-to", target: "Home", rescueReturn: true },
				],
				{
					shipState: "transferring",
					transferTarget: target,
					transferTimeDays,
					transferStartTime: 20,
					missionTransferStepId: `${name}-0`,
				},
			);
		const contacts = getOperationContacts(
			{
				wrecks: [
					wreck("Soon", { rescueDeadlineDay: 29, strandedPersonIds: ["pilot"] }),
					wreck("Far", { rescueDeadlineDay: 40, strandedPersonIds: ["pilot"] }),
				],
			},
			20,
			() => true,
		);
		const healthy = Array.from({ length: MAX_OPERATION_LEGS }, (_, i) =>
			rescue(`On-time ${i}`, "Far", 20),
		);
		const legs = getOperationRoutes(
			[...healthy, rescue("Expiring", "Soon", 2), rescue("Late", "Far", 21)],
			contacts,
			new Set(),
			20,
		);
		expect(legs).toHaveLength(16);
		expect(
			legs.slice(0, 3).map(({ shipName, status }) => [shipName, status, ROUTE_COLORS[status]]),
		).toEqual([
			["Expiring", "urgent", "#e05050"],
			["Late", "urgent", "#e05050"],
			["On-time 0", "healthy", "#3fb6a8"],
		]);
	});

	it("includes field supply deliveries and salvage runs but not unrelated or finished transfers", () => {
		const delivery = ship("Supply run", [
			{ type: "transfer-to", target: "Field" },
			{ type: "unload-cargo", targetBodyName: "Field", itemId: "supplies" },
		]);
		const salvage = ship("Salvager", [
			{ type: "transfer-to", target: "Debris" },
			{ type: "load-cargo", targetBodyName: "Debris", itemId: "*salvage", wreckId: "wreck-1" },
		]);
		const passenger = ship("Passenger", [{ type: "transfer-to", target: "Field" }]);
		const finished = { ...salvage, missionOrderIndex: salvage.missionOrders.length };
		expect(
			getOperationRoutes([passenger, delivery, salvage, finished], new Map(), new Set(["Field"]), 20),
		).toEqual([
			{ shipName: "Supply run", targetName: "Field", status: "healthy" },
			{ shipName: "Salvager", targetName: "Debris", status: "healthy" },
		]);
	});
});

describe("Operations contacts", () => {
	it("stacks by body, prioritizes live distress, and ignores resolved, hidden, or empty contacts", () => {
		const lost = wreck("Luna", { strandedPersonIds: ["pilot"], rescueDeadlineDay: 23 });
		const frontier = {
			anomalies: [
				anomaly("Luna", "signature"),
				anomaly("Europa", "expedition"),
				anomaly("Done", "resolved"),
				anomaly("Hidden", "hidden"),
			],
			wrecks: [
				lost,
				wreck("Luna"),
				wreck("Europa"),
				wreck("Ceres", { strandedPersonIds: ["deceased"], rescueDeadlineDay: 40 }),
				wreck("Empty", { salvage: { iron: 0, copper: Infinity } }),
				wreck("Dust", { salvage: { iron: 0.5 } }),
				wreck("Pack", { salvage: { "flat-mine": 0.5 } }),
			],
		};
		const living = (id: string) => id === "pilot";
		const contacts = getOperationContacts(frontier, 20, living);
		expect([...contacts.keys()]).toEqual(["Luna", "Europa", "Ceres", "Pack"]);
		expect(contacts.get("Luna")).toMatchObject({
			kind: "distress",
			count: 3,
			counts: { distress: 1, anomaly: 1, salvage: 1 },
		});
		expect(contacts.get("Europa")).toMatchObject({ kind: "anomaly", count: 2 });
		expect(contacts.get("Ceres")).toMatchObject({ kind: "salvage", count: 1 });
		expect([...contacts.values()].map(({ kind }) => CONTACT_COLORS[kind])).toEqual([
			"#ef4444",
			"#a78bfa",
			"#f59e0b",
			"#f59e0b",
		]);
		expect(getOperationContacts(frontier, 23, living).get("Luna")?.kind).toBe("anomaly");
		expect(lost).toMatchObject({
			rescueDeadlineDay: 23,
			strandedPersonIds: ["pilot"],
			salvage: { iron: 100 },
		});
	});
});

describe("Hazard ring targets", () => {
	const input = {
		seed: 42,
		day: 0,
		luminosity: 6,
		hasFlareAlmanac: false,
		radiationMoons: ["Io", "Europa"],
		shipTargets: new Set<string>(),
	};

	it("uses the actual flare forecast and radius for watch and active windows", () => {
		const event = weatherWindows(42, 0, 200, "flare").next().value;
		if (!event) throw new Error("Missing expected flare window");
		expect(getOperationHazards(input).flare).toBeUndefined();
		expect(getOperationHazards({ ...input, day: event.start - 20 }).flare).toBeUndefined();
		expect(
			getOperationHazards({ ...input, day: event.start - 20, hasFlareAlmanac: true }).flare,
		).toEqual({ radiusAU: 2, active: false });
		expect(getOperationHazards({ ...input, day: event.start - 5 }).flare).toEqual({
			radiusAU: 2,
			active: false,
		});
		expect(getOperationHazards({ ...input, day: event.start }).flare).toEqual({
			radiusAU: 2,
			active: true,
		});
		expect(getOperationHazards({ ...input, day: event.end }).flare).toBeUndefined();
	});

	it("shows radiation moons on selection, ship presence/destination, or during a spike", () => {
		const event = weatherWindows(42, 0, 60, "radiation").next().value;
		if (!event) throw new Error("Missing expected radiation window");
		expect(getOperationHazards(input).radiation).toEqual([]);
		expect(
			getOperationHazards({
				...input,
				selectedBodyName: "Io",
				shipTargets: new Set(["Europa", "Luna"]),
			}).radiation,
		).toEqual([
			{ bodyName: "Io", active: false },
			{ bodyName: "Europa", active: false },
		]);
		expect(getOperationHazards({ ...input, day: event.start - 1 }).radiation).toEqual([]);
		expect(getOperationHazards({ ...input, day: event.start }).radiation).toEqual([
			{ bodyName: "Io", active: true },
			{ bodyName: "Europa", active: true },
		]);
	});
});

describe("Colony bottleneck labels", () => {
	it("picks low runway, then the limiting mineral, then fuel or staffing, and stays quiet when healthy", () => {
		const colony: ColonyState = {
			name: "Test Site",
			bodyName: "Test Site",
			population: 100_000,
			habitability: 1,
			installations: {
				constructionFactory: 1,
				repairYard: 0,
				fuelDepot: 1,
				mine: 0,
				lab: 0,
				school: 0,
				academy: 0,
				storage: 0,
				shipyard: 0,
				automatedMine: 0,
				massDriver: 0,
				fuelRefinery: 0,
				hydroponics: 0,
			},
			stockpile: { fuelKg: 0, supplies: 0, resources: {}, flatPacked: {} },
			constructionProjects: [],
			productionProjects: [
				{
					id: "kit",
					itemId: "flat-outpost-kit",
					totalBp: 500,
					progressBp: 0,
					resourceCost: { palladium: 100 },
					consumed: {},
					quantityRemaining: 1,
					totalQuantity: 1,
					allocationPct: 100,
					paused: false,
				},
			],
			shipbuildProjects: [],
			researchPoints: 0,
			massDriverTarget: null,
			massDriverResource: null,
			academyTrack: "science",
			academyProgress: 0,
			instructorId: null,
			instructorFocus: null,
			governorId: null,
			governorPolicy: defaultGovernorPolicy(),
		};
		const { deficit } = computeColonySupplies(
			colony,
			state.supplyMultiplier,
			getColonyEnvironment(colony),
		);
		colony.stockpile.supplies = deficit * 8.5;
		expect(getColonyBottleneckBadge(colony)).toBe("Supplies 8d");
		colony.stockpile.supplies = deficit * 120;
		expect(getColonyBottleneckBadge(colony)).toBe("Needs Pd");
		colony.stockpile.resources.palladium = 100;
		expect(getColonyBottleneckBadge(colony)).toBe("No Fuel");
		colony.stockpile.fuelKg = 10_000;
		expect(getColonyBottleneckBadge(colony)).toBeNull();
		colony.population = 1;
		expect(getColonyBottleneckBadge(colony)).toBe("Low Staff");
	});
});

describe("OperationsOverlay render pool", () => {
	it("hits the rendered screen-space ping, excluding clipped, hidden, and disposed pings", () => {
		const { overlay, moon } = sceneFixture();
		const camera = new THREE.PerspectiveCamera(60, 2, 0.1, 100);
		camera.position.z = 10;
		camera.updateMatrixWorld();
		const canvas = { left: 50, top: 30, width: 800, height: 400 };
		const contacts = getOperationContacts(
			{ anomalies: [anomaly("Moon", "discovered"), anomaly("Behind", "signature")] },
			0,
			() => false,
		);
		overlay.refresh({ routes: [], contacts, hazards: quiet });
		overlay.update(1, canvas.height);
		expect(overlay.hitTest(450, 214, camera, canvas)).toBe("Moon");
		expect(overlay.hitTest(450, 250, camera, canvas)).toBeUndefined();
		moon.x = 2;
		overlay.update(1, canvas.height);
		expect(overlay.hitTest(450, 214, camera, canvas)).toBeUndefined();
		expect(overlay.hitTest(519, 214, camera, canvas)).toBe("Moon");
		overlay.visible = false;
		expect(overlay.hitTest(519, 214, camera, canvas)).toBeUndefined();
		overlay.visible = true;
		overlay.dispose();
		expect(overlay.hitTest(519, 214, camera, canvas)).toBeUndefined();
	});

	it("updates live endpoints without replacing geometry or rewriting unchanged route colors and disposes shared resources once", () => {
		const { overlay, source, moon, texture, scene } = sceneFixture();
		const routes = [{ shipName: "Source", targetName: "Moon", status: "healthy" }] as const;
		const contacts = new Map<string, ContactPing>();
		const hazards: OperationHazards = {
			flare: { radiusAU: 1, active: true },
			radiation: [
				{ bodyName: "Moon", active: false },
				{ bodyName: "Behind", active: true },
			],
		};
		overlay.refresh({ routes, contacts, hazards });
		const line = overlay.group.children.find(
			(child): child is THREE.LineSegments => child instanceof THREE.LineSegments,
		);
		if (!line) throw new Error("Missing route line pool");
		const { geometry } = line;
		const colors = geometry.getAttribute("color") as THREE.BufferAttribute;
		const version = colors.version;
		overlay.refresh({ routes: [{ ...routes[0] }], contacts, hazards });
		source.set(1, 2, 3);
		moon.set(4, 5, 6);
		overlay.update(0, 400);
		expect(geometry.drawRange.count).toBe(2);
		expect(Array.from(geometry.attributes.position.array.slice(0, 6))).toEqual([1, 2, 3, 4, 5, 6]);
		expect(line.geometry).toBe(geometry);
		expect(colors.version).toBe(version);

		const resources = new Set<THREE.BufferGeometry | THREE.Material | THREE.Texture>([texture]);
		const rings = overlay.group.children.filter((child) => child instanceof THREE.Mesh);
		expect(rings).toHaveLength(2);
		expect(rings[0].geometry).toBe(rings[1].geometry);
		expect(rings[0].material).not.toBe(rings[1].material);
		for (const child of overlay.group.children) {
			if (
				child instanceof THREE.Line ||
				child instanceof THREE.Points ||
				child instanceof THREE.Mesh
			) {
				resources.add(child.geometry);
				if (!Array.isArray(child.material)) resources.add(child.material);
			}
		}
		const disposed = vi.fn();
		for (const resource of resources) resource.addEventListener("dispose", disposed);
		expect(() => {
			overlay.dispose();
			overlay.dispose();
		}).not.toThrow();
		expect(scene.children).not.toContain(overlay.group);
		expect(disposed).toHaveBeenCalledTimes(resources.size);
	});
});
