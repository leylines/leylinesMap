export class ApiError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export const MAX_LEGACY_WIDTH = 1000000;

export function sendApiError(res, error) {
  res.set("Cache-Control", "no-store");
  if (error instanceof ApiError) {
    return res.status(error.status).json({ error: error.message });
  }
  if (error.code === "42P01" || error.code === "3F000") {
    return res.status(404).json({ error: "Requested data source not found" });
  }
  if (error.code === "42703") {
    return res.status(400).json({
      error: "Requested table does not support this endpoint or filter"
    });
  }
  if (["22P02", "22003"].includes(error.code)) {
    return res.status(400).json({ error: "Invalid filter value" });
  }
  if (error.code === "42501") {
    return res.status(403).json({ error: "Data source access denied" });
  }
  if (
    ["57014", "53300", "57P03", "ECONNREFUSED", "ETIMEDOUT"].includes(
      error.code
    )
  ) {
    return res
      .status(503)
      .json({ error: "Database unavailable or query timed out" });
  }
  return res.status(500).json({ error: "Internal Server Error" });
}

export function numeric(value, name, min = -Infinity, max = Infinity) {
  if (
    (typeof value !== "string" && typeof value !== "number") ||
    !String(value).trim() ||
    !Number.isFinite(Number(value)) ||
    Number(value) < min ||
    Number(value) > max
  ) {
    throw new ApiError(`Invalid ${name}`);
  }
  return Number(value);
}

export function rgba(value) {
  if (typeof value !== "string" || !/^\d{1,3}(,\d{1,3}){2,3}$/.test(value)) {
    throw new ApiError(
      "color must be R,G,B or R,G,B,A (integer channels 0–255)"
    );
  }
  const channels = value.split(",").map(Number);
  if (channels.some((channel) => channel > 255)) {
    throw new ApiError("color channels must be between 0 and 255");
  }
  return channels.length === 3 ? [...channels, 255] : channels;
}

export function lineStyle({ width, color, type }) {
  let distance = numeric(width, "width", Number.MIN_VALUE, MAX_LEGACY_WIDTH);
  let channels = rgba(color);
  const presets = {
    major: [15000, [255, 255, 255, channels[3]]],
    basic: [5000, [255, 255, 66, channels[3]]],
    minor: [500, [255, 165, 0, channels[3]]]
  };
  if (Object.hasOwn(presets, type)) {
    [distance, channels] = presets[type];
  }
  return { distance, color: channels };
}

export function validateLegacyParams(params) {
  if (
    params.filterField &&
    !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(params.filterField)
  ) {
    throw new ApiError("Invalid filter field");
  }
  if (params.width !== undefined) {
    numeric(params.width, "width", Number.MIN_VALUE, MAX_LEGACY_WIDTH);
  }
  if (params.color !== undefined) {
    rgba(params.color);
  }
  if (params.latitude !== undefined) {
    numeric(params.latitude, "latitude", -90, 90);
    numeric(params.longitude, "longitude", -180, 180);
    numeric(params.bearing, "bearing");
    if (!["points", "lines"].includes(params.type)) {
      throw new ApiError("type must be points or lines");
    }
    // Unknown form names historically use the unmodified model orientation.
    // Keep that behavior, including diamond/platonic and third-party catalogs.
    if (params.pois !== undefined && !["on", "off"].includes(params.pois)) {
      throw new ApiError("pois must be on or off");
    }
  }
}
