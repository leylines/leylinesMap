import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import JSON5 from "json5";
import { starImage } from "./svgMarkers.js";

const object = (value) =>
  value !== null &&
  typeof value === "object" &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const fieldName = (value) =>
  typeof value === "string" &&
  /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(value) &&
  !["__proto__", "prototype", "constructor"].includes(value);
function invalid(location, expected) {
  throw new Error(`Invalid pointStyles: ${location} ${expected}`);
}
function keys(value, allowed, location) {
  if (!object(value)) {
    invalid(location, "must be an object");
  }
  if (Object.keys(value).some((key) => !allowed.includes(key))) {
    invalid(location, "contains an unknown option");
  }
}
function number(value, min, max, location) {
  if (!Number.isFinite(value) || value < min || value > max) {
    invalid(location, `must be a number in ${min}..${max}`);
  }
  return value;
}

export function pointColor(value, location = "color", allowSource = false) {
  if (allowSource && value === "source") {
    return value;
  }
  if (
    typeof value === "string" &&
    /^#?(?:[a-f0-9]{6}|[a-f0-9]{8})$/i.test(value)
  ) {
    const hex = value.replace(/^#/, "");
    return [0, 2, 4, 6].map((i) =>
      i >= hex.length ? 255 : parseInt(hex.slice(i, i + 2), 16)
    );
  }
  if (
    Array.isArray(value) &&
    [3, 4].includes(value.length) &&
    value.every((c) => Number.isInteger(c) && c >= 0 && c <= 255)
  ) {
    return value.length === 3 ? [...value, 255] : [...value];
  }
  return invalid(location, "must be a 6/8-digit hex color or RGB/RGBA array");
}

export function isPointColor(value) {
  return (
    typeof value === "string" && /^#?(?:[a-f0-9]{6}|[a-f0-9]{8})$/i.test(value)
  );
}

function distance(value, location, maximum = 1000, display = false) {
  if (value === null) {
    return null;
  }
  keys(
    value,
    display ? ["near", "far"] : ["near", "far", "nearValue", "farValue"],
    location
  );
  const near = number(value.near, 0, 1e12, `${location}.near`);
  const far = number(value.far, 0, 1e12, `${location}.far`);
  if (far <= near) {
    invalid(location, "requires far > near");
  }
  return display
    ? [near, far]
    : [
        near,
        number(value.nearValue, 0, maximum, `${location}.nearValue`),
        far,
        number(value.farValue, 0, maximum, `${location}.farValue`)
      ];
}

function image(value, location) {
  if (typeof value !== "string" || !value || value.length > 2048) {
    invalid(location, "must be a non-empty image URL/template");
  }
  const placeholders = value.match(/\{[^}]*\}/g) ?? [];
  if (
    placeholders.some(
      (p) =>
        !/^\{[a-zA-Z_][a-zA-Z0-9_]*(?:\|lower)?\}$/.test(p) ||
        !fieldName(p.slice(1, -1).split("|")[0])
    ) ||
    /[{}]/.test(value.replace(/\{[^}]*\}/g, ""))
  ) {
    invalid(location, "has an invalid template placeholder");
  }
  const sample = value.replace(/\{[^}]*\}/g, "value");
  if (sample.startsWith("/") && !sample.startsWith("//")) {
    return value;
  }
  try {
    const url = new URL(sample);
    if (
      ["https:", "http:"].includes(url.protocol) &&
      !url.username &&
      !url.password
    ) {
      return value;
    }
  } catch {
    /* Invalid URL. */
  }
  return invalid(location, "must be a root-relative or HTTP(S) image URL");
}

function compileStyle(value, location) {
  keys(
    value,
    [
      "symbol",
      "color",
      "fillColor",
      "tintColor",
      "pixelSize",
      "outlineWidth",
      "image",
      "scale",
      "show",
      "pixelOffset",
      "heightReference",
      "scaleByDistance",
      "translucencyByDistance",
      "distanceDisplayCondition",
      "importanceScale"
    ],
    location
  );
  const result = {};
  for (const [key, entry] of Object.entries(value)) {
    const at = `${location}.${key}`;
    switch (key) {
      case "symbol":
        if (!["point", "icon", "star"].includes(entry)) {
          invalid(at, "must be point, icon or star");
        }
        result[key] = entry;
        break;
      case "color":
      case "fillColor":
        result[key] = pointColor(entry, at, true);
        break;
      case "tintColor":
        result[key] = entry === null ? null : pointColor(entry, at, true);
        break;
      case "pixelSize":
        result[key] = number(entry, 0, 1024, at);
        break;
      case "outlineWidth":
        result[key] = number(entry, 0, 100, at);
        break;
      case "scale":
        result[key] = number(entry, 0, 100, at);
        break;
      case "image":
        result[key] = image(entry, at);
        break;
      case "show":
        if (typeof entry !== "boolean") {
          invalid(at, "must be boolean");
        }
        result[key] = entry;
        break;
      case "heightReference":
        if (
          !["NONE", "CLAMP_TO_GROUND", "RELATIVE_TO_GROUND"].includes(entry)
        ) {
          invalid(at, "is not a supported height reference");
        }
        result[key] = entry;
        break;
      case "pixelOffset":
        if (!Array.isArray(entry) || entry.length !== 2) {
          invalid(at, "must be [x,y]");
        }
        result[key] = entry.map((n) => number(n, -4096, 4096, at));
        break;
      case "scaleByDistance":
        result[key] = distance(entry, at);
        break;
      case "translucencyByDistance":
        result[key] = distance(entry, at, 1);
        break;
      case "distanceDisplayCondition":
        result[key] = distance(entry, at, 0, true);
        break;
      case "importanceScale": {
        if (entry === null) {
          result[key] = null;
          break;
        }
        keys(entry, ["field", "default", "base", "factor", "min", "max"], at);
        if (!fieldName(entry.field ?? "importance")) {
          invalid(at, "requires a simple field name");
        }
        result[key] = {
          field: entry.field ?? "importance",
          default: number(entry.default ?? 0, -1e6, 1e6, at),
          base: number(entry.base ?? 1, -100, 100, at),
          factor: number(entry.factor ?? 0, -100, 100, at),
          min: number(entry.min ?? 0, 0, 100, at),
          max: number(entry.max ?? 10, 0, 100, at)
        };
        if (result[key].min > result[key].max) {
          invalid(at, "requires min <= max");
        }
        break;
      }
    }
  }
  return result;
}

function sourcePattern(value, location) {
  if (
    typeof value !== "string" ||
    value.length > 128 ||
    !/^(?:\*|[a-zA-Z0-9_*]+\.[a-zA-Z0-9_*]+)$/.test(value)
  ) {
    invalid(location, "must be schema.table, a source name, or a * pattern");
  }
  return new RegExp(
    `^${value
      .split("*")
      .map((part) => part.replace(/\./g, "\\."))
      .join(".*")}$`
  );
}

const primitive = (v) =>
  v === null || ["string", "boolean"].includes(typeof v) || Number.isFinite(v);
function compileCondition(value, location) {
  if (!object(value)) {
    if (
      !primitive(value) ||
      (typeof value === "number" && !Number.isFinite(value))
    ) {
      invalid(location, "must contain primitive comparisons");
    }
    return { eq: value };
  }
  keys(value, ["eq", "ne", "in", "lt", "lte", "gt", "gte", "exists"], location);
  if (!Object.keys(value).length) {
    invalid(location, "must not be empty");
  }
  const result = {};
  for (const [op, entry] of Object.entries(value)) {
    if (["lt", "lte", "gt", "gte"].includes(op)) {
      result[op] = number(entry, -Number.MAX_VALUE, Number.MAX_VALUE, location);
    } else if (op === "exists") {
      if (typeof entry !== "boolean") {
        invalid(location, "requires a boolean exists value");
      }
      result[op] = entry;
    } else if (op === "in") {
      if (
        !Array.isArray(entry) ||
        entry.length > 100 ||
        !entry.every(primitive)
      ) {
        invalid(location, "requires an array of at most 100 primitive values");
      }
      result[op] = [...entry];
    } else {
      if (!primitive(entry)) {
        invalid(location, "requires primitive comparison values");
      }
      result[op] = entry;
    }
  }
  return result;
}

function freeze(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

export function compilePointStyles(value) {
  if (value === null || value === undefined) {
    return undefined;
  }
  keys(
    value,
    ["version", "enabled", "replaceLegacy", "defaults", "sources", "rules"],
    "root"
  );
  if (value.version !== undefined && value.version !== 1) {
    invalid("version", "must be 1");
  }
  for (const key of ["enabled", "replaceLegacy"]) {
    if (value[key] !== undefined && typeof value[key] !== "boolean") {
      invalid(key, "must be boolean");
    }
  }
  if (!object(value.sources ?? {})) {
    invalid("sources", "must be an object");
  }
  const entries = Object.entries(value.sources ?? {});
  if (
    entries.length > 100 ||
    !Array.isArray(value.rules ?? []) ||
    (value.rules ?? []).length > 200
  ) {
    invalid("root", "allows at most 100 sources and 200 rules");
  }
  const sources = entries
    .map(([name, style], index) => ({
      match: sourcePattern(name, "sources"),
      style: compileStyle(style, `sources.${name}`),
      specificity: name.replace(/\*/g, "").length,
      index
    }))
    .sort((a, b) => a.specificity - b.specificity || a.index - b.index);
  const rules = (value.rules ?? []).map((rule, index) => {
    const at = `rules[${index}]`;
    keys(rule, ["source", "when", "style"], at);
    if (!object(rule.when ?? {}) || Object.keys(rule.when ?? {}).length > 32) {
      invalid(at, "requires an object with at most 32 field conditions");
    }
    const conditions = Object.entries(rule.when ?? {}).map(
      ([field, condition]) => {
        if (!fieldName(field)) {
          invalid(at, "requires simple field names");
        }
        return {
          field,
          condition: compileCondition(condition, `${at}.when.${field}`)
        };
      }
    );
    return {
      match: sourcePattern(rule.source ?? "*", `${at}.source`),
      conditions,
      style: compileStyle(rule.style, `${at}.style`)
    };
  });
  return freeze({
    enabled: value.enabled !== false,
    replaceLegacy: value.replaceLegacy === true,
    defaults: compileStyle(value.defaults ?? {}, "defaults"),
    sources,
    rules,
    revision: createHash("sha256")
      .update(JSON.stringify(value))
      .digest("hex")
      .slice(0, 16)
  });
}

export function loadPointStyles({
  pointStyles,
  pointStylesFile,
  configDir = "."
} = {}) {
  if (pointStylesFile !== undefined && pointStylesFile !== null) {
    if (pointStyles !== undefined && pointStyles !== null) {
      invalid("root", "must use pointStyles OR pointStylesFile, not both");
    }
    if (
      typeof pointStylesFile !== "string" ||
      !pointStylesFile.trim() ||
      pointStylesFile.includes("\0")
    ) {
      invalid("pointStylesFile", "must be a local file path");
    }
    const file = path.resolve(configDir, pointStylesFile);
    let contents;
    try {
      const info = statSync(file);
      if (!info.isFile() || info.size > 262144) {
        throw new Error();
      }
      contents = readFileSync(file, "utf8");
      if (Buffer.byteLength(contents) > 262144) {
        throw new Error();
      }
    } catch {
      throw new Error(
        "Unable to read pointStylesFile (must be a readable file of at most 256 KiB)"
      );
    }
    let parsed;
    try {
      parsed = JSON5.parse(contents);
    } catch {
      throw new Error("Invalid JSON5 in pointStylesFile");
    }
    if (object(parsed) && Object.hasOwn(parsed, "pointStyles")) {
      throw new Error(
        'pointStylesFile must contain the style object directly, without a "pointStyles" wrapper'
      );
    }
    return compilePointStyles(parsed);
  }
  return compilePointStyles(pointStyles);
}

function matches(row, { field, condition }) {
  const value = Object.hasOwn(row, field) ? row[field] : undefined;
  return Object.entries(condition).every(([op, expected]) => {
    switch (op) {
      case "eq":
        return value === expected;
      case "ne":
        return value !== expected;
      case "in":
        return expected.includes(value);
      case "exists":
        return (value !== undefined && value !== null) === expected;
      default: {
        if (
          value === null ||
          value === undefined ||
          (typeof value === "string" && !value.trim())
        ) {
          return false;
        }
        if (!["number", "string"].includes(typeof value)) {
          return false;
        }
        const n = Number(value);
        if (!Number.isFinite(n)) {
          return false;
        }
        return op === "lt"
          ? n < expected
          : op === "lte"
            ? n <= expected
            : op === "gt"
              ? n > expected
              : n >= expected;
      }
    }
  });
}

function expandImage(template, row) {
  return template.replace(
    /\{([a-zA-Z_][a-zA-Z0-9_]*)(\|lower)?\}/g,
    (_match, field, lower) => {
      const value =
        Object.hasOwn(row, field) &&
        primitive(row[field]) &&
        row[field] !== null
          ? String(row[field])
          : "default";
      return encodeURIComponent(lower ? value.toLowerCase() : value);
    }
  );
}

export function applyPointStyles(
  packet,
  row,
  { config, source, apiColor, sourceColor, fields = {} } = {}
) {
  const legacy = packet.point ?? packet.billboard;
  if (!legacy) {
    return;
  }
  const values = { ...row, ...fields };
  const overrides = {};
  if (config?.enabled) {
    Object.assign(overrides, config.defaults);
    for (const entry of config.sources) {
      if (entry.match.test(source)) {
        Object.assign(overrides, entry.style);
      }
    }
    for (const rule of config.rules) {
      if (
        rule.match.test(source) &&
        rule.conditions.every((condition) => matches(values, condition))
      ) {
        Object.assign(overrides, rule.style);
      }
    }
  }
  if (
    (!config?.enabled ||
      (!config.replaceLegacy && !Object.keys(overrides).length)) &&
    !apiColor
  ) {
    return;
  }
  if (!config?.enabled) {
    if (packet.point) {
      packet.point.outlineColor = { rgba: [...apiColor] };
    }
    return;
  }
  const originalColor = sourceColor
    ? pointColor(sourceColor)
    : (packet.point?.outlineColor?.rgba ??
      packet.billboard?.color?.rgba ?? [230, 228, 0, 255]);
  const switched =
    overrides.symbol && overrides.symbol !== (packet.point ? "point" : "icon");
  const base = config.replaceLegacy
    ? {}
    : {
        symbol: packet.point ? "point" : "icon",
        color: switched
          ? overrides.symbol !== "icon"
            ? originalColor
            : [255, 255, 255, 255]
          : packet.point
            ? legacy.outlineColor?.rgba
            : (legacy.color?.rgba ?? [255, 255, 255, 255]),
        fillColor: packet.point?.color?.rgba,
        pixelSize: legacy.pixelSize,
        outlineWidth: legacy.outlineWidth,
        image: packet.billboard?.image,
        scale: packet.billboard?.scale,
        pixelOffset: packet.billboard?.pixelOffset?.cartesian2,
        heightReference:
          legacy.heightReference ??
          (["icon", "star"].includes(overrides.symbol)
            ? "CLAMP_TO_GROUND"
            : "NONE"),
        show: legacy.show,
        scaleByDistance: legacy.scaleByDistance?.nearFarScalar,
        translucencyByDistance: legacy.translucencyByDistance?.nearFarScalar,
        distanceDisplayCondition:
          legacy.distanceDisplayCondition?.distanceDisplayCondition
      };
  const style = {
    symbol: "point",
    color: originalColor,
    fillColor: [255, 255, 255, 255],
    pixelSize: 7,
    outlineWidth: 1,
    scale: 1,
    image: "/images/poi/default.png",
    pixelOffset: [0, 0],
    heightReference: "CLAMP_TO_GROUND",
    show: true,
    ...Object.fromEntries(
      Object.entries(base).filter(([_key, value]) => value !== undefined)
    ),
    ...overrides
  };
  const color =
    apiColor ?? (style.color === "source" ? originalColor : style.color);
  const fill = style.fillColor === "source" ? originalColor : style.fillColor;
  // Icons generally already encode their colors (including importance). Point
  // colors must not silently tint them. Tinting is an explicit config opt-in.
  const tint =
    style.tintColor === null || style.tintColor === undefined
      ? undefined
      : (apiColor ??
        (style.tintColor === "source" ? originalColor : style.tintColor));
  let multiplier = 1;
  if (style.importanceScale) {
    const s = style.importanceScale,
      raw = values[s.field];
    const importance =
      raw !== null &&
      raw !== undefined &&
      String(raw).trim() &&
      Number.isFinite(Number(raw))
        ? Number(raw)
        : s.default;
    multiplier = Math.min(
      s.max,
      Math.max(s.min, s.base + s.factor * importance)
    );
  }
  const graphic =
    style.symbol === "point"
      ? {
          color: { rgba: [...fill] },
          outlineColor: { rgba: [...color] },
          pixelSize: style.pixelSize * multiplier,
          outlineWidth: style.outlineWidth,
          heightReference: style.heightReference,
          show: style.show
        }
      : {
          image:
            style.symbol === "star"
              ? starImage(color, fill, style.pixelSize, style.outlineWidth)
              : expandImage(style.image, values),
          scale:
            style.scale *
            multiplier *
            (style.symbol === "star" && style.pixelSize === 0 ? 0 : 1),
          ...(style.symbol === "star"
            ? {
                width: Math.max(1, style.pixelSize),
                height: Math.max(1, style.pixelSize)
              }
            : {}),
          ...(style.symbol === "icon" && tint
            ? { color: { rgba: [...tint] } }
            : {}),
          pixelOffset: { cartesian2: [...style.pixelOffset] },
          horizontalOrigin: "CENTER",
          verticalOrigin: "CENTER",
          eyeOffset: { cartesian: [0, 0, 0] },
          heightReference: style.heightReference,
          show: style.show
        };
  if (style.scaleByDistance) {
    graphic.scaleByDistance = { nearFarScalar: [...style.scaleByDistance] };
  }
  if (style.translucencyByDistance) {
    graphic.translucencyByDistance = {
      nearFarScalar: [...style.translucencyByDistance]
    };
  }
  if (style.distanceDisplayCondition) {
    graphic.distanceDisplayCondition = {
      distanceDisplayCondition: [...style.distanceDisplayCondition]
    };
  }
  delete packet.point;
  delete packet.billboard;
  packet[style.symbol === "point" ? "point" : "billboard"] = graphic;
}
