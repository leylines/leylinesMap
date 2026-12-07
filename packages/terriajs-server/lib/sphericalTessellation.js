import { Worker } from "node:worker_threads";
import { escapeIdentifier } from "pg";
import { ApiError, lineStyle } from "./apiValidation.js";
import {
  prepareSphericalSites,
  SPHERICAL_LIMITS
} from "./sphericalGeometry.js";
import { createHeader } from "./createCzml.js";
import { createGisCorridor } from "./createGeometry.js";

let activeWorkers = 0;

async function loadSites(pool, { schema, table, group }) {
  const client = await pool.connect();
  let releaseError;
  try {
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = '10000ms'");
    const qualified = `${escapeIdentifier(schema)}.${escapeIdentifier(table)}`;
    const grouped = group !== undefined;
    // Match PostGIS ST_Collect's input vertices, including multipart geometry.
    // Do not assume id, x/y, or a group column when no group was requested.
    const { rows } = await client.query({
      text: `SELECT ST_X(vertex.geom) AS longitude, ST_Y(vertex.geom) AS latitude,
        ST_SRID(vertex.geom) AS srid FROM ${qualified} source
        CROSS JOIN LATERAL ST_DumpPoints(source.geom) vertex
        ${grouped ? 'WHERE source."group" = $1' : ""}
        LIMIT $${grouped ? 2 : 1}`,
      values: grouped
        ? [group, SPHERICAL_LIMITS.inputPoints + 1]
        : [SPHERICAL_LIMITS.inputPoints + 1]
    });
    if (rows.length > SPHERICAL_LIMITS.inputPoints) {
      throw new ApiError(
        `At most ${SPHERICAL_LIMITS.inputPoints} input vertices are supported; select a smaller group`,
        422
      );
    }
    await client.query("COMMIT");
    return rows;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      releaseError = rollbackError;
    }
    throw error;
  } finally {
    client.release(releaseError);
  }
}

export function runSphericalWorker(points, kind) {
  if (activeWorkers >= SPHERICAL_LIMITS.workers) {
    throw new ApiError("Spherical workers are busy; retry shortly", 503);
  }
  activeWorkers++;
  return new Promise((resolve, reject) => {
    let settled = false,
      worker;
    const finish = (error, result) => {
      if (settled) {
        return;
      }
      settled = true;
      activeWorkers--;
      clearTimeout(timer);
      if (error) {
        worker?.terminate().catch(() => {});
        reject(error);
      } else {
        resolve(result);
      }
    };
    const timer = setTimeout(
      () => finish(new ApiError("Spherical computation timed out", 503)),
      SPHERICAL_LIMITS.timeoutMs
    );
    try {
      worker = new Worker(new URL("./sphericalWorker.js", import.meta.url), {
        workerData: { points, kind },
        resourceLimits: { maxOldGenerationSizeMb: 128 },
        execArgv: process.execArgv.filter(
          (arg, index, args) =>
            !arg.startsWith("--input-type") &&
            args[index - 1] !== "--input-type"
        )
      });
      worker.once("message", (message) =>
        message.error
          ? finish(new ApiError(message.error, message.status))
          : finish(null, message.result)
      );
      worker.once("error", () =>
        finish(new ApiError("Spherical worker unavailable", 503))
      );
      worker.once("exit", () => {
        if (!settled) {
          finish(new ApiError("Spherical worker exited without a result", 503));
        }
      });
    } catch {
      finish(new ApiError("Unable to start spherical worker", 503));
    }
  });
}

export async function getSphericalTessellation(pool, params, kind) {
  const start = performance.now();
  const style = lineStyle(params);
  const rows = await loadSites(pool, params);
  const { points, invalidPointCount, duplicatePointCount } =
    prepareSphericalSites(rows);
  const readMs = Math.round(performance.now() - start);
  // The DB connection is already released while the CPU worker is running.
  const result =
    points.length < 2
      ? { edges: [], vertexCount: 0, omittedEdgeCount: 0 }
      : await runSphericalWorker(points, kind);
  const packets = createHeader();
  packets[0].name = `Spherical ${kind} — ${params.schema}.${params.table}`;
  packets[0].properties = {
    algorithm: "d3-geo-voronoi",
    surface: "sphere",
    kind,
    source: `${params.schema}.${params.table}`,
    ...(params.group === undefined ? {} : { group: params.group }),
    inputPointCount: rows.length,
    uniquePointCount: points.length,
    invalidPointCount,
    duplicatePointCount,
    edgeCount: result.edges.length,
    vertexCount: result.vertexCount,
    omittedEdgeCount: result.omittedEdgeCount,
    arcStepDegrees: SPHERICAL_LIMITS.arcStepDegrees,
    readMs,
    computeMs: Math.round(performance.now() - start) - readMs
  };
  result.edges.forEach((positions, index) => {
    createGisCorridor(
      packets,
      `${kind}-spherical-${index}`,
      positions,
      `Spherical ${kind} edge ${index + 1}`,
      "Computed on the unit sphere with d3-geo-voronoi",
      style.distance,
      style.color
    );
  });
  packets[0].properties.elapsedMs = Math.round(performance.now() - start);
  return packets;
}

export async function createSphericalDelaunay(req, res, pool) {
  return res.json(await getSphericalTessellation(pool, req.params, "delaunay"));
}

export async function createSphericalVoronoi(req, res, pool) {
  return res.json(await getSphericalTessellation(pool, req.params, "voronoi"));
}
