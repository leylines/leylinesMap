## TerriaJS-Server

[![Greenkeeper badge](https://badges.greenkeeper.io/TerriaJS/terriajs-server.svg)](https://greenkeeper.io/)

[![Build Status](https://travis-ci.org/TerriaJS/terriajs-server.svg?branch=master)](https://travis-ci.org/TerriaJS/terriajs-server)

---

This is a basic NodeJS Express server that serves up a (not included) static [TerriaJS](https://github.com/TerriaJS/TerriaJS)-based site with a few additional useful services:

- `/api/v1/proxy`: a proxy service which applies CORS headers for data providers that lack them. Add URLs to config.json to enable them.
- `/api/v1/proj4def`: a proj4 coordinate reference system lookup service.
- `/api/v1/ping`: returns 200 OK.
- `/api/v1/share/X-Y` (GET): uses prefix X to resolve key Y against some configured JSON storage provider (Gist and AWS S3 implemented)
- `/api/v1/share` (POST): stores a piece of JSON with a configured storage provider (Gist implemented)
- `/api/v1/serverconfig`: retrieve (safe) information about how the server is configured.
- All other requests are served from the `wwwroot` directory you provide on the command line, which defaults to `./wwwroot`
- If files `[wwwroot]/404.html` and/or `[wwwroot]/500.html` exist, they will be served for those HTTP error codes.
- Supports very simple authentication via a single username/password included in requests using HTTP basic authentication.
- Proxied services that require HTTP authentication can be proxied by adding credentials to a `proxyauth.json` file.
- It can be run in HTTPS mode, although there are better ways of doing that in production.

Generally, you don't want to manually install TerriaJS-Server. It comes installed with TerriaMap (see below).

### Requirements

- Node.js 22.0.0 or higher

### Stand-alone installation (without serving TerriaMap)

#### Install

1. `git clone https://github.com/terriajs/terriajs-server`
2. `cd terriajs-server`
3. `pnpm install`

#### Configure

Copy `serverconfig.json.example` to `serverconfig.json` and configure as needed. See comments inside that file. (Comments are allowed; see json5.org).

If you want to proxy authenticated layers, do the same for `proxyauth.json.example`.

#### Run

1. `pnpm start -- [options] [path/to/wwwroot]`

```
terriajs-server.js [options] [path/to/wwwroot]

Options:
  --help, -h     Show this help.                                       [boolean]
  --version      Show version number                                   [boolean]
  --port         Port to listen on.                [default: 3001]      [number]
  --public       Run a public server that listens on all interfaces.
                                                       [boolean] [default: true]
  --config-file  File containing settings such as allowed domains to proxy. See
                 serverconfig.json.example
  --proxy-auth   File containing auth information for proxied domains. See
                 proxyauth.json.example
  --verbose      Produce more output and logging.     [boolean] [default: false]
```

For example, to run with port 3009:

`pnpm start -- --port 3009`

To run the server in the foreground, you can do this:

`node . [arguments as above]`

#### Tests

1. Run `pnpm test`

### Leylines H3 grids

`GET /api/h3/grid` returns a CZML document containing **corridors only**.
Shared cell edges occur once, including at the boundary of regional selections.
By default the grid has the standard geographic H3 orientation. Optional anchor
and bearing parameters apply a rigid spherical rotation after selecting the
source cells. Unknown parameters are rejected.

Examples (relative to the running map server):

```text
/api/h3/grid?scope=global&resolution=0
/api/h3/grid?scope=global&resolution=2&width=1000&color=0,255,255,64
/api/h3/grid?scope=disk&resolution=7&lat=48&lon=9&k=5&width=50
```

| Parameter    | Meaning                                                                                           |
| ------------ | ------------------------------------------------------------------------------------------------- |
| `resolution` | Required integer, 0–15; globally only 0–2.                                                        |
| `scope`      | `global` (default) or `disk`.                                                                     |
| `lat`, `lon` | Required with `disk`, latitude ±90 and longitude ±180 in degrees. Not a rotation/translation.     |
| `k`          | Grid distance in cell steps, **not kilometers**; integer 0–44, default 5. Only with `disk`.       |
| `width`      | Full corridor width in meters, 0.1–100000; default 1000. Use a smaller width at high resolutions. |
| `color`      | Four integer RGBA channels, 0–255; default `0,255,255,64`.                                        |

#### Moving and rotating a grid

| Parameter                           | Meaning                                                                                              |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `sourceLatitude`, `sourceLongitude` | Source anchor in the original H3 grid, degrees (latitude ±90, longitude ±180). Each defaults to 0.   |
| `targetLatitude`, `targetLongitude` | Target anchor, same bounds. Each defaults to 0.                                                      |
| `bearing`                           | Clockwise rotation from north in the target anchor's tangent frame, −360 to +360 degrees, default 0. |

The transformation maps the source anchor to the target anchor, then rotates
the grid around that target. All edge vertices undergo the same spherical
rotation, preserving angular distances, connectivity and the original H3
distortions. At a polar anchor, longitude defines the tangent-frame orientation.
This is not addition of latitude/longitude offsets or a planar translation.

Move the original point (0° N, 0° E) to (48° N, 9° E):

```text
/api/h3/grid?resolution=1&targetLatitude=48&targetLongitude=9
```

Rotate around (48° N, 9° E) without moving that anchor:

```text
/api/h3/grid?resolution=1&sourceLatitude=48&sourceLongitude=9&targetLatitude=48&targetLongitude=9&bearing=30
```

Move a regional grid selected near (48° N, 9° E) to (30° N, 20° E) and rotate it:

```text
/api/h3/grid?scope=disk&resolution=7&lat=48&lon=9&k=5&width=50&sourceLatitude=48&sourceLongitude=9&targetLatitude=30&targetLongitude=20&bearing=15
```

**Regional selection always happens first, in the untransformed H3 grid.**
`lat`, `lon` and `k` do not select a viewport in the transformed grid. Specify
the same coordinates as the source anchor if you want to move the selection's
requested midpoint to a target; that midpoint need not be the H3 cell center.

With no transformation parameters, the existing CZML output is unchanged.
When any transformation parameter is supplied, the document also includes
`properties.transformation` (all five effective numeric parameters) and
`properties.h3IndexSpace: "source"`. Corridor IDs still identify the **source**
H3 cell pairs. They must not be used to query geographic data at the rotated
locations; that requires inverse-transforming query points or using transformed
geometries. Swap source/target anchors and negate bearing to invert the rotation.

All transformation parameters are optional and independent; unspecified ones
default to zero. Supplying only `bearing` rotates around (0° N, 0° E), not the
disk's midpoint. Use identical source/target anchors to rotate about another
location. Cache keys naturally differ with the full query URL.

#### Grid size and rendering

A disk selects the H3 cell containing the requested location and its neighbors.
Its maximum size is `1 + 3*k*(k+1)`, i.e. 5,941 cells at `k=44`; near pentagons
it can contain fewer cells. It is not a metric circle or a clipped bounding box.
Global resolution 2 contains 5,882 cells / 17,640 edges (about 6 MB uncompressed
CZML). Responses retain additional edge vertices at icosahedron face crossings.
H3 corridors are clamped to the ground: CZML deliberately omits `height` and
`extrudedHeight` so Cesium uses its ground-geometry renderer. Explicit
`height: 0` would place ordinary triangles on the ellipsoid; over long edges,
their interiors can fall below the surface and show triangular visibility
artifacts. This change is H3-specific; existing Leylines corridors keep their
historical height behavior. Ground rendering requires Cesium ground-primitive
support in the browser.

The document packet includes `properties.h3Resolution`, `scope`, `cellCount`
and `edgeCount`. Corridor IDs encode the sorted pair of neighboring H3 cells,
so they are stable across different regional selections. Boundary edges are
included even if the adjacent cell lies outside the selection.

Limits: 6,000 cells, 36,000 unique edges and a 10-second SQL statement timeout.
Queries run in read-only transactions; no tables, extensions or persistent
database settings are created/changed. Responses are cached publicly for one
hour; error responses use `no-store`. Invalid input returns 400, an unsupported
global resolution or oversized result 422, and missing H3 functions or an SQL
timeout 503. Unexpected failures return 500 without database details.

Requires the existing `pgUser`, `pgPass`, `pgHost`, `pgPort`, `pgDatabase` server
settings and H3 v4 functions on the connection's search path. Tested against
PostgreSQL H3 **4.2.3**, schema `public`; `h3_postgis` is **not** required.
When using the SSH tunnel locally, set `pgHost` to `localhost` and `pgPort` to
`5432` in your private local configuration. In production use the actual DB
address, not the tunnel. Keep credentials outside version control.

Example Terria catalog item:

```json
{
  "type": "czml",
  "name": "H3 grid — resolution 2",
  "url": "api/h3/grid?scope=global&resolution=2&width=1000"
}
```

Focused tests, from `packages/terriajs-server`:

```sh
pnpm exec jasmine spec/h3Grid.spec.js
# Optional live tests; reads credentials from a private JSON5 server config.
# Always connects to the existing localhost:5432 tunnel, never config.pgHost.
H3_TEST_CONFIG=/absolute/path/to/serverconfig.json pnpm exec jasmine spec/h3Grid.spec.js spec/h3Grid.db.spec.js
```

Live tests are skipped unless `H3_TEST_CONFIG` is explicitly supplied.

### Installation with TerriaMap

Just [install TerriaMap](http://terria.io/Documentation). TerriaJS-Server is installed to `node_modules/terriajs-server`, and you can run it manually as `node_modules/terriajs-server ./wwwroot`.
