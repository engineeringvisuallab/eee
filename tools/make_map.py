"""secret/db/*.geojson -> secret/map2d.html (one file, opens by double click). Run from the repo root after any data change."""
import glob, json, os
db = {os.path.basename(p)[:-8]: json.load(open(p, encoding='utf-8')) for p in glob.glob('secret/db/*.geojson')}
html = open('tools/map2d.html', encoding='utf-8').read()
data = json.dumps(db, ensure_ascii=False).replace('<', '\\u003c')
open('secret/map2d.html', 'w', encoding='utf-8').write(html.replace('/*DATA*/{}', data))
print('secret/map2d.html', len(db), 'layers')
