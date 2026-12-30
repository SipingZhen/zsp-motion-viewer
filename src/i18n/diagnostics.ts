import type { Lang } from "./labels";

// Keep raw parser errors in state so changing languages preserves diagnostic detail.
const messages: Record<string, string> = {
	Joined: "拼接动作",
	"Mirror XZ": "沿 XZ 平面镜像",
	"Skinned SMPL": "SMPL 蒙皮",
	"Built-in human demo": "内置人体示例",
	"Y-up → Z-up": "Y 向上 → Z 向上",
	"Z-up": "Z 向上",
	"Static pose": "静止姿态",
	"Missing asset": "缺少资源",
	"Incompatible limits for": "关节限位不兼容",
	"Invalid motion settings": "动作设置无效",
	"Invalid project joint limits": "项目关节限位无效",
	"Invalid project object": "项目物体无效",
	"Invalid project model": "项目模型无效",
	"Invalid clip history": "编辑历史无效",
	"Invalid object binding": "物体绑定无效",
	"Invalid curve preset": "曲线预设无效",
	"Invalid current frame": "当前帧无效",
	"Duplicate project group": "项目中有重复的动作组",
	"Missing active group": "缺少当前动作组",
	"Invalid scene references": "场景引用无效",
	"Invalid loop": "循环区间无效",
	"Invalid frame range": "帧范围无效",
	"Object tracks must match": "物体轨迹必须匹配",
	"Invalid transition or more than 250000 frames":
		"过渡参数无效或结果超过 250,000 帧",
	"Missing mirror joint": "缺少镜像关节",
	"Incompatible mirror axis": "镜像关节轴不兼容",
	"Invalid SDF file": "SDF 文件无效",
	"Invalid SDF XML": "SDF XML 无效",
	"No geometry found in": "未找到几何体",
	"Expected a 2D numeric heightfield array": "高度场需要二维数值数组",
	"Heightfield exceeds 8 million samples": "高度场超过 800 万个采样点",
	"No SMPL pose frames found": "未找到 SMPL 姿态帧",
	"SMPL translation requires XYZ per frame": "SMPL 每帧平移需要 XYZ",
	"Invalid SMPL root orientation width": "SMPL 根旋转维度无效",
	"Unsupported SMPL pose width": "不支持的 SMPL 姿态维度",
	"Invalid zero SMPL quaternion": "SMPL 四元数不能为零",
	"Invalid BVH offset": "BVH 偏移无效",
	"Invalid BVH channels": "BVH 通道无效",
	"Invalid BVH: missing ROOT": "BVH 缺少 ROOT",
	"Invalid BVH: missing MOTION section": "BVH 缺少 MOTION 段",
	"Invalid BVH frame time": "BVH 帧间隔无效",
	"BVH contains no motion frames": "BVH 不含动作帧",
	"Invalid joint or duplicate child": "关节无效或子连杆重复",
	"URDF needs one connected root link": "URDF 需要唯一且连通的根连杆",
	"Disconnected links or cycle in URDF": "URDF 连杆断开或存在环路",
	"Reversed limits for": "关节上下限颠倒",
	"Zero axis": "关节轴为零",
	"Invalid packed object pose": "打包的物体位姿无效",
	"Invalid object pose layout": "物体位姿布局无效",
	"Inconsistent tensor shape": "张量形状不一致",
	"Inconsistent object count in frames": "不同帧的物体数不一致",
	"Duplicate object track": "物体轨迹重复",
	"Reading local files": "正在读取本地文件",
	"Loading example motions": "正在加载示例动作",
	"Building robot": "正在构建机器人模型",
	"Opening ": "正在打开 ",
	"Loading Human Model": "正在加载人体模型",
	"Loading default G1": "正在加载默认 G1 模型",
	"Retargeting BVH to skinned human": "正在将 BVH 重定向到蒙皮人体",
	"Switching to BVH skeleton": "正在切换至 BVH 骨架",
	"WebGL unavailable": "WebGL 不可用",
	"Settings unchanged": "设置未更改",
	"BVH switch failed": "BVH 切换失败",
	"Invalid FPS or more than 250,000 frames": "帧率无效或结果超过 250,000 帧",
	"Invalid FPS": "帧率无效",
	"Invalid motion timestamps": "动作时间戳无效",
	"Invalid motion data or joint count for the current model":
		"动作数据无效或关节数与模型不符",
	"Invalid contact tracks": "接触轨迹无效",
	"Motion joint order does not match the current model":
		"关节顺序与当前模型不符",
	"Time must increase strictly in seconds, one value per frame.":
		"时间戳必须以秒为单位严格递增，每帧一个值。",
	"Time requires exactly one column": "时间戳必须为单列",
	"Expected XYZ root positions": "根位置需要 XYZ 三列",
	"Check root rotation size and quaternion order":
		"请检查根旋转维度和四元数顺序",
	"joint_names and joint positions have different lengths":
		"关节名称数量与位置列数不一致",
	"Choose object positions alongside rotations": "请同时选择物体位置与旋转",
	"Select a numeric joint or root field (1–250,000 frames).":
		"请选择数值型关节或根字段（1–250,000 帧）。",
	"Map one or more unique joint columns.": "请映射至少一个关节列，且不能重复。",
	"Ambiguous joint columns": "关节列名存在歧义",
	"Map fields manually": "请手动映射字段",
	"Packed motion needs a joint field with XYZ and three rotation values.":
		"打包数据需包含 XYZ 和旋转的三个分量。",
	"Packed motion needs a joint field with XYZ and four quaternion values.":
		"打包数据需包含 XYZ 和四元数的四个分量。",
	"Choose a supported orientation and up axis.":
		"请选择支持的旋转表示和向上轴。",
	"Root and object arrays need one sample per frame":
		"根与物体轨迹必须每帧一个样本",
	"Object position must have 3 coordinates per object":
		"每个物体位置需要三个坐标",
	"Invalid object quaternion order": "物体四元数顺序无效",
	"At most 1024 joint columns are supported": "最多支持 1024 个关节列",
	"At most 32 objects per field": "每个字段最多 32 个物体",
	"Zero quaternion": "四元数不能为零",
	"Invalid quaternion": "四元数无效",
	"Invalid CSV row": "CSV 行无效",
	"Duplicate CSV columns": "CSV 存在重复列",
	"Empty CSV": "CSV 为空",
	"Invalid JSON line": "JSON 行无效",
	"Expected a JSON object or frames": "需要 JSON 对象或帧序列",
	"Motion file exceeds 128 MB": "动作文件超过 128 MB",
	"NPZ expands beyond 128 MB": "NPZ 解压后超过 128 MB",
	"Pickle expands beyond 128 MB": "Pickle 解压后超过 128 MB",
	"Compressed pickle (bz2/lzma) is not supported":
		"暂不支持 bz2/lzma 压缩的 Pickle 文件",
	"Invalid NPY header": "NPY 文件头无效",
	"Unsupported NumPy array": "不支持的 NumPy 数组",
	"Unsupported dtype": "不支持的数据类型",
	"Empty array": "数组为空",
	"Invalid COLLADA:": "COLLADA 文件无效：",
	"Invalid MJCF:": "MJCF 文件无效：",
	"Invalid MJCF XML:": "MJCF XML 格式无效：",
	"Missing or ambiguous MJCF include:": "找不到引用的 XML 或路径有歧义：",
	"Repeated or circular MJCF include:": "XML 重复引用或循环引用：",
	"Unknown MJCF class:": "未知 MJCF 默认类：",
	"Unknown MJCF mesh:": "未知 MJCF 网格：",
	"MJCF equality constraints are not simulated.":
		"该模型包含等式约束，查看器不求解闭链等约束。",
	"MJCF ball joint cone limit ignored:": "未应用球关节锥角限制：",
	"Mimic constraint ignored:": "已忽略无效的联动（mimic）约束：",
	"No visible geometry loaded. Check the mesh folder or enable collisions.":
		"未加载到可见几何体，请检查网格文件夹或开启碰撞体显示。",
	"Multiple MJCF free bodies are not supported":
		"暂不支持包含多个自由基座的 MJCF 场景",
	"Expected MJCF <mujoco> with <worldbody>":
		"MJCF 需要包含 worldbody 的 mujoco 根节点",
	"Unsupported MJCF geometry or invalid size:":
		"不支持的 MJCF 几何体或尺寸无效：",
	"Unsupported MJCF worldbody extension": "暂不支持该 MJCF 场景扩展",
	"Invalid URDF file": "URDF 文件无效",
	"Expected valid URDF XML": "需要有效的 URDF XML",
	"Missing or duplicate link name": "连杆名称缺失或重复",
	"Missing mesh:": "缺少网格：",
	"Missing mesh": "缺少网格",
	"Missing texture:": "缺少贴图：",
	"Missing geometry": "缺少几何体",
	"Cannot read directory. Try Open folder.":
		"无法读取目录，请使用「打开文件夹」。",
	"Could not load robot:": "无法加载机器人：",
	"Choose two different robots": "请选择两台不同的机器人",
	"No original motion fields": "缺少原始动作字段",
	"No triangles in this mesh": "网格中没有三角形",
	"Invalid project": "项目无效",
	"Project exceeds 512 MiB": "项目超过 512 MiB",
	"Missing project.json": "缺少 project.json",
	"MediaRecorder unavailable": "浏览器不支持录制",
	"Applied limits from": "已应用限位配置",
	"No matching joint position/velocity limits found in":
		"未找到匹配的关节位置或速度限位",
	"Load a robot model first, then open an Isaac Lab .py config file to apply joint limits.":
		"请先加载机器人模型，再打开 Isaac Lab .py 配置应用关节限位。",
	"Choose a URDF/MJCF XML/SDF folder, STL, DAE, OBJ, GLB, GLTF, CSV, TSV, JSON, JSONL, NPZ, NPY, PKL, JOBLIB, PT, MOTION, BVH or Isaac Lab .py config file.":
		"请选择 URDF/MJCF XML/SDF 文件夹，或 STL、DAE、OBJ、GLB、GLTF、CSV、TSV、JSON、JSONL、NPZ、NPY、PKL、JOBLIB、PT、MOTION、BVH、Isaac Lab .py 文件。",
};
export function diagnostic(value: string, lang: Lang) {
	if (lang === "en") return value;
	return value
		.split(" · ")
		.map((part) => {
			const raw = part.replace(/^(Error: )+/, "");
			if (raw.startsWith("SyntaxError:")) return `语法错误 · ${raw.slice(12)}`;
			if (Object.hasOwn(messages, raw)) return messages[raw];
			if (/^Motion \d/.test(raw)) return raw.replace("Motion", "动作");
			const key = Object.keys(messages).find(
				(k) =>
					raw.startsWith(`${k} `) || (k.endsWith(" ") && raw.startsWith(k)),
			);
			if (key) return messages[key] + raw.slice(key.length);
			return raw
				.replace(/^(\d+) frames$/, "$1 帧")
				.replace(
					/^(?:BVH )?expected (\d+) frames, got (\d+)$/,
					"预期 $1 帧，实际 $2 帧",
				)
				.replace(
					/^invalid data at frame (\d+), column (\d+)$/,
					"第 $1 帧，第 $2 列存在无效数据",
				)
				.replace(/^(\d+) invalid value\(s\) or row\(s\)$/, "共 $1 处无效数据")
				.replace(/^frame (\d+), column (\d+)$/, "第 $1 帧，第 $2 列");
		})
		.join(" · ");
}
