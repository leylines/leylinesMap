import { readFile } from "node:fs/promises";
import express from "express";
import JSON5 from "json5";
import pg from "pg";
import request from "supertest";
import { createGplates, GPLATES } from "../lib/gplates.js";
import {
  createGplatesPoints,
  createGplatesCoastlines
} from "../lib/gplatesCzml.js";

// Explicit opt-in: sends leylines.poi coordinates to the public GPlates service.
const describeLive = process.env.GPLATES_TEST_CONFIG ? describe : xdescribe;
describeLive("GPlates live database and external service", () => {
  let pool, app;
  beforeAll(async () => {
    const config = JSON5.parse(
      await readFile(process.env.GPLATES_TEST_CONFIG, "utf8")
    );
    pool = new pg.Pool({
      host: "localhost",
      port: 5432,
      user: config.pgUser,
      password: config.pgPass,
      database: config.pgDatabase,
      connectionTimeoutMillis: 5000,
      statement_timeout: 10000
    });
    app = express();
    app.get("/api/gplates", (req, res) => createGplates(req, res, pool));
    app.get("/api/gplates/points", (req, res) =>
      createGplatesPoints(req, res, pool)
    );
    app.get("/api/gplates/coastlines", createGplatesCoastlines);
  });
  afterAll(async () => {
    await pool?.end();
  });

  it("reconstructs present-day POIs as valid GeoJSON at time=0", async () => {
    const { rows } = await pool.query(
      "SELECT id, x_coord, y_coord FROM leylines.poi ORDER BY id"
    );
    const originals = new Map(rows.map((row) => [row.id, row]));
    const res = await request(app)
      .get("/api/gplates?time=0")
      .expect(200)
      .expect("Content-Type", /application\/geo\+json/);
    expect(res.body.type).toBe("FeatureCollection");
    expect(res.body.metadata.inputCount).toBe(rows.length);
    expect(res.body.metadata.model).toBe(GPLATES.model);
    expect(res.body.features.length).toBe(res.body.metadata.returnedCount);
    for (const feature of res.body.features) {
      const source = originals.get(feature.id);
      expect(source).toBeDefined();
      expect(feature.geometry.type).toBe("Point");
      // GWS rounds reconstructed coordinates to four decimal places.
      expect(feature.geometry.coordinates[0]).toBeCloseTo(source.x_coord, 3);
      expect(feature.geometry.coordinates[1]).toBeCloseTo(source.y_coord, 3);
    }
  }, 90000);

  it("reconstructs time=100 while retaining POI identities and counting missing points", async () => {
    const res = await request(app).get("/api/gplates?time=100").expect(200);
    const { metadata, features } = res.body;
    expect(metadata.timeMa).toBe(100);
    expect(
      metadata.returnedCount +
        metadata.invalidSourceCount +
        metadata.unreconstructedCount
    ).toBe(metadata.inputCount);
    expect(new Set(features.map((feature) => feature.id)).size).toBe(
      features.length
    );
    for (const feature of features) {
      const [lon, lat] = feature.geometry.coordinates;
      expect(Number.isFinite(lon) && Math.abs(lon) <= 180).toBeTrue();
      expect(Number.isFinite(lat) && Math.abs(lat) <= 90).toBeTrue();
      expect(feature.properties.id).toBe(feature.id);
    }
  }, 90000);

  it("returns CZML points and motion paths for all valid POIs", async () => {
    const res = await request(app)
      .get("/api/gplates/points?time=100&model=ZAHIROVIC2022")
      .expect(200);
    expect(res.body[0].id).toBe("document");
    const points = res.body.filter((packet) => packet.point);
    const paths = res.body.filter((packet) => packet.polyline);
    expect(points.length).toBe(res.body[0].properties.returnedCount);
    expect(paths.length).toBe(res.body[0].properties.pathCount);
    expect(paths.length).toBeGreaterThan(0);
    const byId = new Map(points.map((point) => [point.id, point]));
    for (const path of paths) {
      const point = byId.get(path.id.replace(/-path$/, ""));
      expect(point).toBeDefined();
      const coords = path.polyline.positions.cartographicDegrees;
      expect(coords.slice(0, 3)).toEqual([
        point.properties.sourceLongitude,
        point.properties.sourceLatitude,
        0
      ]);
      expect(coords.slice(-3)).toEqual(point.position.cartographicDegrees);
    }
  }, 90000);

  it("returns reconstructed coastlines as ground polygons", async () => {
    const res = await request(app)
      .get("/api/gplates/coastlines?time=100&model=ZAHIROVIC2022")
      .expect(200);
    expect(res.body[0].properties.polygonCount).toBeGreaterThan(0);
    expect(res.body.length - 1).toBe(res.body[0].properties.polygonCount);
    for (const packet of res.body.slice(1)) {
      expect(
        packet.polygon.positions.cartographicDegrees.length
      ).toBeGreaterThanOrEqual(12);
      expect(packet.polygon.extrudedHeight).toBeUndefined();
    }
  }, 90000);
});
