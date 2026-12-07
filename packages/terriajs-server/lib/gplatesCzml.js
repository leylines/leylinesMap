import * as czml from "./createCzml.js";
import { createFeatureInfo } from "./createHTML.js";
import { applyPointStyles, pointColor } from "./pointStyles.js";
import {
  GPLATES,
  GplatesError,
  parseGplatesOptions,
  reconstructPoi,
  requestGplates,
  sendGplatesError,
  validCoordinates
} from "./gplates.js";

const rgba = (hex, alpha = 255) =>
  [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)).concat(alpha);
const positions = (points) => points.flatMap(([lon, lat]) => [lon, lat, 0]);
const badResponse = (message) => new GplatesError(message, 502);
// CZML interprets bare arrays as interval lists, and null property values are
// not supported by its property-type decoder. Keep GeoJSON data unchanged.
const czmlProperties = (properties) =>
  Object.fromEntries(
    Object.entries(properties)
      .filter(([_key, value]) => value !== null && value !== undefined)
      .map(([key, value]) => [
        key,
        Array.isArray(value) ? { array: value } : value
      ])
  );

function header(name, metadata) {
  const packets = czml.createHeader();
  packets[0].name = name;
  packets[0].properties = metadata;
  return packets;
}

function samePoint(a, b) {
  // Upstream coordinates are rounded to four decimal places. Compare longitude
  // modulo 360, including points close to the antimeridian.
  return (
    Math.abs(a[1] - b[1]) <= 0.00015 &&
    Math.abs(((a[0] - b[0] + 540) % 360) - 180) <= 0.00015
  );
}

async function motionPaths(features, options, signal, fetcher) {
  const paths = new Map();
  if (!options.paths || options.time === 0) {
    return { paths, skippedPathCount: 0 };
  }
  const groups = new Map();
  let skippedPathCount = 0;
  for (const feature of features) {
    const { plateId, validTime } = feature.properties;
    if (
      !Number.isInteger(plateId) ||
      plateId < 0 ||
      !Array.isArray(validTime) ||
      validTime.length !== 2
    ) {
      throw badResponse(
        "GPlates did not return valid plate IDs and validity periods for motion paths"
      );
    }
    const [begin, end] = validTime;
    if (
      !(Number.isFinite(begin) || begin === "distant past") ||
      !(Number.isFinite(end) || end === "distant future")
    ) {
      throw badResponse("GPlates returned invalid feature validity times");
    }
    // Only draw a full 0..time path if the assigned feature is valid throughout.
    if (
      (typeof end === "number" && end > 0) ||
      (typeof begin === "number" && begin < options.time)
    ) {
      skippedPathCount++;
      continue;
    }
    if (!groups.has(plateId)) {
      groups.set(plateId, []);
    }
    groups.get(plateId).push(feature);
  }
  const jobs = [];
  for (const [plateId, group] of groups) {
    // GET-only upstream endpoint: bound URL length as well as workload.
    for (let offset = 0; offset < group.length; offset += 32) {
      jobs.push({ plateId, batch: group.slice(offset, offset + 32) });
    }
  }
  if (jobs.length > 128) {
    throw new GplatesError(
      "Too many motion-path requests; use paths=false",
      422
    );
  }
  // At most ~101 vertices per path. Use a divisor of the requested time so the
  // exact target is sampled, not just the preceding five-million-year interval.
  const intervals = Math.min(100, Math.max(1, Math.floor(options.time / 5)));
  const increment = options.time / intervals;
  let next = 0,
    failure;
  const worker = async () => {
    while (next < jobs.length && !failure) {
      const { plateId, batch } = jobs[next++];
      try {
        // The upstream numpy.arange implementation uses max+0.1. Below 0.1 Ma
        // that produces spurious future samples; use just the two endpoints.
        if (options.time < 0.1) {
          for (const feature of batch) {
            paths.set(feature.id, [
              [
                feature.properties.sourceLongitude,
                feature.properties.sourceLatitude
              ],
              feature.geometry.coordinates
            ]);
          }
          continue;
        }
        const query = new URLSearchParams({
          seedpoints: batch
            .flatMap((f) => [
              f.properties.sourceLongitude,
              f.properties.sourceLatitude
            ])
            .join(","),
          movplate: String(plateId),
          fixplate: "0",
          model: options.model,
          timespec: `0,${options.time},${increment}`
        });
        const data = await requestGplates(
          `reconstruct/motion_path/?${query}`,
          { method: "GET" },
          signal,
          fetcher,
          4 * 1024 * 1024
        );
        if (
          data?.type !== "FeatureCollection" ||
          !Array.isArray(data.features) ||
          data.features.length !== batch.length
        ) {
          throw badResponse(
            "GPlates motion paths cannot be matched to the input POIs"
          );
        }
        const sampleTimes = [];
        for (let i = 0; i * increment < options.time + 0.1; i++) {
          sampleTimes.push(i * increment);
          if (i > 102) {
            throw badResponse("Unexpected GPlates motion-path sampling");
          }
        }
        for (let i = 0; i < batch.length; i++) {
          const feature = batch[i];
          const geometry = data.features[i]?.geometry;
          if (
            geometry?.type !== "LineString" ||
            !Array.isArray(geometry.coordinates) ||
            geometry.coordinates.length !== sampleTimes.length ||
            !geometry.coordinates.every(validCoordinates)
          ) {
            throw badResponse("GPlates returned invalid motion-path geometry");
          }
          const line = [...geometry.coordinates].reverse();
          const source = [
            feature.properties.sourceLongitude,
            feature.properties.sourceLatitude
          ];
          if (!samePoint(line[0], source)) {
            throw badResponse(
              "GPlates motion-path order does not match the POIs"
            );
          }
          const trimmed = line.filter(
            (_point, index) => sampleTimes[index] <= options.time + 1e-8
          );
          if (
            !samePoint(
              trimmed[trimmed.length - 1],
              feature.geometry.coordinates
            )
          ) {
            throw badResponse(
              "GPlates motion path does not end at the reconstructed POI"
            );
          }
          // Exact source and target; no tiny gaps caused by separate rounding.
          trimmed[0] = source;
          trimmed[trimmed.length - 1] = feature.geometry.coordinates;
          paths.set(feature.id, trimmed);
        }
      } catch (error) {
        failure ??= error;
      }
    }
  };
  // Small bounded concurrency. Wait for in-flight workers even after a failure.
  await Promise.all(Array.from({ length: Math.min(3, jobs.length) }, worker));
  if (failure) {
    throw failure;
  }
  return { paths, skippedPathCount };
}

export async function reconstructPointsCzml(
  pool,
  options,
  fetcher = globalThis.fetch,
  presentation
) {
  const start = performance.now();
  const signal = AbortSignal.timeout(GPLATES.totalTimeoutMs);
  const collection = await reconstructPoi(pool, options.time, fetcher, {
    model: options.model,
    featureCollection: true,
    signal
  });
  const { paths, skippedPathCount } = await motionPaths(
    collection.features,
    options,
    signal,
    fetcher
  );
  const packets = header(
    `Leylines POIs — ${options.time} Ma (${options.model})`,
    {
      ...collection.metadata,
      pathCount: paths.size,
      skippedPathCount,
      pathsRequested: options.paths,
      elapsedMs: Math.round(performance.now() - start)
    }
  );
  for (const feature of collection.features) {
    const [lon, lat] = feature.geometry.coordinates;
    const row = {
      ...feature.properties,
      id: `gplates-poi-${feature.id}`,
      name: feature.properties.name ?? String(feature.id),
      x_coord: lon,
      y_coord: lat,
      z_coord: 0
    };
    const description = createFeatureInfo(row, "leylines", "internal");
    // Same vector-point style as /interfaithMary/.../E6E400, no icon downloads.
    czml.createPoint(packets, row, description, true, 10, 0, options.color);
    const packet = packets[packets.length - 1];
    packet.position.cartographicDegrees[2] = 0;
    packet.point.heightReference = "CLAMP_TO_GROUND";
    packet.properties = czmlProperties(feature.properties);
    if (presentation) {
      applyPointStyles(
        packet,
        { ...row, id: feature.id },
        {
          ...presentation,
          source: "gplates.points",
          sourceColor: pointColor(options.color)
        }
      );
    }
    const path = paths.get(feature.id);
    if (path) {
      czml.createPolyline(
        `${row.id}-path`,
        `${row.name}: 0–${options.time} Ma`,
        description,
        2,
        rgba(options.color, 180),
        positions(path),
        packets
      );
      packets[packets.length - 1].properties = {
        poiId: feature.id,
        timeMa: options.time,
        model: options.model
      };
    }
  }
  packets[0].properties.elapsedMs = Math.round(performance.now() - start);
  return packets;
}

export async function reconstructCoastlinesCzml(
  options,
  fetcher = globalThis.fetch
) {
  const start = performance.now();
  const query = new URLSearchParams({
    time: String(options.time),
    model: options.model,
    wrap: "true"
  });
  const data = await requestGplates(
    `reconstruct/coastlines/?${query}`,
    { method: "GET" },
    AbortSignal.timeout(GPLATES.totalTimeoutMs),
    fetcher,
    32 * 1024 * 1024
  );
  if (
    data?.type !== "FeatureCollection" ||
    !Array.isArray(data.features) ||
    data.features.length > 20000
  ) {
    throw badResponse("GPlates returned invalid coastlines");
  }
  const packets = header(`Coastlines — ${options.time} Ma (${options.model})`, {
    timeMa: options.time,
    model: options.model
  });
  let vertexCount = 0;
  for (let i = 0; i < data.features.length; i++) {
    const feature = data.features[i];
    const geometry = feature?.geometry;
    const polygons =
      geometry?.type === "Polygon"
        ? [geometry.coordinates]
        : geometry?.type === "MultiPolygon"
          ? geometry.coordinates
          : null;
    if (feature?.type !== "Feature" || !Array.isArray(polygons)) {
      throw badResponse("GPlates returned unsupported coastline geometry");
    }
    for (let part = 0; part < polygons.length; part++) {
      const rings = polygons[part];
      if (!Array.isArray(rings) || !rings.length) {
        throw badResponse("Invalid coastline rings");
      }
      for (const ring of rings) {
        if (
          !Array.isArray(ring) ||
          ring.length < 4 ||
          !ring.every(validCoordinates) ||
          !samePoint(ring[0], ring[ring.length - 1])
        ) {
          throw badResponse("Invalid coastline ring coordinates");
        }
        vertexCount += ring.length;
        if (vertexCount > 1000000) {
          throw new GplatesError("Coastline vertex limit exceeded", 422);
        }
      }
      czml.createPolygon(
        `gplates-coast-${i}-${part}`,
        String(feature.properties?.name ?? `Coastline ${i + 1}`),
        "",
        rgba(options.color, 204),
        rgba(options.color),
        undefined,
        positions(rings[0]),
        packets
      );
      const packet = packets[packets.length - 1];
      if (rings.length > 1) {
        packet.polygon.holes = {
          cartographicDegrees: rings.slice(1).map(positions)
        };
      }
      packet.properties = { timeMa: options.time, model: options.model };
    }
  }
  Object.assign(packets[0].properties, {
    polygonCount: packets.length - 1,
    vertexCount,
    elapsedMs: Math.round(performance.now() - start)
  });
  return packets;
}

export async function createGplatesPoints(req, res, pool) {
  try {
    const options = parseGplatesOptions(req.query, "points");
    const packets = await reconstructPointsCzml(
      pool,
      options,
      globalThis.fetch,
      req.pointStyling
    );
    res.set("Cache-Control", "public, max-age=3600");
    return res.json(packets);
  } catch (error) {
    return sendGplatesError(res, error);
  }
}

export async function createGplatesCoastlines(req, res) {
  try {
    const options = parseGplatesOptions(req.query, "coastlines");
    const packets = await reconstructCoastlinesCzml(options);
    res.set("Cache-Control", "public, max-age=3600");
    return res.json(packets);
  } catch (error) {
    return sendGplatesError(res, error);
  }
}
