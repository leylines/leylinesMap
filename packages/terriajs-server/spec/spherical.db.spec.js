import { readFile } from "node:fs/promises";
import express from "express";
import JSON5 from "json5";
import pg from "pg";
import request from "supertest";
import initRoutes from "../lib/api.js";

const describeDatabase = process.env.LEYLINES_API_TEST_CONFIG
  ? describe
  : xdescribe;
describeDatabase("Spherical/PostGIS live comparison (read-only)", () => {
  let app, pool;
  beforeAll(async () => {
    const config = JSON5.parse(
      await readFile(process.env.LEYLINES_API_TEST_CONFIG, "utf8")
    );
    pool = new pg.Pool({
      host: "localhost",
      port: 5432,
      user: config.pgUser,
      password: config.pgPass,
      database: config.pgDatabase,
      connectionTimeoutMillis: 5000,
      statement_timeout: 15000,
      options: "-c default_transaction_read_only=on"
    });
    app = express();
    app.use("/api", initRoutes({ pool }));
  });
  afterAll(async () => {
    await pool?.end();
  });

  function checkCzml(packets) {
    expect(packets[0].id).toBe("document");
    expect(new Set(packets.map((packet) => packet.id)).size).toBe(
      packets.length
    );
    for (const packet of packets.slice(1)) {
      const shape = packet.corridor ?? packet.polyline;
      expect(shape).toBeDefined();
      const p = shape.positions.cartographicDegrees;
      expect(p.length).toBeGreaterThanOrEqual(6);
      expect(p.length % 3).toBe(0);
      for (let i = 0; i < p.length; i += 3) {
        expect(Number.isFinite(p[i]) && Math.abs(p[i]) <= 180).toBeTrue();
        expect(
          Number.isFinite(p[i + 1]) && Math.abs(p[i + 1]) <= 90
        ).toBeTrue();
        expect(Number.isFinite(p[i + 2])).toBeTrue();
      }
    }
  }

  for (const kind of ["delaunay", "voronoi"]) {
    it(`serves both ${kind} implementations from the same POI inputs with matching styles`, async () => {
      const count = (
        await pool.query(
          "SELECT count(*)::integer AS count FROM leylines.poi source CROSS JOIN LATERAL ST_DumpPoints(source.geom) vertex"
        )
      ).rows[0].count;
      const old = await request(app)
        .get(`/api/${kind}/leylines/poi/50/0,255,255`)
        .expect(200);
      const spherical = await request(app)
        .get(`/api/${kind}-spherical/leylines/poi/50/0,255,255`)
        .expect(200);
      checkCzml(old.body);
      checkCzml(spherical.body);
      const metadata = spherical.body[0].properties;
      expect(metadata.inputPointCount).toBe(count);
      expect(
        metadata.uniquePointCount +
          metadata.invalidPointCount +
          metadata.duplicatePointCount
      ).toBe(count);
      expect(metadata.edgeCount * 2 + 1).toBe(spherical.body.length);
      expect(metadata.edgeCount).toBeGreaterThan(0);
      expect(spherical.body[1].corridor.width).toBe(old.body[1].corridor.width);
      expect(spherical.body[1].corridor.material).toEqual(
        old.body[1].corridor.material
      );
      expect(spherical.body[2].polyline.width).toBe(old.body[2].polyline.width);
    }, 20000);

    it(`supports ${kind} selection from grouped multipart geometry without requiring id/x/y columns`, async () => {
      const res = await request(app)
        .get(`/api/${kind}-spherical/history/path/50/0,255,255/atlantis`)
        .expect(200);
      checkCzml(res.body);
      expect(res.body[0].properties.group).toBe("atlantis");
      expect(res.body[0].properties.source).toBe("history.path");
      expect(res.body[0].properties.edgeCount).toBeGreaterThan(0);
    }, 20000);
  }
});
