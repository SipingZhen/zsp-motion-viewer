import * as T from "three";
import { expect, it } from "vitest";
import type { Clip } from "./motion";
import { castProbe, type Probe, probeFrame, sampleProbe } from "./probe";
import { object, primitive } from "./view";

it("computes rotated ray intersections against objects and ground", () => {
	const box = object("TargetBox", primitive(false), -1);
	box.body.position.set(2, 0, 1);
	box.body.updateMatrixWorld(true);

	const probe: Probe = {
		id: 1,
		name: "Probe 1",
		origin: { local: new T.Vector3(0, 0, 1) },
		rotation: [0, 0, 0],
		frame: "world",
		dir: "+X",
		includeGround: true,
		skipOrigin: true,
	};

	const hitBox = castProbe(probe, [box]);
	// Box is 0.24 wide centered at x=2, so front face is at x=1.88
	expect(hitBox.hit?.target).toBe("TargetBox");
	expect(hitBox.hit?.distance).toBeCloseTo(1.88, 3);

	// Aim downward (-Z) to hit ground at Z=0
	const hitGround = castProbe({ ...probe, dir: "-Z" }, [box]);
	expect(hitGround.hit?.target).toBe("Ground");
	expect(hitGround.hit?.distance).toBeCloseTo(1.0, 4);

	// Rotate yaw by 90 deg so +Y rotated by -90 or -Y rotated by +90 aims +X
	const rotated: Probe = {
		...probe,
		dir: "-Y",
		rotation: [0, 0, Math.PI / 2],
	};
	expect(probeFrame(rotated).direction.x).toBeCloseTo(1, 5);
	const hitRot = castProbe(rotated, [box]);
	expect(hitRot.hit?.target).toBe("TargetBox");
	expect(hitRot.hit?.distance).toBeCloseTo(1.88, 3);
});

it("samples ray distance continuously across motion frames with NaN on misses", () => {
	const moving = object("Slider", primitive(false), 7);
	const clip: Clip = {
		name: "slide",
		fps: 10,
		times: [0, 0.1, 0.2],
		tracks: [{ name: "Slider", index: 7 }],
		source: "test",
		rows: [
			[0, 0, 0, 0, 0, 0, 1, 1, 0, 1, 0, 0, 0, 1],
			[0, 0, 0, 0, 0, 0, 1, 2, 0, 1, 0, 0, 0, 1],
			[0, 0, 0, 0, 0, 0, 1, 2, 5, 1, 0, 0, 0, 1], // moved out of ray path -> miss
		],
	};
	const probe: Probe = {
		id: 2,
		name: "Probe 2",
		origin: { local: new T.Vector3(0, 0, 1) },
		rotation: [0, 0, 0],
		frame: "world",
		dir: "+X",
		includeGround: false,
		skipOrigin: true,
	};
	const res = sampleProbe(probe, clip, undefined, [moving]);
	expect(res.hits).toBe(2);
	expect(res.values[0]).toBeCloseTo(0.88, 3);
	expect(res.values[1]).toBeCloseTo(1.88, 3);
	expect(Number.isNaN(res.values[2])).toBe(true);
});

it("ignores meshes inside hidden visual groups during ray probing", () => {
	const visual = new T.Group();
	const part = new T.Group();
	part.visible = false;
	part.add(primitive(false));
	visual.add(part);
	const hidden = object("HiddenPart", visual, -1);
	hidden.body.position.set(2, 0, 1);
	hidden.body.updateMatrixWorld(true);

	const probe: Probe = {
		id: 3,
		name: "Probe 3",
		origin: { local: new T.Vector3(0, 0, 1) },
		rotation: [0, 0, 0],
		frame: "world",
		dir: "+X",
		includeGround: false,
		skipOrigin: true,
	};
	expect(castProbe(probe, [hidden]).hit).toBeUndefined();
});
