import { createHeader, createCorridor } from "./createCzml.js";
import { rotateGeographicPoints } from "leylines-solids";

const transformationBounds = {
  sourceLatitude: 90,
  sourceLongitude: 180,
  targetLatitude: 90,
  targetLongitude: 180,
  bearing: 360
};

export const H3_LIMITS = Object.freeze({
  globalResolution: 2,
  diskRadius: 44,
  cells: 6000,
  edges: 36000,
  timeoutMs: 10000
});

class RequestError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function number(value, name, min, max, integer = false) {
  if (typeof value !== "string" || !value.trim()) {
    throw new RequestError(`${name} must be a number`);
  }
  const parsed = Number(value);
  if (
    !Number.isFinite(parsed) ||
    parsed < min ||
    parsed > max ||
    (integer && !Number.isInteger(parsed))
  ) {
    throw new RequestError(
      `${name} must be ${integer ? "an integer" : "a number"} between ${min} and ${max}`
    );
  }
  return parsed;
}

export function parseH3Options(query) {
  const allowed = new Set([
    "scope",
    "resolution",
    "lat",
    "lon",
    "k",
    "width",
    "color",
    ...Object.keys(transformationBounds)
  ]);
  for (const key of Object.keys(query)) {
    if (!allowed.has(key)) throw new RequestError(`Unknown parameter: ${key}`);
  }
  const scope = query.scope ?? "global";
  if (scope !== "global" && scope !== "disk") {
    throw new RequestError("scope must be global or disk");
  }
  const resolution = number(query.resolution, "resolution", 0, 15, true);
  const width = number(query.width ?? "1000", "width", 0.1, 100000);
  const colorString = query.color ?? "0,255,255,64";
  if (
    typeof colorString !== "string" ||
    !/^\d{1,3},\d{1,3},\d{1,3},\d{1,3}$/.test(colorString)
  ) {
    throw new RequestError(
      "color must be R,G,B,A with integer channels between 0 and 255"
    );
  }
  const color = colorString
    .split(",")
    .map((channel) => number(channel, "color channel", 0, 255, true));
  // Only attach transformation metadata when requested, keeping legacy output
  // unchanged. All five parameters default to zero (the identity rotation).
  const transformation = Object.keys(transformationBounds).some(
    (key) => query[key] !== undefined
  )
    ? Object.fromEntries(
        Object.entries(transformationBounds).map(([key, bound]) => [
          key,
          number(query[key] ?? "0", key, -bound, bound)
        ])
      )
    : undefined;
  const transformOptions = transformation ? { transformation } : {};
  if (scope === "global") {
    if (["lat", "lon", "k"].some((key) => query[key] !== undefined)) {
      throw new RequestError(
        "lat, lon and k are only supported with scope=disk"
      );
    }
    if (resolution > H3_LIMITS.globalResolution) {
      throw new RequestError(
        "Global grids support resolution 0–2; use scope=disk for higher resolutions",
        422
      );
    }
    return { scope, resolution, width, color, ...transformOptions };
  }
  return {
    scope,
    resolution,
    width,
    color,
    ...transformOptions,
    lat: number(query.lat, "lat", -90, 90),
    lon: number(query.lon, "lon", -180, 180),
    k: number(query.k ?? "5", "k", 0, H3_LIMITS.diskRadius, true)
  };
}

// Core h3 (not h3_postgis) returns a PostgreSQL polygon in (lat, lng) order.
// Keep all vertices: an H3 edge can cross an icosahedron face and have >2 points.
export function boundaryPositions(boundary) {
  if (typeof boundary !== "string") throw new Error("Invalid H3 boundary");
  const numeric = "(-?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)";
  const pair = new RegExp(`\\(${numeric},${numeric}\\)`, "g");
  const matches = [...boundary.matchAll(pair)];
  if (
    matches.length < 2 ||
    `(${matches.map((m) => m[0]).join(",")})` !== boundary
  ) {
    throw new Error("Invalid H3 boundary");
  }
  return matches.flatMap(([, latitude, longitude]) => {
    const lat = Number(latitude),
      lon = Number(longitude);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      Math.abs(lat) > 90 ||
      Math.abs(lon) > 180
    ) {
      throw new Error("H3 boundary outside coordinate bounds");
    }
    return [lon, lat, 0];
  });
}

function gridQuery(options) {
  // Both SQL fragments are fixed; all request values are bound parameters.
  const cells =
    options.scope === "global"
      ? `SELECT child AS cell FROM h3_get_res_0_cells() base
       CROSS JOIN LATERAL h3_cell_to_children(base, $1::integer) child`
      : `SELECT cell FROM h3_grid_disk(
         h3_latlng_to_cell(point($2::double precision, $3::double precision), $1::integer),
         $4::integer) cell`;
  return {
    text: `WITH cells AS MATERIALIZED (${cells}),
      candidates AS (
        SELECT edge,
          LEAST(cell::text, h3_get_directed_edge_destination(edge)::text) AS first_cell,
          GREATEST(cell::text, h3_get_directed_edge_destination(edge)::text) AS second_cell
        FROM cells CROSS JOIN LATERAL h3_origin_to_directed_edges(cell) edge
      ),
      edges AS (
        SELECT DISTINCT ON (first_cell, second_cell) first_cell, second_cell, edge
        FROM candidates ORDER BY first_cell, second_cell, edge::text
      )
      SELECT first_cell || '-' || second_cell AS id,
        h3_directed_edge_to_boundary(edge)::text AS boundary,
        (SELECT count(*)::integer FROM cells) AS cell_count
      FROM edges ORDER BY first_cell, second_cell LIMIT ${H3_LIMITS.edges + 1}`,
    values:
      options.scope === "global"
        ? [options.resolution]
        : [options.resolution, options.lat, options.lon, options.k]
  };
}

export async function getH3Grid(pool, options) {
  const client = await pool.connect();
  let releaseError;
  try {
    await client.query("BEGIN READ ONLY");
    await client.query(
      `SET LOCAL statement_timeout = '${H3_LIMITS.timeoutMs}ms'`
    );
    const { rows } = await client.query(gridQuery(options));
    if (
      rows.length > H3_LIMITS.edges ||
      rows.some((row) => row.cell_count > H3_LIMITS.cells)
    ) {
      throw new RequestError("Grid exceeds the cell or edge limit", 422);
    }
    const packets = createHeader();
    packets[0].name = `H3 ${options.scope} grid (resolution ${options.resolution})`;
    packets[0].properties = {
      h3Resolution: options.resolution,
      scope: options.scope,
      cellCount: rows[0]?.cell_count ?? 0,
      edgeCount: rows.length
    };
    if (options.transformation) {
      // The IDs still refer to the untransformed source H3 cells, not the
      // geographic footprint of the rotated geometry.
      packets[0].properties.transformation = options.transformation;
      packets[0].properties.h3IndexSpace = "source";
    }
    for (const row of rows) {
      let positions = boundaryPositions(row.boundary);
      if (options.transformation) {
        const points = [];
        for (let i = 0; i < positions.length; i += 3) {
          points.push(positions.slice(i, i + 3));
        }
        positions = rotateGeographicPoints(
          points,
          options.transformation
        ).flat();
      }
      createCorridor(
        `h3-${row.id}`,
        `H3 edge ${row.id}`,
        "",
        options.width,
        options.color,
        positions,
        packets,
        { clampToGround: true }
      );
    }
    await client.query("COMMIT");
    return packets;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      releaseError = rollbackError;
      /* Preserve original error. */
    }
    throw error;
  } finally {
    client.release(releaseError);
  }
}

export async function createH3Grid(req, res, pool) {
  try {
    const options = parseH3Options(req.query);
    const packets = await getH3Grid(pool, options);
    res.set("Cache-Control", "public, max-age=3600");
    return res.json(packets);
  } catch (error) {
    res.set("Cache-Control", "no-store");
    if (error instanceof RequestError) {
      return res.status(error.status).json({ error: error.message });
    }
    if (error.code === "57014") {
      return res
        .status(503)
        .json({ error: "H3 grid query timed out; request a smaller grid" });
    }
    if (["42883", "42704", "3F000"].includes(error.code)) {
      return res.status(503).json({
        error:
          "Required H3 v4 functions are unavailable in the database search path"
      });
    }
    console.error("H3 grid error:", error);
    return res.status(500).json({ error: "Unable to create H3 grid" });
  }
}
