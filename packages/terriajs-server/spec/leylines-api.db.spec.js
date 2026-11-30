import { readFile } from "node:fs/promises";
import express from "express";
import JSON5 from "json5";
import pg from "pg";
import request from "supertest";
import initRoutes from "../lib/api.js";

const describeDatabase = process.env.LEYLINES_API_TEST_CONFIG
  ? describe
  : xdescribe;
describeDatabase("Leylines API live read-only regression checks", () => {
  let pool, app, selectors;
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
    const pick = async (sql) => (await pool.query(sql)).rows[0].value;
    selectors = {
      megalithic: await pick(
        "SELECT type_id AS value FROM megalithic.sites WHERE type_id IS NOT NULL GROUP BY type_id ORDER BY count(*) LIMIT 1"
      ),
      carte: await pick(
        "SELECT category AS value FROM cartedeshautslieux.sites WHERE category IS NOT NULL GROUP BY category ORDER BY count(*) LIMIT 1"
      ),
      ramar: await pick(
        "SELECT object_type AS value FROM ramar.poi WHERE object_type IS NOT NULL GROUP BY object_type ORDER BY count(*) LIMIT 1"
      )
    };
  });
  afterAll(async () => {
    await pool?.end();
  });

  const checkCzml = (body) => {
    expect(body[0].id).toBe("document");
    expect(new Set(body.map((packet) => packet.id)).size).toBe(body.length);
    for (const packet of body) {
      expect(typeof packet.id).toBe("string");
      if (packet.position) {
        const [lon, lat, height] = packet.position.cartographicDegrees;
        expect(Number.isFinite(lon) && Math.abs(lon) <= 180).toBeTrue();
        expect(Number.isFinite(lat) && Math.abs(lat) <= 90).toBeTrue();
        expect(Number.isFinite(height)).toBeTrue();
      }
      for (const shape of [packet.polyline, packet.corridor, packet.polygon]) {
        const coordinates = shape?.positions?.cartographicDegrees;
        if (!coordinates) continue;
        for (let i = 0; i < coordinates.length; i += 3) {
          expect(
            Number.isFinite(coordinates[i]) && Math.abs(coordinates[i]) <= 180
          ).toBeTrue();
          expect(
            Number.isFinite(coordinates[i + 1]) &&
              Math.abs(coordinates[i + 1]) <= 90
          ).toBeTrue();
          expect(Number.isFinite(coordinates[i + 2])).toBeTrue();
        }
      }
    }
  };

  for (const path of [
    "/sites/leylines/poi/button_yellow",
    "/alesia/alesia/sites/star_255-255-66",
    "/poi/leylines/view_poi/type/Divine%20Confluence",
    "/interfaithMary/interfaithmary/sites/E6E400",
    "/sacredsites/sacredsites/sites/73C2FB",
    "/starcities/starcities/sites/000000",
    "/unesco/unesco/sites/category/Mixed/CEFF00",
    "/arrow/history/path/atlantis/20/255,215,0,196",
    "/line/history/path/atlantis/20/255,215,0,196",
    "/line/leylines/lines/armillary-1/20/255,255,66",
    "/areas/leylines/anomalies/Alaska",
    "/delaunay/leylines/poi/20/255,255,66",
    "/voronoi/leylines/poi/20/255,255,66",
    "/createGrid/0/0/0/star/platonic/cube/points",
    "/createGrid/0/0/0/triangle/platonic/cube/lines/off"
  ]) {
    it(`serves valid CZML: ${path}`, async () => {
      const res = await request(app).get(`/api${path}`).expect(200);
      expect(res.body.length).toBeGreaterThan(1);
      checkCzml(res.body);
    }, 20000);
  }

  it("supports the remaining filtered point-source families", async () => {
    for (const path of [
      `/megalithic/megalithic/sites/type_id/${encodeURIComponent(selectors.megalithic)}`,
      `/cartedeshautslieux/cartedeshautslieux/sites/category/${encodeURIComponent(selectors.carte)}/9C27B0`,
      `/ramar/ramar/poi/object_type/${encodeURIComponent(selectors.ramar)}`
    ]) {
      const res = await request(app).get(`/api${path}`).expect(200);
      expect(res.body.length).toBeGreaterThan(1);
      checkCzml(res.body);
    }
  }, 20000);

  for (const path of [
    "/exportGrid/0/0/0/triangle/platonic/cube/lines",
    "/exportGrid/0/0/0/platonic/platonic/cube/points",
    "/exportPoints/leylines/view_poi/Divine%20Confluence",
    "/exportLine/history/path/atlantis/20/255,215,0,196",
    "/exportLine/leylines/lines/armillary-1/20/255,255,66"
  ]) {
    it(`serves a complete KML document with resolvable styles: ${path}`, async () => {
      const res = await request(app).get(`/api${path}`).expect(200);
      expect(res.headers["content-type"]).toContain(
        "application/vnd.google-earth.kml+xml"
      );
      expect(res.text).toContain("<Placemark>");
      expect(res.text).toContain("</Document>");
      expect(res.text).not.toContain("NaN");
      const ids = [...res.text.matchAll(/\bid="([^"]+)"/g)].map(
        (match) => match[1]
      );
      expect(new Set(ids).size).toBe(ids.length);
      for (const [, ref] of res.text.matchAll(
        /<styleUrl>#([^<]+)<\/styleUrl>/g
      )) {
        expect(ids).toContain(ref);
      }
    }, 20000);
  }
});
