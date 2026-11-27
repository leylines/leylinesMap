import assert from "node:assert/strict";
import { test } from "node:test";
import * as solids from "../index.js";

const rotate = solids.rotateGeographicPoints;
const close = (actual, expected, tolerance = 1e-10) =>
  assert.ok(
    Math.abs(actual - expected) < tolerance,
    `${actual} != ${expected}`
  );
const vector = ([lon, lat]) => {
  lon *= Math.PI / 180;
  lat *= Math.PI / 180;
  return [
    Math.cos(lat) * Math.cos(lon),
    Math.cos(lat) * Math.sin(lon),
    Math.sin(lat)
  ];
};
const sameLocation = (a, b) =>
  vector(a).forEach((value, i) => close(value, vector(b)[i]));

test("default rotation preserves coordinates exactly, including poles and dateline", () => {
  const points = [
    [180, 90, 50],
    [-180, -90],
    [9, 48, "id"]
  ];
  const before = structuredClone(points);
  const result = rotate(points);
  assert.deepEqual(result, points);
  assert.deepEqual(points, before);
  assert.notEqual(result, points);
  assert.notEqual(result[0], points[0]);
});

test("maps source anchor to target and preserves metadata", () => {
  const [result] = rotate([[12, 48, 123, "edge"]], {
    sourceLatitude: 48,
    sourceLongitude: 12,
    targetLatitude: -35,
    targetLongitude: 170,
    bearing: 25
  });
  sameLocation(result, [170, -35]);
  assert.deepEqual(result.slice(2), [123, "edge"]);
});

test("positive bearing is clockwise from north", () => {
  sameLocation(rotate([[0, 10]], { bearing: 90 })[0], [10, 0]);
  sameLocation(rotate([[0, 10]], { bearing: -90 })[0], [-10, 0]);
});

test("inverse rotation restores points and pairwise angular distances", () => {
  const points = [
    [179.9, 45],
    [-179.9, -80],
    [0, 90],
    [0, -90],
    [9, 48]
  ];
  const options = {
    sourceLatitude: 25,
    sourceLongitude: -80,
    targetLatitude: -50,
    targetLongitude: 160,
    bearing: 123
  };
  const before = structuredClone(points);
  const result = rotate(points, options);
  const inverse = rotate(result, {
    sourceLatitude: options.targetLatitude,
    sourceLongitude: options.targetLongitude,
    targetLatitude: options.sourceLatitude,
    targetLongitude: options.sourceLongitude,
    bearing: -options.bearing
  });
  inverse.forEach((point, i) => sameLocation(point, points[i]));
  for (let i = 1; i < points.length; i++) {
    const dot = (a, b) =>
      vector(a).reduce((sum, v, j) => sum + v * vector(b)[j], 0);
    close(dot(points[0], points[i]), dot(result[0], result[i]));
  }
  assert.deepEqual(points, before);
});

test("handles polar anchors, antimeridian and full rotations", () => {
  sameLocation(
    rotate([[0, 0]], { targetLatitude: 90, targetLongitude: 180 })[0],
    [180, 90]
  );
  sameLocation(
    rotate([[0, -90]], { sourceLatitude: -90, targetLongitude: -180 })[0],
    [-180, 0]
  );
  const points = [[-179, 2]];
  assert.deepEqual(rotate(points, { bearing: 720 }), points);
  const [point] = rotate(points, { targetLongitude: 10 });
  close(point[0], -169);
});

test("rejects invalid coordinates and options", () => {
  for (const point of [
    [NaN, 0],
    [0, Infinity],
    [181, 0],
    [0, -91],
    ["9", 48],
    [0]
  ]) {
    assert.throws(() => rotate([point]));
  }
  for (const options of [
    { bearing: Infinity },
    { targetLatitude: 91 },
    { sourceLongitude: -181 }
  ]) {
    assert.throws(() => rotate([], options));
  }
  assert.throws(() => rotate(null));
});

test("legacy getPoints format and orientation stay unchanged", () => {
  const shape = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1]
  ];
  const before = structuredClone(shape);
  const result = solids.getPoints(0, 0, 0, "standard", shape);
  assert.deepEqual(result, [
    [0, 0, 0, 1],
    [1, 90, 0, 2],
    [2, 0, 90, 3]
  ]);
  assert.deepEqual(shape, before);
});

test("new models and legacy catalog names are exported", () => {
  for (const name of [
    "chamferedDodecahedron",
    "truncatedPentakisDodecahedron",
    "truncatedPentakisIcosidodecahedron",
    "dualGeodesicIcosahedronPattern1",
    "dualGeodesicIcosahedronPattern10"
  ])
    assert.ok(solids.dualGeodesic[name]?.points.length);
  assert.ok(solids.geodesicIcosahedra.pentakisSnubDodecahedron?.points.length);
  assert.ok(
    solids.geodesicIcosahedra.geodesicIcosahedronPattern5?.points.length
  );
});
