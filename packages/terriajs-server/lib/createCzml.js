"use strict";

import * as utils from "./utils.js";
import { applyPointStyles } from "./pointStyles.js";

export function createHeader() {
  return [{ id: "document", name: "simple", version: "1.0" }];
}

export function createPoint(
  packetArray,
  row,
  description,
  scaleSymbols,
  importance,
  scale,
  iconUrl,
  pixeloffset = [0, 0],
  presentation
) {
  const longitude = Number(row.x_coord),
    latitude = Number(row.y_coord);
  if (
    row.x_coord === null ||
    row.x_coord === undefined ||
    row.y_coord === null ||
    row.y_coord === undefined ||
    !Number.isFinite(longitude) ||
    Math.abs(longitude) > 180 ||
    !Number.isFinite(latitude) ||
    Math.abs(latitude) > 90
  ) {
    throw new Error("Invalid point longitude or latitude");
  }
  const packet = {
    id: String(row.id ?? row.gid ?? row.name ?? "point"),
    name: String(row.name ?? row.site ?? ""),
    description: String(description ?? "")
  };
  if (scale === 0.0) {
    const hex =
      typeof iconUrl === "string" &&
      /^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(iconUrl)
        ? iconUrl
        : "E6E400";
    const rgba = utils.hexAToRGBA(hex.length === 6 ? `${hex}ff` : hex);
    packet.point = {
      color: { rgba: [255, 255, 255, 255] },
      outlineColor: { rgba: rgba },
      outlineWidth: 1,
      pixelSize: 7
    };
    if (scaleSymbols) {
      // 1. Skalierung: Der Vektorpunkt wird im Weltall grösser oder kleiner
      packet.point.scaleByDistance = {
        nearFarScalar: [
          1500.0,
          1.0, // Bis 1.5 km Höhe: 100% der pixelSize (7 Pixel)
          10000000.0,
          0.1 // Im Weltall: Schrumpft auf 20% der pixelSize (ca. 2 Pixel)
        ]
      };
    }
  } else if (iconUrl) {
    packet.billboard = {
      eyeOffset: { cartesian: [0, 0, 0] },
      horizontalOrigin: "CENTER",
      image: iconUrl,
      heightReference: "CLAMP_TO_GROUND",
      pixelOffset: { cartesian2: pixeloffset },
      scale: scale, // Verwende den Parameter scale
      show: true,
      verticalOrigin: "CENTER"
    };
    if (scaleSymbols) {
      packet.billboard.scaleByDistance = {
        nearFarScalar: [
          1500.0,
          1.0, // Bis 1.5 km Höhe: 100% der berechneten 'scale'
          10000000.0,
          0.1 // Ab 5'000 km Höhe: Auf 20% herabschrumpfen
        ]
      };
    }
    if (importance < 9) {
      const far =
        importance < 3
          ? 4000000
          : importance < 5
            ? 6000000
            : importance < 7
              ? 8000000
              : 10000000;
      packet.billboard.translucencyByDistance = {
        nearFarScalar: [
          1000000.0,
          1.0, // Bis 1'000 km Höhe: Volle Deckkraft (Alpha = 1.0)
          far,
          0.0 // Ab 1'500 km Höhe: Absolut transparent (Alpha = 0.0)
        ]
      };
    }
  }

  packet.position = {
    cartographicDegrees: [
      longitude,
      latitude,
      Number.isFinite(Number(row.z_coord)) ? Number(row.z_coord) : 0
    ]
  };

  if (presentation) {
    applyPointStyles(packet, row, presentation);
  }
  packetArray.push(packet);
}

export function createPolyline(
  id,
  name,
  description,
  linewidth,
  colorvalue,
  referencesvalues,
  packetArray
) {
  const packet = {
    id: String(id),
    name: String(name ?? ""),
    description: String(description ?? ""),
    polyline: {
      width: linewidth,
      followSurface: true,
      clampToGround: true,
      material: {
        polylineGlow: {
          glowPower: 0.2,
          color: { rgba: colorvalue }
        }
      },
      positions: {
        cartographicDegrees: referencesvalues
      }
    }
  };
  packetArray.push(packet);
}

export function createCorridor(
  id,
  name,
  description,
  linewidth,
  colorvalue,
  referencesvalues,
  packetArray,
  { clampToGround = false } = {}
) {
  const packet = {
    id: String(id),
    name: String(name ?? ""),
    description: String(description ?? ""),
    corridor: {
      width: linewidth,
      // Cesium selects GroundPrimitive only when height/extrudedHeight are absent.
      // An explicit height: 0 uses ordinary triangles on the ellipsoid instead.
      ...(clampToGround ? {} : { height: 0 }),
      material: {
        solidColor: {
          color: { rgba: colorvalue }
        }
      },
      outline: false,
      positions: {
        cartographicDegrees: referencesvalues
      }
    }
  };
  packetArray.push(packet);
}

export async function createMultiline(
  linewidth,
  color,
  startpoint,
  endpoints,
  results
) {
  for (let i = 0, tot = endpoints.length; i < tot; i++) {
    const polylinereference = [];
    const polylineid = `${startpoint}${endpoints[i]}`;
    polylinereference.push(`${startpoint}#position`);
    polylinereference.push(`${endpoints[i]}#position`);
    createPolyline(
      polylineid,
      polylineid,
      polylineid,
      linewidth,
      color,
      polylinereference,
      results
    );
    // Entity references are not cartographic degree arrays.
    const positions = results[results.length - 1].polyline.positions;
    delete positions.cartographicDegrees;
    positions.references = polylinereference;
  }
  return results;
}

export function createArrowCarto(
  id,
  name,
  description,
  linewidth,
  colorvalue,
  referencesvalues,
  packetArray
) {
  const packet = {
    id: String(id),
    name: String(name ?? ""),
    description: String(description ?? ""),
    polyline: {
      width: linewidth,
      followSurface: true,
      clampToGround: true,
      material: {
        polylineArrow: {
          color: { rgba: colorvalue }
        }
      },
      positions: {
        cartographicDegrees: referencesvalues
      }
    }
  };

  packetArray.push(packet);
}

export function createPolygon(
  id,
  name,
  description,
  colorvalue,
  outlinecolorvalue,
  extrudeheight,
  polygonPositions,
  results
) {
  const packet = {
    id: String(id),
    name: String(name ?? ""),
    description: String(description ?? ""),
    polygon: {
      fill: true,
      followSurface: true,
      material: {
        solidColor: {
          color: {
            rgba: colorvalue
          }
        }
      },
      outline: true,
      outlineColor: { rgba: outlinecolorvalue },
      positions: {
        cartographicDegrees: polygonPositions // Wichtig: Explizit angeben für Cesium
      },
      extrudedHeight: extrudeheight
    }
  };
  results.push(packet);
  return results;
}
