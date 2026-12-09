import { beforeEach, describe, expect, it, vi } from "vitest";
import { GameClock } from "../core/game-clock";
import {
	addCoalescedNotification,
	addNotification,
	clearNotifications,
	getUnreadCount,
	markAllRead,
	markRead,
	setPauseConfig,
	shouldPause,
} from "../core/notifications";
import { state } from "../core/state";

const defaultCrisisPause = state.notificationPauseConfig.crisis;

function resetState() {
	state.notifications = [];
	state.simTime = new GameClock(100);
	state.timeSpeed = 1;
	state.notificationPauseConfig = {
		info: false,
		"survey-complete": false,
		"low-fuel": false,
		"low-morale": false,
		"maintenance-needed": false,
		"mission-complete": true,
		malfunction: true,
		"ship-destroyed": true,
		"transfer-complete": false,
		"action-complete": false,
		"colony-understaffed": false,
		"colony-idle": false,
		"colony-blocked": false,
		"colony-low-supplies": false,
		"ship-built": false,
		"fleet-diverted": false,
		"scientist-graduated": false,
		"personnel-graduated": false,
		crisis: defaultCrisisPause,
	};
	clearNotifications();
}

describe("notifications", () => {
	beforeEach(() => {
		resetState();
	});

	describe("addNotification", () => {
		it("pauses for pending officer crises by default, but not for outcomes", () => {
			expect(shouldPause("crisis")).toBe(true);
			addNotification("crisis", "Decision needed", { shipName: "Scout" });
			expect(state.timeSpeed).toBe(0);
			state.timeSpeed = 30;
			addNotification("crisis", "Limped in", { shipName: "Scout", cause: "outcome" });
			expect(state.timeSpeed).toBe(30);
		});

		it("creates a notification with correct fields", () => {
			addNotification("low-fuel", "Fuel is low");
			expect(state.notifications).toHaveLength(1);
			const n = state.notifications[0];
			expect(n.type).toBe("low-fuel");
			expect(n.message).toBe("Fuel is low");
			expect(n.simTime).toBe(100);
			expect(n.read).toBe(false);
			expect(typeof n.id).toBe("number");
		});

		it("stores bodyName when provided", () => {
			addNotification("survey-complete", "Surveyed Mars", "Mars");
			expect(state.notifications[0].bodyName).toBe("Mars");
		});

		it("bodyName is undefined when not provided", () => {
			addNotification("low-fuel", "Fuel is low");
			expect(state.notifications[0].bodyName).toBeUndefined();
		});

		it("auto-increments ids across multiple notifications", () => {
			addNotification("low-fuel", "msg1");
			addNotification("low-morale", "msg2");
			addNotification("malfunction", "msg3");
			const ids = state.notifications.map((n) => n.id);
			expect(ids[1]).toBe(ids[0] + 1);
			expect(ids[2]).toBe(ids[1] + 1);
		});

		it("does not pause when pause config is false", () => {
			addNotification("low-fuel", "Fuel is low");
			expect(state.timeSpeed).toBe(1);
		});

		it("pauses when pause config is true for that type", () => {
			addNotification("malfunction", "Engine failure", { severity: "critical" });
			expect(state.timeSpeed).toBe(0);
		});

		it("does not pause on survey-complete when config is false", () => {
			expect(state.notificationPauseConfig["survey-complete"]).toBe(false);
			addNotification("survey-complete", "Surveyed Mars");
			expect(state.timeSpeed).toBe(1);
		});

		it("caps at 200 notifications by evicting oldest read notifications first", () => {
			// Add 200 notifications, mark all but last 10 as read
			for (let i = 0; i < 200; i++) {
				addNotification("low-fuel", `msg${i}`);
			}
			// Mark first 100 as read
			for (let i = 0; i < 100; i++) {
				state.notifications[i].read = true;
			}
			const idBefore201 = state.notifications[0].id;
			addNotification("low-fuel", "msg200");
			expect(state.notifications).toHaveLength(200);
			// The oldest read notification (index 0) should have been evicted
			expect(state.notifications[0].id).not.toBe(idBefore201);
		});

		it("caps at 200 by evicting oldest unread when all are unread", () => {
			for (let i = 0; i < 200; i++) {
				addNotification("low-fuel", `msg${i}`);
			}
			const oldestId = state.notifications[0].id;
			addNotification("low-fuel", "msg200");
			expect(state.notifications).toHaveLength(200);
			// Oldest notification evicted
			const ids = state.notifications.map((n) => n.id);
			expect(ids).not.toContain(oldestId);
		});
	});

	describe("getUnreadCount", () => {
		it("returns 0 with no notifications", () => {
			expect(getUnreadCount()).toBe(0);
		});

		it("returns correct unread count", () => {
			addNotification("low-fuel", "msg1");
			addNotification("low-morale", "msg2");
			addNotification("malfunction", "msg3");
			markRead(state.notifications[0].id);
			expect(getUnreadCount()).toBe(2);
		});

		it("returns 0 after markAllRead", () => {
			addNotification("low-fuel", "msg1");
			addNotification("low-morale", "msg2");
			markAllRead();
			expect(getUnreadCount()).toBe(0);
		});
	});

	describe("markRead", () => {
		it("sets read to true on the correct notification", () => {
			addNotification("low-fuel", "msg1");
			addNotification("low-morale", "msg2");
			const id = state.notifications[0].id;
			markRead(id);
			expect(state.notifications[0].read).toBe(true);
			expect(state.notifications[1].read).toBe(false);
		});

		it("does nothing for unknown id", () => {
			addNotification("low-fuel", "msg1");
			markRead(99999);
			expect(state.notifications[0].read).toBe(false);
		});
	});

	describe("markAllRead", () => {
		it("marks all notifications as read", () => {
			addNotification("low-fuel", "msg1");
			addNotification("low-morale", "msg2");
			markAllRead();
			expect(state.notifications.every((n) => n.read)).toBe(true);
		});
	});

	describe("shouldPause", () => {
		it("returns true for malfunction (default config)", () => {
			expect(shouldPause("malfunction")).toBe(true);
		});

		it("returns false for survey-complete (default config)", () => {
			expect(shouldPause("survey-complete")).toBe(false);
		});

		it("returns updated value after setPauseConfig", () => {
			setPauseConfig("low-fuel", true);
			expect(shouldPause("low-fuel")).toBe(true);
			setPauseConfig("low-fuel", false);
			expect(shouldPause("low-fuel")).toBe(false);
		});
	});

	describe("setPauseConfig", () => {
		it("changes pause behavior for the type", () => {
			setPauseConfig("low-fuel", true);
			addNotification("low-fuel", "Fuel low");
			expect(state.timeSpeed).toBe(0);
		});

		it("dispatches wake-render event when pausing", () => {
			const dispatchSpy = vi.fn();
			const mockWindow = { dispatchEvent: dispatchSpy };
			vi.stubGlobal("window", mockWindow);
			setPauseConfig("low-fuel", true);
			addNotification("low-fuel", "Fuel low");
			expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({ type: "wake-render" }));
			vi.unstubAllGlobals();
		});
	});

	describe("clearNotifications", () => {
		it("empties the notifications array", () => {
			addNotification("low-fuel", "msg1");
			addNotification("low-morale", "msg2");
			clearNotifications();
			expect(state.notifications).toHaveLength(0);
		});

		it("keeps allocating unique IDs after clearing", () => {
			addNotification("low-fuel", "msg1");
			const id = state.notifications[0].id;
			clearNotifications();
			addNotification("low-fuel", "msg2");
			expect(state.notifications[0].id).toBe(id + 1);
		});
	});

	describe("addCoalescedNotification", () => {
		it("coalesces strictly by type, subject and cause, even when alerts are interleaved", () => {
			vi.spyOn(Date, "now").mockReturnValue(1_000);
			const earth = { bodyName: "Earth", cause: "idle factories" };
			addCoalescedNotification("colony-idle", "Earth factories idle", earth);
			addCoalescedNotification("colony-idle", "Mars factories idle", { ...earth, bodyName: "Mars" });
			addCoalescedNotification("colony-idle", "Earth labs idle", { ...earth, cause: "idle labs" });
			addCoalescedNotification("colony-idle", "Earth factories idle", earth);
			addCoalescedNotification("colony-idle", "Earth factories idle", earth);
			expect(
				state.notifications.map(({ bodyName, message, repeatCount }) => [
					bodyName,
					message,
					repeatCount ?? 1,
				]),
			).toEqual([
				["Mars", "Mars factories idle", 1],
				["Earth", "Earth labs idle", 1],
				["Earth", "Earth factories idle", 3],
			]);
			vi.restoreAllMocks();
		});

		it("coalesces updates to the same ship alert", () => {
			const ship = { shipName: "Ship 1", cause: "Fuel depletion" };
			addCoalescedNotification("low-fuel", "Fuel critical", ship);
			addCoalescedNotification("low-fuel", "Fuel empty", ship);
			expect(state.notifications).toMatchObject([{ ...ship, message: "Fuel empty", repeatCount: 2 }]);
		});

		it("keeps ship destruction events distinct even with matching subjects and causes", () => {
			const alert = { shipName: "Ship 1", cause: "Hull failure" };
			addCoalescedNotification("ship-destroyed", "Ship 1 destroyed", alert);
			addCoalescedNotification("ship-destroyed", "Ship 1 destroyed", alert);
			expect(state.notifications).toHaveLength(2);
			expect(state.notifications[0].id).not.toBe(state.notifications[1].id);
		});

		it("creates a new entry outside the coalescing window", () => {
			const now = Date.now();
			vi.spyOn(Date, "now").mockReturnValue(now);
			addCoalescedNotification("survey-complete", "Surveyed Mars", "Mars");
			vi.spyOn(Date, "now").mockReturnValue(now + 5000);
			addCoalescedNotification("survey-complete", "Surveyed Mars again", "Mars");
			expect(state.notifications).toHaveLength(2);
			vi.restoreAllMocks();
		});

		it("creates a new entry for a different type even within the window", () => {
			const now = Date.now();
			vi.spyOn(Date, "now").mockReturnValue(now);
			addCoalescedNotification("survey-complete", "Surveyed Mars", "Mars");
			vi.spyOn(Date, "now").mockReturnValue(now + 500);
			addCoalescedNotification("low-fuel", "Fuel low");
			expect(state.notifications).toHaveLength(2);
			vi.restoreAllMocks();
		});

		it("respects custom coalescing window", () => {
			const now = Date.now();
			vi.spyOn(Date, "now").mockReturnValue(now);
			addCoalescedNotification("survey-complete", "Surveyed Mars", "Mars", 500);
			vi.spyOn(Date, "now").mockReturnValue(now + 600);
			addCoalescedNotification("survey-complete", "Surveyed Mars again", "Mars", 500);
			expect(state.notifications).toHaveLength(2);
			vi.restoreAllMocks();
		});
	});

	describe("new notification types (transfer-complete, action-complete)", () => {
		it("transfer-complete does not pause by default", () => {
			expect(state.notificationPauseConfig["transfer-complete"]).toBe(false);
			addNotification("transfer-complete", "Ship arrived at Mars");
			expect(state.timeSpeed).toBe(1);
		});

		it("action-complete does not pause by default", () => {
			expect(state.notificationPauseConfig["action-complete"]).toBe(false);
			addNotification("action-complete", "Refueling completed");
			expect(state.timeSpeed).toBe(1);
		});

		it("transfer-complete is a valid NotificationType accepted by addNotification", () => {
			addNotification("transfer-complete", "ISS Explorer arrived at Jupiter", "ISS Explorer");
			expect(state.notifications).toHaveLength(1);
			expect(state.notifications[0].type).toBe("transfer-complete");
			expect(state.notifications[0].bodyName).toBe("ISS Explorer");
		});

		it("action-complete is a valid NotificationType accepted by addNotification", () => {
			addNotification("action-complete", "ISS Explorer: Overhaul completed", "ISS Explorer");
			expect(state.notifications).toHaveLength(1);
			expect(state.notifications[0].type).toBe("action-complete");
		});

		it("shouldPause returns false for transfer-complete by default", () => {
			expect(shouldPause("transfer-complete")).toBe(false);
		});

		it("shouldPause returns false for action-complete by default", () => {
			expect(shouldPause("action-complete")).toBe(false);
		});
	});
});
