# 本地机器人与动作参考

打开 http://localhost:5173 。先拖入下表中的一个机器人文件夹，再拖入相应动作文件。也可拖入该机器人的整个动作目录，加载后停在首帧，空格播放。不要将整个 references 目录同时导入，不同机器人的关节定义不同。

> 表中的 LAFAN1 文件是可选的本地数据，仓库不包含这些文件。常规测试无需下载。

| 机器人文件夹 | Motion 文件 | 帧数 / FPS | 内容 |
| --- | --- | --- | --- |
| robots/G1 | motions/G1/walk_forward.npz | 360 / 60 | 与内置 Walk 相同。向前 2.08 m，含根位置、朝向和 29 个关节 |
| robots/G1 | motions/G1/wave_60fps.npy | 360 / 60 | 挥手，只含 29 个关节，根保持站立 |
| robots/G1 | motions/G1/squat_60fps.npz | 360 / 60 | 两次下蹲，含基座高度 |
| robots/G1 | motions/G1/Arms/{Raise,Curl,Reach}.npz | 各 240 / 默认 60 | 双臂侧平举、屈肘、交替前伸。未写入 FPS，便于测试文件夹设置 |
| robots/G1 | motions/G1/Core/Twist.npz | 150 / 30 | 左右转腰 |
| robots/G1 | motions/G1/Greeting/Bow.npz | 300 / 100 | 鞠躬问候 |
| robots/G1 | motions/G1/LAFAN1/walk1_subject1.csv | 7840 / 30 | 真实重定向行走，开头约 4 秒近似站立 |
| robots/G1 | motions/G1/LAFAN1/dance1_subject1.csv | 3945 / 30 | 舞蹈 |
| robots/G1 | motions/G1/LAFAN1/fight1_subject2.csv | 7347 / 30 | 格斗 |
| robots/G1 | motions/G1/LAFAN1/jumps1_subject1.csv | 7334 / 30 | 跳跃 |
| robots/Go2 | motions/Go2/trot_in_place.npz | 360 / 60 | 四足原地对角踏步 |
| robots/Go2 | motions/Go2/crouch.csv | 360 / 60 | 四足屈腿下蹲，CSV 有表头和秒时间戳 |
| robots/SCARA | motions/SCARA/pick_and_place.json | 480 / 60 | 4 轴机械臂吸取、搬运、放下箱子再搬回，含独立 Parcel 轨迹 |

## 如何观察身体位移

- 直接拖入 G1 的动作会自动加载 G1。Motion 面板显示当前帧世界坐标 **Root XYZ · m**。第 0、180、359 帧的内置 Walk 根 X 分别为 0、1.04、2.08 米。用 Orbit 看机器人相对地面前移，Trail 看轨迹，Follow 则相机随身体移动。循环回到第 0 帧时位置也回到起点。
- 所有样例都使用米、弧度、右手系和 Z 向上。NPZ 的 root_pos 为 N×3 的世界位置，root_quat 为 N×4 的 XYZW 旋转，joint_pos 为关节矩阵。其余文件格式见项目 README。
- **LAFAN1 CSV 自动按 30 FPS 加载**。这四个文件没有表头，36 列依次是 XYZ、四元数 XYZW、29 个关节角度。如需调整，进入 Motion → Motion settings，选 Folder 设目录默认值，选 File 单独覆盖。建议用 Follow 观察长距离运动。walk1_subject1.csv 的第 180 帧 X ≈ 1.277 m，第 300 帧 X ≈ 3.564 m。
- Go2 和 SCARA 请先加载相应的机器人。Go2 零姿态不是正常站姿，请一起查看配套动作。SCARA 的 slide 是米制直线关节，另三个轴为弧度。Parcel 使用查看器默认的 0.24 m 方盒。演示只描述运动学，不提供接触物理或控制指令。

## 来源和复现

- G1 来自项目 public/g1，包含 Unitree 官方 URDF 和 Menagerie STL，附两份源许可。Go2 来自 [Unitree ROS](https://github.com/unitreerobotics/unitree_ros/tree/master/robots/go2_description)，在本地将七个 DAE 转为 GLB，更新 URDF 路径，使用网格内材质。保留 [许可](robots/Go2/LICENSE)。
- [LAFAN1 重定向数据集](https://huggingface.co/datasets/lvhaidong/LAFAN1_Retargeting_Dataset) 仅供可选的本地验证。先阅读上游 README 和许可，在授权范围内把所需 CSV 放到 `references/motions/G1/LAFAN1/`。`LAFAN1=1 node tests/browser/smoke.mjs` 使用 `walk1_subject1.csv` 和 `dance1_subject1.csv`。不要将数据提交到 Git 或放进 `public/`。
- SCARA 模型及其余动作是本项目制作的样例。walk.py 按实际 G1 URDF 建立腿部运动学，固定支撑脚，逐帧求解摆动脚和骨盆的相对姿态。generate.py 生成另外五个合成动作。g1_examples.py 基于 Walk 首帧生成 Arms、Core、Greeting 目录下的五个测试动作。在有 NumPy、SciPy 的 Python 3 环境中运行这些脚本会重写对应的合成文件，直接使用时无需 Python。

## 内置 Bumi 示例

首页「试用 Bumi」会按需读取 `public/bumi/Bumi.urdf` 和 `public/bumi/meshes.zip`。模型来自 [Noetix 官方 Bumi 资源](https://github.com/Noetix-Robotics/noetix_bumi_lab/tree/2454535c967cd1d6f04dfe0f0289f3c6c608e596/source/NoetixBumi/NoetixBumi/assets/robots/bumi)（BUMI_V3.0_260119），保留 [BSD 3-Clause 许可证](../public/bumi/LICENSE)。URDF 调整了显示名称和网格相对路径，压缩包保留 22 个原始 STL。手动导入时请先将网格解压到 URDF 所在的文件夹。

`motions/Bumi/walk_forward.npz` 为合成演示，360 帧、60 FPS、21 个活动关节。运行 `python references/walk.py --bumi` 可重新生成。步态与 G1 的演示同步，腿部逆运动学使用 Bumi 的关节轴、限位和足底高度。
