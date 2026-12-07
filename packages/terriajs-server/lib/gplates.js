export const GPLATES = Object.freeze({
  endpoint: "https://gws.gplates.org/reconstruct/reconstruct_points/",
  model: "ZAHIROVIC2022",
  maxTime: 410,
  maxPoints: 5000,
  batchSize: 500,
  requestTimeoutMs: 20000,
  totalTimeoutMs: 60000,
  maxResponseBytes: 1024 * 1024
});

export class GplatesError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

// Published model ranges. Keep model names canonical (including mixed case).
export const GPLATES_MODELS = Object.freeze({
  ZAHIROVIC2022: [0, 410],
  CAO2024: [0, 1800],
  ALFONSO2024: [0, 170],
  MULLER2022: [0, 1000],
  MERDITH2021: [0, 1000],
  CLENNETT2020: [0, 170],
  MULLER2019: [0, 250],
  MULLER2016: [0, 230],
  MATTHEWS2016_mantle_ref: [0, 410],
  MATTHEWS2016_pmag_ref: [0, 410],
  SETON2012: [0, 200],
  GOLONKA: [0, 550],
  PALEOMAP: [0, 1100],
  TorsvikCocks2017: [0, 540],
  RODINIA: [540, 1100]
});

export function parseGplatesOptions(query, kind = "geojson") {
  const allowed = ["time", "model"];
  if (kind !== "geojson") {
    allowed.push("color");
  }
  if (kind === "points") {
    allowed.push("paths");
  }
  if (Object.keys(query).some((key) => !allowed.includes(key))) {
    throw new GplatesError(`Supported parameters: ${allowed.join(", ")}`, 400);
  }
  const model = query.model ?? GPLATES.model;
  if (typeof model !== "string" || !Object.hasOwn(GPLATES_MODELS, model)) {
    throw new GplatesError(
      `Unknown model. Supported models: ${Object.keys(GPLATES_MODELS).join(", ")}`,
      400
    );
  }
  const [minTime, maxTime] = GPLATES_MODELS[model];
  const value = query.time;
  if (
    typeof value !== "string" ||
    !/^\d+(?:\.\d+)?$/.test(value) ||
    !Number.isFinite(Number(value)) ||
    Number(value) < minTime ||
    Number(value) > maxTime
  ) {
    throw new GplatesError(
      `time must be a number between ${minTime} and ${maxTime} Ma for ${model}`,
      400
    );
  }
  const options = { time: Number(value), model };
  if (kind !== "geojson") {
    options.color = query.color ?? (kind === "points" ? "E6E400" : "74B3A3");
    if (
      typeof options.color !== "string" ||
      !(
        kind === "points"
          ? /^#?[0-9a-f]{6}(?:[0-9a-f]{2})?$/i
          : /^[0-9a-f]{6}$/i
      ).test(options.color)
    ) {
      throw new GplatesError(
        "color must be a supported RGB/RGBA hex value",
        400
      );
    }
    options.color = options.color.replace(/^#/, "");
  }
  if (kind === "points") {
    if (query.paths !== undefined && !["true", "false"].includes(query.paths)) {
      throw new GplatesError("paths must be true or false", 400);
    }
    options.paths = query.paths !== "false";
    if (options.paths && minTime > 0) {
      throw new GplatesError(
        `${model} does not cover the present day; use paths=false`,
        400
      );
    }
  }
  return options;
}

export function parseGplatesTime(query) {
  return parseGplatesOptions(query).time;
}

export function validCoordinates(point) {
  return (
    Array.isArray(point) &&
    point.length === 2 &&
    Number.isFinite(point[0]) &&
    Number.isFinite(point[1]) &&
    Math.abs(point[0]) <= 180 &&
    Math.abs(point[1]) <= 90
  );
}

async function loadPoi(pool) {
  const client = await pool.connect();
  let releaseError;
  try {
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = '10000ms'");
    const { rows } = await client.query({
      text: `SELECT id, name, description, importance, x_coord, y_coord
        FROM leylines.poi ORDER BY id LIMIT $1`,
      values: [GPLATES.maxPoints + 1]
    });
    if (rows.length > GPLATES.maxPoints) {
      throw new GplatesError(
        "Too many POIs; maximum is 5000 (no partial results returned)",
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
    // Never hold a DB connection while waiting for the external service.
    client.release(releaseError);
  }
}

async function readReconstruction(
  response,
  maxBytes = GPLATES.maxResponseBytes
) {
  if (!response.ok) {
    await response.body?.cancel();
    throw new GplatesError("GPlates service returned an error", 502);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > maxBytes) {
      throw new GplatesError("GPlates response exceeds the size limit", 502);
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new GplatesError("GPlates returned invalid JSON", 502);
  }
}

// Operator-configured only; no request parameter may select a service host.
export function gplatesUrl(path) {
  const base = new URL(
    process.env.GPLATES_SERVICE_URL || "https://gws.gplates.org/"
  );
  if (
    !["http:", "https:"].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash
  ) {
    throw new Error("Invalid GPLATES_SERVICE_URL");
  }
  if (!base.pathname.endsWith("/")) {
    base.pathname += "/";
  }
  return new URL(path, base).toString();
}

export async function requestGplates(
  path,
  init,
  signal,
  fetcher = globalThis.fetch,
  maxBytes = GPLATES.maxResponseBytes
) {
  try {
    const response = await fetcher(gplatesUrl(path), {
      ...init,
      redirect: "error",
      signal: AbortSignal.any([
        signal,
        AbortSignal.timeout(GPLATES.requestTimeoutMs)
      ])
    });
    return await readReconstruction(response, maxBytes);
  } catch (error) {
    if (error instanceof GplatesError) {
      throw error;
    }
    if (
      error.name === "TimeoutError" ||
      error.name === "AbortError" ||
      signal.aborted
    ) {
      throw new GplatesError("GPlates reconstruction timed out", 504);
    }
    throw new GplatesError("Unable to reach the GPlates service", 502);
  }
}

export async function reconstructPoi(
  pool,
  time,
  fetcher = globalThis.fetch,
  {
    model = GPLATES.model,
    featureCollection = false,
    signal = AbortSignal.timeout(GPLATES.totalTimeoutMs)
  } = {}
) {
  const rows = await loadPoi(pool);
  const points = rows.filter((row) =>
    validCoordinates([row.x_coord, row.y_coord])
  );
  const features = [];
  let unreconstructedCount = 0;
  for (let offset = 0; offset < points.length; offset += GPLATES.batchSize) {
    const batch = points.slice(offset, offset + GPLATES.batchSize);
    const data = await requestGplates(
      "reconstruct/reconstruct_points/",
      {
        method: "POST",
        body: new URLSearchParams({
          time: String(time),
          model,
          lats: batch.map((row) => row.y_coord).join(","),
          lons: batch.map((row) => row.x_coord).join(","),
          // Keep placeholders so missing locations cannot shift POI identities.
          return_null_points: "true",
          ...(featureCollection ? { fc: "true" } : {})
        })
      },
      signal,
      fetcher
    );
    const entries = featureCollection ? data?.features : data?.coordinates;
    if (
      data?.type !== (featureCollection ? "FeatureCollection" : "MultiPoint") ||
      !Array.isArray(entries) ||
      entries.length !== batch.length
    ) {
      throw new GplatesError(
        "GPlates response cannot be matched to the input POIs",
        502
      );
    }
    for (let i = 0; i < batch.length; i++) {
      const entry = entries[i];
      if (
        featureCollection &&
        (entry?.type !== "Feature" ||
          (entry.geometry !== null && entry.geometry?.type !== "Point"))
      ) {
        throw new GplatesError("GPlates returned invalid point features", 502);
      }
      const coordinates = featureCollection
        ? entry.geometry === null
          ? null
          : entry.geometry.coordinates
        : entry;
      if (
        coordinates === null ||
        (Array.isArray(coordinates) &&
          coordinates.length === 2 &&
          ((coordinates[0] === null && coordinates[1] === null) ||
            (coordinates[0] === 999.99 && coordinates[1] === 999.99)))
      ) {
        unreconstructedCount++;
        continue;
      }
      if (!validCoordinates(coordinates)) {
        throw new GplatesError("GPlates returned invalid coordinates", 502);
      }
      const row = batch[i];
      features.push({
        type: "Feature",
        id: row.id,
        geometry: { type: "Point", coordinates },
        properties: {
          id: row.id,
          name: row.name,
          description: row.description,
          sourceLongitude: row.x_coord,
          sourceLatitude: row.y_coord,
          timeMa: time,
          model,
          ...(featureCollection
            ? {
                plateId: entry.properties?.pid,
                validTime: entry.properties?.valid_time,
                importance: row.importance
              }
            : {})
        }
      });
    }
  }
  return {
    type: "FeatureCollection",
    metadata: {
      source: "leylines.poi",
      timeMa: time,
      model,
      inputCount: rows.length,
      returnedCount: features.length,
      invalidSourceCount: rows.length - points.length,
      unreconstructedCount
    },
    features
  };
}

export async function createGplates(req, res, pool) {
  try {
    const { time, model } = parseGplatesOptions(req.query);
    const result = await reconstructPoi(pool, time, globalThis.fetch, {
      model
    });
    res.set("Cache-Control", "public, max-age=3600");
    return res.type("application/geo+json").json(result);
  } catch (error) {
    return sendGplatesError(res, error);
  }
}

export function sendGplatesError(res, error) {
  res.set("Cache-Control", "no-store");
  if (error instanceof GplatesError) {
    return res.status(error.status).json({ error: error.message });
  }
  if (error.code === "57014") {
    return res.status(503).json({ error: "POI database query timed out" });
  }
  console.error("GPlates error:", error);
  return res.status(500).json({ error: "Unable to create GPlates layer" });
}
