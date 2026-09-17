/**
 * @vitest-environment jsdom
 */
import { expect, it, vi } from "vitest";

// Keep real camera/raycast/control behavior; jsdom has no WebGL context.
vi.mock("three", async (importOriginal) => {
	const three = await importOriginal<typeof import("three")>();
	return {
		...three,
		WebGLRenderer: class {
			domElement = document.createElement("canvas");
			setSize() {}
			setPixelRatio() {}
		},
	};
});

it("wakes the paused renderer after wheel zoom without advancing simulation", async () => {
	document.body.innerHTML = '<div id="canvas-container"></div>';
	const { camera, controls, renderer } = await import("../rendering/scene");
	const { state } = await import("../core/state");
	state.timeSpeed = 0;
	const day = state.simTime.days;
	const wake = vi.fn();
	window.addEventListener("wake-render", wake);
	try {
		camera.updateMatrixWorld();
		const before = camera.position.distanceTo(controls.target);
		renderer.domElement.dispatchEvent(
			new WheelEvent("wheel", {
				deltaY: -100,
				clientX: window.innerWidth / 2,
				clientY: window.innerHeight / 2,
				cancelable: true,
			}),
		);
		expect(camera.position.distanceTo(controls.target)).toBeLessThan(before);
		expect(wake).toHaveBeenCalledOnce();
		expect(state.timeSpeed).toBe(0);
		expect(state.simTime.days).toBe(day);
	} finally {
		window.removeEventListener("wake-render", wake);
		controls.dispose();
	}
});
