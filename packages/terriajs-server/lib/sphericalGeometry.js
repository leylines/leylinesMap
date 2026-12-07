import { geoDelaunay } from "d3-geo-voronoi";
import { ApiError } from "./apiValidation.js";

export const SPHERICAL_LIMITS = Object.freeze({
  inputPoints: 5000,
  edges: 20000,
  vertices: 200000,
  arcStepDegrees: 2,
  timeoutMs: 10000,
  workers: 2
});

const radians = Math.PI / 180;
const degrees = 180 / Math.PI;
const epsilon = 1e-12;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0]
];
const norm = (v) => Math.hypot(...v);
const vector = ([lon, lat]) => [
  Math.cos(lat * radians) * Math.cos(lon * radians),
  Math.cos(lat * radians) * Math.sin(lon * radians),
  Math.sin(lat * radians)
];

function twoSiteVoronoi(points) {
  // The bisector is an exact great circle, including for antipodal sites.
  // Avoid the library's small-n polar rounding/singular midpoint cases.
  const a = vector(points[0]),
    b = vector(points[1]);
  const difference = a.map((value, i) => value - b[i]),
    length = norm(difference);
  if (length < epsilon) {
    throw new ApiError(
      "Spherical sites are numerically indistinguishable",
      422
    );
  }
  const normal = difference.map((value) => value / length);
  const axis = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1]
  ].sort(
    (left, right) => Math.abs(dot(normal, left)) - Math.abs(dot(normal, right))
  )[0];
  const u = cross(normal, axis),
    size = norm(u);
  const first = u.map((value) => value / size),
    second = cross(normal, first);
  const centers = [
    first,
    second,
    first.map((v) => -v),
    second.map((v) => -v)
  ].map(([x, y, z]) => [
    Math.atan2(y, x) * degrees,
    Math.atan2(z, Math.hypot(x, y)) * degrees
  ]);
  return {
    centers,
    mesh: [
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 0]
    ]
  };
}

function canonical(point) {
  if (
    !Array.isArray(point) ||
    !Number.isFinite(point[0]) ||
    !Number.isFinite(point[1]) ||
    Math.abs(point[0]) > 180 ||
    Math.abs(point[1]) > 90
  ) {
    throw new ApiError("Invalid spherical coordinates", 422);
  }
  const lat = point[1] === 0 ? 0 : point[1];
  const lon =
    Math.abs(lat) === 90
      ? 0
      : point[0] === 180
        ? -180
        : point[0] === 0
          ? 0
          : point[0];
  return [lon, lat];
}

export function prepareSphericalSites(rows) {
  const unique = new Map();
  let invalidPointCount = 0,
    duplicatePointCount = 0;
  for (const row of rows) {
    if (row.srid !== 4326) {
      throw new ApiError("Spherical inputs must use EPSG:4326", 422);
    }
    let point;
    try {
      point = canonical([row.longitude, row.latitude]);
    } catch {
      invalidPointCount++;
      continue;
    }
    const key = point.join(",");
    if (unique.has(key)) {
      duplicatePointCount++;
    } else {
      unique.set(key, point);
    }
  }
  // Database row order must not affect IDs, the projection pivot or tie breaks.
  const points = [...unique.values()].sort(
    (a, b) => a[0] - b[0] || a[1] - b[1]
  );
  return { points, invalidPointCount, duplicatePointCount };
}

function checkRank(points) {
  if (points.length < 3) {
    return;
  }
  const vectors = points.map(vector);
  let normal,
    largest = epsilon;
  for (let i = 1; i < vectors.length; i++) {
    const candidate = cross(vectors[0], vectors[i]);
    const length = norm(candidate);
    if (length > largest) {
      normal = candidate.map((value) => value / length);
      largest = length;
    }
  }
  if (
    !normal ||
    !vectors.some((point) => Math.abs(dot(normal, point)) > epsilon)
  ) {
    throw new ApiError(
      "Spherical sites lie on one great circle or are numerically degenerate",
      422
    );
  }
}

function arc(a, b, angle) {
  const steps = Math.ceil(angle / (SPHERICAL_LIMITS.arcStepDegrees * radians));
  const av = vector(a),
    bv = vector(b);
  const normal = cross(av, bv),
    length = norm(normal);
  const tangent = cross(
    normal.map((value) => value / length),
    av
  );
  const positions = [a[0], a[1], 0];
  for (let i = 1; i < steps; i++) {
    const f = i / steps;
    const [x, y, z] = av.map(
      (value, j) =>
        Math.cos(f * angle) * value + Math.sin(f * angle) * tangent[j]
    );
    const p = canonical([
      Math.atan2(y, x) * degrees,
      Math.atan2(z, Math.hypot(x, y)) * degrees
    ]);
    positions.push(p[0], p[1], 0);
  }
  positions.push(b[0], b[1], 0);
  return positions;
}

export function computeSphericalEdges(points, kind) {
  if (!["delaunay", "voronoi"].includes(kind)) {
    throw new ApiError("Unknown spherical diagram type");
  }
  if (points.length > SPHERICAL_LIMITS.inputPoints) {
    throw new ApiError("Too many spherical input points", 422);
  }
  points = points.map(canonical);
  if (points.length < 2) {
    return { edges: [], vertexCount: 0, omittedEdgeCount: 0 };
  }
  checkRank(points);
  let diagram;
  try {
    diagram =
      points.length === 2 && kind === "voronoi"
        ? twoSiteVoronoi(points)
        : geoDelaunay(points);
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }
    throw new ApiError("d3-geo-voronoi cannot triangulate this point set", 422);
  }
  const nodes = kind === "delaunay" ? points : diagram.centers;
  const candidates = kind === "delaunay" ? diagram.edges : diagram.mesh;
  const edges = [],
    keys = new Set();
  let vertexCount = 0,
    omittedEdgeCount = 0;
  for (const [from, to] of candidates) {
    const a = canonical(nodes[from]),
      b = canonical(nodes[to]);
    const av = vector(a),
      bv = vector(b);
    const angle = Math.atan2(norm(cross(av, bv)), dot(av, bv));
    // Co-circular sites can create repeated circumcenters/zero-length duals.
    if (angle < epsilon) {
      omittedEdgeCount++;
      continue;
    }
    if (Math.PI - angle < 1e-10) {
      throw new ApiError(
        "Diagram contains an ambiguous antipodal edge; use a different point selection",
        422
      );
    }
    // Merge numerically identical circumcenter pairs (precision ~0.1 micrometer).
    const key = [a, b]
      .map((p) => p.map((v) => Number(v.toFixed(12))).join(","))
      .sort()
      .join(";");
    if (keys.has(key)) {
      omittedEdgeCount++;
      continue;
    }
    keys.add(key);
    vertexCount +=
      Math.ceil(angle / (SPHERICAL_LIMITS.arcStepDegrees * radians)) + 1;
    if (
      keys.size > SPHERICAL_LIMITS.edges ||
      vertexCount > SPHERICAL_LIMITS.vertices
    ) {
      throw new ApiError(
        "Spherical diagram exceeds the output size limit",
        422
      );
    }
    edges.push({ key, positions: arc(a, b, angle) });
  }
  if (!edges.length) {
    throw new ApiError("No valid spherical edges could be computed", 422);
  }
  edges.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return {
    edges: edges.map((edge) => edge.positions),
    vertexCount,
    omittedEdgeCount
  };
}
