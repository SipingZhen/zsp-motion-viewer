"""Generate the 60 Hz G1 walk, or the matching Bumi walk with --bumi. Requires NumPy and SciPy."""
from argparse import ArgumentParser
from pathlib import Path
from xml.etree import ElementTree as ET
import numpy as np
from scipy.optimize import least_squares
from scipy.spatial.transform import Rotation as R

base = Path(__file__).parent
parser = ArgumentParser(description=__doc__)
parser.add_argument('--bumi', action='store_true')
bumi = parser.parse_args().bumi
model = ET.parse(base.parent/'public/bumi/Bumi.urdf' if bumi else base/'robots/G1/G1.urdf')
joints = [j for j in model.findall('joint') if j.get('type') == 'revolute']
names = [j.get('name') for j in joints]
origins = [np.fromstring(j.find('origin').get('xyz'), sep=' ') for j in joints]
offsets = [R.from_euler('xyz', np.fromstring(j.find('origin').get('rpy'), sep=' ')).as_matrix() for j in joints]
axes = np.array([np.fromstring(j.find('axis').get('xyz'),sep=' ') for j in joints])
limits = np.array([[float(j.find('limit').get(k)) for j in joints] for k in ('lower','upper')])

# Nine alternating swing phases, including the closing half-stride.
steps, length, fps = 9, .26, 60
phase = np.arange(360)/40
swing = np.floor(phase).astype(int)
u = phase - swing
theta = np.pi*phase
weight = np.minimum(1., np.minimum(phase, steps-phase))
sway = -np.sin(theta)
twist = np.cos(theta)*weight
x = length*(phase-.5)
x[:40] = length*phase[:40]**2/2
x[-40:] = length*(8-(9-phase[-40:])**2/2)
height, bob, settle, lateral = (.441, .012, .011, .03) if bumi else (.761, .019, .021, .047)
root = np.stack([x, lateral*sway, height+bob*np.sin(theta)**2+settle*(1-weight)**2],axis=1)
pelvis = R.from_euler('xyz', np.stack([-.028*sway,.035+.012*np.sin(2*theta),.062*twist],axis=1))
q = np.zeros((len(u),len(joints)))
if bumi:
    q[:,names.index('waist_yaw_joint')] = -.14*twist
    for side, sign in [('l',1), ('r',-1)]:
        q[:,names.index(side+'_arm_pitch_joint')] = .09-.27*sign*twist
        q[:,names.index(side+'_arm_roll_joint')] = .11*sign
        q[:,names.index(side+'_elbow_pitch_joint')] = -.46-.12*sign*twist
else:
    q[:,12] = -.14*twist
    q[:,13] = .043*sway
    q[:,14] = .019*np.sin(2*theta)
    q[:,15] = .09-.27*twist
    q[:,22] = .09+.27*twist
    q[:,16],q[:,23] = .16,-.16
    q[:,18] = 1.18-.12*twist
    q[:,25] = 1.18+.12*twist

# Fixed world-space support foot, flat swing foot. Use the actual URDF offsets and axes.
max_error = 0.
for side in range(2):
    k = names.index(('l','r')[side]+'_leg_pitch_joint') if bumi else 6*side
    previous = [-.31,0,0,.62,-.31,0]
    foot_x = 0.
    for i, step in enumerate(swing):
        target_x, lift = foot_x, 0.
        if step%2 == side:
            alpha = np.clip((u[i]-.08)/.84,0.,1.)
            landing = length*min(step+1,8)
            target_x += (landing-foot_x)*alpha**3*(10-15*alpha+6*alpha**2)
            lift = (.026 if bumi else .062)*np.sin(alpha*np.pi)**2
            if u[i]>.96:
                foot_x = landing
        sole = .051113 if bumi else .03541
        target = np.array([target_x, .106*(1-2*side), sole+lift])
        orientation = pelvis[i].as_matrix()
        def residual(angles):
            p, rot = root[i], orientation
            joint_rot = R.from_rotvec(axes[k:k+6]*angles[:,None]).as_matrix()
            for a in range(6):
                p = p + rot@origins[k+a]
                rot = rot@offsets[k+a]@joint_rot[a]
            return np.r_[p-target,.25*R.from_matrix(rot).as_rotvec()]
        solution = least_squares(residual,previous,bounds=limits[:,k:k+6],gtol=1e-10)
        max_error = max(max_error,np.linalg.norm(solution.fun))
        previous = q[i,k:k+6] = solution.x

print('Worst IK residual:',max_error)
assert max_error<.001 and np.all(q>=limits[0]) and np.all(q<=limits[1])
np.savez_compressed(base/'motions'/('Bumi' if bumi else 'G1')/'walk_forward.npz', fps=fps, joint_names=names,
                    joint_pos=q.astype('f4'),root_pos=root.astype('f4'),root_quat=pelvis.as_quat().astype('f4'))
