import { addShipbuildProject, previewShipbuild, shipbuildQueueProblem } from "../core/colonies";
import {
	createShipDesign,
	getPresetDraft,
	previewShipDesign,
	reviseShipDesign,
	type ShipDesignDraft,
	setShipDesignObsolete,
} from "../core/designs";
import { listRouteBodyNames } from "../core/entities";
import { addNotification } from "../core/notifications";
import { state } from "../core/state";
import {
	COMPONENT_DEFS,
	ENGINE_TIER_DEFS,
	getUnlockedEngineTiers,
	HULL_MATERIALS,
} from "../data/components";
import { DESIGN_PRESETS } from "../data/design-presets";
import { findResearch } from "../data/research";
import type { ShipDesign } from "../data/ship-designs";
import { evaluateDesign } from "../math/ship-design-calc";
import { refreshColonyShipyard } from "./colony-panel";
import { DESIGN_BUILDER_HTML, mountDesignBuilder } from "./design-builder";
import { openResearchViewer } from "./research-viewer";

let popoutWindow: Window | null = null;
let tickInterval: ReturnType<typeof setInterval> | undefined;
let mounted = false;

function researchDetails(techId: string | null) {
	const tech = findResearch(techId);
	return tech ? { id: tech.id, name: tech.name, rpCost: tech.rpCost } : null;
}

function buildSnapshot() {
	return {
		engineDesigns: [...state.engineDesigns.values()],
		shipDesigns: [...state.shipDesigns.values()],
		tiers: getUnlockedEngineTiers(state.researchedTechs),
		lockedTiers: ENGINE_TIER_DEFS.flatMap((tier) => {
			const research = researchDetails(tier.prerequisiteTech);
			return research && !state.researchedTechs.has(research.id)
				? [{ name: tier.name, research }]
				: [];
		}),
		components: COMPONENT_DEFS.map((part) => {
			const missing = [part.prerequisiteTech, ...(part.additionalTechs ?? [])].find(
				(tech) => tech && !state.researchedTechs.has(tech),
			);
			const findLocked =
				!!part.prerequisiteFind && !state.frontier.findUnlocks?.includes(part.prerequisiteFind);
			return { ...part, locked: !!missing || findLocked, research: researchDetails(missing ?? null) };
		}),
		hullMaterials: HULL_MATERIALS.map((material) => ({
			...material,
			locked: !!material.prerequisiteTech && !state.researchedTechs.has(material.prerequisiteTech),
			research: researchDetails(material.prerequisiteTech),
		})),
		presets: DESIGN_PRESETS.map(({ id, role, label }) => ({
			id,
			role,
			label,
			draft: getPresetDraft(id),
		})),
		homeworldBodyName: state.homeworldBodyName,
		yards: [...state.colonies.values()]
			.filter((c) => c.installations.shipyard > 0)
			.map((c) => c.bodyName),
		bodies: listRouteBodyNames(),
	};
}

export type DesignerSnapshot = ReturnType<typeof buildSnapshot>;

interface PreviewOptions {
	origin: string;
	destination: string;
	colonyName: string;
	shipName: string;
	queueDesignId: string;
}

function queueDesignProblem(design: ShipDesign | undefined): string | null {
	if (!design || design.obsolete) return "Choose an active design revision.";
	const { issues } = evaluateDesign(
		{ ...design, engineDesign: state.engineDesigns.get(design.engineDesignId) },
		state.researchedTechs,
		undefined,
		state.frontier.findUnlocks,
	);
	return issues.find((issue) => issue.severity === "block")?.message ?? null;
}

function buildPreview(draft: ShipDesignDraft, options: PreviewOptions) {
	const colony = state.colonies.get(options.colonyName);
	const report = previewShipDesign(draft, undefined, options, colony?.stockpile.resources);
	const selected = options.queueDesignId ? state.shipDesigns.get(options.queueDesignId) : undefined;
	const queueProblem =
		(options.queueDesignId ? queueDesignProblem(selected) : null) ??
		shipbuildQueueProblem(colony, options.shipName);
	const hull = options.queueDesignId
		? selected
		: report.stats && {
				...report.stats,
				components: draft.components,
				engineDesign: report.engine ?? undefined,
				engineCount: draft.engineCount,
			};
	return { ...report, queueProblem, queue: colony && hull ? previewShipbuild(colony, hull) : null };
}

export type DesignerPreview = ReturnType<typeof buildPreview>;

export function isDesignViewerOpen(): boolean {
	return popoutWindow !== null && !popoutWindow.closed;
}

export function openDesignViewer(): boolean {
	if (isDesignViewerOpen()) {
		popoutWindow?.focus();
		pushDesignUpdate();
		return true;
	}
	cleanupPopout();
	const url = URL.createObjectURL(new Blob([DESIGN_BUILDER_HTML], { type: "text/html" }));
	popoutWindow = window.open(
		url,
		"drift-designs",
		"width=1400,height=800,menubar=no,toolbar=no,location=no",
	);
	URL.revokeObjectURL(url);
	if (!popoutWindow) {
		addNotification("info", "Design viewer blocked. Allow popups for this site, then try again.");
		return false;
	}
	window.addEventListener("message", handlePopoutMessage);
	window.addEventListener("beforeunload", cleanupPopout);
	tickInterval = setInterval(() => {
		if (popoutWindow?.closed) cleanupPopout();
		else pushDesignUpdate();
	}, 2000);
	return true;
}

export function closeDesignViewer(): void {
	if (!popoutWindow?.closed) popoutWindow?.close();
	cleanupPopout();
}

function cleanupPopout(): void {
	popoutWindow = null;
	mounted = false;
	clearInterval(tickInterval);
	tickInterval = undefined;
	window.removeEventListener("message", handlePopoutMessage);
	window.removeEventListener("beforeunload", cleanupPopout);
}

function post(message: object): void {
	popoutWindow?.postMessage(message, window.location.origin);
}

function pushDesignUpdate(): void {
	if (mounted && isDesignViewerOpen()) post({ type: "design-update", data: buildSnapshot() });
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isEngineSpec(value: unknown): value is ShipDesignDraft["engineSpec"] {
	return (
		value === undefined ||
		(isRecord(value) &&
			typeof value.tierId === "string" &&
			typeof value.powerPct === "number" &&
			typeof value.sizeHS === "number")
	);
}

function isShipDraft(value: unknown): value is ShipDesignDraft {
	return (
		isRecord(value) &&
		typeof value.name === "string" &&
		typeof value.engineDesignId === "string" &&
		isEngineSpec(value.engineSpec) &&
		typeof value.engineCount === "number" &&
		(value.hullMaterial === undefined ||
			HULL_MATERIALS.some((material) => material.id === value.hullMaterial)) &&
		(value.role === undefined || DESIGN_PRESETS.some((p) => p.role === value.role)) &&
		(value.presetId === undefined || DESIGN_PRESETS.some((p) => p.id === value.presetId)) &&
		Array.isArray(value.components) &&
		value.components.every(
			(slot) =>
				isRecord(slot) && typeof slot.componentId === "string" && typeof slot.count === "number",
		)
	);
}

function isPreviewOptions(value: unknown): value is PreviewOptions {
	return (
		isRecord(value) &&
		typeof value.origin === "string" &&
		typeof value.destination === "string" &&
		typeof value.colonyName === "string" &&
		typeof value.shipName === "string" &&
		typeof value.queueDesignId === "string"
	);
}

export type DesignerActionResult =
	| { ok: true; message: string; design?: ShipDesign }
	| { ok: false; message: string };

function save(
	draft: ShipDesignDraft,
	parentId: string,
	options: PreviewOptions,
	queue: boolean,
): DesignerActionResult {
	const colony = state.colonies.get(options.colonyName);
	if (queue) {
		const problem = shipbuildQueueProblem(colony, options.shipName);
		if (problem) return { ok: false, message: problem };
	}
	const result = parentId ? reviseShipDesign(parentId, draft) : createShipDesign(draft);
	if (!result.ok)
		return { ok: false, message: result.issues.map((issue) => issue.message).join(" ") };
	const design = result.value;
	const label = `${design.name} v${design.revision}`;
	if (!queue) return { ok: true, message: `Saved ${label}.`, design };
	if (colony && addShipbuildProject(colony, design.id, options.shipName)) {
		refreshColonyShipyard(colony.bodyName);
		return {
			ok: true,
			message: `Saved ${label} and queued ${options.shipName.trim()} at ${colony.bodyName}.`,
			design,
		};
	}
	return { ok: true, message: `Saved ${label}, but the yard did not accept the build.`, design };
}

function queueSavedDesign(options: PreviewOptions): DesignerActionResult {
	const colony = state.colonies.get(options.colonyName);
	const problem =
		queueDesignProblem(state.shipDesigns.get(options.queueDesignId)) ??
		shipbuildQueueProblem(colony, options.shipName);
	if (problem) return { ok: false, message: problem };
	if (!colony || !addShipbuildProject(colony, options.queueDesignId, options.shipName))
		return { ok: false, message: "The yard did not accept the build." };
	refreshColonyShipyard(colony.bodyName);
	return { ok: true, message: `Queued ${options.shipName.trim()} at ${colony.bodyName}.` };
}

function handleSave(data: Record<string, unknown>): DesignerActionResult | undefined {
	const { draft, parentId, options, queue } = data;
	if (
		isShipDraft(draft) &&
		typeof parentId === "string" &&
		isPreviewOptions(options) &&
		typeof queue === "boolean"
	) {
		return save(draft, parentId, options, queue);
	}
}

function handleAction(data: Record<string, unknown>): DesignerActionResult | undefined {
	switch (data.action) {
		case "save":
			return handleSave(data);
		case "archive":
			if (typeof data.designId === "string" && typeof data.obsolete === "boolean") {
				const result = setShipDesignObsolete(data.designId, data.obsolete);
				return result.ok
					? { ok: true, message: data.obsolete ? "Revision archived." : "Revision restored." }
					: { ok: false, message: result.issues[0].message };
			}
			break;
		case "queue":
			if (isPreviewOptions(data.options)) return queueSavedDesign(data.options);
			break;
	}
}

function handlePopoutMessage(event: MessageEvent<unknown>): void {
	const data = event.data;
	if (
		!popoutWindow ||
		event.source !== popoutWindow ||
		event.origin !== window.location.origin ||
		!isRecord(data)
	)
		return;
	switch (data.type) {
		case "ready":
			if (!mounted) {
				mountDesignBuilder(popoutWindow);
				mounted = true;
			}
			pushDesignUpdate();
			break;
		case "design-preview-request":
			if (
				Number.isSafeInteger(data.reqId) &&
				isShipDraft(data.draft) &&
				isPreviewOptions(data.options)
			) {
				post({
					type: "design-preview-result",
					reqId: data.reqId,
					report: buildPreview(data.draft, data.options),
				});
			}
			break;
		case "design-action": {
			const result = handleAction(data);
			if (result) {
				post({ type: "design-action-result", result });
				pushDesignUpdate();
			}
			break;
		}
		case "view-research": {
			const tech = typeof data.techId === "string" ? findResearch(data.techId) : undefined;
			if (tech && !openResearchViewer({ focusTechId: tech.id }))
				post({
					type: "design-status",
					message: `Popup blocked — open Research in the main window to view ${tech.name}`,
				});
			break;
		}
	}
}
