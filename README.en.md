<h1 align="center">ZSP Motion Viewer</h1>

<p align="center">
  <a href="README.md">简体中文</a> &nbsp;·&nbsp; <strong>English</strong><br>
  <a href="LICENSE">License (Chinese original)</a> &nbsp;·&nbsp; <a href="LICENSE.en">English translation</a>
</p>

<p align="center">
  <a href="https://zsp-motion-viewer.com/"><strong>Open ZSP Motion Viewer</strong></a> &nbsp;·&nbsp;
  <a href=".github/CONTRIBUTING.md">Contributing</a> &nbsp;·&nbsp;
  <a href=".github/SECURITY.md">Security</a>
</p>

To use the viewer in English, choose **Switch to English** in the toolbar.

> **Source available for personal, non-commercial use only.** Individuals may use, modify, deploy, and share the software free of charge. Commercial use and direct or indirect financial gain are prohibited, including internal business use, paid services, and advertising revenue. When sharing, retain the copyright notice, include the [full license](LICENSE), and identify any changes. Third-party models, data, and dependencies have their own terms.

Inspect robot models, play motion clips, and edit kinematic poses in your browser. Imported files stay on your device. The viewer does not simulate dynamics or control physical robots.

**Save before refreshing.** Download a `.zspmotion` project to keep your work. Reloading clears the session, including unsaved edits. A manually imported SMPL model stays in the site's IndexedDB as the default human model.

![Welcome screen with an empty 3D viewport](docs/images/empty.png)

## Quick start

Try the hosted viewer above, or run it locally. You need WebGL 2. The tested environment uses Linux, Node.js 22.22.0, npm 10.9.4, and Chrome 154.

```sh
npm ci
npm run dev
```

Open the URL printed by Vite. Start with a demo or drag your own files into the viewport.

- **Try Unitree G1** loads eight motions. Walk, Wave, and Squat each contain 360 frames at 60 FPS. Walk moves the root forward 2.08 m in six seconds.
- **Try Bumi** opens the 21-joint Noetix Bumi V3. Its walk matches G1's cadence and distance, with leg poses calculated for each robot's proportions.
- **Try Human (BVH)** opens a walking skeleton. Switch to the SMPL skin to see the motion on a human mesh.
- **MuJoCo XML** opens directly for self-contained `.xml` or `.mjcf` files. For external assets, drop the parent folder containing the model, includes, meshes and textures. A `scene.xml` that includes a robot XML loads as one model. Mixed folders open URDF first. Select the XML under Current robot to switch. Native `qpos` uses model joint order, XYZ + WXYZ for a floating base, and radians.
- **Open folder** loads URDF or MuJoCo MJCF models and their meshes. Try [public/g1](public/g1) or the [reference library](references/README.md) with G1, Go2, and SCARA examples. Check Root XYZ in Motion to see world coordinates. Standalone geometry goes into Scene.
- Drop [ball.json](docs/examples/ball.json) into the viewer. It loads G1 if needed and animates four named joints and an object for nine frames at 3 FPS. In Scene, create a sphere and use **Bind to Target** to replace the box placeholder. The example uses a synthetic trajectory.

![Unitree G1 motion workspace](docs/images/G1.png)

### Check imports and process clips in batches

1. In **Motion**, expand the import summary. Check source fields, array shapes, joint matches, timing, and axes. Use **Field mapping** to create a corrected copy if the source has ambiguous fields or unnamed columns.
2. Check clips or entire folders in the motion tree. Motion and batch tools share the selection. Search matches relative paths without regard to case. **Select all** and **Clear** affect only visible matches during a search. Clear the selection before searching to exclude previously selected clips.
3. Choose **Quality CSV** to scan the selection with the current thresholds. The viewer downloads `motion-quality.csv` as UTF-8 with a BOM. Each issue interval includes the clip path, FPS, frame count, issue type, affected item, inclusive frame and time range, peak value, and unit. Frame numbers start at zero. The report includes every interval even when the UI reaches its 10,000-interval limit. Passing clips and failed scans each get a row. Cancelling discards the partial report.
4. Use the batch conversion panel to preview a resampled copy or export a ZIP. A batch covers the current rig's clips across imports and excludes the rest pose. Switch rigs to process another group. Failed conversions leave the source clips intact.

Keep the source frame rate or select 30, 50, 60, 100, or 120 FPS. The viewer rounds the duration times the target FPS to get the interval count, preserves both endpoints, and uses linear and spherical interpolation. Continuous joints take the shortest arc when both angles are within ±180°. Otherwise the viewer interpolates the supplied angles to preserve explicit turns. Contact labels carry forward from the preceding frame. Each output can contain up to 250,000 frames. Preview copies start unchecked so you can compare them with the originals before exporting.

ZIP exports preserve relative folders and number duplicate names. Choose model order or alphabetical joint order. JSON and NPZ support Z-up or Y-up and retain valid velocities, torques, and contacts. Batch CSV uses Z-up and includes time, pose, and joint positions. All three use right-handed coordinates, meters, radians, and XYZW quaternions.

## Robot and motion modes

With a robot alone, **Robot** lists mesh files and the link tree. **Joints** lists movable joints. Search by name, switch between degrees and radians, drag a slider or link, or enter precise values in **Inspector**. Prismatic joints use meters. Each joint starts at the value closest to zero within its limits. Reset affects the current frame's joints and preserves the base and object positions.

![Adjusting joints in robot mode](docs/images/robot-mode.png)

Importing motion opens the timeline and Inspector. Pause before editing joints. Choose **Motion → Rest pose** to work on an independent pose.

- Select the current robot before dropping motion files. When importing multiple URDFs and motions together, the viewer matches each clip to the nearest model directory, including a standard `urdf/` subdirectory. Ambiguous or unmatched files go to the first model in that import.
- Each robot has its own library. Reimporting the same URDF and meshes at the same paths can restore its clips and edits within the session. A fully compatible imported model can inherit copies of a built-in robot's motions.
- To change a clip's robot, select the target in Motion. Matching joint names and types allow the clip and its edit history to move together. Otherwise, confirm a mapping to create a copy. Check axes and limits yourself. Switching robots does not automatically retarget motion.
- G1, SMPL, and BVH clips are grouped by rig. The BVH skeleton and skin have separate edits and undo histories. Switching to the skin recalculates the pose from the skeleton while preserving skin adjustments.
- In **Robot → Mesh files**, select a file to inspect its original geometry, wireframe, triangle count, and bounding box in a separate viewport.

![Standalone mesh preview](docs/images/mesh-view.png)

### Display layers

Use **Display** in either mode to toggle visual geometry, mesh files, collision geometry, joint axes, link frames, wireframes, world axes, the floor grid, shadows, and trajectories. Hiding mesh files keeps primitive shapes visible.

![Link centers of mass and inertia ellipsoids](docs/images/inertia.png)

Pink points mark link centers of mass. The yellow point tracks the weighted center of links with declared positive mass. Purple ellipsoids represent uniform solids with the same mass and inertia as the links. The viewer uses each inertia tensor's principal axes and inertial frame, skips invalid ellipsoids, and reports the valid count.

## Controls

| Action | How |
| --- | --- |
| Navigate | Left-drag empty space to orbit, right-drag to pan, and scroll to zoom. Keyboard navigation (Isaac Lab style): `WASD` / `Q` / `E` to move (hold `Shift` to boost), `IJKL` or `Shift` + arrows to orbit, `+` / `-` to zoom, `F` to focus the selection, and `Home` to reset view. Choose a preset in View or enable **Orbit over links** to rotate from a model surface. |
| Inspect a link | Double-click a tree node to focus it. Click the eye to toggle its geometry or Shift-click to toggle the branch. |
| Pose a robot | Drag a body part in robot mode. During motion playback, pause and enable **Drag pose** first. Fixed links use a movable ancestor. `Alt`-drag any link to move the base; hold `Shift` while dragging the base or an object to lift vertically. |
| Play & undo | Press `Space` to play or pause, `←` / `→` to step, `Ctrl / Cmd + Z` to undo, `Ctrl / Cmd + Shift + Z` to redo (up to 30 steps), and `Esc` to close dialogs or exit measurement/expanded mode. Clips open paused at frame 0. |
| Blend an edit | Select a joint, base, or object. Set **Before**, **After**, and **Apply offset through frame** before editing. The default transition spans six frames on each side. Set both to zero for a sharp change. |
| Animate an object | Bind a local mesh to an object track in Scene, or select a static object and choose **Animate in a copy**. |
| Measure & ray probe | Pick two surface or ground points (`Origin` for node origins, `Ground` for projected points). Or use **Ray distance probe** to place a rotatable 3D dashed frame, drag rings to aim, pick an axis to intersect targets, and save probes to record distance curves. |
| Limits & curves | Drop an Isaac Lab `.py` config (or click `.py` in Robot) to overlay position and velocity limits as red dashed lines. Click a curve to seek; pop out **Analysis** into a resizable floating window with multi-curve overlays or tiled axes. |
| Compare nearby poses | Show up to four ghost frames on each side. Past poses are cyan and future poses orange. Choose the whole body, one link, or a subtree. |
| Resize panels | Drag a divider, focus it and use arrow keys, or double-click to restore its default width. |

![Editing a pose and taking measurements](docs/images/edit.png)

## Motion tools

Open the motion tools from the top bar after loading a robot or clip. Frame numbers match the zero-based timeline.

### Check motion quality

Scan the current clip for joint position and speed violations, abrupt changes, ground penetration, possible sliding, and self-collisions. Select an interval or timeline marker to jump to it. Consecutive issues of the same type are grouped by part or pair of parts.

The live ground and object contact threshold defaults to 5 mm and can be changed in the viewport. Self-collision checks examine sampled poses only. Collisions between frames can go undetected. For URDF and MJCF models, only defined collision geometry participates in live contact, proximity and self-collision checks. It skips pairs on the same link and pairs with the nearest ancestor that has geometry. Surface intersections, touching surfaces, and containment can all trigger a result. BVH checks exclude overlaps present in the initial pose. SMPL checks approximate collisions using bone bounds and surface samples.

In the viewport, **Contact** shares the same self-collision checks and color-codes links in real time: green for ground, yellow for scene objects, purple for nearby links (default 20 mm; enter a threshold in mm next to Near or `0` to disable), and red for self-collisions. Purple proximity warnings do not count as quality issues. Rigid models automatically ignore normal assembly gaps, skipping rigid attachments and adjacent joints and capping nearby assemblies at 10–20 mm. Priority when multiple states apply is red, yellow, purple, green.

For foot contact, choose automatic detection, height estimates, or a preference for source labels. Automatic mode uses matching labels when available and falls back to geometry for edited frames. Without labels, the viewer samples beneath the sole to find floors, slopes, steps, and objects. The contact gap and penetration tolerance each default to 5 mm. Adjust them separately in the analysis settings. Sliding estimates account for the motion of the supporting object.

### Compare motions and robots

- **Same robot** compares the current clip with its original or another clip on the same rig. Overlay them or use synchronized side-by-side views with the blue reference on the right.
- **Multiple robots** starts with G1 and Bumi, or Bumi on the left if you start from Bumi. One imported URDF is paired with G1. With two or more imports, the first two are selected. Change either robot or clip independently. Selecting the opposite robot swaps sides.
- Select a viewport or its name to change display layers, contact detection, and thresholds for that robot. Settings follow the robot when you swap sides. A robot without a clip stays in its rest pose. The right clip can drive playback when the left side is static.
- Each camera follows its robot in XY by default. Disable independent tracking to inspect displacement. You can align the initial root positions. Cross-rig distance comparisons use root positions only.

### Edit and organize clips

- **Trim, join, and mirror.** Trim the inclusive loop range to a copy. When joining clips, choose a transition length and optional root XY alignment. Object tracks must match in name and order. Mirroring across the XZ plane assumes symmetric joint names and axes. Joining and mirroring discard invalidated velocity and torque data. Joining also removes contact labels. Switch BVH clips to skeleton mode before editing copies.
- **Inverse kinematics.** Pause and enable IK dragging. Move a hand or foot to adjust up to seven upstream joints. Drag in the view plane or hold Shift for horizontal movement. Joint editing, IK, foot locking, and quality checks use the intersection of mechanical limits and the active rig's configuration. Playback, clip changes, and measurement lock pose dragging again.
- **Batch review.** Search, favorite, label, and filter clips by scan results. Outside text fields, use Page Up and Page Down to step through the results.

### Save projects and record video

Download a local `.zspmotion` project and drop it back into the viewer to resume. Projects include motion groups, source and copy relationships, edit and undo histories, markers, scene objects, curves, camera settings, playback ranges, and analysis settings. Custom URDF and MJCF files, included XML files and referenced assets are packaged with the project. Built-in rigs reload separately. Keep the same custom SMPL model available. The unpacked project limit is 512 MiB.

Record the 3D viewport while playing a clip or moving the camera. Stop recording to download a silent video separately. The browser must support MediaRecorder. The viewer prefers WebM and can fall back to MP4 where supported. The long edge is capped at 1,920 pixels and the frame rate at 30 FPS. Actual frame rate depends on rendering speed.

## Motion settings

Open **Motion → Motion settings** to check timing, units, and orientation.

- **File** overrides the current clip. Press Enter or leave the FPS field to apply evenly spaced timing. Clear the field to restore timestamps or inherited defaults. Playback speed is independent of FPS.
- **Folder** fills missing settings for the selected directory and descendants. Each parameter follows this order of precedence: file override, embedded metadata, nearest folder override, built-in default. Timestamps take precedence over `fps` and `dt` in seconds. Local LAFAN1 examples use 30 FPS. Other clips without timing information default to 60 FPS.
- **Try it.** Select `Arms/Raise.npz` and set the folder rate to 50 FPS. Curl and Reach inherit it. `Core/Twist.npz` stays at 30 FPS and `Greeting/Bow.npz` at 100 FPS.
- **Units & orientation** controls angles, lengths, up axis, handedness, and rotation order. Reset clears the selected scope. Changing FPS preserves the frame and pose edits. Spatial changes preserve edited values in viewer units.
- **Field mapping** creates a copy with corrected fields and joint columns. Nulls, non-finite values, and inconsistent row lengths in supplied joint, root, or timing data can cause a clip to be skipped. Errors use zero-based frames and one-based columns. Other clips can still load.

Folder settings use browser-provided relative paths and persist for the session. Files picked without a directory appear under **Loose files**. Refreshing or starting a new session clears overrides. Imports and conversions leave source files unchanged.

## Formats and limitations

| Input | Support and limitations |
| --- | --- |
| MuJoCo MJCF | Supports include, default / childclass, one free base, hinges, slides, ball joints, explicit inertials, common primitives, meshes and basic materials. Ball joints use three ZYX editing channels. Geoms with both contact masks set to zero supply the visual layer. Other geoms supply collisions and double as visuals on bodies without separate visuals. No dynamics, loop constraint solving, cone limits or inferred inertia. |
| URDF + STL / DAE | Relative and package paths, boxes, spheres, cylinders, fixed, revolute, continuous, prismatic joints, and mimic coupling. Unknown joint types become fixed with a warning. No Xacro expansion or full material system. |
| OBJ, GLTF, GLB | Tested with simple static triangles and external GLTF BIN files. Texture, skinning, and compression support has limited testing. OBJ ignores external MTL files. |
| SDF / Heightfield NPY | Loads SDF scenes/terrains and 2D heightfield `.npy` grids into Scene for visualization, ray probing, and foot support surface detection. |
| Isaac Lab `.py` | Extracts joint position and velocity limits (including soft limit factors and pattern rules) for plot overlays, editing, IK, and quality checks. |
| CSV / TSV | Named columns or numeric matrices separated by commas, semicolons, tabs, or whitespace. Recognizes timestamps, frame indices, fixed FPS or time steps, and named joints. Headerless floating-base data must match the rig and have near-unit quaternions. Named 36-column BONES-SEED G1 files default to centimeters, degrees, and 120 FPS. |
| JSON / JSONL / NDJSON | Frame records, nested root poses, named objects, arrays, and [multiple named clips](tests/fixtures/review-cases/two_in_one.json). Collections may use `clips`, `motions`, or `sequences`. Omitted joint keys retain their last value or the rest value before first assignment. Explicit nulls are invalid. |
| NPY / NPZ | Float32/64, common integer types, and fixed-width names. A restricted pickle decoder handles some object arrays. Arbitrary nesting is unsupported. Higher-dimensional arrays use axis 0 for time. `body_pos_w` and `body_quat_w` use the first rigid body. |
| BVH | Skeleton playback, SMPL skin preview, editing, and export. LAFAN1 and SOMA Uniform bone axes are inferred from the hierarchy. SOMA Root and Hips combine into a floating base. |
| Other | USD, FBX, HDF5, and ROS Bag are currently unsupported. |

### Fields and coordinate conventions

Common joint fields include `joint_pos`, `dof_pos`, `joint_positions`, and `qpos`. Supply `joint_names`, `fps` or `time`, `root_pos`, `root_quat`, `object_pos`, and `object_quat` where available. For multiple objects, use 3N position and 4N rotation components per frame or a JSON `objects` array. Unnamed columns default to tree order only when counts match. **Check the mapping even when counts match.**

For 7- or 13-column `root_state`, `root_states`, `base_state`, `root_pose`, or `base_pose` records, the first seven values hold XYZ and a quaternion. Internal coordinates are right-handed and Z-up, with meters, radians, absolute world root positions, and XYZW quaternions. Without metadata, `qpos` and `body_quat_w` prefer WXYZ. Root roll, pitch, and yaw compose in ZYX order. Time starts at zero. Conversions affect the root and objects, leaving local model axes unchanged.

SMPL motion can include synchronized objects and contact labels. Supported layouts include axis-angle, quaternion, 6D, and matrix rotations. Root translation aliases include `rootPosition`, `base_pos`, and `root_xyz`. A full pose and separate `root_orient` apply the root rotation only once. Conflicting values or inconsistent frame counts produce errors. The built-in rig omits individual finger and facial motion.

AMASS SMPL-H and SMPL-X default to Z-up unless `up_axis` says otherwise. The viewer samples multiple frames to estimate orientation for unannotated SMPL data. For OmniRetarget, packed object poses are interpreted independently of the root. Resolve ambiguous layouts with `object_packed_order` (`pos-quat` or `quat-pos`) and `object_quat_order` (`xyzw` or `wxyz`).

### Export and resource limits

- **JSON and NPZ** preserve converted timing, root poses, joint names, object tracks, units, coordinate conventions, and complete, valid source velocities, torques, contacts, and edit markers. BVH skeleton mode retains the hierarchy. Skin mode exports the current SMPL pose.
- **CSV** omits object names. Conflicting joint headers use the `__zsp_joint__` prefix and URI encoding, reversed on import.
- **NPY** requires a clip without object tracks. It stores root XYZ, XYZW, and joint values without FPS or names. The viewer recognizes its CSV and NPY exports by content during the session, even after renaming. Use JSON or NPZ to preserve units across sessions.
- Motion files exclude meshes and unrelated fields. The limit is 128 MB per motion file and 128 MB total unpacked data per NPZ, with up to 250,000 frames. Workers handle NPZ decoding, large imports, and exports with at least 100,000 numeric values. Some model construction, conversion, statistics, and project compression run on the main thread. Cancelling an import leaves already opened assets in place.

### Startup and caching

The welcome screen starts empty. The browser prioritizes G1 and its sample motions, then schedules Bumi (about 9.8 MB compressed), BVH, and SMPL during idle time. The production page requests the G1 archive at low priority alongside the entry script. Production builds pack all 35 G1 meshes into a lossless ZIP (about 8.7 MB, down from 19.7 MB). For each robot the browser requests the URDF and ZIP in parallel. The dev server uses the original G1 meshes, which also serve as a fallback if the production archive fails. Selecting a demo reuses work in progress. Unopened demos stay out of motion libraries and saved projects.

Built-in robot downloads retry once after a network error, 30 seconds without data, or a server 5xx response. Later attempts fetch only missing G1 meshes. An incomplete Bumi archive is downloaded again on the next attempt. If a worker cannot start, the browser downloads the files and defers unpacking and parsing until you open the model. Clearing the session releases these caches.

If the analysis or batch tool fails to load, click **Retry** in the tool to keep your session and edits. Without workers, the browser converts clips one at a time on the main thread. Large clips may briefly slow the interface.

## Privacy and static deployment

- The browser processes imported models and motion files locally. It requests application assets and built-in demos from the host. The browser stores your language preference and may keep an imported default SMPL model in IndexedDB. On shared devices, save your project before clearing site data.
- The bundled human uses [CC0 assets derived from MakeHuman](public/human/LICENSE-CC0.txt). The repository excludes official SMPL models and raw LAFAN1 CSV files. Import restricted models through the browser. Vite serves and copies files in `public/` even if Git ignores them.
- Run `npm run check:release` before publishing. It checks types and public assets, builds the site, and verifies license files. Deploy the entire `dist/` directory to a static host only after the checks pass. The ordinary `npm run build` command runs only type checking and the build.
- Prefer built-in demos for bug reports. A `.zspmotion` project may contain custom models, motion clips, and editing history.

## Verification and sources

```sh
npm run lint
npm run typecheck
npm test
npm run check:release

# Keep the development server running and use another terminal.
npm run test:browser
# Filter specific browser smoke tests by name
npm run test:browser -- smoke review
VIEWER_LANG=en npm run test:browser

# Optional test with local LAFAN1 data in place of the small CSV sample.
LAFAN1=1 node tests/browser/smoke.mjs
```

Use Node.js 22.22 or later for the browser tests. The nine suites run in Chinese by default. The English run switches languages through the UI. Override `/usr/bin/google-chrome` and `http://localhost:5173` with the `CHROME` and `URL` environment variables. Deploy the static files in `dist/`. Vite may warn that the initial JavaScript bundle exceeds 500 kB.

- The G1 model uses the [Unitree 29-DoF URDF](https://github.com/unitreerobotics/unitree_ros/tree/master/robots/g1_description) with local mesh paths. See the [URDF license](public/g1/LICENSE-URDF).
- The 35 STL files come from [MuJoCo Menagerie](https://github.com/google-deepmind/mujoco_menagerie/tree/main/unitree_g1). Waist and torso files were renamed to match the mesh names. See the [mesh license](public/g1/LICENSE).
- Optional browser validation uses `g1/dance1_subject1.csv` from the [LAFAN1 Retargeting Dataset](https://huggingface.co/datasets/lvhaidong/LAFAN1_Retargeting_Dataset). It contains 36 columns at 30 FPS, with XYZ, XYZW, and 29 joint angles in radians. Obtain permission and follow the [reference library instructions](references/README.md) to use these files. The default tests use synthetic data.

Open Help for both license texts and third-party notices. The build collects licenses for runtime dependencies and bundled models in `dist/THIRD_PARTY_NOTICES.txt`. The Bumi model comes from [Noetix Robotics](https://github.com/Noetix-Robotics/noetix_bumi_lab/tree/2454535c967cd1d6f04dfe0f0289f3c6c608e596/source/NoetixBumi/NoetixBumi/assets/robots/bumi) under the [BSD 3-Clause license](public/bumi/LICENSE).
