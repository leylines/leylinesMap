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

### Configurable point styling

CZML point/icon rules can be defined in `serverconfig.json` under `pointStyles`,
or referenced with `"pointStylesFile": "styles/points.json"`. They are loaded
and validated **once at startup**: subsequent styling changes require only a
config edit, server restart and layer reload, not a rebuild or new Docker image.
Without configuration, historical rendering is retained. Explicit API colors
remain vector-point overrides, and the color/image segment on point-source aliases is optional.
Icons preserve their precolored image pixels by default; use explicit `tintColor`
only when intentional icon tinting is wanted. Filtered variants such as UNESCO
categories can be selected with `rules.when` on their actual database fields.
Use `symbol: "star"` on `line.poi`/`grid.poi` for generated white-filled SVG
stars with source-colored outlines, configurable sizes and normal distance/
importance scaling, without preparing a star image file for every color.

See **[POINT_STYLING.md](POINT_STYLING.md)** for all fields, source names, rule
priority, Docker paths and examples. `pointStyles.json.example` is a conservative
starter that only enlarges GPlates markers at distance (9 pixels, 70% far scale).

### Leylines arrow layers

`GET /api/arrow/:schema/:table/:group/:width/:color` returns CZML arrow
polylines for rows whose `"group"` matches the requested value. For example:

```text
/api/arrow/history/path/atlantis/20/255,215,0,196
```

`width` is a positive number in pixels; `color` is RGB or RGBA with integer
channels between 0 and 255 (RGB defaults to alpha 255). Invalid styles return 400 before accessing the DB. The
existing schema allowlist and table-identifier validation apply.

Geometry is read as GeoJSON from the separately quoted schema/table. LineString
and MultiLineString are supported; disconnected parts get separate arrows and
retain their original direction. Coordinates are expected in WGS84 lon/lat;
optional Z values are preserved in CZML, and absent Z values default to zero.
Null and empty geometries are skipped. No `id` column is required (for example,
`history.path` uses `gid`); packet IDs are deterministic within the sorted result.

Focused regression tests: `pnpm --filter terriajs-server exec jasmine spec/arrow.spec.js`.

### Legacy API validation and review

The legacy point, line, grid, area and export routes are reviewed in
[`API_REVIEW.md`](API_REVIEW.md), including test commands and remaining catalog
generator findings. Existing routes and successful output formats are preserved.
Errors use JSON and `Cache-Control: no-store`; missing data sources return 404,
invalid styles/filters 400, denied DB sources 403, database unavailability/query
timeouts 503, and unexpected failures 500. API-created pools use a 10-second
connection/acquisition timeout and a 30-second SQL timeout. Legacy width values
must be greater than zero and at most 1,000,000 to prevent invalid/overflowing
geometry. Finite grid bearings are normalized modulo 360 before trigonometry.

Do not confuse width units: legacy `/line`, `/delaunay` and `/voronoi` widths
are buffer distances in meters (corridor full width is twice that distance);
Arrow widths are pixels, and H3 corridor widths are full widths in meters.
Legacy buffer transparency is intentionally unchanged.

Optional read-only live checks (from `packages/terriajs-server`):

```sh
LEYLINES_API_TEST_CONFIG=/absolute/path/to/serverconfig.json pnpm exec jasmine spec/leylines-api.db.spec.js
```

### Spherical Delaunay/Voronoi comparison

Two additional CZML mesh endpoints use **`d3-geo-voronoi` 2.1.0**, without
changing the existing planar PostGIS endpoints:

```text
/api/delaunay-spherical/:schema/:table/:width/:color{/:group}
/api/voronoi-spherical/:schema/:table/:width/:color{/:group}
```

For example, compare yellow PostGIS edges with cyan spherical edges:

```text
/api/delaunay/leylines/poi/50/255,215,0
/api/delaunay-spherical/leylines/poi/50/0,255,255
/api/voronoi/leylines/poi/50/255,215,0
/api/voronoi-spherical/leylines/poi/50/0,255,255
```

Same parameter conventions as the legacy endpoints: `width` is a buffer
distance in meters (corridor full width = twice this value); `color` accepts
RGB or RGBA. Each edge produces a corridor and a three-pixel polyline, using
the existing legacy overlay alpha of 64/255. Passing identical styles produces
identical style settings on both implementations. These are **edge meshes**,
not filled Voronoi polygons, and do not include additional POI markers.

Use `"type": "czml"` for the new catalog items:

```json
{
  "type": "czml",
  "name": "Spherical Voronoi — Leylines POIs",
  "url": "api/voronoi-spherical/leylines/poi/50/0,255,255"
}
```

#### Point selection and geometry

The DB supplies the same geometry vertices that the PostGIS implementation
uses through `ST_Collect`: points are extracted with `ST_DumpPoints`, not from
potentially different `x_coord`/`y_coord` columns. Only a supplied `group`
causes a `WHERE "group" = ...` filter. Sources need `geom`, but no `id`, `gid`,
or coordinate columns; a group column is needed only for grouped requests.
Point, MultiPoint and vertices of other geometry types can be used, for example:

```text
/api/delaunay-spherical/history/path/50/0,255,255/atlantis
```

Input must have SRID **4326**. Altitudes are ignored: calculations use lon/lat
on a **unit sphere**, not ellipsoidal WGS84 distances. Duplicate sites are
merged, including equivalent ±180° longitudes and differently labeled longitudes
at the poles. Invalid lon/lat vertices are omitted and counted. Sites are sorted
before computation so identical selections do not depend on database row order.

Delaunay uses the library's `geoDelaunay().edges`; Voronoi uses its circumcenters
and dual mesh. The latter covers the **whole sphere**, even for regional data.
For selections contained in a hemisphere, the library's Delaunay output excludes
triangles spanning more than a hemisphere; its edge count need not match the
full-sphere Voronoi mesh. Do not expect planar hull clipping or a rectangular
extent on the new endpoints.

Long edges are sampled along great-circle arcs at intervals of at most **2°**,
including both endpoints. This preserves the intended path across the dateline
and near the poles. Cesium still uses its normal WGS84/terrain rendering between
the supplied samples; this is not an ellipsoidal Voronoi algorithm.

Empty/one-site selections return an empty CZML document. Two-site Voronoi uses
an analytic bisector great circle (also for antipodal sites); a non-antipodal
two-site Delaunay selection returns its connecting arc. Great-circle-only sets
with three or more sites, ambiguous antipodal edges, and numerically unstable
diagrams return **422**, not invalid or silently truncated geometry. Some
co-circular configurations can fall into this category. Zero-length or duplicate
dual edges at repeated circumcenters are omitted and counted.

#### Limits and diagnostics

- At most **5,000 input vertices**, before deduplication. Use a smaller group or
  filtered DB view for larger sources; no automatic sampling/truncation is done.
- At most 20,000 edges and 200,000 sampled vertices per result.
- A read-only DB transaction with a 10-second SQL timeout. The DB connection is
  released before CPU work starts; no schema/extensions/data are changed.
- CPU work runs in separate worker threads: at most **two computations per Node
  process**, a 10-second computation deadline, and a configured 128 MiB V8 old
  generation limit per worker. Busy/failed/timed-out workers return **503**.
- Successful responses have the standard one-hour HTTP cache header; errors use
  `no-store`. No external reconstruction service or extra container is used.

The document packet includes `algorithm`, `surface`, `kind`, `source`, optional
`group`, `inputPointCount`, `uniquePointCount`, `invalidPointCount`,
`duplicatePointCount`, `edgeCount`, `vertexCount`, `omittedEdgeCount`, `readMs`,
`computeMs` and `elapsedMs`. `computeMs` includes worker startup/message transfer;
`elapsedMs` includes CZML construction, but neither includes browser rendering.
Each edge yields **two** CZML packets, so packet count is `1 + 2*edgeCount`.

One local comparison over the SSH tunnel with 352 `leylines.poi` sites:

| Variant                   | Edges | HTTP time | Uncompressed CZML |
| ------------------------- | ----- | --------- | ----------------- |
| PostGIS Delaunay          | 1,044 | 183 ms    | 0.84 MB           |
| Spherical Delaunay        | 1,050 | 237 ms    | 1.06 MB           |
| PostGIS Voronoi (clipped) | 1,027 | 240 ms    | 0.84 MB           |
| Spherical Voronoi         | 1,050 | 209 ms    | 0.98 MB           |

These are individual measurements, not guarantees. Different edges/counts are
expected: the old calculation is planar and clips Voronoi to a lon/lat rectangle;
the new topology is spherical. Extra great-circle samples also affect file size.

Focused tests, from `packages/terriajs-server`:

```sh
pnpm exec jasmine spec/spherical.spec.js
LEYLINES_API_TEST_CONFIG=/absolute/path/to/serverconfig.json pnpm exec jasmine spec/spherical.db.spec.js
```

### GPlates reconstruction layers

| Endpoint                           | Output  | Content                                               |
| ---------------------------------- | ------- | ----------------------------------------------------- |
| `/api/gplates/points?time=100`     | CZML    | Reconstructed `leylines.poi` points and motion paths. |
| `/api/gplates/coastlines?time=100` | CZML    | Reconstructed land/coastline polygons; no DB access.  |
| `/api/gplates?time=100`            | GeoJSON | Backward-compatible point-only endpoint.              |

All three accept `time` and optional `model` (default `ZAHIROVIC2022`).
`time` is **Ma, millions of years before present**, including decimals.
Unknown parameters and unsupported model/time combinations return 400 before
any database or external requests. Model names are case-sensitive:

| Model                                              | Time range (Ma)                                                                |
| -------------------------------------------------- | ------------------------------------------------------------------------------ |
| `ZAHIROVIC2022`                                    | 0–410                                                                          |
| `CAO2024`                                          | 0–1800                                                                         |
| `ALFONSO2024`, `CLENNETT2020`                      | 0–170                                                                          |
| `MULLER2022`, `MERDITH2021`                        | 0–1000                                                                         |
| `MULLER2019`                                       | 0–250                                                                          |
| `MULLER2016`                                       | 0–230                                                                          |
| `MATTHEWS2016_mantle_ref`, `MATTHEWS2016_pmag_ref` | 0–410                                                                          |
| `SETON2012`                                        | 0–200                                                                          |
| `GOLONKA`                                          | 0–550                                                                          |
| `PALEOMAP`                                         | 0–1100                                                                         |
| `TorsvikCocks2017`                                 | 0–540                                                                          |
| `RODINIA`                                          | 540–1100; points require `paths=false` because the model does not cover today. |

Ranges follow the [published model descriptions](https://gwsdoc.gplates.org/models).
Availability and reconstruction details depend on the upstream deployment.

#### CZML points and motion paths

```text
/api/gplates/points?time=100&model=ZAHIROVIC2022&color=E6E400
/api/gplates/points?time=500&model=MULLER2022&paths=false
/api/gplates/coastlines?time=100&model=ZAHIROVIC2022&color=74B3A3
```

Both CZML endpoints accept `color` as a six-digit RGB hex value without `#`.
Points default to `E6E400` and use the same white-filled, colored-outline
vector-point style as `/api/interfaithMary/interfaithmary/sites/E6E400`, via
the existing `createPoint` helper, with distance scaling and ground clamping.
Point popups use the existing Leylines feature-info renderer. Original heights
are not used at reconstructed positions.

For points, `paths=true` is the default; `paths=false` disables paths.
Paths are static, ground-clamped CZML polylines from **today to the requested
time**, not Cesium clock animation. Only POIs reconstructed successfully at the
target time are considered. No path is drawn at time zero. If the assigned
feature is not valid throughout the full 0..time interval, its point is retained
but its path is omitted and counted in `skippedPathCount`.

The upstream feature collection supplies the model-specific plate IDs and
validity periods. Motion-path requests group points by plate, at most 32 seeds
per GET and three concurrent requests. POI association is checked against the
present-day endpoint, and the final endpoint against the reconstructed point;
mismatches fail the request, never silently reassign paths. The old-to-new
upstream path order is reversed. At most ~101 time samples are used per path,
with roughly 5 Ma spacing for short intervals and coarser spacing for long ones.
The exact target time is included. Below 0.1 Ma only source and target are used,
avoiding the upstream service's `max+0.1` sampling behavior. No age interval is
extrapolated beyond the requested target.

Stable entity IDs are `gplates-poi-<id>` and `gplates-poi-<id>-path`.
The document packet includes point counts, `pathCount`, `skippedPathCount`,
`pathsRequested` and `elapsedMs` (generation time, not browser rendering time).
Point properties include the source coordinates, `plateId`, `timeMa`, `model`
and `validTime` (encoded as a CZML array property).

#### CZML coastlines

Coastlines use the existing `createPolygon` helper, not database `createArea`
queries. GeoJSON Polygon and MultiPolygon parts become separate ground polygons;
interior rings are preserved as CZML `holes`. GPlates is requested to wrap/split
at the antimeridian. No extrusion or explicit height is set. Fill alpha is
204/255 (80% opacity, 20% transparency) with a solid outline; default color is `74B3A3`.

The document packet reports `polygonCount`, `vertexCount`, `timeMa`, `model`
and `elapsedMs`. Limits are 32 MiB upstream data, 20,000 input features and
1,000,000 vertices. Unsupported/malformed geometries fail the whole layer.

Representative measurements on 2026-11-30, using the public service,
`ZAHIROVIC2022`, `time=100`, and 352 input POIs (320 reconstructable):

| Layer                    | Generation time | Uncompressed CZML | Upstream requests |
| ------------------------ | --------------- | ----------------- | ----------------- |
| Points, no paths         | 2.1 s           | 0.49 MB           | 1                 |
| Points and 320 paths     | 8.3 s           | 0.94 MB           | 62                |
| 1,883 coastline polygons | 4.0 s           | 1.69 MB           | 1                 |

These are individual measurements, not guarantees; network latency, model,
time and service load affect them. They exclude browser rendering. Motion paths
are the main latency driver and the first candidate for a self-hosted backend
if faster interactive updates are needed.

Example catalog items (use matching model/time for both layers):

```json
[
  {
    "type": "czml",
    "name": "Leylines POIs and paths — 100 Ma",
    "url": "api/gplates/points?time=100&model=ZAHIROVIC2022&color=E6E400"
  },
  {
    "type": "czml",
    "name": "Coastlines — 100 Ma",
    "url": "api/gplates/coastlines?time=100&model=ZAHIROVIC2022"
  }
]
```

#### Backward-compatible GeoJSON points

`GET /api/gplates?time=100` reads present-day points from **`leylines.poi`**,
reconstructs their tectonic locations through the public
[GPlates reconstruct-points service](https://gwsdoc.gplates.org/reconstruction/reconstruct-points),
and returns a GeoJSON `FeatureCollection` (`application/geo+json`).

```text
/api/gplates?time=0
/api/gplates?time=0.01
/api/gplates?time=100
```

This endpoint accepts `time` and `model`, but no styles or paths. With no model
parameter, its original output remains unchanged. `time=0.01` means 10,000 years
before present. The default model is explicitly `ZAHIROVIC2022`, not an implicit
upstream default that may change later.

Each GeoJSON feature retains its database `id`, `name` and `description`.
`geometry.coordinates` contains the reconstructed **`[longitude, latitude]`**.
Properties also include `sourceLongitude`, `sourceLatitude`, `timeMa` and
`model`. Heights are not reconstructed or copied to the paleo-position.
This reconstructs geographic locations, **not the existence or age of the
POIs themselves**. Present-day descriptions still describe the original POIs.

The collection has a `metadata` foreign member:

```json
{
  "source": "leylines.poi",
  "timeMa": 100,
  "model": "ZAHIROVIC2022",
  "inputCount": 352,
  "returnedCount": 320,
  "invalidSourceCount": 0,
  "unreconstructedCount": 32
}
```

Counts above are an example, not fixed expectations. Invalid present-day
coordinates and points unavailable at the requested time are omitted and
counted separately. Requests include `return_null_points` so missing positions
cannot shift the association between POI IDs and reconstructed points. Invalid
or mismatched service responses fail the whole request rather than returning
misidentified or partial features. GPlates currently rounds results to four
decimal places, including at time zero.

#### Service configuration, limits and tests

**External data transfer:** coordinate lists, time, model and reconstruction
flags are sent by POST; motion-path GETs also include seed coordinates and plate
IDs. POI names, database IDs, descriptions and database credentials are never
sent to the reconstruction service. Default backend: `https://gws.gplates.org`.
This requires outbound HTTPS and is not an offline service.

For a future self-hosted deployment, set the **server environment variable**:

```sh
GPLATES_SERVICE_URL=https://gplates.leylines.net/
```

The base must expose the same `reconstruct/reconstruct_points/`,
`reconstruct/motion_path/` and `reconstruct/coastlines/` paths. HTTP is also
allowed for a trusted internal Docker network. Service URLs are operator-only;
API requests cannot choose a host. Redirects are rejected. No Docker container
or DNS configuration is created by this change.

The endpoint uses the same private `pgUser`, `pgPass`, `pgHost`, `pgPort` and
`pgDatabase` settings as the existing Leylines API. Database access is read-only,
with a 10-second SQL timeout, and the connection is released before contacting
GPlates. No DB extensions or schema changes are required.

Limits: 5,000 input rows (oversized tables return 422, never silent truncation),
500 points per sequential POST, 20 seconds per external request and 60 seconds
across external requests (including paths), with a 1 MiB point-response limit
per batch and 4 MiB per motion-path response. At most 128 motion-path requests
are allowed per layer; use `paths=false` for larger workloads. Success is
cached publicly for one hour using HTTP cache headers; errors use `no-store`.
Error statuses: 400 invalid parameters, 422 oversized input, 502 failed/invalid
GPlates response, 504 GPlates timeout, 503 SQL timeout, 500 other DB errors.

Example Terria catalog item:

```json
{
  "type": "geojson",
  "name": "Leylines POIs — 100 Ma",
  "url": "api/gplates?time=100"
}
```

Focused tests, from `packages/terriajs-server`:

```sh
pnpm exec jasmine spec/gplates.spec.js spec/gplatesCzml.spec.js
# Optional public-service smoke tests using only the two documented sample
# coordinates, without a DB tunnel or any private POI data:
GPLATES_SERVICE_TESTS=1 pnpm exec jasmine spec/gplates.service.spec.js
# Explicit opt-in: reads a private config, uses localhost:5432, and SENDS
# leylines.poi COORDINATES TO THE CONFIGURED GPLATES SERVICE (at 0 and 100 Ma,
# including motion paths and coastlines).
GPLATES_TEST_CONFIG=/absolute/path/to/serverconfig.json pnpm exec jasmine spec/gplates.db.spec.js
```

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
artifacts. Ground rendering requires Cesium ground-primitive
support in the browser.

Generated `/api/createGrid/.../lines` corridors also deliberately omit height
and extrusion so Cesium uses ground rendering. Their center polylines remain
clamped as before. This avoids fills disappearing under the ellipsoid/terrain
while zooming; widths, colors, model coordinates and KML exports are unchanged.
The separate legacy line/Delaunay/Voronoi buffer helper keeps its existing height
behavior. Ground rendering requires browser ground-primitive support.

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
