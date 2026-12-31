import { expect, it } from "vitest";
import {
	builtinJointOrder,
	effectiveJointLimits,
	jointBounds,
	parsePythonLimits,
	pythonConfig,
	validateBounds,
} from "./limits";
import type { Robot } from "./robot";

const joints = [
	"left_hip_pitch_joint",
	"right_hip_pitch_joint",
	"left_knee_joint",
	"right_knee_joint",
	"left_ankle_pitch_joint",
	"left_shoulder_pitch_joint",
];

it("parses Isaac Lab ArticulationCfg actuators and soft_joint_pos_limit_factor", () => {
	const py = `
import math
from isaaclab.actuators import ImplicitActuatorCfg
from isaaclab.assets.articulation import ArticulationCfg

ARM_VEL = 37.0

G1_CFG = ArticulationCfg(
    soft_joint_pos_limit_factor=0.9,
    actuators={
        "legs": ImplicitActuatorCfg(
            joint_names_expr=[".*_hip_pitch_joint", ".*_knee_joint"],
            effort_limit_sim={".*_hip_pitch_joint": 88.0, ".*_knee_joint": 139.0},
            velocity_limit_sim={".*_hip_pitch_joint": 32.0, ".*_knee_joint": 20.0},
        ),
        "feet": ImplicitActuatorCfg(
            joint_names_expr=[".*_ankle_.*"],
            velocity_limit=30.0,
            effort_limit=35.0,
        ),
        "arms": ImplicitActuatorCfg(
            joint_names_expr=[".*_shoulder_.*"],
            velocity_limit_sim=ARM_VEL,
        ),
    },
)
`;
	const parsed = parsePythonLimits("g1.py", py, joints);
	expect(parsed).toBeDefined();
	expect(parsed?.softJointPosLimitFactor).toBe(0.9);
	expect(parsed?.joints.get("left_knee_joint")).toEqual({
		velMin: -20,
		velMax: 20,
		effortLimit: 139,
	});
	expect(parsed?.joints.get("left_ankle_pitch_joint")).toEqual({
		velMin: -30,
		velMax: 30,
		effortLimit: 35,
	});
	expect(parsed?.joints.get("left_shoulder_pitch_joint")).toEqual({
		velMin: -37,
		velMax: 37,
	});
});

it("parses explicit position and velocity limit dictionaries with expressions", () => {
	const py = `
import math
joint_pos_limits = {
    ".*_knee_joint": (-0.1, math.pi * 0.9),
    "left_hip_pitch_joint": [-2.0, 2.5],
}
joint_vel_limits = {
    ".*_knee_joint": 18.5,
}
`;
	const parsed = parsePythonLimits("limits.py", py, joints);
	expect(parsed?.joints.get("left_knee_joint")?.min).toBeCloseTo(-0.1);
	expect(parsed?.joints.get("left_knee_joint")?.max).toBeCloseTo(Math.PI * 0.9);
	expect(parsed?.joints.get("left_knee_joint")?.velMax).toBe(18.5);
	expect(parsed?.joints.get("right_knee_joint")?.velMin).toBe(-18.5);
	expect(parsed?.joints.get("left_hip_pitch_joint")).toEqual({
		min: -2,
		max: 2.5,
	});
});

it("combines URDF limits with Python soft factor and overrides", () => {
	const bot = {
		joints: [
			{
				joint: "left_knee_joint",
				min: 0,
				max: 2,
				velocityLimit: 25,
				effortLimit: 100,
			},
		],
	} as unknown as Robot;
	expect(effectiveJointLimits(bot, "left_knee_joint")).toEqual({
		min: 0,
		max: 2,
		velMin: -25,
		velMax: 25,
		effortLimit: 100,
	});
	const cfg = parsePythonLimits(
		"g1.py",
		`
G1 = ArticulationCfg(
    soft_joint_pos_limit_factor=0.8,
    actuators={
        "knee": ImplicitActuatorCfg(
            joint_names_expr=[".*_knee_joint"],
            velocity_limit_sim=15.0,
        ),
    },
)
`,
		["left_knee_joint"],
	);
	const eff = effectiveJointLimits(bot, "left_knee_joint", cfg);
	expect(eff.min).toBeCloseTo(0.2);
	expect(eff.max).toBeCloseTo(1.8);
	expect(eff.velMin).toBe(-15);
	expect(eff.velMax).toBe(15);
	expect(eff.effortLimit).toBe(100);
});

it("ignores unrelated Python scripts without limit definitions", () => {
	expect(
		parsePythonLimits("train.py", "print('hello')\nx = 1 + 2\n", joints),
	).toBeUndefined();
});

it("intersects overrides with hard stops and rejects incompatible ranges", () => {
	const bot = { joints: [{ joint: "knee", min: 0, max: 2 }] } as Robot;
	const config = {
		source: "limits.py",
		joints: new Map([["knee", { min: -1, max: 0.8 }]]),
	};
	expect(jointBounds(bot, bot.joints[0], config)).toEqual({ min: 0, max: 0.8 });
	expect(effectiveJointLimits(bot, "knee", config)).toMatchObject({
		min: 0,
		max: 0.8,
	});
	config.joints.set("knee", { min: 3, max: 4 });
	expect(() => validateBounds(bot, config)).toThrow(/knee/);
});

it("handles top-level scalar/pair limits, spaced soft factor, and Python power precedence", () => {
	const py = `
soft_joint_pos_limit_factor = 9 / 10
max_joint_vel = 12.0
torque_limits = (-80.0, 40.0)
joint_pos_limits = {
    "left_knee_joint": (-2 ** 2, 2 ** -1),
}
`;
	const parsed = parsePythonLimits("scalar.py", py, joints);
	expect(parsed?.softJointPosLimitFactor).toBeCloseTo(0.9);
	expect(parsed?.joints.get("left_knee_joint")).toEqual({
		min: -4,
		max: 0.5,
		velMin: -12,
		velMax: 12,
		effortLimit: 80,
	});
	expect(parsed?.joints.get("right_hip_pitch_joint")).toEqual({
		velMin: -12,
		velMax: 12,
		effortLimit: 80,
	});
});

it("reads the matching DOF list without treating actuator selectors or partial lists as joint orders", () => {
	const config = `
# joint_names = ['a', 'b']
joint_names_expr=['a','b']
ROBOT_1DOF_JOINT_NAMES=['b']
ROBOT_2DOF_NAMES: list[str] = [
	'b', # first column
	'a',
]
`;
	expect(parsePythonLimits("robot.py", config, ["a", "b"])?.jointOrder).toEqual(
		["b", "a"],
	);
	expect(parsePythonLimits("robot.py", config, ["b"])?.jointOrder).toEqual([
		"b",
	]);
	for (const value of [
		"['b','b']",
		"['b','c']",
		"['b']",
		"get_joint_names()",
	]) {
		expect(
			parsePythonLimits("robot.py", `JOINT_NAMES=${value}`, ["a", "b"]),
		).toBeUndefined();
	}
});

it("merges identical declarations and skips ambiguous orders without discarding limits", () => {
	const robot = {
		joints: [
			{ joint: "a", min: -1, max: 1 },
			{ joint: "b", min: -1, max: 1 },
		],
	} as Robot;
	const configs = new Map([
		["walk.py", "joint_order = ('b','a')"],
		[
			"boxing.py",
			"DOF_NAMES = ['b','a']\njoint_pos_limits = {'b': [-0.5,0.5]}",
		],
	]);
	expect(pythonConfig(configs, robot)?.jointOrder).toEqual(["b", "a"]);
	configs.set("other.py", "joint_names = ['a','b']");
	const parsed = pythonConfig(configs, robot);
	expect(parsed?.jointOrder).toBeUndefined();
	expect(parsed?.orderConflict).toBe(true);
	expect(parsed?.joints.get("b")).toMatchObject({ min: -0.5, max: 0.5 });
});

it("provides default bumi.py joint order for built-in Bumi without changing limits", () => {
	const cfg = builtinJointOrder("bumi");
	expect(cfg?.source).toBe("bumi.py");
	expect(cfg?.jointOrder).toHaveLength(21);
	expect(cfg?.jointOrder?.[0]).toBe("l_leg_pitch_joint");
	expect(cfg?.jointOrder?.[2]).toBe("waist_yaw_joint");
	expect(cfg?.joints.size).toBe(0);
	expect(cfg?.softJointPosLimitFactor).toBeUndefined();
	expect(builtinJointOrder("g1")).toBeUndefined();
});
