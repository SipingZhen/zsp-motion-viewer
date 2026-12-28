"""Generate five short G1 clips using the planted first pose of Walk."""
from pathlib import Path

import numpy as np

base = Path(__file__).parent / 'motions' / 'G1'
with np.load(base / 'walk_forward.npz') as walk:
    names = walk['joint_names']
    stance = {key: walk[key][0] for key in ('joint_pos', 'root_pos', 'root_quat')}


def save(path, frames, fps=None, **offsets):
    data = {key: np.tile(row, (frames, 1)) for key, row in stance.items()}
    for joint, delta in offsets.items():
        column = names.tolist().index(joint + '_joint')
        data['joint_pos'][:, column] += delta
    # Arms intentionally uses the viewer's folder FPS setting (default 60).
    if fps is not None:
        data['fps'] = fps
    dest = base / path
    dest.parent.mkdir(exist_ok=True)
    np.savez_compressed(dest, joint_names=names, **data)


phase = np.arange(240) * (2 * np.pi / 240)
lift = (1 - np.cos(phase)) / 2
curl = np.sin(phase) ** 2
save('Arms/Raise.npz', 240, left_shoulder_roll=1.28*lift, right_shoulder_roll=-1.28*lift)
save('Arms/Curl.npz', 240, left_elbow=-1.55*curl, right_elbow=-1.55*curl)
save('Arms/Reach.npz', 240, left_shoulder_pitch=-1.48*curl*(phase < np.pi),
     right_shoulder_pitch=-1.48*curl*(phase >= np.pi))
save('Core/Twist.npz', 150, fps=30, waist_yaw=.72*np.sin(np.arange(150)*2*np.pi/150)**3)
save('Greeting/Bow.npz', 300, fps=100, waist_pitch=.42*np.sin(np.arange(300)*np.pi/300)**2)
