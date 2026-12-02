Data scripts for public/site. Paths inside point to where the files were when the site was first built (/tmp/in/dem/output_hh.tif, the uploaded afilwtp.jpg, /tmp/work/*.npy); change them before running again.
`list-modules.mjs` lists the game modules the build really uses (run from the repo root after `npm ci`).

## WTP site (tools/wtp)

- `extract.py`: reads the AFIL GATE general layout PDF (PyMuPDF, page rotation 270) and writes the drawing paths to `draw.json`.
- `comps.py`: groups the paths into structures.
- `make_wtp.py`: writes `public/site/wtp.json`. The circled boundary corner of the layout is anchored at UTM 45N 755024.05 E, 2538200.64 N, the layout is rotated by its north arrow (9.96°), and 1 pt = 0.28222 m (1:800). `overlay.png` shows the result over the satellite image.
- The pad level, the building heights and the IPR water level and depth are estimates; the layout gives plan positions only.
