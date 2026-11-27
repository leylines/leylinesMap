const radians = (degrees) => (degrees * Math.PI) / 180;
const degrees = (angle) => (angle * 180) / Math.PI;

function finite(value, name) {
  if (!Number.isFinite(value))
    throw new TypeError(`${name} must be a finite number`);
}

function location(latitude, longitude, name) {
  finite(latitude, `${name}Latitude`);
  finite(longitude, `${name}Longitude`);
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
    throw new RangeError(`${name} coordinates are outside lon/lat bounds`);
  }
}

// Columns: radial, east, north. Orthonormal even at the poles, where longitude
// explicitly selects the orientation of the tangent frame.
function frame(latitude, longitude) {
  const lat = radians(latitude),
    lon = radians(longitude);
  return [
    [
      Math.cos(lat) * Math.cos(lon),
      Math.cos(lat) * Math.sin(lon),
      Math.sin(lat)
    ],
    [-Math.sin(lon), Math.cos(lon), 0],
    [
      -Math.sin(lat) * Math.cos(lon),
      -Math.sin(lat) * Math.sin(lon),
      Math.cos(lat)
    ]
  ];
}

const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);

/**
 * Rigid spherical rotation of [longitude, latitude, ...metadata] tuples.
 * Maps the source anchor to the target anchor, then applies bearing clockwise
 * from target north. Heights/metadata are copied unchanged; inputs are not mutated.
 * Swapping anchors and negating bearing gives the inverse transformation.
 * Coordinates are degrees, not projected coordinates or ellipsoidal ECEF values.
 */
export function rotateGeographicPoints(
  points,
  {
    sourceLatitude = 0,
    sourceLongitude = 0,
    targetLatitude = 0,
    targetLongitude = 0,
    bearing = 0
  } = {}
) {
  if (!Array.isArray(points)) throw new TypeError("points must be an array");
  location(sourceLatitude, sourceLongitude, "source");
  location(targetLatitude, targetLongitude, "target");
  finite(bearing, "bearing");
  const source = frame(sourceLatitude, sourceLongitude);
  const target = frame(targetLatitude, targetLongitude);
  const angle = radians(bearing % 360);
  const c = Math.cos(angle),
    s = Math.sin(angle);
  const identity =
    sourceLatitude === targetLatitude &&
    sourceLongitude === targetLongitude &&
    bearing % 360 === 0;

  return points.map((point) => {
    if (!Array.isArray(point) || point.length < 2) {
      throw new TypeError("each point must contain longitude and latitude");
    }
    const [lon, lat, ...rest] = point;
    location(lat, lon, "point");
    if (identity) return [...point];
    const vector = frame(lat, lon)[0];
    const [radial, east, north] = source.map((axis) => dot(axis, vector));
    const local = [radial, c * east + s * north, -s * east + c * north];
    const [x, y, z] = [0, 1, 2].map((i) =>
      target.reduce((sum, axis, j) => sum + axis[i] * local[j], 0)
    );
    return [
      degrees(Math.atan2(y, x)),
      degrees(Math.atan2(z, Math.hypot(x, y))),
      ...rest
    ];
  });
}
