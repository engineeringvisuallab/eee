# HANDOFF: 2D MAP background (satellite)

## State (v1.0)
- 2D MAP (src/site/View2D.ts) has three backgrounds: Satellite, Plain, Street map (radio buttons, top-left panel).
- Satellite = Esri World Imagery tiles (free, no key). Game terrain is NOT rendered in this mode (the three.js render call is skipped and the overlay has a solid dark background). Only the imagery plus pipes, valves, boundaries and structures are shown.
- Roads / Water bodies checkboxes are game terrain: disabled while Satellite is on.
- Zoom, pan, click-to-see attribute table and the 3D VIEW button are unchanged. The 3D view is untouched.

## Files
- src/site/MapTiles.ts: tile sources (`street`, `satellite`), `TILE_CREDIT`, source-aware cache and `draw(..., src)`. Satellite max tile zoom is 18 (tiles are stretched when zoomed in further).
- src/site/View2D.ts: `bg` state replaces the old `street` flag; credit text switches with the background.

## Credit (must stay visible)
- Satellite: "Esri, Maxar, Earthstar Geographics, and the GIS User Community"
- Street map: "© OpenStreetMap contributors"

## Notes
- Tile URL: https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x} (order is z/y/x).
- Esri's terms cover free use with attribution; for a commercial or public production site, check Esri's terms or get a free ArcGIS developer account and key.
