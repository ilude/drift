type Weather = "flare" | "radiation";
type Window = { start: number; end: number; cycle: number };
const SCHEDULE = {
	flare: { cadence: 135, jitter: 45, duration: 8, salt: 0x1376cb },
	radiation: { cadence: 45, jitter: 15, duration: 3, salt: 0x4f5983 },
};

export const LIGHT_SHIELDING_HP = 10;
export const HEAVY_SHIELDING_HP = 30;

export function flareZoneRadiusAU(luminosity: number): number {
	return Math.sqrt(luminosity / 1.5);
}

export function isInFlareZone(distanceAU: number, luminosity: number): boolean {
	return distanceAU > 0 && distanceAU <= flareZoneRadiusAU(luminosity);
}

/** Each cycle starts up to `jitter` days early. Adjacent flares are 90–180 days apart. */
function eventWindow(seed: number, cycle: number, weather: Weather): Window {
	const { cadence, jitter, duration, salt } = SCHEDULE[weather];
	let hash = Math.imul(seed ^ salt ^ cycle, 0x45d9f3b);
	hash = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b);
	const start = cycle * cadence - (((hash ^ (hash >>> 16)) >>> 0) % (jitter + 1));
	return { start, end: start + duration, cycle };
}

export function* weatherWindows(seed: number, from: number, to: number, weather: Weather) {
	const { cadence, jitter } = SCHEDULE[weather];
	for (
		let cycle = Math.max(1, Math.floor(from / cadence));
		cycle * cadence <= to + jitter;
		cycle++
	) {
		const window = eventWindow(seed, cycle, weather);
		if (window.end > from && window.start <= to) yield window;
	}
}

export function weatherOverlap(seed: number, from: number, to: number, weather: Weather): number {
	let overlap = 0;
	for (const { start, end } of weatherWindows(seed, from, to, weather)) {
		overlap += Math.min(end, to) - Math.max(start, from);
	}
	return overlap;
}

function forecast(seed: number, day: number, horizon: number, weather: Weather) {
	const window = weatherWindows(seed, day, day + horizon, weather).next().value;
	return window && { ...window, active: day >= window.start };
}

export function getWeather(
	seed: number,
	day: number,
	starLuminosity: number,
	hasFlareAlmanac: boolean,
	site: { distanceAU: number; radiationBelt: boolean },
) {
	return {
		flare: isInFlareZone(site.distanceAU, starLuminosity)
			? forecast(seed, day, hasFlareAlmanac ? 30 : 10, "flare")
			: undefined,
		radiation: site.radiationBelt ? forecast(seed, day, 5, "radiation") : undefined,
	};
}
