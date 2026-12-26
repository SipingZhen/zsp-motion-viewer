# ZSP Motion Viewer --- Codex 开发与部署说明

**正式域名：** `https://zsp-motion-viewer.com`\
**产品口号：** Drag. Drop. Visualize.

## 1. 项目目标

开发一个面向全球机器人研究者的网页版机器人模型与 Motion
可视化工具。用户打开网页后，可以将机器人描述文件夹和 Motion
文件/文件夹拖入浏览器，加载机器人模型、播放动作并查看运动数据。

第一阶段优先实现浏览器本地处理： - 用户文件默认不上传服务器。 -
不要求安装 Isaac Sim、MuJoCo 或其他桌面机器人软件。 -
先打通真实可运行的端到端链路，不用静态图片或假数据冒充功能。 -
第一版不做账户、云端上传和公共数据库。

核心流程： 1. 打开网站。 2. 拖入机器人文件夹（URDF、Mesh 等）。 3.
解析机器人模型并显示在 3D 视窗。 4. 拖入 Motion 文件或文件夹。 5.
识别格式、显示动作列表和元数据。 6. 选择动作并播放。 7.
支持暂停、逐帧、时间轴、速度调整和关节曲线。

## 2. 技术栈

建议使用： - React + TypeScript + Vite - Three.js - 可选 React Three
Fiber - Zustand（按需） - Tailwind CSS 或 CSS Modules - Vitest

格式支持规划： - 第一优先级：URDF + STL/OBJ/GLTF Mesh、BVH、CSV。 -
后续：MJCF、NPZ、FBX、JSON。 -
使用前检查解析库的维护状态、许可证、浏览器兼容性和真实
API。没有验证前不得宣称支持。

## 3. 界面设计

采用专业、现代、深色主题，桌面端优先。

### 顶部工具栏

-   品牌 ZSP Motion Viewer
-   New / Open / Reset View
-   当前机器人名称和 Motion 名称
-   帮助与格式说明

### 左侧资源面板

-   Robot Model
-   Motion Files
-   Motion List
-   Recent Items（可后续实现）

### 中间 3D Viewer

-   真实机器人 3D 模型
-   鼠标旋转、平移、缩放
-   地面网格、世界坐标轴
-   重置视角
-   网格、坐标轴、关节坐标系显示开关
-   线框/实体显示（确认可用后实现）

### 底部时间轴

-   Play / Pause / Stop
-   Previous Frame / Next Frame
-   Timeline 拖动
-   Loop
-   0.25x、0.5x、1x、2x、4x
-   当前时间、当前帧、总帧数、FPS、动作时长

### 右侧属性面板

-   Robot Information
-   Link / Joint 信息
-   Motion Information
-   当前关节数值
-   导入错误和警告

## 4. 文件拖拽与文件夹读取

必须支持： - 单个机器人描述文件 - 整个机器人文件夹 - 单个 Motion 文件 -
Motion 文件夹 - 同时拖入机器人和 Motion - 批量 Motion -
提供"选择文件"和"选择文件夹"作为拖拽备用入口

浏览器不能任意访问用户磁盘。实现时使用浏览器支持的目录拖拽
API，并进行兼容性检测，例如 `DataTransferItem`、`webkitGetAsEntry()`
递归读取；同时提供 `webkitdirectory`
文件夹选择备用方案。保留每个文件的相对路径，建立 `relativePath -> File`
索引，供 URDF 解析 Mesh 相对路径。

不要假设浏览器会自动给出完整目录树。遇到不支持的浏览器或无法读取的目录项，要提示用户并提供备用导入方式。

文件识别与错误处理： - 根据扩展名和必要的文件内容识别格式。 -
不支持格式要明确提示。 - Mesh 缺失、路径错误、CSV
列不匹配时给出可操作错误。 - 同名文件通过相对路径区分。 - 大文件避免阻塞
UI，必要时使用 Web Worker。 - 导入进度和取消操作按实际能力实现。

## 5. 机器人模型加载

### 第一阶段：URDF + Mesh

示例目录：

``` text
robot/
├── urdf/
│   └── robot.urdf
├── meshes/
│   ├── base_link.stl
│   ├── hip_link.stl
│   └── thigh_link.stl
└── config/
    └── robot.yaml
```

要求： 1. 定位 URDF；多个 URDF 时允许用户选择。 2. 解析
Link、Joint、parent、child、origin、axis、joint type、limit。 3. 解析
visual geometry 和 Mesh 引用。 4. 根据导入目录的相对路径定位 Mesh。 5.
显示机器人模型及层级。 6. 显示 DoF 和关节列表。 7. 对缺失 Mesh、未知
joint type、路径失败显示警告。 8. 支持清空、重新加载、重置姿态。 9.
明确区分视觉模型加载与完整动力学仿真。

需要检查 `package://` 路径映射、Mesh scale/单位/坐标系/材质，以及
Fixed、Revolute、Continuous、Prismatic 等关节类型。Mimic joint
若库不支持，必须明确标注。

MJCF 单独设计 Loader，列入后续阶段；没有真实验证前不得宣称支持。

## 6. Motion 解析与播放

### BVH

-   解析层级、关节、offset、channels、帧数和 frame time。
-   第一阶段支持独立骨架预览和播放。
-   驱动机器人必须经过显式骨架/关节映射，不能假设人体骨架和机器人关节一一对应。

### CSV

-   先读取表头并显示数据预览。
-   让用户确认时间列、帧率或时间步长。
-   支持按关节名匹配列。
-   检查列数、数值、缺失值和单位。
-   角度单位 rad/deg 必须由用户确认或从明确元数据读取。
-   第一版定义并记录一种明确支持的 CSV schema。

示例：

``` csv
time,hip_yaw,hip_roll,hip_pitch,knee,ankle
0.000,0.0,0.0,-0.1,0.2,-0.1
0.020,0.0,0.0,-0.08,0.18,-0.1
0.040,0.0,0.0,-0.05,0.15,-0.1
```

### 播放器

-   基于时间和帧率驱动，不要简单地每次 requestAnimationFrame
    固定前进一帧。
-   支持播放、暂停、停止、循环、逐帧、时间轴定位和速度调整。
-   正确处理暂停续播、循环边界、页面失焦。
-   明确插值方式；不适合的关节数据不要直接线性插值。

### Joint Mapping

-   显示机器人关节名与 Motion 关节名。
-   支持手动映射。
-   按名称自动匹配，但结果可检查。
-   处理关节顺序不同、缺失关节、额外关节和单位差异。
-   复杂人体到机器人 Retarget 不作为第一阶段默认承诺。

第一版可以先完成 BVH 独立骨架播放，以及 CSV 同名关节驱动机器人。

## 7. 运动数据分析

第一版： - 选择一个或多个关节。 - 绘制关节位置/角度随时间变化曲线。 -
显示当前帧数值。 - 显示 FPS、帧数、时长。 - CSV
支持时计算速度和加速度，并注明计算方法和单位。

后续： - Joint Torque - Contact State - Base Position / Orientation -
Foot Trajectory - COM

图表与时间轴联动。

## 8. 推荐项目结构

``` text
zsp-motion-viewer/
├── public/examples/
├── src/
│   ├── app/                 # App 与全局状态
│   ├── components/
│   │   ├── layout/
│   │   ├── FileDropZone/
│   │   ├── RobotViewer/
│   │   ├── MotionPlayer/
│   │   ├── Timeline/
│   │   ├── JointPlot/
│   │   └── PropertiesPanel/
│   ├── loaders/
│   │   ├── urdf/
│   │   ├── bvh/
│   │   └── csv/
│   ├── motion/              # playback、jointMapping、types
│   ├── fileSystem/          # directoryReader、fileIndex
│   ├── three/               # scene、controls
│   ├── utils/
│   └── styles/
├── tests/
├── README.md
├── package.json
└── vite.config.ts
```

按职责拆分模块，不要把所有逻辑放进 App.tsx。

## 9. 分阶段实施与验收

### Phase 0：检查与计划

-   检查工作区是否已有项目。
-   检查 Node.js、npm、Git。
-   给出实施计划、依赖选择和技术风险。
-   不覆盖用户已有文件。

### Phase 1：UI 与 3D 场景

-   完成页面布局、深色主题。
-   建立 Three.js 场景、相机控制、地面网格和坐标轴。
-   加载一个许可证允许使用的真实示例机器人模型。
-   验收：`npm run dev` 和 `npm run build` 成功，3D
    视窗可操作，无明显控制台错误。

### Phase 2：文件夹与 URDF

-   实现递归读取、相对路径索引、URDF 解析和 Mesh 加载。
-   验收：真实 URDF + Mesh 文件夹加载成功；缺失 Mesh
    时指出具体路径；不上传文件。

### Phase 3：BVH / CSV 与播放器

-   完成 BVH 独立骨架播放、CSV 预览与校验。
-   完成时间轴、播放、暂停、逐帧、循环、速度控制。
-   完成同名关节映射。
-   验收：真实测试数据可以播放，时间轴定位准确，单位和映射错误有提示。

### Phase 4：数据分析

-   关节曲线、时间轴联动、性能优化。

### Phase 5：部署

-   生产构建、GitHub、Cloudflare Pages、自定义域名和 HTTPS。
-   发布后进行冒烟测试。

## 10. 测试数据与许可证

-   优先使用自制或许可证明确允许再分发的测试资源。
-   不要未经许可将机器人厂商或第三方项目的模型、Mesh、Motion
    打包进公开仓库。
-   建立最小测试集：一个 URDF + Mesh、一个 BVH、一个 CSV。
-   README 记录测试数据的来源、许可证、预期帧数、时长和单位。

## 11. 质量、安全与性能

-   TypeScript 类型清晰，避免滥用 `any`。
-   校验文件名、路径、大小和格式。
-   不执行用户文件中的脚本或任意代码。
-   不自动上传用户文件。
-   大文件必要时使用 Web Worker。
-   及时释放 Three.js geometry、material、texture、renderer 等资源。
-   避免重复创建渲染循环。
-   对导入任务提供进度和错误反馈。
-   核心解析逻辑编写单元测试。
-   README 记录安装、运行、构建、支持格式和已知限制。
-   不提交 API Key、密码或私密配置。

## 12. GitHub 与 Cloudflare Pages 部署

Vite 默认部署配置： - Build command：`npm run build` - Build output
directory：`dist` - Framework preset：Vite - 使用经过验证的 Node.js LTS
版本，并在 README 记录。

流程： 1. 在 GitHub 创建 `zsp-motion-viewer` 仓库。 2. 提交并推送代码。
3. Cloudflare Dashboard → Workers & Pages → 创建 Pages 项目 → Connect to
Git。 4. 连接仓库并部署。 5. 先使用 `*.pages.dev` 地址测试。 6. 在
Custom Domains 添加 `zsp-motion-viewer.com`。 7. 按 Cloudflare
页面提示配置 DNS。 8. 验证 HTTPS、根域名访问和刷新路由。 9.
后续推送主分支自动触发部署。

注意： - 域名注册商和网站托管商可以不同。 - 不要未经检查删除阿里云现有
DNS 记录。 - 若切换 Nameservers，先确认邮件等现有 DNS 服务不会受影响。 -
第一阶段不需要购买 VPS 或常驻服务器。

## 13. Codex 工作纪律

1.  先检查工作区，再给计划。
2.  先完成 Phase 1，不要直接跳到部署。
3.  每个阶段运行 lint、typecheck、tests（如已配置）和 build。
4.  实际检查浏览器行为，不能只凭编译成功就声称功能完成。
5.  遇到库 API 或浏览器兼容性问题，查阅当前官方文档并验证。
6.  关键数据格式不明确时先询问或列出假设，不要擅自猜测。
7.  每个阶段更新 README 和 TODO。
8.  不删除、覆盖与本项目无关的文件。
9.  大范围修改前说明涉及文件，并分批实施。
10. 最终报告已完成、未完成、测试结果、已知限制和下一步工作。

**现在开始：检查工作区和环境，给出 Phase 0 结果，然后直接实施 Phase
1。**
