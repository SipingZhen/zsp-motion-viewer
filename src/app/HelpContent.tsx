import { useLang } from "../i18n";

const repository = "https://github.com/SipingZhen/zsp-motion-viewer";

type HelpSection = {
	title: string;
	items: { lead: string; body: string }[];
};

const shortcutsZh: [string, string][] = [
	["左键 / 右键 / 滚轮", "旋转视角 / 平移 / 缩放"],
	["WASD · Q / E", "前后左右 / 升降相机（按住 Shift 加速）"],
	["IJKL · Shift + 方向键", "键盘旋转视角；+ / - 缩放"],
	["F / Home", "聚焦选中部件 / 重置全局视角"],
	["Space · ← / →", "播放或暂停 / 逐帧步进"],
	["Alt + 拖动 · Shift", "拖动任意部件移动基座 / 拖动基座或物体时垂直升降"],
	["Ctrl / Cmd + Z (+ Shift)", "撤销 / 重做动作编辑（最多 30 步）"],
	["PageUp / PageDown", "在「动作工具 → 批量筛选」中切换片段"],
	["Esc", "关闭弹窗、退出展开视口或结束测量"],
];

const shortcutsEn: [string, string][] = [
	["Left / Right drag · Scroll", "Orbit / Pan / Zoom"],
	["WASD · Q / E", "Move camera horizontally / vertically (Shift to boost)"],
	["IJKL · Shift + Arrows", "Orbit with keyboard; + / - to zoom"],
	["F / Home", "Focus selected item / Reset view"],
	["Space · ← / →", "Play or pause / Step frame by frame"],
	["Alt + drag · Shift", "Move base from any link / Lift base or object"],
	["Ctrl / Cmd + Z (+ Shift)", "Undo / Redo motion edits (up to 30 steps)"],
	["PageUp / PageDown", "Step through clips in Motion tools → Batch review"],
	["Esc", "Close dialog, exit expanded viewport, or exit measurement"],
];

const sectionsZh: HelpSection[] = [
	{
		title: "快速开始与文件导入",
		items: [
			{
				lead: "机器人与动作导入",
				body: "拖入包含网格的 URDF 或 MuJoCo XML（MJCF）文件夹（或点击「打开文件夹」）即可载入机器人；支持一次导入多个模型 并在「当前机器人」中切换。仅拖入机器人动作默认加载内置 Unitree G1；拖入人体动作（AMASS / SMPL / SMPL-H / SMPL-X / SONIC / LAFAN1 BVH）会自动切换内置人体模型。",
			},
			{
				lead: "地形、物体与机器人配置",
				body: "支持导入 OBJ / GLTF / GLB / DAE / STL 静态物体、SDF 场景及高度场 .npy 地形。拖入或点击机器人面板的「.py」按钮，可加载 Isaac Lab 机器人配置，自动提取关节位置与速度限位。动作没有关节名时，先检查 .py 配置顺序和模型原始顺序。两者都符合限位时优先使用 .py，都不符合时再尝试其他排列。",
			},
			{
				lead: "动作设置与字段映射",
				body: "在「动作 → 解析摘要」中可核对字段、形状、帧率与坐标系；在「动作设置」中可按单文件或文件夹调整 FPS、长度/角度单位、上轴与四元数顺序。存在歧义或未命名列时，可打开「字段映射」生成修正副本。",
			},
		],
	},
	{
		title: "显示图层与接触检测",
		items: [
			{
				lead: "可视化图层",
				body: "视口顶部「显示」可切换视觉几何、外部网格、碰撞体、线框、惯量椭球、各连杆及总质心、关节轴、Link 坐标系、轨迹与阴影；点击左侧网格列表可独立预览单个网格的三角面数与尺寸。",
			},
			{
				lead: "接触与过近预警",
				body: "点击视口「接触」查看实时接触着色：绿色为地面，黄色为场景物体（两者共用接触阈值，默认 5 mm），紫色为自身部件距离过近（默认 20 mm，可在图例旁直接输入毫米值，设为 0 关闭），红色为自碰撞。刚性机器人会自动忽略正常装配间隙，以过滤固定件和邻近关节误报。",
			},
			{
				lead: "多帧残影与 BVH 视图",
				body: "在「动作 → 多帧残影」可开启前后各 0–4 帧残影（过去青色、未来橙色），支持全身、单连杆或子树。BVH 动作支持在骨架与 SMPL 蒙皮间切换，且各自独立保留编辑历史。",
			},
		],
	},
	{
		title: "姿态编辑、测量与曲线分析",
		items: [
			{
				lead: "3D 姿态编辑与平滑过渡",
				body: "机器人模式下可直接拖动连杆调姿；动作模式下默认锁定 3D 拖动防误碰，暂停后点击「拖动姿态」解锁。编辑前可在右侧检视器设置前后过渡帧（默认各 6 帧）与保持区间，支持线性或三次 Hermite 平滑过渡及「对比原动作」。",
			},
			{
				lead: "两点测距与空间射线探针",
				body: "「两点测距」可在模型表面、连杆原点或地面间测量直线距离；「射线测距探针」可放置可旋转的 3D 虚线坐标系，拖动圆环调向、点选轴向求交，并保存多个探针以绘制随时间变化的距离曲线。",
			},
			{
				lead: "曲线图与浮动窗口",
				body: "点击曲线可跳转到对应帧，查看关节位置/速度/加速度、原始速度/力矩、连杆高度与最低点、根速度/角速度及探针距离。已载入 .py 限位会在图中以红虚线标出。分析面板支持弹出为可自由缩放的浮动窗口，并可在单轴叠加多曲线或多轴同屏平铺。",
			},
		],
	},
	{
		title: "动作工具与批量处理",
		items: [
			{
				lead: "质量检查与足端分析",
				body: "自动扫描关节位置/速度超限、帧间跳变、穿地、足底滑动（以 mm 和 s 显示）与自碰撞。足端分析支持自动/高度估算/优先原始标注三种模式，并可对勾选的多个片段一键导出完整「质检 CSV」。",
			},
			{
				lead: "同机器人与多机器人对比",
				body: "支持同步叠加或并排对比当前动作与原始版本/参考动作，也支持两台不同机器人并排对比（默认分别在 XY 方向跟随，并可分别为左右两侧独立切换显示图层和接触阈值）。",
			},
			{
				lead: "编辑、IK 与批量重采样",
				body: "支持循环区间裁剪、带过渡帧拼接、XZ 平面左右镜像、暂停时开启 IK 拖动（联动最多 7 个上游关节）与足端锁定。批量工具可按 30/50/60/100/120 FPS 重采样并打包导出 ZIP。",
			},
			{
				lead: "项目保存与视口录屏",
				body: "支持保存本地 .zspmotion 项目文件（含模型、动作、撤销历史、物体、探针、曲线与检测阈值，解包上限 512 MiB），以及直接录制三维视口视频（WebM / MP4，最高 1920 px、30 FPS）。",
			},
		],
	},
	{
		title: "支持格式与单位约定",
		items: [
			{
				lead: "支持格式",
				body: "模型与场景：URDF、MJCF、SDF、STL、DAE、OBJ、GLTF、GLB、高度场 NPY；动作：CSV、TSV、JSON、JSONL / NDJSON、NPY、NPZ、PKL、PT、BVH；限位配置：Isaac Lab .py。",
			},
			{
				lead: "内部单位与导出",
				body: "查看器内部统一采用右手系、Z-up、m、mm（间隙/滑移/残差）、rad / °、s、四元数 XYZW。导出支持 JSON / NPZ（保留关节名、时间戳、物体轨迹与有效速度/力矩/接触）、CSV 与 NPY（单动作无物体轨迹时）。单动作文件上限 128 MB、250,000 帧。",
			},
		],
	},
];

const sectionsEn: HelpSection[] = [
	{
		title: "Quick Start & Importing",
		items: [
			{
				lead: "Robots & motions",
				body: "Drop a URDF or MuJoCo XML (MJCF) folder with meshes (or click Open folder) to load one or multiple robots and switch via Current robot. Dropping a robot motion alone loads Unitree G1; human motions (AMASS / SMPL / SMPL-H / SMPL-X / SONIC / LAFAN1 BVH) automatically load the built-in human rig.",
			},
			{
				lead: "Terrain, objects & robot configs",
				body: "Import OBJ / GLTF / GLB / DAE / STL meshes, SDF scenes, or heightfield .npy grids. Drop an Isaac Lab .py config (or click .py in the Robot tab) to apply joint position and velocity limits. For unnamed motions, the viewer checks the .py and model orders against joint limits. It prefers .py if both fit and searches other orders if neither fits.",
			},
			{
				lead: "Motion settings & field mapping",
				body: "Inspect Import summary in the Motion tab to verify fields, shapes, timing, and axes. Override FPS, units, up axis, or quaternion order per file or per folder, or open Field mapping to create a corrected copy.",
			},
		],
	},
	{
		title: "Display Layers & Contact Detection",
		items: [
			{
				lead: "Visual & kinematic layers",
				body: "Use Display in the viewport dock to toggle visual geometry, external meshes, collision shapes, wireframe, inertia ellipsoids, link/combined COM, joint axes, link frames, trajectory, and shadows. Click any mesh in Robot → Mesh files for a standalone inspection viewport.",
			},
			{
				lead: "Contact & proximity coloring",
				body: "Toggle Contact to highlight contacts in real time: green for ground, yellow for scene objects (shared contact threshold, default 5 mm), purple for nearby links (default 20 mm; enter any mm threshold in the legend or 0 to disable), and red for self-collisions. Rigid models automatically ignore normal assembly gaps.",
			},
			{
				lead: "Motion ghosts & BVH views",
				body: "Enable 0–4 ghost poses per side (cyan past, orange future) for the whole body, one link, or a subtree. BVH clips can switch between skeleton and SMPL skin views with separate edit histories.",
			},
		],
	},
	{
		title: "Pose Editing, Measurement & Analysis",
		items: [
			{
				lead: "3D posing & blended edits",
				body: "Drag links directly in robot mode. In motion mode, 3D pose dragging is locked by default; pause and click Drag pose to edit. Configure Before/After transition frames (default 6) and hold range in Inspector for linear or cubic Hermite blending, with Original comparison.",
			},
			{
				lead: "2-Point measure & ray distance probe",
				body: "Use 2-Point measure between surfaces, link origins, or ground projections. Use Ray distance probe to place a rotatable 3D dashed frame, drag rings to aim, click an axis to intersect targets, and save probes to plot distance curves over time.",
			},
			{
				lead: "Plots & pop-out window",
				body: "Click any plot to seek. Inspect joint position/velocity/acceleration, recorded velocity/effort, link height/bottom, root speed/spin, and probe distance. Loaded .py limits appear as red dashed lines. Pop out Analysis into a resizable floating window with multi-curve overlay or tiled axes.",
			},
		],
	},
	{
		title: "Motion Tools & Batch Processing",
		items: [
			{
				lead: "Quality checks & foot analysis",
				body: "Automatically scan limit/velocity violations, frame jumps, ground penetration, foot slip (reported in mm and s), and self-collisions. Export a full Quality CSV across selected clips in one click.",
			},
			{
				lead: "Same-robot & multi-robot compare",
				body: "Overlay or view clips side by side against the original or another clip, or compare two different robots side by side with independent per-side display layers and contact thresholds.",
			},
			{
				lead: "Clip editing, IK & batch resample",
				body: "Trim loop ranges, join clips with transitions, mirror across the XZ plane, use IK drag (up to 7 upstream joints) and foot locking, or batch-resample clips (30/50/60/100/120 FPS) into a ZIP archive.",
			},
			{
				lead: "Projects & viewport recording",
				body: "Save and restore local .zspmotion projects (models, clips, undo history, objects, probes, plots, and thresholds; up to 512 MiB unpacked), or record silent viewport video (WebM / MP4, up to 1920 px, 30 FPS).",
			},
		],
	},
	{
		title: "Formats & Unit Conventions",
		items: [
			{
				lead: "Supported formats",
				body: "Models & scenes: URDF, MJCF, SDF, STL, DAE, OBJ, GLTF, GLB, heightfield NPY. Motions: CSV, TSV, JSON, JSONL / NDJSON, NPY, NPZ, PKL, PT, BVH. Limits: Isaac Lab .py.",
			},
			{
				lead: "SI units & exports",
				body: "Internal convention: right-handed, Z-up, m, mm (clearance/slip/residual), rad / °, s, XYZW quaternions. Export as JSON or NPZ (keeps joint names, timestamps, object tracks, and valid velocities/efforts/contacts), CSV, or NPY (root + joints only). Limit: 128 MB and 250,000 frames per clip.",
			},
		],
	},
];

export function HelpContent() {
	const { lang, t } = useLang();
	const zh = lang === "zh";
	const shortcuts = zh ? shortcutsZh : shortcutsEn;
	const sections = zh ? sectionsZh : sectionsEn;

	return (
		<div className="help-body">
			<div className="help-meta">
				<p>
					<a href={repository} target="_blank" rel="noopener noreferrer">
						GitHub · zsp-motion-viewer
					</a>
					{" · "}
					{t("Found a problem? ")}
					<a
						href={`${repository}/issues/new`}
						target="_blank"
						rel="noopener noreferrer"
					>
						{t("Open an issue")}
					</a>
					{t(
						". If you find this tool useful, please give it a star on GitHub!",
					)}
				</p>
				<p>
					{t(
						"For personal use only. Commercial use and direct or indirect financial gain are prohibited.",
					)}
					<br />
					{[
						["LICENSE.txt", "中文许可协议"],
						["LICENSE.en.txt", "English license"],
						["THIRD_PARTY_NOTICES.txt", t("Third-party notices")],
					].map(([path, label], index) => (
						<span key={path}>
							{index > 0 && " · "}
							<a
								href={`${import.meta.env.BASE_URL}${path}`}
								target="_blank"
								rel="noopener noreferrer"
							>
								{label}
							</a>
						</span>
					))}
				</p>
			</div>

			<section className="help-section">
				<h3>{zh ? "常用操作与快捷键" : "Controls & Shortcuts"}</h3>
				<div className="help-keys">
					{shortcuts.map(([keys, desc]) => (
						<div className="help-key-row" key={keys}>
							<kbd>{keys}</kbd>
							<span>{desc}</span>
						</div>
					))}
				</div>
			</section>

			{sections.map((section) => (
				<section className="help-section" key={section.title}>
					<h3>{section.title}</h3>
					<ul>
						{section.items.map((item) => (
							<li key={item.lead}>
								<strong>
									{item.lead}
									{zh ? "：" : ": "}
								</strong>
								{item.body}
							</li>
						))}
					</ul>
				</section>
			))}

			<small className="help-privacy">
				{t(
					"Files are processed locally. Refreshing clears unsaved edits. Imported SMPL models may remain in browser storage until you clear site data.",
				)}
			</small>
		</div>
	);
}
