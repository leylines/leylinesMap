# Leylines API review — 2026-11-30

## Scope

Reviewed all **25 routes** registered in `lib/api.js` at the time, their legacy handlers,
PostGIS helpers, CZML/KML generation, and the H3/GPlates integrations. This is
not an audit of TerriaJS-Server's separate proxy/share/feedback services or of
database write permissions. Existing catalog URLs and successful response
formats are retained; this is not a REST API redesign.

The two subsequently added `*-spherical` comparison routes are documented in
the README and covered separately by `spec/spherical*.spec.js`.

## Corrected defects

- **Router isolation:** each `initRoutes()` now owns its router and pool instead
  of appending routes to a shared global router. Tests/servers no longer
  accidentally execute another instance's handler/pool. A supplied pool is
  supported for integration tests.
- **Parameter/error handling:** legacy widths must be positive finite numbers;
  (maximum 1,000,000 to avoid overflow); RGB/RGBA channels and grid coordinates/types/POI flags are validated before
  DB access. Existing `diamond`/`platonic` grid forms and RGB URLs remain valid.
  Error responses are JSON and `no-store`, including errors caught by handlers
  and malformed URL encoding. Missing sources return 404, unsupported table
  columns/filters 400, DB unavailability/timeouts 503, unexpected failures 500.
  Internal SQL details are not returned, even in development mode.
- **SQL quoting:** Delaunay, Voronoi, line export and the old line helper no
  longer quote an already-qualified `"schema"."table"` as one identifier. Arrow
  quoting was corrected in the preceding change. Values remain bound params.
- **Lines and matching POIs:** geometry is read as GeoJSON rather than stripping
  WKT characters (which corrupts scientific notation and multipart/Z data).
  Rendering/export preserves separate parts and direction. Generic line queries
  do not require an `id` column or an unused `type` column; `gid` is supported.
  Optional type filters use the same semantics in render/export/POI queries.
  Nearby POIs are selected against the **requested** line table, not always
  `leylines.lines`. POI names are no longer overwritten with undefined `site`.
- **Voronoi bounds:** PostGIS' default expanded envelope produced coordinates
  beyond ±180/±90 (observed extent approximately ±526°/±428° for `leylines.poi`).
  The resulting lines are now clipped to the WGS84 coordinate rectangle before
  being emitted. The underlying algorithm remains planar; see below.
- **Points:** CZML IDs are strings, zero/absent heights are numeric zero, and
  absent/numeric names do not crash popups. Point sources with `gid` or only
  Point geometry can supply IDs/coordinates without separate x/y columns.
  Invalid point coordinates are skipped rather than emitted as null/NaN.
  The point export shares the same coordinate normalization. Unreachable
  importance-fading branches now apply their intended thresholds.
- **CZML helpers:** entity-reference polylines no longer call CommonJS `exports`
  from an ES module or put entity references into a degree-coordinate array.
  Multipart area geometry and polygon holes are preserved. RGB vector-point
  colors have a safe fallback instead of NaN channels.
- **KML:** XML names/text/attributes are escaped; CDATA terminators are split
  safely and forbidden XML 1.0 control characters removed. Style IDs are unique
  XML names with resolvable normal/highlight references; RGBA produces the
  required eight-digit AABBGGRR value, not ten digits. Downloaded point icons
  reference the public site instead of the developer's localhost.
- **Popups:** scalar metadata and URL attributes are escaped, unsafe link/image
  protocols rejected, and already-qualified custodian URLs are not prefixed
  twice. Intentionally rich HTML descriptions are retained, not converted to
  plain text.
- **Connections:** API-owned pools have a 10-second acquisition/connection and
  30-second SQL timeout. Existing H3/GPlates transaction-local limits remain.
  Area-query construction is covered by `finally`. H3 connections are discarded
  if rollback fails rather than returned to the pool in a bad state.

## Deliberately unchanged semantics

- Legacy `/line`, `/delaunay` and `/voronoi` width is a buffer distance in meters
  (corridor full width = twice that value). `/arrow` width is in **pixels**;
  `/h3/grid` width is full corridor width in meters. Unifying those units would
  break existing catalogs and requires a separately agreed API change.
- Legacy corridor alpha remains 64/255 as before; Arrow/H3/GPlates use their
  existing endpoint-specific style rules. RGB values gain an opaque alpha where
  required by CZML/KML; no global restyling of grid buffers was attempted.
- Delaunay/Voronoi use PostGIS' **planar lon/lat** operations. Bounding coordinates
  does not turn them into spherical tessellations or resolve antimeridian
  neighborhood effects. A spherical implementation would be a separate feature.
- Schema allowlisting and identifier validation are not table-level access
  control. Production still requires a genuinely read-only, least-privilege DB
  user. Existing rich descriptions remain trusted content and require the
  client's HTML sanitization; this is not a complete stored-content security
  audit. No authentication or database grants were changed.
- Legacy large point layers still return all selected valid points. Pagination,
  clipping, server-side result caching and external-service rate limiting need
  explicit product/performance decisions rather than silent truncation.

## Catalog/model findings requiring generator/source decisions

Read-only inspection found 2,499 API URL values and 53 distinct grid
category/solid/type combinations in the current catalogs/init files. These
externally managed/generated files were **not edited**.

1. Eight point-layer entries in `catalog-uvgGrids.json` and
   `catalog-experimentalGrids.json` end in
   `.../beckerhagens/points/lines`, although their names say “Points” and the
   model has no line definitions. Their intended point URL should end in
   **`.../beckerhagens/points/points`**. Check their generated download links too.
2. “United States Capitol” in both `init/leylines.json` and
   `init/leylines-stripped.json` uses
   `.../0.0/platonic/diamond/octahedron/lines`. `diamond` is not a model category;
   the likely intended order is
   **`.../0.0/diamond/platonic/octahedron/lines`** (form/category).
3. `leylines-solids.gravitywells.points` has only a name and a commented-out
   coordinate array. It cannot generate a grid until the intended points are
   supplied. No mathematical model was guessed or silently aliased.

Invalid/incomplete grid definitions now return an uncached 404 in both display
and export rather than a runtime 500. The API does not silently reinterpret
incorrect catalog URLs.

## Verification

Results during this review: **216** local API/HTTP regression specs, **30**
read-only legacy/H3 database specs, **3** public GPlates smoke specs, and **9**
solids/math tests passed. Separately, the installed Cesium decoder accepted
**16** representative live CZML layers, and Python's strict XML parser accepted
**6** KML documents (five live exports and a special-character/CDATA fixture).
The full proxy/share/S3 integration suite was not part of this review.

- `spec/leylines-api.spec.js`: route-family regression tests, pool isolation,
  validation/status/cache behavior, spatial SQL, geometry parts/holes, KML
  references/escaping, and CZML output helpers.
- `spec/leylines-api.db.spec.js`: opt-in **read-only** tests of point-source
  families, lines/arrows, areas, Delaunay/Voronoi, grids and KML exports against
  the private database. The suite uses a session read-only setting and never
  calls external GPlates services.
- Existing Arrow, H3, GPlates and relevant HTTP-security regressions are retained.
  GPlates public-service smoke tests use only its two documented sample points,
  not private POIs. Model/time combinations were not exhaustively requested.

From `packages/terriajs-server`:

```sh
pnpm exec jasmine spec/leylines-api.spec.js spec/arrow.spec.js spec/h3Grid.spec.js spec/gplates.spec.js spec/gplatesCzml.spec.js
LEYLINES_API_TEST_CONFIG=/absolute/path/to/serverconfig.json pnpm exec jasmine spec/leylines-api.db.spec.js
```

As with the existing live tests, DB credentials come from the private JSON5
configuration, but tests connect only to the user's `localhost:5432` tunnel.
