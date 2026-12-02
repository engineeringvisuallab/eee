Data scripts for public/site. Paths inside point to where the files were when the site was first built (/tmp/in/dem/output_hh.tif, the uploaded afilwtp.jpg, /tmp/work/*.npy); change them before running again.
`list-modules.mjs` lists the game modules the build really uses (run from the repo root after `npm ci`).

## WTP site (tools/wtp)

- `extract.py`: reads the AFIL GATE general layout PDF (PyMuPDF, page rotation 270) and writes the drawing paths to `draw.json`.
- `comps.py`: groups the paths into structures.
- `make_wtp.py`: writes `public/site/wtp.json`. The circled boundary corner of the layout is anchored at UTM 45N 755024.05 E, 2538200.64 N, the layout is rotated by its north arrow (9.96°), and 1 pt = 0.28222 m (1:800). `overlay.png` shows the result over the satellite image.
- The pad level, the building heights and the IPR water level and depth are estimates; the layout gives plan positions only.
- `dae_to_glb.html`: converts the SketchUp COLLADA export (wtp.dae, inches, Z up) to `public/site/wtp_model.glb` in a browser (three.js ColladaLoader → merge by material → GLTFExporter). Serve it next to `wtp.dae` and a `three` link to node_modules/three. The textures were not exported, so the textured SketchUp materials get plain colours. The model is flat-shaded (no normals in the file). Its slab top (model y = 0) is placed at +6.80 m.
- `make_intake.py`: writes `public/site/intake.json` from the intake layout (KWSP2-AFIL-INT-G-01, PDF page 11, 1:200). The bottom-right boundary corner (circled by the user) is anchored at 755810.59 E, 2539071.10 N and the layout is turned by its north arrow. Only the boundary wall, gate and roads are taken; the ground inside is levelled to GL +7.00 m. The `civil` block adds the intake civil works from the layout plan-2 (C-02, PDF page 16) and the 1:80 sections: intake channel with screen bays, branch channel, reservoir, sludge pit, pre-settling tank (section of the wall, launder ring, hopper and centre sump), piles, sheet pile and the buildings (pump room, sub station/control room, office, toilet). Mechanical items are not included.
