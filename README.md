# ZSP Motion Viewer

浏览器本地机器人工作台。默认空场景，不预取 G1。文件在浏览器本地处理。刷新会清空动作与编辑记录。手动导入的 SMPL 人体模型会作为默认模型保存在当前站点的 IndexedDB 中。支持浏览、测量和修改运动学姿态，不提供动力学仿真或真机控制。

![空视窗](docs/empty.png)

## 快速开始

已验证 Linux、Node.js 22.22.0、npm 10.9.4 和 Chrome 154。需要 WebGL 2。

```sh
npm ci
npm run dev
```

打开 Vite 提示的地址。任选一种方式开始。

- 点击 **Try Unitree G1** 查看内置演示。Walk、Wave、Squat 各 360 帧、60 FPS、6 秒。Walk 采用含根 XYZ、朝向和关节角的前进步态，6 秒向前移动 2.08 米。
- [本地参考库](references/README.md) 提供 G1、Go2、SCARA 和配套动作。查看 Motion 面板的 Root XYZ 可确认世界坐标变化。
- 拖入整个 URDF 文件夹，也可用 Open folder。用 public/g1 可复现模型加载。多份 URDF 时选择入口。单独导入几何体会加入 Scene。
- 直接拖入 [带物体的示例](docs/examples/ball.json)。自动读取角度制与 3 FPS，停在第 0 帧。9 帧共 3 秒，按名称驱动 4 个关节，其余保持零位。没有机器人时自动加载 G1。物体默认用方盒占位，可以在 Scene 新建 Sphere 并 Bind to Target。该例为自制轨迹，不表示真实接触。

![G1 工作台](docs/G1.png)

## 机器人模式与动作模式

单独拖入机器人文件夹，左侧 Robot 标签显示 Mesh files 和 Structure，右侧 Joints 列出全部活动关节。可搜索关节、切换 deg / rad、拖动滑块或拖动 Link。直线关节始终用米。初始关节值为限位内离零最近的值。重置按钮只重置当前帧的关节，保留基座和物体位置。点击 Inspector 查看选中 Link 的属性与精确输入框。

![关节调整](docs/robot-mode.png)

导入动作后界面显示时间轴，右侧默认 Inspector。点击 Joints 可以切回完整滑块，暂停后调整会修改当前动作。Motion → Rest pose 回到独立姿态。动作播放过程中也可以直接拖入另一个 URDF 文件夹。

- 新旧机器人的活动关节名称和类型集合完全相同时，播放器按名字重排关节、速度和力矩列，保留动作、编辑历史及当前帧，暂停显示新模型。相同关节名不代表轴方向或机械限位一致，需检查模型定义。
- 集合不同时，新机器人进入独立姿态。原动作暂存在本标签页，点击「动作」列表中的「切换到」或重新载入兼容机器人可取回。临时的 Rest pose 调整不会迁移。新建会话或刷新会清空这些数据。
- 同时打开 G1、SMPL 和 BVH 动作时，程序按骨架分组。没有同时指定机器人时，首个成功读取的动作停在第 0 帧，可直接切换到其他组。导出前检查关节顺序、每帧长度和时间戳。
- BVH 骨架与蒙皮各自保留编辑和撤销记录。切换到蒙皮时会按当前骨架姿态重新计算，并保留蒙皮模式内的调整。仅在蒙皮中修改的关节不会反向写入原骨架。取消切换会保留当前视图。
- View 提供前后左右和上下六个视角。拖动空白处旋转，点击 Orbit over links 后可从模型表面直接旋转相机，避免改动姿态。Locked 模式下请先切回 Orbit。
- 点击 Robot → Mesh files 内的文件名，可以在独立视窗中旋转、缩放、切换线框并查看三角形数与包围盒尺寸。预览展示文件自身的几何，不施加 URDF 装配位置和缩放。单独导入的网格也可在 Scene 点击 Preview mesh。关闭预览返回原帧。

![独立 Mesh 预览](docs/mesh-view.png)

### Display 图层

两种模式共用 Display。Visual geometry 是 URDF 视觉几何总开关，Mesh files 可单独隐藏外部网格并保留基本几何体。Collision 显示碰撞几何，Joint axes 为活动关节轴，Link frames 是各 Link 的局部坐标系。另有线框、世界坐标轴、地面网格、阴影、轨迹等开关。

![惯量与质心](docs/inertia.png)

粉色点为 URDF 声明的各 Link 质心，黄色点为所有已声明正质量的加权中心，随姿态更新。未声明质量的部件不参与计算。紫色椭球是具有相同质量和惯量的均匀实心椭球，根据完整对称惯量张量的主轴及惯性坐标系位姿绘制。不可构成实椭球的张量跳过，面板显示有效数量。没有惯性数据时相应功能不可用。

## 操作

- 左键拖动空白旋转，右键平移，滚轮缩放。双击结构树节点聚焦。眼睛图标切换当前几何，Shift 点击切换分支。Link frames、Joint axes、Collision 和 Trajectory 分别显示局部坐标系、关节轴、碰撞几何和选中部件的路径。
- 直接拖动身体部件操纵关节，固定部件沿父链查找活动关节。Alt 拖动任意 Link 移动基座。拖动基座或场景物体时 Shift 控制高度。关节拖动根据投影方向估算，不执行 IK。精确值在 Inspector 输入后回车。
- 导入完成后停在第 0 帧。空格播放或暂停，方向键逐帧。底部可输入帧号、拖动、倒放、切换 0.1–4 倍速、设置循环起止帧。时钟按时间戳定位，帧间保持，窗口失焦暂停。Follow 跟随基座平移，Locked 锁定视角。
- 选择关节、基座或运动物体后，先设 Before、After 和 Apply offset through frame，再修改数值或拖动。默认前后各 6 帧过渡，均设为 0 且不延长保持区间即可只改当前帧。连续旋转关节输入 ±180° 范围内的姿态时采用最短角差。要指定多圈目标，可输入这个范围之外的角度。区间内将同一偏移叠加到原始运动，相邻过渡帧使用线性或零端点斜率的三次 Hermite 权重。旋转用归一化四元数 SLERP，关节编辑受 URDF 上下限约束。未主动编辑的导入数据不截断。支持最多 30 步姿态撤销、重做、Original 对比和 Restore original。静态场景调整不进入动作历史。
- Scene 可为已有物体轨迹绑定本地网格，或选择静态物体后用 Animate in a copy 在动作副本中新增可编辑轨迹。绑定使用网格自己的坐标原点，单位米。
- 标尺在模型表面或地面点两次。也可依次选两个节点点击 Origin，或用 Ground 选当前投影点。表面点随所属部件移动，地面点固定。Feet 分别给出脚部 Link 原点 Z 和视觉网格最低顶点 Z，负值表示几何穿地。脚部通过名称后缀 ankle_roll_link、foot_link 或 sole_link 识别。任意 Link 可用 Link bottom 查看最低点曲线。
- 点击曲线跳帧。关节和对象的 Position、Velocity、Acceleration 分别展示关节位置或物体 Z 及其数值导数。Root speed、Root spin 是根的线速度与角速度大小。曲线差分用相邻两侧样本的变化量除以对应时间差，端点单侧，加速度再次差分。原始速度、力矩存在时单独展示，编辑后不再沿用旧值。Link 曲线最多取 1000 帧，路径线最多 1500 帧，长序列统计为采样估计。

![编辑与测量](docs/edit.png)

## 动作设置

直接拖入动作文件或整个目录，自动载入并选中首个可用动作，暂停在第 0 帧。左侧 **Motion → Motion settings** 显示当前 FPS 及其来源。

- **File** 只修改当前动作。输入 FPS 后按回车或移开焦点即可应用。手动设置会改为等间隔时间轴，清空输入框可恢复原时间戳或继承默认值。播放倍速独立于 FPS。
- **Folder** 为当前目录和子目录补充缺失参数。存在多层目录时可选择上级目录。每个参数独立继承，优先级从高到低为单文件设置、文件内的标注、最近的目录设置、内置默认值。时间戳优先于 fps 和 dt（秒）。本地 LAFAN1 示例按 30 FPS 识别，其余缺少时间信息的文件默认 60 FPS。
- **Units & orientation** 可选角度、长度、上轴、左右手系和旋转顺序。**Reset** 清除所选范围的设置。更改 FPS 保持当前帧和姿态编辑，空间参数更改时已编辑值按查看器内部单位保留。
- **Field mapping** 可手动调整源字段和关节列，生成独立副本。无法识别的文件会在 Motion 中列出，不会阻止同批其他动作加载。能解码的文件可点击 **Map fields** 手动匹配。

文件夹设置以浏览器提供的相对路径区分，本次会话后续打开的相同路径会沿用设置。单独选择文件时浏览器不提供目录，统一归入 **Loose files**。刷新或新建会话会清空设置，源文件保持原样。

## 格式和限制

| 输入 | 验证范围 |
| --- | --- |
| URDF + STL | Chrome 实测 G1 文件夹、独立 STL、缺失网格。支持相对路径和 package 路径匹配、box、sphere、cylinder、fixed、revolute、continuous、prismatic。未知关节按固定处理并警告。没有 mimic 联动、Xacro 展开或完整材质系统。 |
| OBJ、GLTF、GLB | 浏览器验证简单静态三角形及 GLTF 外部 BIN。未完整验证纹理、骨骼、压缩扩展。OBJ 不解析外部 MTL。 |
| CSV | 实测有表头数据往返、无表头数值矩阵和 3945 帧 G1 数据。逗号分隔，支持 time、timestamp、time_s 列和具名关节。根表头为 root_x,root_y,root_z,root_qx,root_qy,root_qz,root_qw。支持恒定 fps 或 dt 列。 |
| JSON | 测试字段数组、关节名、根位置、物体位置和回读。也接受数值二维数组和 frames 对象数组。支持[按名称组织多个片段](docs/review-cases/two_in_one.json)以及 clips、motions 或 sequences 集合，每个片段可单独选择。 |
| NPY / NPZ | 实测 NumPy 生成的矩阵、压缩归档和导出回读。以 float32/64、常见整数和固定长度名字数组为主。部分 object 数组使用受限的 pickle 解码器。不支持任意嵌套结构。高维数组按第 0 维作为时间轴展平，body_pos_w 和 body_quat_w 取首个刚体。 |
| BVH | 支持骨架浏览、切换 SMPL 蒙皮、编辑和导出。 |
| 其他 | 暂未实现 MJCF、USD、FBX、HDF5 和 ROS Bag。 |

导入时自动匹配字段。识别 joint_pos、dof_pos、joint_positions、qpos 等常见字段。推荐给出 joint_names、fps 或 time、root_pos、root_quat、object_pos、object_quat。多物体可用每帧 3N 个位置分量和 4N 个四元数分量，或 JSON 的 objects 数组。匿名关节列仅在数量一致时预填模型树顺序。**同样的数量不保证语义一致**，请在映射面板核对。缺失关节保留静态值。机器人动作不会自动跨骨架重定向。

内部右手 Z 向上，米、弧度、四元数 XYZW。根位置为世界坐标绝对位置。导入可选 Y 向上、X 镜像、米/厘米/毫米、角度/弧度、XYZW/WXYZ。根 RPY 按 ZYX 合成。坐标转换针对根及物体，不能自动纠正模型本身的局部轴。无元数据时默认 60 FPS、rad、米，qpos 和 body_quat_w 优先 WXYZ，其他优先 XYZW。时间从首样本归零。

Export 下载新文件。JSON 和 NPZ 保留转换后的时间、根姿态、关节名、物体轨迹、单位和坐标约定。BVH 骨架模式导出时一并保存骨架层级，蒙皮模式导出当前 SMPL 姿态。CSV 不保留物体名称。NPY 仅在没有物体轨迹时提供，导出根 XYZ + XYZW + 关节数据，不含 FPS 和名称。网格、额外字段、原始速度、力矩及接触事件不写回。刷新或替换机器人前请保存修改。

为保持原有 CSV 列和 NPY 数组布局，程序在同一会话内按文件内容识别这两种格式的导出结果。改名后仍有效，刷新、新建会话或外部改写后，文件夹配置会再次生效。如需跨会话保留单位信息，建议选择 JSON 或 NPZ。

普通动作文件及 NPZ 解包总量各限制 128 MB，最多 250000 帧。NPZ 和较大文件使用 Worker 解码，后续转换和部分统计仍在主线程执行。取消导入不能回滚已打开的资源。G1 首次加载约 19 MB。项目未配置公共部署。

## 验证与来源

```sh
npm run lint
npm run typecheck
npm test
npm run build
# 保持开发服务器运行，在另一终端执行
npm run test:browser
VIEWER_LANG=en npm run test:browser
# 可选，使用本地 LAFAN1 数据替代小型 CSV 样例
LAFAN1=1 node smoke.mjs
```

浏览器测试推荐使用 Node 22.22 或更新版本以直接加载中英文词典。四套测试默认在中文界面运行，英文测试通过页面语言按钮切换。默认使用 /usr/bin/google-chrome 和 http://localhost:5173，可用 CHROME 和 URL 环境变量指定。生产静态目录为 dist。首屏 JS 包超过 Vite 的 500 kB 提示阈值。

- G1 使用 [Unitree 29 DoF URDF](https://github.com/unitreerobotics/unitree_ros/tree/master/robots/g1_description)，仅适配本地网格路径，保留 [URDF 许可](public/g1/LICENSE-URDF)。
- 35 个 STL 来自 [MuJoCo Menagerie](https://github.com/google-deepmind/mujoco_menagerie/tree/main/unitree_g1)，腰部和躯干按网格名重命名，保留 [许可](public/g1/LICENSE)。
- 浏览器外部验证使用 [LAFAN1 Retargeting Dataset](https://huggingface.co/datasets/lvhaidong/LAFAN1_Retargeting_Dataset) 的 g1/dance1_subject1.csv，30 FPS，36 列，XYZ + XYZW + 29 个弧度关节列。本地参考库中的 CSV 不打入网页构建。
- [开发与验证计划](docs/PLAN.md) 和 [后续任务](TODO.md)。
