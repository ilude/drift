import * as THREE from "three";
import {
	CONTACT_COLORS,
	type ContactPing,
	MAX_OPERATION_LEGS,
	type OperationHazards,
	type OperationLeg,
	ROUTE_COLORS,
} from "../core/operations-map";
import { scaleDist } from "../math/orbit";

const PING_SIZE = 28;
const PING_OFFSET = 16;
const RING_SEGMENTS = 128;
const ROUTE_PALETTE = colorPalette(ROUTE_COLORS);
const CONTACT_PALETTE = colorPalette(CONTACT_COLORS);

function colorPalette<K extends string>(colors: Record<K, string>): Record<K, THREE.Color> {
	return Object.fromEntries(
		(Object.keys(colors) as K[]).map((key) => [key, new THREE.Color(colors[key])]),
	) as Record<K, THREE.Color>;
}

function createPingTexture(): THREE.CanvasTexture {
	const canvas = document.createElement("canvas");
	canvas.width = canvas.height = 64;
	const ctx = canvas.getContext("2d");
	if (ctx) {
		ctx.strokeStyle = "#fff";
		ctx.lineWidth = 4;
		ctx.beginPath();
		ctx.arc(32, 32, 28, 0, Math.PI * 2);
		ctx.stroke();
		ctx.beginPath();
		ctx.moveTo(32, 14);
		ctx.lineTo(50, 32);
		ctx.lineTo(32, 50);
		ctx.lineTo(14, 32);
		ctx.closePath();
		ctx.stroke();
	}
	return new THREE.CanvasTexture(canvas);
}

function makeBuffers(capacity: number, points = false) {
	const geometry = new THREE.BufferGeometry();
	const position = new THREE.BufferAttribute(new Float32Array(capacity * 3), 3).setUsage(
		THREE.DynamicDrawUsage,
	);
	const color = new THREE.BufferAttribute(new Float32Array(capacity * 3), 3);
	geometry.setAttribute("position", position);
	geometry.setAttribute("color", color);
	geometry.setDrawRange(0, 0);
	if (points) {
		geometry.setAttribute("distress", new THREE.BufferAttribute(new Float32Array(capacity), 1));
		geometry.setAttribute("stackScale", new THREE.BufferAttribute(new Float32Array(capacity), 1));
	}
	return { geometry, position, color };
}

function makeUnitLoop(): THREE.BufferGeometry {
	const positions = new Float32Array(RING_SEGMENTS * 3);
	for (let i = 0; i < RING_SEGMENTS; i++) {
		const angle = (i / RING_SEGMENTS) * Math.PI * 2;
		positions[i * 3] = Math.cos(angle);
		positions[i * 3 + 2] = Math.sin(angle);
	}
	return new THREE.BufferGeometry().setAttribute(
		"position",
		new THREE.BufferAttribute(positions, 3),
	);
}

type PositionReader = (out: THREE.Vector3) => void;
interface OverlayAnchor {
	readPosition: PositionReader;
	radius?: number;
}
interface RenderContact {
	ping: ContactPing;
	anchor: OverlayAnchor;
}
interface RenderLeg {
	leg: OperationLeg;
	origin: OverlayAnchor;
	target: OverlayAnchor;
}

type CanvasBounds = Pick<DOMRectReadOnly, "left" | "top" | "width" | "height">;
type OverlayData = {
	routes: readonly OperationLeg[];
	contacts: ReadonlyMap<string, ContactPing>;
	hazards: OperationHazards;
};

const sameLeg = (a: OperationLeg, b: OperationLeg | undefined) =>
	a.shipName === b?.shipName && a.targetName === b.targetName && a.status === b.status;
const samePing = (a: ContactPing, b: ContactPing | undefined) =>
	a.bodyName === b?.bodyName && a.kind === b.kind && a.count === b.count;

/** A system-local render pool. Only refresh() may change topology or resolve entity references. */
export class OperationsOverlay {
	readonly group = new THREE.Group();
	private readonly routes = makeBuffers(MAX_OPERATION_LEGS * 2);
	private pings = makeBuffers(16, true);
	private readonly projection = new THREE.Vector3();
	private readonly pulse = { value: 0.5 };
	private readonly offset = { value: 0 };
	private readonly routeLines = new THREE.LineSegments(
		this.routes.geometry,
		new THREE.LineBasicMaterial({
			vertexColors: true,
			transparent: true,
			opacity: 0.8,
			depthWrite: false,
			toneMapped: false,
		}),
	);
	private readonly points: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
	private readonly flare = new THREE.LineLoop(
		makeUnitLoop(),
		new THREE.LineBasicMaterial({
			color: "#fb923c",
			transparent: true,
			depthWrite: false,
			toneMapped: false,
		}),
	);
	private readonly radiationGeometry = new THREE.RingGeometry(0.78, 1, 48).rotateX(-Math.PI / 2);
	private readonly radiationIdle = this.makeRadiationMaterial("#ad87e7", 0.44);
	private readonly radiationActive = this.makeRadiationMaterial("#e970d7", 0.75);
	private readonly rings = new Map<string, { mesh: THREE.Mesh; anchor: OverlayAnchor }>();
	private routeData: readonly OperationLeg[] = [];
	private contactData: ReadonlyMap<string, ContactPing> = new Map();
	private readonly renderLegs: RenderLeg[] = [];
	private readonly renderContacts: RenderContact[] = [];
	private hasDistress = false;
	private disposed = false;

	constructor(
		private readonly resolveAnchor: (name: string) => OverlayAnchor | undefined,
		private readonly star?: OverlayAnchor,
		private readonly texture: THREE.Texture = createPingTexture(),
	) {
		const material = new THREE.PointsMaterial({
			map: texture,
			size: PING_SIZE,
			sizeAttenuation: false,
			vertexColors: true,
			transparent: true,
			depthTest: false,
			depthWrite: false,
			toneMapped: false,
		});
		material.onBeforeCompile = (shader) => {
			shader.uniforms.distressPulse = this.pulse;
			shader.uniforms.pingOffset = this.offset;
			shader.vertexShader = `
				attribute float distress;
				attribute float stackScale;
				uniform float distressPulse;
				uniform float pingOffset;
				varying float vPingAlpha;
			${shader.vertexShader}`.replace(
				"gl_PointSize = size;",
				`gl_Position.y += pingOffset * gl_Position.w;
				gl_PointSize = size * stackScale * mix(1.0, 0.9 + 0.2 * distressPulse, distress);
				vPingAlpha = mix(1.0, 0.65 + 0.35 * distressPulse, distress);`,
			);
			shader.fragmentShader = `varying float vPingAlpha;\n${shader.fragmentShader}`.replace(
				"vec4( diffuse, opacity )",
				"vec4( diffuse, opacity * vPingAlpha )",
			);
		};
		this.points = new THREE.Points(this.pings.geometry, material);
		this.points.renderOrder = 3;
		this.points.frustumCulled = this.routeLines.frustumCulled = false;
		this.flare.visible = false;
		this.group.name = "Operations Overlay";
		this.group.add(this.routeLines, this.points, this.flare);
	}

	private makeRadiationMaterial(color: string, opacity: number): THREE.MeshBasicMaterial {
		return new THREE.MeshBasicMaterial({
			color,
			opacity,
			transparent: true,
			depthWrite: false,
			side: THREE.DoubleSide,
			toneMapped: false,
		});
	}

	set visible(visible: boolean) {
		this.group.visible = visible;
	}

	get pulsing(): boolean {
		return !this.disposed && this.group.visible && this.hasDistress;
	}

	refresh({ routes, contacts, hazards }: OverlayData): void {
		if (this.disposed) return;
		if (
			routes.length !== this.routeData.length ||
			routes.some((leg, i) => !sameLeg(leg, this.routeData[i]))
		) {
			this.routeData = routes;
			this.renderLegs.length = 0;
			for (const leg of routes) {
				const origin = this.resolveAnchor(leg.shipName);
				const target = this.resolveAnchor(leg.targetName);
				if (!origin || !target) continue;
				const { r, g, b } = ROUTE_PALETTE[leg.status];
				const index = this.renderLegs.length * 2;
				this.routes.color.setXYZ(index, r, g, b);
				this.routes.color.setXYZ(index + 1, r, g, b);
				this.renderLegs.push({ leg, origin, target });
				if (this.renderLegs.length >= MAX_OPERATION_LEGS) break;
			}
			this.routes.color.needsUpdate = true;
			this.routes.geometry.setDrawRange(0, this.renderLegs.length * 2);
		}
		this.refreshContacts(contacts);
		this.refreshHazards(hazards);
	}

	private refreshContacts(contacts: ReadonlyMap<string, ContactPing>): void {
		if (contacts.size === this.contactData.size) {
			let dirty = false;
			for (const [name, ping] of contacts) {
				if (!samePing(ping, this.contactData.get(name))) {
					dirty = true;
					break;
				}
			}
			if (!dirty) return;
		}
		this.contactData = contacts;
		this.renderContacts.length = 0;
		this.hasDistress = false;
		if (contacts.size > this.pings.position.count) {
			this.pings.geometry.dispose();
			this.pings = makeBuffers(Math.max(contacts.size, this.pings.position.count * 2), true);
			this.points.geometry = this.pings.geometry;
		}
		const { geometry, color } = this.pings;
		const distress = geometry.getAttribute("distress");
		const stackScale = geometry.getAttribute("stackScale");
		for (const ping of contacts.values()) {
			const anchor = this.resolveAnchor(ping.bodyName);
			if (!anchor) continue;
			const index = this.renderContacts.length;
			const { r, g, b } = CONTACT_PALETTE[ping.kind];
			color.setXYZ(index, r, g, b);
			distress.setX(index, Number(ping.kind === "distress"));
			stackScale.setX(index, this.stackScale(ping));
			this.hasDistress ||= ping.kind === "distress";
			this.renderContacts.push({ ping, anchor });
		}
		color.needsUpdate = distress.needsUpdate = stackScale.needsUpdate = true;
		geometry.setDrawRange(0, this.renderContacts.length);
	}

	private stackScale(ping: ContactPing): number {
		return ping.count > 1 ? 1.15 : 1;
	}

	private refreshHazards({ flare, radiation }: OperationHazards): void {
		this.flare.visible = !!this.star && !!flare;
		if (flare) {
			this.flare.scale.setScalar(scaleDist(flare.radiusAU));
			this.flare.material.opacity = flare.active ? 0.86 : 0.42;
		}
		for (const { mesh } of this.rings.values()) mesh.visible = false;
		for (const { bodyName, active } of radiation) {
			let ring = this.rings.get(bodyName);
			if (!ring) {
				const anchor = this.resolveAnchor(bodyName);
				if (!anchor) continue;
				const mesh = new THREE.Mesh(this.radiationGeometry, this.radiationIdle);
				mesh.scale.setScalar((anchor.radius ?? 0.3) * 2.4);
				this.group.add(mesh);
				ring = { mesh, anchor };
				this.rings.set(bodyName, ring);
			}
			ring.mesh.material = active ? this.radiationActive : this.radiationIdle;
			ring.mesh.visible = true;
		}
	}

	private writePosition(attribute: THREE.BufferAttribute, i: number, anchor: OverlayAnchor): void {
		anchor.readPosition(this.projection);
		attribute.setXYZ(i, this.projection.x, this.projection.y, this.projection.z);
	}

	update(elapsedSeconds: number, canvasHeight: number): void {
		if (this.disposed || !this.group.visible) return;
		this.pulse.value = 0.5 + 0.5 * Math.sin(elapsedSeconds * 4);
		this.offset.value = canvasHeight > 0 ? (2 * PING_OFFSET) / canvasHeight : 0;
		if (this.renderLegs.length) {
			for (let i = 0; i < this.renderLegs.length; i++) {
				const { origin, target } = this.renderLegs[i];
				this.writePosition(this.routes.position, i * 2, origin);
				this.writePosition(this.routes.position, i * 2 + 1, target);
			}
			this.routes.position.needsUpdate = true;
		}
		if (this.renderContacts.length) {
			for (let i = 0; i < this.renderContacts.length; i++)
				this.writePosition(this.pings.position, i, this.renderContacts[i].anchor);
			this.pings.position.needsUpdate = true;
		}
		if (this.flare.visible) this.star?.readPosition(this.flare.position);
		for (const { mesh, anchor } of this.rings.values()) {
			if (mesh.visible) anchor.readPosition(mesh.position);
		}
	}

	hitTest(
		clientX: number,
		clientY: number,
		camera: THREE.Camera,
		canvas: CanvasBounds,
	): string | undefined {
		if (this.disposed || !this.group.visible || !canvas.width || !canvas.height) return undefined;
		let best: string | undefined;
		let bestDist = Infinity;
		const { position } = this.pings;
		for (let i = 0; i < this.renderContacts.length; i++) {
			const { ping } = this.renderContacts[i];
			const p = this.projection.fromBufferAttribute(position, i).project(camera);
			p.y += this.offset.value;
			if (Math.abs(p.x) > 1 || Math.abs(p.y) > 1 || Math.abs(p.z) > 1) continue;
			const x = canvas.left + (p.x * 0.5 + 0.5) * canvas.width;
			const y = canvas.top + (0.5 - p.y * 0.5) * canvas.height;
			const dist = (x - clientX) ** 2 + (y - clientY) ** 2;
			const scale = ping.kind === "distress" ? 0.9 + 0.2 * this.pulse.value : 1;
			const radius = (PING_SIZE / 2) * this.stackScale(ping) * scale;
			if (dist <= radius ** 2 && dist < bestDist) {
				best = ping.bodyName;
				bestDist = dist;
			}
		}
		return best;
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.group.removeFromParent();
		this.group.clear();
		this.routes.geometry.dispose();
		this.routeLines.material.dispose();
		this.pings.geometry.dispose();
		this.points.material.dispose();
		this.texture.dispose();
		this.flare.geometry.dispose();
		this.flare.material.dispose();
		this.radiationGeometry.dispose();
		this.radiationActive.dispose();
		this.radiationIdle.dispose();
		this.rings.clear();
		this.renderContacts.length = this.renderLegs.length = 0;
	}
}
