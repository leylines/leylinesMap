export function position(point) {
  if (
    !Array.isArray(point) ||
    point.length < 2 ||
    !Number.isFinite(point[0]) ||
    Math.abs(point[0]) > 180 ||
    !Number.isFinite(point[1]) ||
    Math.abs(point[1]) > 90 ||
    (point[2] !== undefined && !Number.isFinite(point[2]))
  ) {
    throw new Error("Invalid geographic coordinates");
  }
  return [point[0], point[1], point[2] ?? 0];
}

export function lineParts(geometry) {
  if (geometry === null) {
    return [];
  }
  const coordinates =
    geometry?.type === "LineString"
      ? [geometry.coordinates]
      : geometry?.type === "MultiLineString"
        ? geometry.coordinates
        : null;
  if (!Array.isArray(coordinates)) {
    throw new Error("Expected LineString or MultiLineString");
  }
  return coordinates
    .filter((line) => {
      if (!Array.isArray(line)) {
        throw new Error("Invalid line coordinates");
      }
      if (line.length === 0) {
        return false;
      }
      if (line.length < 2) {
        throw new Error("A line needs at least two positions");
      }
      return true;
    })
    .map((line) => line.flatMap(position));
}

export function polygonParts(geometry) {
  if (geometry === null) {
    return [];
  }
  const polygons =
    geometry?.type === "Polygon"
      ? [geometry.coordinates]
      : geometry?.type === "MultiPolygon"
        ? geometry.coordinates
        : null;
  if (!Array.isArray(polygons)) {
    throw new Error("Expected Polygon or MultiPolygon");
  }
  return polygons
    .filter((rings) => {
      if (!Array.isArray(rings)) {
        throw new Error("Invalid polygon coordinates");
      }
      return rings.length > 0;
    })
    .map((rings) =>
      rings.map((ring) => {
        if (!Array.isArray(ring) || ring.length < 4) {
          throw new Error("Invalid polygon ring");
        }
        const flat = ring.flatMap(position);
        if (
          flat[0] !== flat[flat.length - 3] ||
          flat[1] !== flat[flat.length - 2]
        ) {
          throw new Error("Polygon ring must be closed");
        }
        return flat;
      })
    );
}
