"""Rebuild the synthetic reference clips with Python 3 and NumPy. No downloads."""
from pathlib import Path
from xml.etree import ElementTree as ET
import json
import numpy as np

base = Path(__file__).parent
out = base / 'motions'
fps = 60


def joints(name):
    model = ET.parse(base / 'robots' / name / (name + '.urdf'))
    return [j.get('name') for j in model.findall('joint') if j.get('type') != 'fixed']


def save_npz(name, path, angles, xyz):
    np.savez_compressed(out / name / path, joint_names=joints(name),
                        joint_pos=np.asarray(angles, dtype='f4'), root_pos=np.asarray(xyz, dtype='f4'),
                        root_quat=np.tile([0., 0., 0., 1.], (len(angles), 1)), fps=fps)


# G1 knee flexion. Each hip and ankle compensates half of the knee angle.
t = np.arange(360) / fps
s = (1 - np.cos(2 * np.pi * t / 3)) / 2
q = np.zeros((len(t), 29))
for i in [0, 6]:
    q[:, i] = q[:, i+4] = -0.54*s
    q[:, i+3] = 1.08*s
for i in [15, 22]:
    q[:, i] = .1 - .85*s
    q[:, i+1] = .18 if i == 15 else -.18
    q[:, i+3] = 1.12
root = np.zeros((len(t), 3))
root[:, 2] = .793 - .61 * (1 - np.cos(.54*s))
save_npz('G1', 'squat_60fps.npz', q, root)
wave = np.zeros_like(q)
wave[:, 18] = wave[:, 25] = 1.2
wave[:, 16] = .2
lift = np.sin(np.minimum(1, np.minimum(t, 6-t))*np.pi/2)**2
wave[:, 22] = -1.02*lift
wave[:, 23] = -.2 - 1.1*lift
wave[:, 25] -= 1.5*lift
wave[:, 26] = .58*lift*np.sin(t*2*np.pi)
np.save(out / 'G1/wave_60fps.npy', wave.astype('f4'))

# Go2 diagonal pairs. Solve the two equal segments of each leg in the XZ plane.
q = np.zeros((len(t), 12))
for i, leg in enumerate(['FL','FR','RL','RR']):
    phase = 2*np.pi*1.5*t + (np.pi if i in (1,2) else 0.)
    x = .064*np.cos(phase)
    h = .31 - .067*np.maximum(0., np.sin(phase))**2
    beta = np.arccos(np.hypot(x, h)/.426)
    q[:, 3*i+1] = beta - np.arctan2(x, h)
    q[:, 3*i+2] = -2*beta
root[:, 2] = .333
save_npz('Go2', 'trot_in_place.npz', q, root)
q[:, 1::3] = (.65+.42*s)[:, None]
q[:, 2::3] = -2*q[:, 1::3]
root[:, 2] = .023 + .426*np.cos(q[:,1])
headers = ['time','root_x','root_y','root_z',*joints('Go2')]
np.savetxt(out/'Go2/crouch.csv', np.column_stack([t, root, q]), delimiter=',',
           header=','.join(headers), comments='', fmt='%.9f')

# SCARA tool and box have matching poses while carrying. The box is 0.24 m tall.
def smooth(x):
    x = np.clip(x, 0., 1.)
    return x*x*(3-2*x)


t = np.arange(480)/fps
u = t % 4
direction = np.where(t < 4, 1., -1.)
yaw = direction * (-.76 + 1.52*smooth((u-1.35)/1.3))
elbow = np.full_like(t, 1.04)
shoulder = yaw - np.arctan2(.38*np.sin(elbow), .42+.38*np.cos(elbow))
slide = .30*(smooth(u/.65)-smooth((u-.65)/.7)+smooth((u-2.65)/.7)-smooth((u-3.35)/.65))
wrist = -shoulder-elbow
radius = np.hypot(.42+.38*np.cos(elbow), .38*np.sin(elbow))
x, y = radius*np.cos(yaw), radius*np.sin(yaw)
z = np.where((u>=.65)&(u<=3.35), .42-slide, .12)
data = dict(fps=fps, angle_unit='rad', joint_names=joints('SCARA'),
            joint_pos=np.column_stack([shoulder, elbow, slide, wrist]).round(7).tolist(),
            objects=[dict(name='Parcel', positions=np.column_stack([x,y,z]).round(7).tolist())])
(out/'SCARA/pick_and_place.json').write_text(json.dumps(data, indent=2)+'\n')
