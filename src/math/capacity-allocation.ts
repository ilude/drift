export interface CapacityJob {
	allocationPct: number;
	paused?: boolean;
	blocked?: boolean;
	maxCapacity?: number;
}

/** Each job may claim at most its share of total capacity, in queue order. */
export function allocateCapacity(
	jobs: readonly CapacityJob[],
	totalCapacity: number,
	availableCapacity = totalCapacity,
): number[] {
	let remaining = Math.max(0, Math.min(totalCapacity, availableCapacity));
	return jobs.map((job) => {
		if (job.paused || job.blocked || !Number.isFinite(job.allocationPct)) return 0;
		const requested = (totalCapacity * Math.max(0, job.allocationPct)) / 100;
		const allocation = Math.max(0, Math.min(requested, remaining, job.maxCapacity ?? Infinity));
		remaining -= allocation;
		return allocation;
	});
}
