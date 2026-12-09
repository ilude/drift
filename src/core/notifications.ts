import type { ColonyState, GameNotification, NotificationType } from "../types";
import { resolveEntity } from "./entities";
import { state } from "./state";

const DEFAULT_COALESCE_WINDOW_MS = 2000;

type AlertDetails = Pick<
	GameNotification,
	"bodyName" | "shipName" | "asteroidName" | "cause" | "severity"
>;
type AlertSubject = string | AlertDetails;
const lastEmitted = new WeakMap<GameNotification, number>();

function alertDetails(subject?: AlertSubject): AlertDetails {
	if (typeof subject === "string") return { bodyName: subject };
	return { ...subject, bodyName: subject?.bodyName ?? subject?.asteroidName };
}

function subjectKey(alert: AlertDetails): string {
	return alert.shipName ?? alert.bodyName ?? "empire";
}

function maybePause(alert: GameNotification): void {
	if (alert.type === "crisis" && alert.cause === "outcome") return;
	if (alert.type === "malfunction" && alert.severity !== "critical") return;
	if (!state.notificationPauseConfig[alert.type]) return;
	state.timeSpeed = 0;
	if (typeof window !== "undefined") window.dispatchEvent(new Event("wake-render"));
}

export function addNotification(
	type: NotificationType,
	message: string,
	subject?: AlertSubject,
): void {
	const notification: GameNotification = {
		id: ++state.idCounters.notification,
		type,
		message,
		simTime: state.simTime.days,
		...alertDetails(subject),
		read: false,
	};

	// Cap at 200: evict oldest read first, then oldest unread
	if (state.notifications.length >= 200) {
		const readIdx = state.notifications.findIndex((n) => n.read);
		state.notifications.splice(Math.max(0, readIdx), 1);
	}

	state.notifications.push(notification);
	lastEmitted.set(notification, Date.now());
	maybePause(notification);
}

export function addCoalescedNotification(
	type: NotificationType,
	message: string,
	subject?: AlertSubject,
	coalescingWindowMs: number = DEFAULT_COALESCE_WINDOW_MS,
): void {
	const now = Date.now();
	const details = alertDetails(subject);
	const index =
		type === "ship-destroyed"
			? -1
			: state.notifications.findIndex(
					(alert) =>
						alert.type === type &&
						subjectKey(alert) === subjectKey(details) &&
						alert.cause === details.cause &&
						now - (lastEmitted.get(alert) ?? -Infinity) <= coalescingWindowMs,
				);
	const alert = state.notifications[index];
	if (!alert) {
		addNotification(type, message, details);
		return;
	}

	Object.assign(alert, details, { message, simTime: state.simTime.days, read: false });
	alert.repeatCount = (alert.repeatCount ?? 1) + 1;
	state.notifications.splice(index, 1);
	state.notifications.push(alert);
	lastEmitted.set(alert, now);
	maybePause(alert);
}

export function notifyLowColonySupplies(colony: ColonyState, daysLeft: number): void {
	const hint =
		colony.installations.hydroponics === 0
			? " Research Basic Hydroponics and build Hydroponics farms."
			: "";
	addCoalescedNotification(
		"colony-low-supplies",
		`${colony.name}: low supplies (${daysLeft} days remaining).${hint}`,
		colony.bodyName,
		5000,
	);
}

export function resolveNotificationTarget(alert: AlertDetails) {
	const name = alert.shipName ?? alert.asteroidName ?? alert.bodyName;
	return name ? resolveEntity(name)[0] : null;
}

export function getUnreadCount(): number {
	return state.notifications.filter((n) => !n.read).length;
}

export function markRead(id: number): void {
	const n = state.notifications.find((n) => n.id === id);
	if (n) n.read = true;
}

export function markAllRead(): void {
	for (const n of state.notifications) {
		n.read = true;
	}
}

export function shouldPause(type: NotificationType): boolean {
	return state.notificationPauseConfig[type];
}

export function setPauseConfig(type: NotificationType, enabled: boolean): void {
	state.notificationPauseConfig[type] = enabled;
}

export function clearNotifications(): void {
	state.notifications = [];
}
