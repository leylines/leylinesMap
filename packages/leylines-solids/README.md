# leylines-solids

Partial adaption of the solids on [Visual Polyhedra](http://dmccooey.com/polyhedra/).

## Monorepo package

The server consumes this package through `workspace:*`. No build is required.
Run tests with `pnpm --filter leylines-solids test`.

Sources were imported from the local `leylines-solids` working tree, including
the new geodesic models. Drafts and generated CZML/KML files are excluded.
Four removed models are retained from that repository's last commit for existing
catalog URLs: `chamferedDodecahedron`, `truncatedPentakisDodecahedron`,
`truncatedPentakisIcosidodecahedron`, and `pentakisSnubDodecahedron`.

## Geographic rotation

```js
import { rotateGeographicPoints } from "leylines-solids";

const rotated = rotateGeographicPoints([[9, 48, 0]], {
  sourceLatitude: 48,
  sourceLongitude: 9,
  targetLatitude: 30,
  targetLongitude: 20,
  bearing: 15
});
// The source anchor [9, 48] maps to the target anchor [20, 30].
```

Inputs and outputs are `[longitude, latitude, ...metadata]` tuples in degrees.
Coordinates must be finite and inside longitude ±180 / latitude ±90.
Extra tuple entries (e.g. height) are preserved; inputs are never mutated.
All options default to zero, giving the identity transformation. Positive
bearing rotates clockwise from north in the target anchor's tangent frame.
At a polar anchor, longitude defines that frame's orientation.
Swap source and target and negate bearing to invert the transformation.

This is a rigid rotation on a sphere, preserving angular distances, not an
ellipsoidal translation. Rotated H3 geometry no longer occupies the geographic
footprint identified by its original H3 index.

The existing `getPoints(latitude, longitude, bearing, type, shape)` API is
unchanged. It takes Cartesian model points and returns
`[index, longitude, latitude, index + 1]`; it uses the historical model
orientation and is intentionally separate from the geographic rotation API.
