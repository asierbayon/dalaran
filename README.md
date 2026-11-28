# Dalaran Walker

Walk around Dalaran, the city from World of Warcraft: Wrath of the Lich King (3.3.5a), in a browser. WASD moves, the mouse looks, and a simple capsule stays on floors and slides along walls. There is no combat, no NPCs, and no server.

The city itself is not in this repository. Blizzard owns those files. You point an extractor at a Wrath client you already have, and it writes only the Northrend tiles around Dalaran, the city WMO, the placed M2 doodads, and their textures into `public/data/`. That folder is gitignored.

If the data is missing, the site opens a small procedural courtyard instead, so the controls and collision can still be tried.

## Run it

Node 22 or newer.

```bash
npm install
npm run dev
```

Open the URL Vite prints (http://localhost:5173). Click **Click to look around**, then:

| Input | Action |
| --- | --- |
| W A S D | Walk |
| Mouse | Look (after the pointer is locked) |
| Shift | Run |
| F | Switch between third person and first person |
| Wheel | Zoom the third-person camera |
| Esc | Release the mouse |

## Extract Dalaran from your client

The client must be Wrath 3.3.5a (the MPQ era, with `Data/lichking.MPQ`). Newer World of Warcraft installs use CASC and will not work.

```bash
npm run extract -- --client "/path/to/World of Warcraft 3.3.5a"
npm run dev
```

The same path can be passed as `WOW_CLIENT_PATH`. Output defaults to `public/data` and can be changed with `--out` or `WOW_DATA_OUT`. The extract also copies an undressed human male (`Character\Human\Male\HumanMale.m2`, its skin and textures, and the DBC tables the character library needs) into `public/data/character/`. If those files are missing, the walker keeps the capsule.

```bash
WOW_CLIENT_PATH="/path/to/wow" npm run extract
npm run extract -- --help
```

Useful options:

- `--locale enUS` if auto-detection picks the wrong folder. Locale archives are only needed when a file lives there; Dalaran geometry is usually in `lichking.MPQ` and the patches.
- `--tiles` defaults to the ADTs around the public Dalaran teleport on map 571 (`5804.15, 624.77`), expanded by 1200 yards. That is Northrend `18-23,28-33` and always includes `Northrend_21_30`. The filename order is X then Y. A `Northrend.wdt` drops tiles the client marks empty, and a Dalaran WMO whose world extents leave the window pulls those tiles in.
- `--texture-size 512` caps BLP textures when they are written as PNG.

The extractor reads archives in client order (`common` through `patch-3`, then the locale patches) so a later patch wins. It keeps ADTs in the tile window, WMO placements whose path contains `dalaran` (including `World\wmo\Northrend\Dalaran\ND_Dalaran.wmo` and its groups), doodads inside that city's bounds, and the BLP textures those files reference.

Nothing under `public/data/`, `data/`, or `client/` should be committed. Raw `.MPQ`, `.wmo`, `.adt`, `.m2`, `.blp`, and `.skin` files are gitignored as well.

## What the browser loads

Extracted files are a small custom package, not the original formats:

- `manifest.json` — placements, materials, and a spawn point on the largest walkable floor
- `.dmsh` — meshes (positions, normals, UVs, vertex colors)
- `.dhgt` — terrain heightfields used for ground collision
- `.dcol` — WMO triangle collision
- `.png` — textures decoded from BLP

The page streams those files over HTTP. WMO groups are batched by material. Repeated doodads share one instanced mesh.

## Checks

```bash
npm test
npm run build
```

Tests build synthetic MPQ, ADT, WMO, M2, SKIN, and BLP fixtures in memory. They do not need a game client. `npm run build` typechecks and produces the Vite bundle.

## How this was verified

Verified here:

- MPQ v1 read/write against a generated archive (encrypted hash and block tables, zlib, PKWARE, raw implode, bzip2, and PKWARE wrapped around zlib) and the known StormLib table keys
- BLP2 palette and DXT1 decoding
- ADT chunk heights, every texture layer blended by the alpha map (8-bit, 4-bit, and compressed), MH2O liquid quads, and MODF placement
- WMO two-layer shaders (6, 8, 9, 13) keep the second UV set and blend by the second vertex-color alpha
- M2 stand sequences with in-file linear bone tracks, including a child bone in its parent
- WMO root materials and a group floor
- M2 bind-pose triangles through a `.skin` vertex lookup
- Placement matrix matches Noggit `rotation_yzx` (`T * Ry * Rz(-rz) * Rx(-rx)`), same axes as MCNK
- Character controller on the procedural courtyard: landing, a blocking pillar, a step up onto a platform, and a tall wall
- The full extract pipeline, from a fake `Data/lichking.MPQ` to `manifest.json`, a world-space floor vertex, a PNG, and a spawn on that floor

Not verified:

- No Wrath 3.3.5a client was available in this environment, so none of this was checked against real Dalaran geometry, textures, or coordinates. Placement, UVs, and the tile window are locked to the public layout (Noggit `rotation_yzx`, top-left texture V, `Northrend_21_30` for the published teleport) by fixtures, not by a walk through the city.
- WMO doodad quaternions are used as stored (Z-up). That matches the public format notes and was not compared with the game.
- The terrain blend, liquid quads, WMO stage mix, and doodad bone motion are checked on synthetic files, not on a real Northrend tile, so the city can still look wrong. Ground clutter is not built. Liquid is drawn, not swum. Env-map shaders (3 and 5) stay on the first texture. Spline bone tracks are read at the right stride and then linearly blended. Sequences stored only in `.anim` files stay in the bind pose.
- MPQ zlib, PKWARE (including raw implode), and bzip2 are tested, including PKWARE wrapped around zlib. Huffman, ADPCM, sparse, and LZMA are refused by name. Binary `PTCH` patches are still refused.
- The player is a capsule until `public/data/character/` contains the human male model and the DBC tables `@roboto_/wotlk-viewer-core` (MIT) reads. The extractor copies those from your client and does not commit them. Appearance was not checked against a real client.

## Layout

Parsers for MPQ, BLP, ADT, WMO, and M2 live in `src/parsers`. They are original TypeScript written from the public [wowdev](https://wowdev.wiki) layouts for 3.3.5a. [WebWowViewerCpp](https://github.com/Deamon87/WebWowViewerCpp) was not copied; that project is GPL. Noggit's placement order (`rotation_yzx`) is followed for ADT rotations.

The walker is Vite, TypeScript, and Three.js. The world is Z-up, the same axes as the game: +X north, +Y west, +Z up.

Terrain is one draw per tile, because the texture layers are baked into a single atlas. Doodads that repeat share one instanced mesh, and that mesh is frustum-culled from the bounds of its instances. The walk loop reuses its movement vector and rewrites the coordinate readout only when the displayed position changes.

## License

MIT. See [LICENSE](LICENSE). Game assets stay yours and stay out of git.
