import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { allocateCapacity } from "../math/capacity-allocation";

describe("ordered capacity allocation", () => {
	it("fills in queue order and skips paused and blocked claims", () => {
		expect(
			allocateCapacity(
				[
					{ allocationPct: 80, blocked: true },
					{ allocationPct: 60 },
					{ allocationPct: 100, paused: true },
					{ allocationPct: 70 },
					{ allocationPct: 100 },
				],
				20,
			),
		).toEqual([0, 12, 0, 8, 0]);
	});

	it("rolls unused BP from a finishing job without exceeding requested shares", () => {
		expect(
			allocateCapacity([{ allocationPct: 100, maxCapacity: 5 }, { allocationPct: 75 }], 20),
		).toEqual([5, 15]);
		expect(allocateCapacity([{ allocationPct: 20 }, { allocationPct: 30 }], 20)).toEqual([4, 6]);
	});

	it("conserves capacity across arbitrary ordered jobs", () => {
		fc.assert(
			fc.property(
				fc.array(
					fc.record({
						allocationPct: fc.integer({ min: 1, max: 100 }),
						paused: fc.boolean(),
						blocked: fc.boolean(),
					}),
				),
				(jobs) => {
					const grants = allocateCapacity(jobs, 100);
					const eligible = jobs.map((job) => (job.paused || job.blocked ? 0 : job.allocationPct));
					expect(grants.reduce((a, b) => a + b, 0)).toBeCloseTo(
						Math.min(
							100,
							eligible.reduce((a, b) => a + b, 0),
						),
					);
					grants.forEach((grant, i) => {
						expect(grant).toBeGreaterThanOrEqual(0);
						expect(grant).toBeLessThanOrEqual(eligible[i]);
					});
				},
			),
		);
	});
});
