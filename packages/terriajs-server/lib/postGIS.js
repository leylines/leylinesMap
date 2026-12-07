"use strict";

import * as geometry from "./createGeometry.js";
import * as html from "./createHTML.js";
import * as kml from "./createKml.js";
import * as czml from "./createCzml.js";
import { lineParts, polygonParts } from "./geojsonGeometry.js";

function normalizedPoint(source, index) {
  const row = { ...source };
  const coords =
    row._point_geometry?.type === "Point"
      ? row._point_geometry.coordinates
      : [];
  const x = row.x_coord ?? coords[0],
    y = row.y_coord ?? coords[1];
  if (x === null || x === undefined || y === null || y === undefined)
    return null;
  if (
    (typeof x === "string" && !x.trim()) ||
    (typeof y === "string" && !y.trim())
  )
    return null;
  row.x_coord = Number(x);
  row.y_coord = Number(y);
  row.z_coord = Number(row.z_coord ?? coords[2] ?? 0);
  if (
    !Number.isFinite(row.x_coord) ||
    Math.abs(row.x_coord) > 180 ||
    !Number.isFinite(row.y_coord) ||
    Math.abs(row.y_coord) > 90 ||
    !Number.isFinite(row.z_coord)
  )
    return null;
  row.id ??= row.gid ?? `point-${index}`;
  return row;
}

function gisEdges(rows, linewidth, color) {
  const packets = [];
  for (const [id, row] of rows.entries()) {
    const geojson =
      typeof row.geom === "string" ? JSON.parse(row.geom) : row.geom;
    const description = html.createFeatureInfo(
      { name: id, description: id },
      "line",
      "internal"
    );
    for (const [part, polyline] of lineParts(geojson).entries()) {
      geometry.createGisCorridor(
        packets,
        part === 0 ? id : `${id}_${part}`,
        polyline,
        id,
        description,
        linewidth,
        color
      );
    }
  }
  return packets;
}

export async function pgCreatePoint(
  pool,
  schema,
  table,
  filterField,
  type,
  image,
  presentation
) {
  const client = await pool.connect();
  let rows;

  try {
    const escapedSchema = client.escapeIdentifier(schema);
    const escapedTable = client.escapeIdentifier(table);
    const fullTableName = `${escapedSchema}.${escapedTable}`;

    const escapedFilter = filterField
      ? client.escapeIdentifier(filterField)
      : null;

    const sql = `
      SELECT *, ST_AsGeoJSON(geom)::json AS _point_geometry FROM ${fullTableName}
      ${escapedFilter && type ? `WHERE ${escapedFilter} = $1` : ""}`;

    const result =
      escapedFilter && type
        ? await client.query(sql, [type])
        : await client.query(sql);

    rows = result.rows;
  } catch (error) {
    console.error("Database Error in pgCreatePoint:", error);
    throw error;
  } finally {
    client.release();
  }

  let iconFolderBase, defaultIconName, initialScale;
  let scaleSymbols = false;
  const pixelOffset = [0, 0];

  if (
    schema === "interfaithmary" ||
    schema === "sacredsites" ||
    schema === "unesco" ||
    schema === "starcities" ||
    schema === "cartedeshautslieux"
  ) {
    defaultIconName = image;
    initialScale = 0;
    scaleSymbols = true;
  } else if (image) {
    iconFolderBase = "icons";
    defaultIconName = image;
    initialScale = 0.2;
  } else if (schema === "leylines") {
    iconFolderBase = "poi";
    defaultIconName = type;
    initialScale = 0.04;
    scaleSymbols = true;
  } else if (schema === "ramar") {
    iconFolderBase = `${schema}`;
    defaultIconName = type;
    initialScale = 0.5;
  } else {
    iconFolderBase = `${schema}`;
    defaultIconName = type;
    initialScale = 0.5;
    scaleSymbols = true;
  }

  const newPackets = [];

  for (let i = 0; i < rows.length; i++) {
    let importance = 10;
    const row = normalizedPoint(rows[i], i);
    if (!row) continue;
    const featureDescription = html.createFeatureInfo(row, schema, "internal");
    const activeIconName = String(
      row.icon || defaultIconName || "default"
    ).toLowerCase();
    const finalScale = row.importance
      ? (0.1 * row.importance + 1) * initialScale
      : initialScale;
    if (row.importance) {
      importance = row.importance * 2;
    }
    const finalIcon =
      initialScale === 0
        ? activeIconName
        : `/images/${iconFolderBase}/${activeIconName}.png`;
    czml.createPoint(
      newPackets,
      row,
      featureDescription,
      scaleSymbols,
      importance,
      finalScale,
      finalIcon,
      pixelOffset,
      presentation
        ? {
            ...presentation,
            source: `${schema}.${table}`,
            fields: {
              schema,
              table,
              type: row.type ?? type ?? "default",
              icon: row.icon ?? activeIconName,
              activeIconName
            }
          }
        : undefined
    );
  }

  return newPackets;
}

export async function pgFindPOI(
  pool,
  points,
  lines,
  distance,
  color,
  presentation
) {
  const wktLines = lines
    .map((line) => {
      const p1 = points[line[0]];
      const p2 = points[line[1]];
      return `(${p1[1]} ${p1[2]} 0, ${p2[1]} ${p2[2]} 0)`;
    })
    .join(",");

  const client = await pool.connect();
  const newPackets = [];

  try {
    const selectPoints = `
      SELECT id, name, description, importance, x_coord, y_coord, z_coord
      FROM leylines.poi
      WHERE ST_DWithin(
        geom::geography, 
        ST_GeomFromText($1, 4326)::geography, 
        $2,
        false -- Der "use_spheroid" Parameter auf false spart Rechenzeit und verhindert oft Artefakte
      )
    `;

    const { rows } = await client.query(selectPoints, [
      `MULTILINESTRINGZ(${wktLines})`,
      distance
    ]);

    // 3. Icons und Pakete (Synchron!)
    const iconColor = `${color[0]}-${color[1]}-${color[2]}`;

    for (const [index, source] of rows.entries()) {
      const row = normalizedPoint(source, index);
      if (!row) continue;
      // Wir bereiten das Objekt für createFeatureInfo vor
      const featureDescription = html.createFeatureInfo(row, "poi", "internal");

      const icon = `/images/icons/star_${iconColor}.svg`;
      //const finalScale = row.importance * 0.03;
      const importance = row.importance * 2;

      // Wir pushen direkt in unser neues Array
      czml.createPoint(
        newPackets,
        row,
        featureDescription,
        true,
        importance,
        0.3,
        icon,
        [0, 0],
        presentation
          ? { ...presentation, source: "grid.poi", sourceColor: color }
          : undefined
      );
    }
  } catch (error) {
    console.error("Error in pgFindPOI:", error);
    throw error;
  } finally {
    client.release();
  }

  return newPackets;
}

export async function pgFindGisPOI(
  pool,
  group,
  distance,
  color,
  type = "%",
  maintable = '"leylines"."lines"',
  presentation
) {
  const client = await pool.connect();
  const newPackets = [];

  // SQL-Logik für den Typ-Filter (wie in pgGetMultiline)
  const typeCondition = type === "%" ? "" : `AND to_jsonb(g)->>'type' = $3`;

  const selectPoints = `
    SELECT DISTINCT l.id, l.name, l.description, l.importance, l.x_coord, l.y_coord, l.z_coord
    FROM leylines.poi l
    INNER JOIN ${maintable} g ON g."group" = $1 ${typeCondition}
    WHERE ST_DWithin(l.geom::geography, g.geom::geography, $2)
  `;

  try {
    const { rows } = await client.query(
      selectPoints,
      type === "%" ? [group, distance] : [group, distance, type]
    );

    // Icon-Pfad einmalig vorbereiten
    const iconColor = `${color[0]}-${color[1]}-${color[2]}`;
    const icon = `/images/icons/star_${iconColor}.svg`;

    for (const [index, source] of rows.entries()) {
      const row = normalizedPoint(source, index);
      if (!row) continue;
      const featureDescription = html.createFeatureInfo(row, "poi", "internal");
      //const finalScale = row.importance * 0.03;

      // Wir nutzen die neue synchrone czml.createPoint
      czml.createPoint(
        newPackets,
        row,
        featureDescription,
        true,
        row.importance,
        0.03,
        icon,
        [0, 0],
        presentation
          ? {
              ...presentation,
              source: "line.poi",
              sourceColor: color,
              fields: { group }
            }
          : undefined
      );
    }
  } catch (error) {
    console.error("Error in pgFindGisPOI:", error.message);
    throw error;
  } finally {
    client.release();
  }

  return newPackets;
}

export async function pgGetDelaunay(pool, maintable, linewidth, color, group) {
  const client = await pool.connect();
  const sql = `
    WITH edges AS (
      SELECT (ST_Dump(ST_DelaunayTriangles(ST_Collect(geom::geometry), 0.0, 1))).geom AS geom 
      FROM ${maintable}
      ${group ? 'WHERE "group" = $1' : ""}
    ) 
    SELECT ST_AsGeoJson(geom) as geom FROM edges`;

  let rows;

  try {
    const result = group
      ? await client.query(sql, [group])
      : await client.query(sql);
    rows = result.rows;
  } catch (error) {
    console.error("Database Error in pgGetDelaunay:", error);
    throw error;
  } finally {
    client.release();
  }

  return gisEdges(rows, linewidth, color);
}

export async function pgGetVoronoi(pool, maintable, linewidth, color, group) {
  const client = await pool.connect();
  const sql = `
    WITH edges AS (
      SELECT (ST_Dump(ST_VoronoiLines(ST_Collect(geom::geometry), 0.0))).geom AS geom 
      FROM ${maintable}
      ${group ? 'WHERE "group" = $1' : ""}
    ) 
    SELECT ST_AsGeoJSON((ST_Dump(ST_CollectionExtract(
      ST_Intersection(geom, ST_MakeEnvelope(-180, -90, 180, 90, 4326)), 2))).geom) AS geom
    FROM edges`;

  let rows;

  try {
    const result = group
      ? await client.query(sql, [group])
      : await client.query(sql);
    rows = result.rows;
  } catch (error) {
    console.error("Database Error in pgGetVoronoi:", error);
    throw error;
  } finally {
    client.release();
  }

  return gisEdges(rows, linewidth, color);
}

export async function pgGetMultiline(
  pool,
  maintable,
  group,
  linewidth,
  color,
  type = "%"
) {
  const client = await pool.connect();
  const newPackets = [];

  const typeCondition = type === "%" ? "" : `AND to_jsonb(t)->>'type' = $2`;
  const select = `SELECT COALESCE(to_jsonb(t)->>'id', to_jsonb(t)->>'gid') AS id,
    name, description, ST_AsGeoJSON(geom)::json AS geojson FROM ${maintable} t
    WHERE "group" = $1 ${typeCondition} ORDER BY name, ST_AsEWKB(geom)`;

  try {
    const { rows } = await client.query(
      select,
      type === "%" ? [group] : [group, type]
    );

    for (const [rowIndex, row] of rows.entries()) {
      lineParts(row.geojson).forEach((polyline, index) => {
        const featureDescription = html.createFeatureInfo(
          row,
          "line",
          "internal"
        );
        const segmentId = `${row.id ?? rowIndex}_${index}`;

        geometry.createGisCorridor(
          newPackets,
          segmentId,
          polyline,
          row.name,
          featureDescription,
          linewidth,
          color
        );
      });
    }
  } finally {
    client.release();
  }
  return newPackets;
}

export async function pgExportMultiline(
  kmlfile,
  pool,
  maintable,
  group,
  type = "%"
) {
  const client = await pool.connect();

  const filtered = type && type !== "%";
  const typeQuery = filtered ? `AND to_jsonb(t)->>'type' = $2` : "";

  const query = {
    text: `SELECT name, description, ST_AsGeoJSON(geom)::json AS geojson
           FROM ${maintable} t WHERE "group" = $1 ${typeQuery}
           ORDER BY name, ST_AsEWKB(geom)`,
    values: filtered ? [group, type] : [group]
  };
  try {
    const { rows } = await client.query(query);
    for (const row of rows) {
      const featureDescription = html.createFeatureInfo(
        row,
        "line",
        "internal"
      );
      // Wir nutzen deine createLine Funktion
      for (const line of lineParts(row.geojson)) {
        const coords = [];
        for (let i = 0; i < line.length; i += 3) {
          coords.push(line.slice(i, i + 3).join(","));
        }
        const placemark = kml.createLine(
          row.name,
          featureDescription,
          group,
          coords
        );
        kmlfile.push(placemark);
      }
    }
  } finally {
    client.release();
  }
  return kmlfile;
}

export async function pgExportPoint(pool, sql, param, type) {
  const client = await pool.connect();
  let pointsString = "";

  try {
    const { rows } = await client.query(sql, param);

    for (const [index, source] of rows.entries()) {
      const row = normalizedPoint(source, index);
      if (!row) continue;
      // Wir rufen die neue synchrone Funktion auf
      // Beachte: Wir hängen den String einfach mit += an.
      pointsString += kml.createPoint(
        row.name,
        row.description,
        row.x_coord,
        row.y_coord,
        row.z_coord,
        type
      );
    }
  } catch (error) {
    console.error("Error in pgExportPoint:", error.message);
    throw error;
  } finally {
    client.release();
  }

  return pointsString;
}

export async function pgCreateLine(
  pool,
  czmlfile,
  maintable,
  group,
  linewidth,
  color
) {
  const client = await pool.connect();

  const select = `SELECT ST_AsGeoJSON(geom)::json AS geojson, name, description FROM ${maintable} WHERE "group" = $1`;

  try {
    const { rows } = await client.query(select, [group]);
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].description === "Straight") {
        color = [255, 0, 0, 128];
        linewidth = 6000;
      } else if (rows[i].description === "Follow") {
        color = [255, 255, 0, 128];
        linewidth = 6000;
      } else if (rows[i].description === "Circle") {
        color = [255, 165, 0, 128];
        linewidth = 12000;
      }
      for (const [part, multiline] of lineParts(rows[i].geojson).entries()) {
        czml.createCorridor(
          `${i}-${part}`,
          rows[i].name,
          rows[i].description,
          linewidth,
          color,
          multiline,
          czmlfile
        );
      }
    }
  } finally {
    client.release();
  }
  return czmlfile;
}

export async function pgCreateArrow(pool, maintable, group, linewidth, color) {
  const client = await pool.connect();
  const newPackets = [];

  // The caller already quotes schema and table separately. Quoting the entire
  // qualified name again would look for a single relation containing dots/quotes.
  // Do not assume an id column: history.path, for example, has a gid instead.
  const select = `SELECT ST_AsGeoJSON(geom)::json AS geometry, name, description
    FROM ${maintable} WHERE "group" = $1
    ORDER BY name, ST_AsEWKB(geom), description`;

  try {
    const { rows } = await client.query(select, [group]);

    for (const [rowIndex, row] of rows.entries()) {
      if (row.geometry === null) continue;
      const { type, coordinates } = row.geometry;
      const lines =
        type === "LineString"
          ? [coordinates]
          : type === "MultiLineString"
            ? coordinates
            : null;
      if (!Array.isArray(lines)) {
        throw new Error(
          "Arrow geometry must be a LineString or MultiLineString"
        );
      }
      const description = html.createFeatureInfo(row, "arrow", "internal");
      for (const [partIndex, line] of lines.entries()) {
        if (!Array.isArray(line)) throw new Error("Invalid arrow coordinates");
        if (line.length === 0) continue;
        if (line.length < 2)
          throw new Error("An arrow needs at least two positions");
        const positions = line.flatMap((point) => {
          if (
            !Array.isArray(point) ||
            point.length < 2 ||
            !Number.isFinite(point[0]) ||
            Math.abs(point[0]) > 180 ||
            !Number.isFinite(point[1]) ||
            Math.abs(point[1]) > 90 ||
            (point[2] !== undefined && !Number.isFinite(point[2]))
          ) {
            throw new Error("Invalid arrow longitude, latitude or height");
          }
          return [point[0], point[1], point[2] ?? 0];
        });
        // Keep multipart boundaries and direction; never bridge disconnected
        // parts or reinterpret a Z coordinate as the next longitude.
        czml.createArrowCarto(
          `arrow-${rowIndex}-${partIndex}`,
          row.name,
          description,
          linewidth,
          color,
          positions,
          newPackets
        );
      }
    }
  } finally {
    client.release();
  }
  return newPackets;
}

export async function pgCreateArea(
  czmlfile,
  pool,
  schema,
  table,
  name,
  color,
  outlinecolor,
  extrudeheight
) {
  const client = await pool.connect();
  try {
    const escapedSchema = client.escapeIdentifier(schema);
    const escapedTable = client.escapeIdentifier(table);
    const fullTableName = `${escapedSchema}.${escapedTable}`;
    const query = {
      text: `SELECT name, description,
       ST_AsGeoJSON((ST_Dump(geom)).geom)::json as geojson
       FROM ${fullTableName} 
       WHERE name = $1`,
      values: [name]
    };
    const { rows } = await client.query(query);

    rows.forEach((row, index) => {
      const geom = row.geojson;
      for (const [part, rings] of polygonParts(geom).entries()) {
        const uniqueId = `${row.name}_${index}_${part}`;
        czml.createPolygon(
          uniqueId,
          row.name,
          row.description,
          color,
          outlinecolor,
          extrudeheight,
          rings[0],
          czmlfile
        );
        if (rings.length > 1) {
          czmlfile[czmlfile.length - 1].polygon.holes = {
            cartographicDegrees: rings.slice(1)
          };
        }
      }
    });
  } catch (err) {
    console.error("Fehler in pgCreateArea:", err);
    throw err;
  } finally {
    client.release();
  }
  return czmlfile;
}
