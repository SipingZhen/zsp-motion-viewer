import type { Link, Robot } from "./robot";

export type JointLimitOverride = {
	min?: number;
	max?: number;
	velMin?: number;
	velMax?: number;
	effortLimit?: number;
};

export type RobotLimitConfig = {
	jointOrder?: string[];
	source: string;
	softJointPosLimitFactor?: number;
	joints: Map<string, JointLimitOverride>;
};

export type EffectiveJointLimits = {
	min?: number;
	max?: number;
	velMin?: number;
	velMax?: number;
	effortLimit?: number;
};

type PyValue = number | string | PyValue[] | { [key: string]: PyValue };

function stripComments(source: string) {
	let out = "";
	let i = 0;
	while (i < source.length) {
		const ch = source[i];
		if (ch === "'" || ch === '"') {
			const triple =
				source[i + 1] === ch && source[i + 2] === ch ? ch.repeat(3) : ch;
			out += triple;
			i += triple.length;
			while (i < source.length) {
				if (source[i] === "\\" && triple.length === 1) {
					out += source.slice(i, i + 2);
					i += 2;
					continue;
				}
				if (source.startsWith(triple, i)) {
					out += triple;
					i += triple.length;
					break;
				}
				out += source[i++];
			}
			continue;
		}
		if (ch === "#") {
			while (i < source.length && source[i] !== "\n") i++;
			continue;
		}
		out += ch;
		i++;
	}
	return out;
}

function findMatching(
	src: string,
	openIndex: number,
	open: string,
	close: string,
) {
	let depth = 0;
	let i = openIndex;
	while (i < src.length) {
		const ch = src[i];
		if (ch === "'" || ch === '"') {
			const triple = src[i + 1] === ch && src[i + 2] === ch ? ch.repeat(3) : ch;
			i += triple.length;
			while (i < src.length) {
				if (src[i] === "\\" && triple.length === 1) {
					i += 2;
					continue;
				}
				if (src.startsWith(triple, i)) {
					i += triple.length;
					break;
				}
				i++;
			}
			continue;
		}
		if (ch === open) depth++;
		else if (ch === close) {
			depth--;
			if (depth === 0) return i;
		}
		i++;
	}
	return -1;
}

function splitTopLevel(src: string, sep = ",") {
	const parts: string[] = [];
	let start = 0;
	let depth = 0;
	for (let i = 0; i < src.length; i++) {
		const ch = src[i];
		if (ch === "'" || ch === '"') {
			const triple = src[i + 1] === ch && src[i + 2] === ch ? ch.repeat(3) : ch;
			i += triple.length;
			while (i < src.length) {
				if (src[i] === "\\" && triple.length === 1) {
					i += 2;
					continue;
				}
				if (src.startsWith(triple, i)) {
					i += triple.length - 1;
					break;
				}
				i++;
			}
			continue;
		}
		if (ch === "(" || ch === "[" || ch === "{") depth++;
		else if (ch === ")" || ch === "]" || ch === "}") depth--;
		else if (ch === sep && depth === 0) {
			parts.push(src.slice(start, i));
			start = i + 1;
		}
	}
	parts.push(src.slice(start));
	return parts;
}

function parseStringLiteral(raw: string): string | undefined {
	const s = raw.trim();
	const m = s.match(
		/^[rRuUbB]*("""[\s\S]*"""|'''[\s\S]*'''|"[^"\\]*(?:\\.[^"\\]*)*"|'[^'\\]*(?:\\.[^'\\]*)*')$/,
	);
	if (!m) return undefined;
	const rawPrefix = /^[rR]/.test(s);
	const body = m[1];
	const quoteLen = body.startsWith('"""') || body.startsWith("'''") ? 3 : 1;
	const inner = body.slice(quoteLen, -quoteLen);
	if (rawPrefix) return inner;
	return inner.replace(/\\(.)/g, (_, c) => {
		if (c === "n") return "\n";
		if (c === "t") return "\t";
		if (c === "r") return "\r";
		return c;
	});
}

function evalNumber(
	expr: string,
	env: Map<string, PyValue>,
): number | undefined {
	const tokens = expr
		.trim()
		.match(
			/(?:math|np|numpy)\.[a-zA-Z_]\w*|[a-zA-Z_]\w*|\d+(?:\.\d*)?(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?|\*\*|[+\-*/(),]/g,
		);
	if (!tokens?.length) return undefined;
	// Ensure no unexpected characters were skipped.
	if (tokens.join("").replace(/\s+/g, "") !== expr.replace(/\s+/g, ""))
		return undefined;
	let pos = 0;
	const peek = () => tokens[pos];
	const next = () => tokens[pos++];

	function parseAdd(): number | undefined {
		let left = parseMul();
		if (left === undefined) return undefined;
		while (peek() === "+" || peek() === "-") {
			const op = next();
			const right = parseMul();
			if (right === undefined) return undefined;
			left = op === "+" ? left + right : left - right;
		}
		return left;
	}
	function parseMul(): number | undefined {
		let left = parseUnary();
		if (left === undefined) return undefined;
		while (peek() === "*" || peek() === "/") {
			const op = next();
			const right = parseUnary();
			if (right === undefined) return undefined;
			left = op === "*" ? left * right : left / right;
		}
		return left;
	}
	function parsePow(): number | undefined {
		const left = parseAtom();
		if (left === undefined) return undefined;
		if (peek() === "**") {
			next();
			const right = parseUnary();
			if (right === undefined) return undefined;
			return left ** right;
		}
		return left;
	}
	function parseUnary(): number | undefined {
		if (peek() === "+") {
			next();
			return parseUnary();
		}
		if (peek() === "-") {
			next();
			const v = parseUnary();
			return v === undefined ? undefined : -v;
		}
		return parsePow();
	}
	function parseAtom(): number | undefined {
		const t = peek();
		if (!t) return undefined;
		if (t === "(") {
			next();
			const v = parseAdd();
			if (next() !== ")") return undefined;
			return v;
		}
		if (/^\d|^\./.test(t)) {
			next();
			const n = Number(t);
			return Number.isFinite(n) ? n : undefined;
		}
		next();
		if (
			t === "math.pi" ||
			t === "np.pi" ||
			t === "numpy.pi" ||
			t === "PI" ||
			t === "pi"
		)
			return Math.PI;
		if (t === "math.inf" || t === "np.inf" || t === "numpy.inf")
			return Infinity;
		if (peek() === "(") {
			next();
			const arg = parseAdd();
			if (next() !== ")" || arg === undefined) return undefined;
			if (
				t === "math.radians" ||
				t === "np.deg2rad" ||
				t === "numpy.deg2rad" ||
				t === "deg2rad"
			)
				return (arg * Math.PI) / 180;
			if (
				t === "math.degrees" ||
				t === "np.rad2deg" ||
				t === "numpy.rad2deg" ||
				t === "rad2deg"
			)
				return (arg * 180) / Math.PI;
			if (t === "abs") return Math.abs(arg);
			if (t === "float" || t === "int") return arg;
			return undefined;
		}
		const found = env.get(t);
		return typeof found === "number" ? found : undefined;
	}

	const val = parseAdd();
	if (pos !== tokens.length || val === undefined || !Number.isFinite(val))
		return undefined;
	return val;
}

function parsePyValue(
	raw: string,
	env: Map<string, PyValue>,
): PyValue | undefined {
	const s = raw.trim();
	if (!s || s === "None") return undefined;
	const str = parseStringLiteral(s);
	if (str !== undefined) return str;
	if (/^[a-zA-Z_]\w*$/.test(s) && env.has(s)) return env.get(s);
	if (
		(s.startsWith("[") && s.endsWith("]")) ||
		(s.startsWith("(") && s.endsWith(")"))
	) {
		const close = findMatching(s, 0, s[0], s[0] === "[" ? "]" : ")");
		if (close === s.length - 1) {
			const inner = s.slice(1, -1).trim();
			if (!inner) return [];
			const parts = splitTopLevel(inner).filter((p) => p.trim());
			// Single parenthesized arithmetic expression like (2.0 * math.pi)
			if (
				s.startsWith("(") &&
				parts.length === 1 &&
				!inner.trimEnd().endsWith(",")
			) {
				return evalNumber(s, env);
			}
			const arr: PyValue[] = [];
			for (const p of parts) {
				const v = parsePyValue(p, env);
				if (v === undefined) return undefined;
				arr.push(v);
			}
			return arr;
		}
	}
	if (s.startsWith("{") && s.endsWith("}")) {
		const close = findMatching(s, 0, "{", "}");
		if (close === s.length - 1) {
			const out: { [key: string]: PyValue } = {};
			const inner = s.slice(1, -1).trim();
			if (!inner) return out;
			for (const entry of splitTopLevel(inner)) {
				const trimmed = entry.trim();
				if (!trimmed) continue;
				const colonParts = splitTopLevel(trimmed, ":");
				if (colonParts.length < 2) continue;
				const key = parseStringLiteral(colonParts[0]);
				if (key === undefined) continue;
				const val = parsePyValue(colonParts.slice(1).join(":"), env);
				if (val !== undefined) out[key] = val;
			}
			return out;
		}
	}
	return evalNumber(s, env);
}

function extractKwargs(block: string): Map<string, string> {
	const map = new Map<string, string>();
	for (const part of splitTopLevel(block)) {
		const eq = part.indexOf("=");
		if (eq < 0) continue;
		const key = part.slice(0, eq).trim();
		if (!/^[a-zA-Z_]\w*$/.test(key)) continue;
		const rest = part.slice(eq + 1).trim();
		if (rest.startsWith("=")) continue;
		map.set(key, rest);
	}
	return map;
}

function collectEnv(clean: string) {
	const env = new Map<string, PyValue>();
	const assign = /(?:^|\n)[ \t]*([A-Za-z_]\w*)[ \t]*(?::[^=\n]+)?=[ \t]*/g;
	for (let m = assign.exec(clean); m; m = assign.exec(clean)) {
		const name = m[1];
		const start = m.index + m[0].length;
		const ch = clean[start];
		if (!ch || ch === "=") continue;
		let raw = "";
		if (ch === "{" || ch === "[" || ch === "(") {
			const end = findMatching(
				clean,
				start,
				ch,
				ch === "{" ? "}" : ch === "[" ? "]" : ")",
			);
			if (end > start) raw = clean.slice(start, end + 1);
		} else {
			const nl = clean.indexOf("\n", start);
			raw = (nl === -1 ? clean.slice(start) : clean.slice(start, nl)).trim();
		}
		if (!raw) continue;
		const val = parsePyValue(raw, env);
		if (val !== undefined) env.set(name, val);
	}
	return env;
}

function matchJoints(pattern: string, jointNames: string[]) {
	try {
		const re = new RegExp(`^(?:${pattern})$`);
		return jointNames.filter((n) => re.test(n));
	} catch {
		return jointNames.filter((n) => n === pattern);
	}
}

function isRecord(v: PyValue): v is { [key: string]: PyValue } {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

function ensure(map: Map<string, JointLimitOverride>, joint: string) {
	let entry = map.get(joint);
	if (!entry) {
		entry = {};
		map.set(joint, entry);
	}
	return entry;
}

function applySymmetricOrPair(
	value: PyValue | undefined,
	patterns: string[],
	jointNames: string[],
	out: Map<string, JointLimitOverride>,
	apply: (entry: JointLimitOverride, lo: number, hi: number) => void,
) {
	if (value === undefined) return;
	const targets = patterns.length
		? patterns.flatMap((pat) => matchJoints(pat, jointNames))
		: jointNames;
	if (typeof value === "number" && value > 0) {
		for (const j of targets) apply(ensure(out, j), -value, value);
	} else if (
		Array.isArray(value) &&
		value.length === 2 &&
		typeof value[0] === "number" &&
		typeof value[1] === "number"
	) {
		const [lo, hi] = value;
		if (lo <= hi) for (const j of targets) apply(ensure(out, j), lo, hi);
	} else if (isRecord(value)) {
		const allowed = patterns.length
			? new Set(patterns.flatMap((p) => matchJoints(p, jointNames)))
			: new Set(jointNames);
		for (const [pat, sub] of Object.entries(value)) {
			const targets = matchJoints(pat, jointNames).filter((j) =>
				allowed.has(j),
			);
			if (typeof sub === "number" && sub > 0) {
				for (const j of targets) apply(ensure(out, j), -sub, sub);
			} else if (
				Array.isArray(sub) &&
				sub.length === 2 &&
				typeof sub[0] === "number" &&
				typeof sub[1] === "number" &&
				sub[0] <= sub[1]
			) {
				for (const j of targets) apply(ensure(out, j), sub[0], sub[1]);
			}
		}
	}
}

function applyPositionDict(
	value: PyValue | undefined,
	jointNames: string[],
	out: Map<string, JointLimitOverride>,
) {
	if (!value || !isRecord(value)) return;
	for (const [pat, sub] of Object.entries(value)) {
		const targets = matchJoints(pat, jointNames);
		if (
			Array.isArray(sub) &&
			sub.length === 2 &&
			typeof sub[0] === "number" &&
			typeof sub[1] === "number" &&
			sub[0] <= sub[1]
		) {
			for (const j of targets) {
				const entry = ensure(out, j);
				entry.min = sub[0];
				entry.max = sub[1];
			}
		} else if (isRecord(sub)) {
			const lo = sub.lower ?? sub.min;
			const hi = sub.upper ?? sub.max;
			if (typeof lo === "number" || typeof hi === "number") {
				for (const j of targets) {
					const entry = ensure(out, j);
					if (typeof lo === "number") entry.min = lo;
					if (typeof hi === "number") entry.max = hi;
				}
			}
		}
	}
}

function applyBoundDict(
	value: PyValue | undefined,
	jointNames: string[],
	out: Map<string, JointLimitOverride>,
	field: "min" | "max",
) {
	if (!value || !isRecord(value)) return;
	for (const [pat, sub] of Object.entries(value)) {
		if (typeof sub !== "number") continue;
		for (const j of matchJoints(pat, jointNames)) {
			ensure(out, j)[field] = sub;
		}
	}
}

export function parsePythonLimits(
	sourceName: string,
	content: string,
	jointNames: string[],
): (RobotLimitConfig & { orderConflict?: boolean }) | undefined {
	const clean = stripComments(content);
	const env = collectEnv(clean);
	const joints = new Map<string, JointLimitOverride>();
	let softJointPosLimitFactor: number | undefined;

	// 1. soft_joint_pos_limit_factor = ...
	const envSoft = env.get("soft_joint_pos_limit_factor");
	if (typeof envSoft === "number" && envSoft > 0 && envSoft <= 1.5)
		softJointPosLimitFactor = envSoft;
	else {
		const softMatch = clean.match(
			/\bsoft_joint_pos_limit_factor\s*=\s*([^\n,)#]+)/,
		);
		if (softMatch) {
			const factor = evalNumber(softMatch[1], env);
			if (factor !== undefined && factor > 0 && factor <= 1.5)
				softJointPosLimitFactor = factor;
		}
	}

	// 2. Actuator blocks: ImplicitActuatorCfg(...), DCMotorCfg(...), IdealPDActuatorCfg(...), etc.
	const callRe = /\b[A-Za-z_]\w*Cfg\s*\(/g;
	for (let m = callRe.exec(clean); m; m = callRe.exec(clean)) {
		const openIdx = clean.indexOf("(", m.index);
		if (openIdx < 0) continue;
		const closeIdx = findMatching(clean, openIdx, "(", ")");
		if (closeIdx < 0) continue;
		const body = clean.slice(openIdx + 1, closeIdx);
		const kwargs = extractKwargs(body);

		// Check soft_joint_pos_limit_factor inside ArticulationCfg
		const softRaw = kwargs.get("soft_joint_pos_limit_factor");
		if (softRaw) {
			const factor = evalNumber(softRaw, env);
			if (factor !== undefined && factor > 0 && factor <= 1.5)
				softJointPosLimitFactor = factor;
		}

		// Explicit limit dicts inside any Cfg call
		for (const key of [
			"joint_pos_limits",
			"soft_joint_pos_limits",
			"dof_pos_limits",
			"pos_limits",
			"position_limits",
		]) {
			const raw = kwargs.get(key);
			if (raw) applyPositionDict(parsePyValue(raw, env), jointNames, joints);
		}
		for (const key of [
			"joint_vel_limits",
			"soft_joint_vel_limits",
			"dof_vel_limits",
			"velocity_limits",
			"vel_limits",
		]) {
			const raw = kwargs.get(key);
			if (raw)
				applySymmetricOrPair(
					parsePyValue(raw, env),
					[],
					jointNames,
					joints,
					(entry, lo, hi) => {
						entry.velMin = lo;
						entry.velMax = hi;
					},
				);
		}

		const exprRaw = kwargs.get("joint_names_expr");
		if (!exprRaw) continue;
		const parsedExpr = parsePyValue(exprRaw, env);
		const patterns =
			typeof parsedExpr === "string"
				? [parsedExpr]
				: Array.isArray(parsedExpr)
					? parsedExpr.filter((x): x is string => typeof x === "string")
					: [];
		if (!patterns.length) continue;

		// Apply velocity_limit then velocity_limit_sim (sim limit takes precedence if both present).
		for (const key of ["velocity_limit", "velocity_limit_sim"]) {
			const raw = kwargs.get(key);
			if (!raw) continue;
			applySymmetricOrPair(
				parsePyValue(raw, env),
				patterns,
				jointNames,
				joints,
				(entry, lo, hi) => {
					entry.velMin = lo;
					entry.velMax = hi;
				},
			);
		}
		for (const key of ["effort_limit", "effort_limit_sim"]) {
			const raw = kwargs.get(key);
			if (!raw) continue;
			applySymmetricOrPair(
				parsePyValue(raw, env),
				patterns,
				jointNames,
				joints,
				(entry, lo, hi) => {
					entry.effortLimit = Math.max(Math.abs(lo), Math.abs(hi));
				},
			);
		}
	}

	// 3. Top-level or dict-assigned position / velocity / effort limit maps
	for (const key of [
		"joint_pos_limits",
		"JOINT_POS_LIMITS",
		"soft_joint_pos_limits",
		"dof_pos_limits",
		"DOF_POS_LIMITS",
		"pos_limits",
		"position_limits",
		"joint_limits",
	]) {
		applyPositionDict(env.get(key), jointNames, joints);
	}
	for (const key of [
		"lower_limits",
		"joint_lower_limits",
		"dof_pos_limits_lower",
		"LOWER_LIMITS",
	]) {
		applyBoundDict(env.get(key), jointNames, joints, "min");
	}
	for (const key of [
		"upper_limits",
		"joint_upper_limits",
		"dof_pos_limits_upper",
		"UPPER_LIMITS",
	]) {
		applyBoundDict(env.get(key), jointNames, joints, "max");
	}
	for (const key of [
		"joint_vel_limits",
		"JOINT_VEL_LIMITS",
		"soft_joint_vel_limits",
		"dof_vel_limits",
		"DOF_VEL_LIMITS",
		"velocity_limits",
		"vel_limits",
		"max_joint_vel",
	]) {
		applySymmetricOrPair(
			env.get(key),
			[],
			jointNames,
			joints,
			(entry, lo, hi) => {
				entry.velMin = lo;
				entry.velMax = hi;
			},
		);
	}
	for (const key of [
		"joint_effort_limits",
		"dof_effort_limits",
		"effort_limits",
		"torque_limits",
	]) {
		applySymmetricOrPair(
			env.get(key),
			[],
			jointNames,
			joints,
			(entry, lo, hi) => {
				entry.effortLimit = Math.max(Math.abs(lo), Math.abs(hi));
			},
		);
	}

	// Isaac Lab configs can contain several robot variants and actuator
	// selectors. Only a full, literal permutation describes the current rig.
	const model = new Set(jointNames);
	const orders = new Map<string, string[]>();
	for (const [key, value] of env) {
		if (
			!/(?:^|_)(?:\d+_?)?(?:dof|joint)s?_?(?:order|names)$|^[a-z]+\d+_names$/i.test(
				key,
			) ||
			!Array.isArray(value) ||
			!value.length ||
			value.length !== model.size ||
			!value.every(
				(name): name is string => typeof name === "string" && model.has(name),
			) ||
			new Set(value).size !== model.size
		)
			continue;
		orders.set(JSON.stringify(value), value);
	}
	if (!joints.size && softJointPosLimitFactor === undefined && !orders.size)
		return undefined;
	return {
		source: sourceName,
		softJointPosLimitFactor,
		joints,
		jointOrder: orders.size === 1 ? orders.values().next().value : undefined,
		orderConflict: orders.size > 1 || undefined,
	};
}

export function pythonConfig(
	configs: Map<string, string>,
	robot: Robot,
	previous?: RobotLimitConfig,
) {
	const names = robot.joints.map((j) => j.joint);
	const sources: string[] = [];
	const joints = new Map<string, JointLimitOverride>();
	let softJointPosLimitFactor: number | undefined;
	let jointOrder: string[] | undefined;
	let orderConflict = false;
	for (const [path, text] of configs) {
		const parsed = parsePythonLimits(
			path.split("/").pop() || path,
			text,
			names,
		);
		if (!parsed) continue;
		sources.push(parsed.source);
		softJointPosLimitFactor =
			parsed.softJointPosLimitFactor ?? softJointPosLimitFactor;
		for (const [key, value] of parsed.joints)
			joints.set(key, { ...joints.get(key), ...value });
		if (
			parsed.orderConflict ||
			(parsed.jointOrder &&
				jointOrder &&
				parsed.jointOrder.some((name, i) => jointOrder?.[i] !== name))
		)
			orderConflict = true;
		jointOrder = parsed.jointOrder ?? jointOrder;
	}
	if (!sources.length) return;
	const orderOnly =
		previous && !joints.size && softJointPosLimitFactor === undefined;
	if (
		orderOnly &&
		(previous.joints.size || previous.softJointPosLimitFactor !== undefined)
	)
		sources.unshift(previous.source);
	const result: RobotLimitConfig = {
		source: sources.join(", "),
		joints: orderOnly ? previous.joints : joints,
		softJointPosLimitFactor: orderOnly
			? previous.softJointPosLimitFactor
			: softJointPosLimitFactor,
		jointOrder: orderConflict ? undefined : jointOrder,
	};
	validateBounds(robot, result);
	return { ...result, orderConflict };
}

export function effectiveJointLimits(
	robot: Robot | undefined,
	jointName: string,
	config?: RobotLimitConfig,
): EffectiveJointLimits {
	const j = robot?.joints.find((item) => item.joint === jointName);
	if (!j) return {};
	let min = Number.isFinite(j.min) ? j.min : undefined;
	let max = Number.isFinite(j.max) ? j.max : undefined;
	if (
		config?.softJointPosLimitFactor !== undefined &&
		min !== undefined &&
		max !== undefined
	) {
		const mid = 0.5 * (min + max);
		const half = 0.5 * (max - min) * config.softJointPosLimitFactor;
		min = mid - half;
		max = mid + half;
	}
	let velMin =
		j.velocityLimit !== undefined ? -Math.abs(j.velocityLimit) : undefined;
	let velMax =
		j.velocityLimit !== undefined ? Math.abs(j.velocityLimit) : undefined;
	let effortLimit = j.effortLimit;

	const over = config?.joints.get(jointName);
	if (over) {
		if (over.min !== undefined) min = over.min;
		if (over.max !== undefined) max = over.max;
		if (over.velMin !== undefined) velMin = over.velMin;
		if (over.velMax !== undefined) velMax = over.velMax;
		if (over.effortLimit !== undefined) effortLimit = over.effortLimit;
	}
	if (min !== undefined) min = Math.max(j.min, min);
	if (max !== undefined) max = Math.min(j.max, max);
	return { min, max, velMin, velMax, effortLimit };
}

// Editing respects the model's hard stops as well as the active configuration.
export function jointBounds(
	robot: Robot | undefined,
	j: Link,
	config?: RobotLimitConfig,
) {
	const limits = config ? effectiveJointLimits(robot, j.joint, config) : {};
	return { min: limits.min ?? j.min, max: limits.max ?? j.max };
}
export function validateBounds(robot: Robot, config?: RobotLimitConfig) {
	if (!config) return;
	for (const j of robot.joints) {
		const { min, max } = jointBounds(robot, j, config);
		if (!(min <= max)) throw Error(`Incompatible limits for ${j.joint}`);
	}
}

const bumiDefaultOrder = [
	"l_leg_pitch_joint",
	"r_leg_pitch_joint",
	"waist_yaw_joint",
	"l_leg_roll_joint",
	"r_leg_roll_joint",
	"l_arm_pitch_joint",
	"r_arm_pitch_joint",
	"l_leg_yaw_joint",
	"r_leg_yaw_joint",
	"l_arm_roll_joint",
	"r_arm_roll_joint",
	"l_knee_pitch_joint",
	"r_knee_pitch_joint",
	"l_arm_yaw_joint",
	"r_arm_yaw_joint",
	"l_ankle_pitch_joint",
	"r_ankle_pitch_joint",
	"l_elbow_pitch_joint",
	"r_elbow_pitch_joint",
	"l_ankle_roll_joint",
	"r_ankle_roll_joint",
];

// Default joint order for built-in robots without overriding URDF joint limits.
export function builtinJointOrder(key: string): RobotLimitConfig | undefined {
	if (key !== "bumi") return undefined;
	return {
		source: "bumi.py",
		joints: new Map(),
		jointOrder: [...bumiDefaultOrder],
	};
}
