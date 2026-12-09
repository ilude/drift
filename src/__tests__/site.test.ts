import { describe, expect, it } from "vitest";
import { getSolSystem } from "../data/sol-data";
import { computeSiteProfile, hasSiteFieldSynergy } from "../math/site";

const { bodies, luminosity, homeworldBodyName } = getSolSystem();

function solSite(name: string, parentName?: string, techs?: ReadonlySet<string>, shielded = false) {
	const parent = bodies.find((body) => body.name === parentName);
	const body = (parent?.moons ?? bodies).find((candidate) => candidate.name === name);
	if (!body) throw new Error(`Missing Sol body: ${name}`);
	return computeSiteProfile(body, parent, luminosity, techs, shielded, name === homeworldBodyName);
}

describe("planetary comparative advantage", () => {
	it.each([
		[
			"Mercury",
			undefined,
			0.387,
			"Blazing",
			"Moderate",
			"Scorched",
			true,
			false,
			1.4,
			1.1,
			2,
			1.5,
			1.25,
		],
		["Venus", undefined, 0.723, "Solar-Rich", "Deep", "Hothouse", true, false, 1.25, 1, 1, 2, 1.5],
		["Earth", undefined, 1, "Normal", "Deep", "Temperate", true, false, 1, 1, 1, 1, 1],
		["Luna", "Earth", 1, "Normal", "Shallow", "Temperate", false, false, 1, 1.25, 2, 1, 1],
		["Mars", undefined, 1.524, "Normal", "Moderate", "Temperate", false, false, 1, 1.1, 2, 1, 1],
		["Ceres", undefined, 2.77, "Dim", "Negligible", "Cold", false, false, 0.8, 1.3, 2, 1.25, 1],
		["Europa", "Jupiter", 5.203, "Dim", "Shallow", "Cryo", false, true, 0.8, 1.25, 2, 1.25, 1],
		["Titan", "Saturn", 9.537, "Dim", "Shallow", "Cryo", false, true, 0.8, 1.25, 2, 1.25, 1],
	] as const)("assigns %s its physical and economic bands", (name, parent, au, solar, well, thermal, denseCore, radiationBelt, industry, shipyard, massDriver, supplyUpkeep, constructionBp) => {
		const site = solSite(name, parent);
		expect(site.insolation).toBeCloseTo(1 / au ** 2, 12);
		expect(site.equilibriumTempK).toBeCloseTo(278 / Math.sqrt(au));
		expect(site).toMatchObject({ solar, well, thermal, denseCore, radiationBelt });
		expect(site.multipliers).toMatchObject({
			industry,
			shipyard,
			massDriver,
			supplyUpkeep,
			constructionBp,
			mining: denseCore ? 1.2 : 1,
			research: thermal === "Cryo" ? 1.25 : 1,
		});
		expect(site.tags.length).toBeLessThanOrEqual(3);
		for (const multiplier of Object.values(site.multipliers)) {
			expect(multiplier).toBeGreaterThanOrEqual(0.5);
			expect(multiplier).toBeLessThanOrEqual(2);
		}
	});

	it("keeps Earth baseline habitable and describes physical conditions without mineral disclosure", () => {
		const earth = solSite("Earth");
		expect(earth.tags.map(({ label }) => label)).toEqual(["Temperate", "Deep Well", "Dense Core"]);
		expect(earth.multipliers.habitability).toBe(1);
		expect(earth.surfaceGravityG).toBeCloseTo(1, 2);
		expect(earth.escapeVelocityKmS).toBeCloseTo(11.19, 2);
		expect(earth.densityGcm3).toBeCloseTo(5.51, 2);
		expect(earth.snowLineAU).toBe(2.7);
		expect(solSite("Venus").tags[0].label).toBe("Hothouse");
	});

	it("scales insolation and the snow line around an M dwarf and penalizes a heavy super-Earth", () => {
		const rocky = {
			name: "B-1",
			type: "Planet",
			_category: "rocky",
			distance: 1,
			radius: 9_000,
			mass: 2e25,
		};
		const dim = computeSiteProfile(rocky, null, 0.02);
		const sol = computeSiteProfile(rocky, null, 1);
		expect(dim.insolation).toBe(0.02);
		expect(dim.snowLineAU).toBeCloseTo(2.7 * Math.sqrt(0.02));
		expect(dim.equilibriumTempK / sol.equilibriumTempK).toBeCloseTo(0.02 ** 0.25);
		expect(dim).toMatchObject({ solar: "Dim", thermal: "Cryo", well: "Deep", heavyGravity: true });
		expect(dim.multipliers).toMatchObject({ massDriver: 0.5, shipyard: 0.75, industry: 0.8 });
	});

	it("counters dim solar flux, microgravity, excess upkeep and docked radiation narrowly", () => {
		const techs = new Set(["fusion-power", "genetic-medicine", "closed-cycle-life-support"]);
		expect(solSite("Ceres").multipliers.habitability).toBe(0.8);
		expect(solSite("Ceres", undefined, techs).multipliers).toMatchObject({
			industry: 1,
			habitability: 1,
		});
		expect(solSite("Venus", undefined, techs).multipliers).toMatchObject({
			supplyUpkeep: 1.5,
			constructionBp: 1.5,
		});
		expect(solSite("Europa", "Jupiter").multipliers).toMatchObject({
			habitability: 0.7,
			dockedMorale: 0.5,
		});
		expect(solSite("Europa", "Jupiter", techs, true).multipliers).toMatchObject({
			habitability: 0.7,
			dockedMorale: 1,
			supplyUpkeep: 1.125,
		});
		expect(solSite("Ganymede", "Jupiter").radiationBelt).toBe(false);
	});

	it("matches natural domains without treating every category as a specialization", () => {
		expect(hasSiteFieldSynergy(solSite("Venus"), "industry")).toBe(true);
		expect(hasSiteFieldSynergy(solSite("Luna", "Earth"), "propulsion")).toBe(true);
		expect(hasSiteFieldSynergy(solSite("Earth"), "biology")).toBe(true);
		expect(hasSiteFieldSynergy(solSite("Europa", "Jupiter"), "survey")).toBe(true);
		expect(hasSiteFieldSynergy(solSite("Europa", "Jupiter"), "industry")).toBe(false);
	});
});
