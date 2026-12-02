"""Afil Gate intake (drawing KWSP2-AFIL-INT-G-01 'General layout plan of Afil Gate intake', PDF page 11, scale 1:200) -> intake.json.
Only the site works: boundary wall, gate and roads (no pre-settling tank, channel or buildings: user, step by step).
Anchor: the bottom-right (south) corner of the boundary wall (circled by the user) = 755810.59 E, 2539071.10 N (UTM 45N).
Rotation: the drawing's north arrow (page direction (-0.669, -0.743), y down). Ground level GL (+)7.00 m (sections 1-1 / 2-2)."""
import json, math, sys
sys.path.insert(0, '/home/user/tools')
from georef import utm_to_pix, pix_to_local
OUT = sys.argv[1]
S = 0.0705556                          # m per PDF point at 1:200
A = (809.0, 642.6)                     # anchor corner, PDF points
E0, N0 = 755810.59, 2539071.10
tip, b1, b2 = (145.1, 121.6), (158.9, 155.5), (177.4, 138.9)   # north arrow triangle
nx, ny = tip[0] - (b1[0] + b2[0]) / 2, tip[1] - (b1[1] + b2[1]) / 2
L = math.hypot(nx, ny)
NU = (nx / L, ny / L)                  # north in page coords
EU = (-NU[1], NU[0])                   # east = north turned 90 deg clockwise on the page (y down)
def utm(p):
    dx, dy = (p[0] - A[0]) * S, (p[1] - A[1]) * S
    return (E0 + dx * EU[0] + dy * EU[1], N0 + dx * NU[0] + dy * NU[1])
def loc(p):
    x, z = pix_to_local(*utm_to_pix(*utm(p)))
    return [round(x, 2), round(z, 2)]
o, ux, uz = loc((0, 0)), loc((1 / S, 0)), loc((0, 1 / S))
vx = (ux[0] - o[0], ux[1] - o[1])
YAW = math.atan2(-vx[1], vx[0])
X0, X1, Y0, Y1 = 349.7, 809.0, 334.6, 642.6   # boundary wall rectangle (32.4 m x 21.75 m)
boundary = [loc(p) for p in [(X1, Y1), (X0, Y1), (X0, Y0), (X1, Y0)]]
gate = dict(a=loc((X0, 557.5)), b=loc((X0, 642.6)), x=loc((X0, 600.05)), name='Intake gate')
mid = lambda a, b: (a + b) / 2
roads = [
    # 4.00 m wide internal road from the gate along the south wall, turning north on the east side
    dict(name='4.00 m internal road', width=4.0, pts=[loc((X0 - 3.0 / S, mid(566.1, 622.8))), loc((mid(566.6 - 4 / S, 566.6), mid(566.1, 622.8))), loc((mid(566.6 - 4 / S, 566.6), 507.6))]),
    # paved forecourt in front of the pump-room block (road edge goes up at x 432.8 to y 514.6)
    dict(name='Paved forecourt', width=(566.1 - 514.6) * S, pts=[loc((X0, mid(514.6, 566.1))), loc((432.8, mid(514.6, 566.1)))]),
    # existing BC road outside the west property boundary (2 m)
    dict(name='Existing BC road', width=(264.0 - 236.3) * S, pts=[loc((250.2, 719.8)), loc((250.2, 335.0))]),
]
out = dict(source='KWSP2-AFIL-INT-G-01 General layout plan of Afil Gate intake (scale 1:200)', anchorUtm=[E0, N0],
           northPage=[round(NU[0], 4), round(NU[1], 4)], pad=7.0, blend=8, yaw=round(YAW, 4), boundary=boundary, gate=gate,
           structures=[], trees=[], roads=roads, drains=[])
json.dump(out, open(OUT + '/intake.json', 'w'), indent=1)
print('yaw deg', round(math.degrees(YAW), 2), 'anchor', loc(A), 'boundary', boundary)
