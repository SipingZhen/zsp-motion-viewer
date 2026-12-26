# ZSP Motion Viewer — 产品需求与 Codex 开发说明

> **项目目标：** 构建一个面向机器人研究人员的浏览器端 3D 机器人模型查看、Motion 播放、运动学分析和动作编辑平台。  
> **参考网站：** https://viewer.robotsfan.com/  
> **项目域名：** https://zsp-motion-viewer.com/  
> **核心原则：** 本地文件优先、默认不显示机器人、模块化 Adapter、数据可追溯、原始文件不被覆盖。

## 目录

- [1. 产品定位](#1-产品定位)
- [2. 页面布局](#2-页面布局)
- [3. Robot Viewer](#3-robot-viewer)
- [4. Motion Player](#4-motion-player)
- [5. Object & Environment](#5-object--environment)
- [6. Motion Analyzer](#6-motion-analyzer)
- [7. Motion Editor](#7-motion-editor)
- [8. 坐标系与单位](#8-坐标系与单位)
- [9. 技术架构](#9-技术架构)
- [10. 本地文件与隐私](#10-本地文件与隐私)
- [11. 性能要求](#11-性能要求)
- [12. 开发阶段](#12-开发阶段)
- [13. 测试与验收](#13-测试与验收)
- [14. Codex 执行要求](#14-codex-执行要求)
- [15. 后续高级功能](#15-后续高级功能)

## 1. 产品定位

ZSP Motion Viewer 是一个专业的机器人运动可视化工作台，主要包含五个系统：

1. **Robot Viewer**：机器人模型导入、结构浏览和属性检查。
2. **Motion Player**：多格式运动数据导入、同步播放和时间轴控制。
3. **Object & Environment**：物体、地形和交互场景显示。
4. **Motion Analyzer**：距离测量、运动学分析和曲线统计。
5. **Motion Editor**：关键帧修改、区间插值、撤销重做和导出。

目标是让用户无需启动 Isaac Sim、MuJoCo 等大型仿真软件，就能在浏览器中检查机器人模型、播放真实 Motion、测量空间关系并编辑动作数据。

## 2. 页面布局

![建议的 UI 布局](images/ui-layout.svg)

### 左侧资源面板

提供 Robot、Motion、Scene 三个 Tab。

- Robot：机器人结构树、Link、Joint。
- Motion：已导入 Motion 文件及其元数据。
- Scene：地面、障碍物、物体和环境资源。

### 中央 3D Viewport

- 鼠标左键旋转、右键平移、滚轮缩放。
- 支持聚焦对象、重置视角和全屏。
- 显示坐标轴、网格、Link Frame、Joint Axis。
- 支持机器人部件、物体、轨迹独立显示/隐藏。
- 支持选择 Link、Joint、物体和测量点。

### 右侧 Inspector

根据选中对象显示属性：

- Robot：模型信息、关节数量、Link 数量。
- Link：名称、父子关系、世界坐标、局部坐标。
- Joint：类型、轴向、限位、当前位置、速度、力矩。
- Motion：帧数、FPS、时长、坐标系、数据字段。
- Object：位置、姿态、尺寸、轨迹。
- Measurement：起终点、距离、坐标和测量类型。

### 底部 Timeline

显示帧号、时间、播放状态和速度。支持播放、暂停、停止、单帧前后进退、输入帧号、拖动时间轴和区间循环。

## 3. Robot Viewer

### 3.1 默认状态

- 首次打开网页时不显示任何机器人。
- 中央 Viewport 显示空状态和拖拽提示。
- 不自动加载机器人。
- 如果用户先导入 Motion、尚未导入机器人，则自动加载默认 G1。
- 如果用户已经加载机器人，则优先使用当前机器人。

### 3.2 模型格式与文件夹导入

优先支持 URDF；规划支持 MJCF/XML、USD。几何资源支持 STL、OBJ、GLTF、GLB 等。

示例目录：

```text
G1/
├── urdf/
│   └── g1.urdf
├── meshes/
│   ├── pelvis.stl
│   ├── left_hip.stl
│   └── ...
├── config/
│   └── joint_config.json
└── README.md
```

要求：

- 支持拖入整个文件夹及递归读取子文件夹。
- 自动识别 URDF 主文件和 Mesh 依赖。
- 保留相对路径关系。
- 支持多个 URDF 时选择主文件。
- 检查缺失 Mesh、无效路径和解析错误。
- 支持单独拖入 URDF、Mesh 或身体部件。
- 单独拖入 STL/OBJ 时作为独立几何体，不应误认为完整机器人。

浏览器目录拖拽能力存在兼容性差异，需同时提供目录选择 API 或兼容的文件夹选择方式。

### 3.3 Robot Structure 与 Joint Inspector

自动建立 Link / Joint 树。点击节点时在 Viewport 高亮对应对象。

支持：

- Link 显示/隐藏和单独高亮。
- 身体分支显示/隐藏。
- 显示 Joint Axis、Link Coordinate Frame。
- 显示 Visual Geometry 和 Collision Geometry。
- 显示关节限位。
- Joint Inspector 显示 Joint Name、Type、Parent Link、Child Link、Axis、Lower/Upper Limit、Current Position、Velocity、Effort（数据存在时）。

## 4. Motion Player

### 4.1 格式支持策略

第一阶段优先实现：

- NPZ、NPY
- CSV
- JSON

后续扩展：

- BVH、FBX
- MJCF 相关运动数据
- HDF5
- ROS Bag
- USD Animation
- 自定义格式

**不能假设不同项目的 NPZ/CSV/JSON 内部字段相同。** 每种格式必须通过独立 Motion Adapter 转换为统一内部数据结构。

### 4.2 统一 Motion 数据结构

建议结构：

```text
Motion
├── Metadata
│   ├── FPS
│   ├── Frame Count
│   ├── Duration
│   ├── Coordinate System
│   └── Units
├── Root Position
├── Root Rotation
├── Joint Positions
├── Joint Velocities
├── Joint Efforts
├── Object Trajectories
└── Events / Contacts
```

字段允许缺省。导入时应检查数组 Shape、字段名称、时间戳、单位、坐标系和关节名称。

无法自动识别时，提供导入映射界面：

- 查看 NPZ Keys 和数组 Shape。
- 指定 Root Position、Root Rotation、Joint Position。
- 指定 FPS 或时间戳。
- 指定关节映射。
- 指定坐标系、单位和四元数顺序。

不支持的内容必须明确提示，不得伪装成成功导入。

### 4.3 导入与机器人匹配

- 支持单个 Motion 文件和 Motion 文件夹。
- 支持多个 Motion 导入、切换和删除。
- 若没有机器人，自动加载默认 G1。
- 若已有机器人，优先尝试匹配当前机器人。
- 关节数量或名称不匹配时，提示映射，不得直接错误驱动。

### 4.4 播放行为

**Motion 成功导入后，默认定位到第 0 帧并保持暂停。**

提供：

- Play / Pause / Stop
- Previous Frame / Next Frame
- 输入 Frame Index
- 拖动 Timeline
- 0.1×、0.25×、0.5×、0.75×、1×、1.5×、2×、4×
- 循环播放和区间循环
- 跳转首帧、末帧
- 自由视角、跟随机器人、固定视角

显示示例：

```text
Frame: 125 / 1000
Time: 2.50s
FPS: 50
Speed: 1.0x
Status: Paused
```

播放应基于实际时间戳或 FPS 计算，避免固定定时器累计误差。暂停时拖动时间轴必须精确更新到目标帧。

## 5. Object & Environment

支持导入独立物体和场景几何：

- 地面、台阶、障碍物、箱子、球、沙袋等。
- 物体初始位置和姿态配置。
- 物体独立运动轨迹。
- 机器人和物体同步播放。
- 机器人与物体相对距离和接触关系分析。

如果 Motion 含物体位置、姿态或轨迹，则自动创建并同步显示；如果不含，则允许用户手动添加物体并配置运动。

典型场景：拳击（机器人+沙袋）、抓取（机器人+被抓取物体）、搬运（机器人+箱子）、行走（机器人+地形）。

需要区分视觉模型、碰撞模型和运动数据。不要仅凭视觉模型推断真实接触。

## 6. Motion Analyzer

### 6.1 通用距离测量

支持 Link-Link、Joint-Joint、任意空间点、Link-地面、Link-物体、Foot-地面、手部-物体、身体-障碍物距离。

在 3D Viewport 显示起点、终点、测量线、距离数值和坐标。

### 6.2 Foot Link Center 与 Foot Sole

![脚底测量示意](images/foot-measurement.svg)

必须区分：

1. Foot Link Center：脚部 Link 坐标系原点。
2. Foot Sole：脚底实际接触面或最低点。
3. Ground：地面参考平面。

脚底高度不能简单使用脚踝或 Foot Link 原点代替。

优先根据机器人几何体计算脚底表面；允许用户指定 Sole Frame 或手动指定测量点。支持左右脚分别测量，并计算脚底最低点到地面的垂直距离。

显示：

- Left Foot Link Center Height
- Left Foot Sole Height
- Right Foot Link Center Height
- Right Foot Sole Height

### 6.3 运动学分析

支持：

- Joint Position / Velocity / Acceleration
- Root Linear Velocity / Angular Velocity
- Foot Position / Velocity / Acceleration
- Foot Clearance
- 左右脚距离
- Body Height / Orientation
- Ground Penetration

若原始数据没有速度或加速度，可根据时间戳和位置进行数值微分，但必须标记为估算值，并说明微分方法。

### 6.4 全 Motion 统计

统计最大/最小关节角度、最大关节速度、最大关节加速度、最大/最小脚底高度、最大身体高度、足端轨迹长度、地面穿透情况。

### 6.5 曲线分析

提供 Joint Position、Velocity、Acceleration、Root Height、Foot Height、Foot Velocity 曲线。

点击曲线某个位置，3D Viewer 跳转到对应帧。支持选择关节和身体部位。

## 7. Motion Editor

![关键帧编辑示意](images/motion-editor.svg)

### 7.1 关键帧修改

暂停后选择帧、Root 或 Joint，修改 Root Position、Root Rotation 或指定 Joint 角度。支持输入数值和交互控件修改，修改后立即更新 3D 姿态。

### 7.2 区间编辑

支持仅修改当前帧或修改选定帧范围，并设置前后过渡帧数。区间以外的数据必须保持不变，除非用户明确选择扩大影响范围。

### 7.3 插值

支持 Linear、Cubic、Hermite 和 Quaternion SLERP。

注意：

- 浮点关节角度可使用线性或三次插值。
- 四元数旋转使用 SLERP 或其他合适的旋转插值。
- 处理角度连续性、四元数归一化、关节限位。
- 检查 Root 轨迹连续性和速度/加速度突变。
- 插值前后应提供预览。

### 7.4 Undo / Redo 与导出

支持撤销、重做、恢复原始 Motion、修改前后对比。编辑时不得覆盖原始文件。

支持导出 NPZ、NPY、CSV、JSON。尽可能保留原始字段、单位和时间戳；无法保留时必须告知转换和信息损失。

## 8. 坐标系与单位

支持 Z-up / Y-up、左手/右手坐标系、米/厘米/毫米、弧度/角度、Quaternion/Euler。

必须区分：

- Robot Model Frame
- Motion Frame
- World Frame
- Ground Frame

统一内部数据表示，在导入和导出时转换。需要明确四元数排列顺序（例如 wxyz 或 xyzw）、旋转约定和 Root 变换定义，不能默认不同来源一致。

## 9. 技术架构

建议技术栈：

- 前端：React、TypeScript、Vite
- 3D：Three.js / React Three Fiber
- 状态管理：Zustand
- UI：Tailwind CSS
- 曲线：Recharts 或其他合适绘图库
- 模型：URDF Loader、Three.js STL/OBJ/GLTF Loader
- 数据：独立 NPZ/NPY/CSV/JSON/BVH/FBX Adapter
- 计算：统一运动学模块、Web Worker、TypedArray

开发前检查库的维护状态、许可证和浏览器兼容性。MJCF、USD 等格式如不能可靠地直接在浏览器解析，可采用经过验证的转换方案或后端辅助方案，并明确限制。

![系统架构图](images/system-architecture.svg)

建议模块结构：

```text
src/
├── app/
├── components/
│   ├── viewport/
│   ├── timeline/
│   ├── inspector/
│   └── panels/
├── robot/
│   ├── loaders/
│   ├── kinematics/
│   └── adapters/
├── motion/
│   ├── adapters/
│   ├── player/
│   ├── analyzer/
│   └── editor/
├── scene/
├── measurement/
├── workers/
├── state/
├── types/
└── utils/
```

## 10. 本地文件与隐私

默认在浏览器本地处理用户文件，不要求上传机器人模型和 Motion 到服务器。服务器主要负责网页部署和静态资源分发。

要求：

- 文件和文件夹拖拽。
- 递归读取目录。
- 保留相对路径。
- 文件夹选择兼容方案。
- 导入进度和取消操作。
- 中文和特殊字符文件名支持。
- 大文件处理和错误提示。

本地文件处理不等于自动持久化。若需要刷新后恢复项目，应另行设计 IndexedDB 等本地缓存，并提供清理机制。

## 11. 性能要求

- 目标是在合理规模的模型和 Motion 下尽量达到 60 FPS。
- 不在每帧重复解析文件。
- 不因切换帧重新加载机器人。
- 避免频繁创建/销毁 Three.js 对象。
- 使用缓存、预加载、TypedArray。
- 大型数据采用分块加载或按需计算。
- 重型解析和统计任务可放入 Web Worker。
- 对超大模型或超长 Motion 显示资源占用和性能提示。

## 12. 开发阶段

### Phase 1 — 基础 Viewer

- 页面布局、3D Viewport、空白默认状态。
- 文件夹拖拽。
- URDF 和 Mesh 加载。
- Robot Structure。
- Link / Joint Inspector。
- G1 测试模型。

**验收：** 能加载真实 G1 URDF，正确显示 Link、Joint 和 Mesh。

### Phase 2 — Motion Player

- NPZ、NPY、CSV、JSON Adapter。
- 数据字段识别和映射。
- 默认 G1 回退。
- 第 0 帧暂停。
- 播放、暂停、帧跳转、时间轴、速度控制。

**验收：** 用真实机器人 Motion 数据驱动机器人，姿态和时间轴正确。

### Phase 3 — Motion Analyzer

- Link 距离测量。
- Foot Link Center / Sole 测量。
- 地面高度测量。
- 关节角度、速度、Root 运动分析。
- 足端轨迹和曲线图。

**验收：** 任意暂停帧可测量身体和脚底位置，计算结果可验证。

### Phase 4 — Object & Environment

- 物体导入。
- 地面和环境显示。
- 物体轨迹。
- 同步播放。
- 相对距离测量。

### Phase 5 — Motion Editor

- Root / Joint 关键帧编辑。
- 区间编辑。
- 插值和平滑。
- Undo / Redo。
- 导出与重新导入验证。

### Phase 6 — 高级格式与性能

扩展 BVH、FBX、MJCF Motion、USD Animation、HDF5、ROS Bag 等。

## 13. 测试与验收

至少使用以下真实测试用例：

1. G1 URDF + NPZ Motion。
2. G1 URDF + CSV Motion。
3. 无机器人时直接导入 NPZ。
4. 单独拖入 STL。
5. 缺失 Mesh 的 URDF。
6. 关节数量或名称不匹配的 Motion。
7. 带 Root Position / Root Rotation 的 Motion。
8. 带物体轨迹的 Motion。
9. 超长 Motion。
10. 关键帧修改、导出并重新导入。

检查模型结构、关节驱动、坐标系、播放帧率、帧跳转、脚底测量、编辑结果和导出数据。

每种格式建立支持状态表：

- 已实现并测试
- 已实现但未完整验证
- 仅支持部分字段
- 暂不支持

## 14. Codex 执行要求

请先检查当前项目目录、现有代码和技术栈，不要直接覆盖已有项目。

第一步先完成：

1. 分析参考网站的交互设计。
2. 检查当前项目结构。
3. 制定技术架构和依赖清单。
4. 制定开发阶段和目录结构。
5. 创建 README、开发计划和测试计划。

随后从 Phase 1 开始，不要一次性堆叠全部功能。

开发过程中：

- 每个阶段都要运行项目并验证。
- 修复 TypeScript 和运行错误。
- 不用大量假数据代替真实功能。
- 不只生成静态 UI，必须实现交互。
- 不把全部代码写在一个文件中。
- 每种格式使用独立 Adapter。
- 保持模块边界清晰。
- 记录已支持和未支持的格式及字段。
- 对无法可靠实现的格式先给出技术方案，不得虚假宣称支持。

## 15. 后续高级功能

### 15.1 Gait Analysis

自动识别左右脚支撑期和摆动期，显示步态相位、步长、步频、摆动高度和双脚接触时间。

### 15.2 Motion Comparison

同时加载 Reference Motion 和 Policy Motion，支持双机器人或 Ghost Skeleton 对比、同步播放、关键点偏差、关节误差和 Root 轨迹误差。

### 15.3 Motion Quality Evaluation

自动统计关节限位违规、地面穿透、足端滑动、身体抖动、关节速度突变和运动轨迹偏差。

### 15.4 Motion Retargeting（远期）

支持不同机器人之间的动作映射和重定向。应独立设计 Retargeting 模块，不与基础 Player 耦合。

---

## 最终目标

构建一个真正能够：

- 加载不同机器人模型；
- 播放真实机器人 Motion；
- 同步显示交互物体和环境；
- 测量机器人任意部位的空间位置；
- 分析关节和足端运动学；
- 编辑关键帧并平滑过渡；
- 导出可重新使用的 Motion 数据；

的专业级浏览器机器人运动可视化与编辑平台。

**项目名称：ZSP Motion Viewer**  
**项目域名：** https://zsp-motion-viewer.com/
