import { readFile } from "node:fs/promises";
import JSON5 from "json5";
import pg from "pg";
import express from "express";
import request from "supertest";
import { rotateGeographicPoints } from "leylines-solids";
import { createH3Grid, getH3Grid, parseH3Options } from "../lib/h3Grid.js";

// Opt-in only. Uses the user's existing SSH tunnel; never writes to the database.
const describeDatabase = process.env.H3_TEST_CONFIG ? describe : xdescribe;
describeDatabase("H3 grid live database (localhost:5432)", () => {
  let pool;
  beforeAll(async () => {
    const config = JSON5.parse(
      await readFile(process.env.H3_TEST_CONFIG, "utf8")
    );
    pool = new pg.Pool({
      host: "localhost",
      port: 5432,
      user: config.pgUser,
      password: config.pgPass,
      database: config.pgDatabase,
      connectionTimeoutMillis: 5000,
      statement_timeout: 15000
    });
  });
  afterAll(async () => {
    await pool?.end();
  });

  it("serves a real database grid over HTTP as CZML", async () => {
    const app = express();
    app.get("/api/h3/grid", (req, res) => createH3Grid(req, res, pool));
    const response = await request(app)
      .get("/api/h3/grid?scope=disk&resolution=7&lat=48&lon=9&k=5&width=50")
      .expect(200)
      .expect("Content-Type", /json/);
    expect(response.body[0].properties.cellCount).toBe(91);
    expect(response.body[0].properties.edgeCount).toBe(306);
    expect(response.body[1].corridor.width).toBe(50);
  });

  function checkPackets(packets) {
    expect(new Set(packets.map((packet) => packet.id)).size).toBe(
      packets.length
    );
    expect(packets[0].properties.edgeCount).toBe(packets.length - 1);
    for (const packet of packets.slice(1)) {
      expect(Object.hasOwn(packet.corridor, "height")).toBeFalse();
      expect(Object.hasOwn(packet.corridor, "extrudedHeight")).toBeFalse();
      const positions = packet.corridor.positions.cartographicDegrees;
      expect(positions.length).toBeGreaterThanOrEqual(6);
      expect(positions.length % 3).toBe(0);
      for (let i = 0; i < positions.length; i += 3) {
        expect(Math.abs(positions[i])).toBeLessThanOrEqual(180);
        expect(Math.abs(positions[i + 1])).toBeLessThanOrEqual(90);
        expect(positions[i + 2]).toBe(0);
      }
    }
  }

  for (const [resolution, cells, edges] of [
    [0, 122, 360],
    [1, 842, 2520],
    [2, 5882, 17640]
  ]) {
    it(`creates the complete resolution ${resolution} grid without duplicate edges`, async () => {
      const packets = await getH3Grid(
        pool,
        parseH3Options({ resolution: String(resolution) })
      );
      expect(packets[0].properties.cellCount).toBe(cells);
      expect(packets[0].properties.edgeCount).toBe(edges);
      checkPackets(packets);
      if (resolution === 1) {
        expect(
          packets.some(
            (packet) =>
              packet.corridor?.positions.cartographicDegrees.length > 6
          )
        ).toBeTrue();
      }
    });
  }

  it("supports polar, antimeridian, high-resolution and maximum-radius disks", async () => {
    for (const query of [
      { resolution: "3", lat: "90", lon: "180", k: "5" },
      { resolution: "15", lat: "0", lon: "179.999999", k: "0" },
      { resolution: "7", lat: "48", lon: "9", k: "44" }
    ]) {
      const packets = await getH3Grid(
        pool,
        parseH3Options({ scope: "disk", ...query })
      );
      checkPackets(packets);
      expect(packets[0].properties.cellCount).toBeLessThanOrEqual(5941);
    }
  }, 20000);

  it("handles pentagons as five edges, not six", async () => {
    const { rows } = await pool.query(
      "SELECT h3_cell_to_latlng(cell) AS center FROM h3_get_pentagons(1) cell LIMIT 1"
    );
    const { x: lat, y: lon } = rows[0].center;
    const packets = await getH3Grid(
      pool,
      parseH3Options({
        scope: "disk",
        resolution: "1",
        lat: String(lat),
        lon: String(lon),
        k: "0"
      })
    );
    expect(packets[0].properties.cellCount).toBe(1);
    expect(packets[0].properties.edgeCount).toBe(5);
    checkPackets(packets);
  });

  it("restores the connection's statement timeout after the transaction", async () => {
    const before = (await pool.query("SHOW statement_timeout")).rows;
    await getH3Grid(pool, parseH3Options({ resolution: "0" }));
    expect((await pool.query("SHOW statement_timeout")).rows).toEqual(before);
  });

  it("rotates all resolution-1 edges reversibly while preserving IDs and face-crossing vertices", async () => {
    const base = { resolution: "1" };
    const transformation = {
      sourceLatitude: "48",
      sourceLongitude: "9",
      targetLatitude: "90",
      targetLongitude: "180",
      bearing: "37"
    };
    const original = await getH3Grid(pool, parseH3Options(base));
    const rotated = await getH3Grid(
      pool,
      parseH3Options({ ...base, ...transformation })
    );
    expect(rotated[0].properties.cellCount).toBe(842);
    expect(rotated[0].properties.edgeCount).toBe(2520);
    expect(rotated[0].properties.h3IndexSpace).toBe("source");
    checkPackets(rotated);
    for (let i = 1; i < original.length; i++) {
      expect(rotated[i].id).toBe(original[i].id);
      const before = original[i].corridor.positions.cartographicDegrees;
      const after = rotated[i].corridor.positions.cartographicDegrees;
      expect(after.length).toBe(before.length);
      const points = [];
      for (let j = 0; j < after.length; j += 3) {
        points.push(after.slice(j, j + 3));
      }
      const restored = rotateGeographicPoints(points, {
        sourceLatitude: 90,
        sourceLongitude: 180,
        targetLatitude: 48,
        targetLongitude: 9,
        bearing: -37
      }).flat();
      for (let j = 0; j < before.length; j++) {
        expect(restored[j]).toBeCloseTo(before[j], 8);
      }
    }
  });

  it("moves a regional selection without changing which H3 cells were selected", async () => {
    const query = {
      scope: "disk",
      resolution: "7",
      lat: "48",
      lon: "9",
      k: "5"
    };
    const original = await getH3Grid(pool, parseH3Options(query));
    const rotated = await getH3Grid(
      pool,
      parseH3Options({
        ...query,
        sourceLatitude: "48",
        sourceLongitude: "9",
        targetLatitude: "-30",
        targetLongitude: "-179",
        bearing: "-90"
      })
    );
    expect(rotated.map((packet) => packet.id)).toEqual(
      original.map((packet) => packet.id)
    );
    expect(rotated[0].properties.cellCount).toBe(91);
    expect(rotated[1].corridor.positions.cartographicDegrees).not.toEqual(
      original[1].corridor.positions.cartographicDegrees
    );
    checkPackets(rotated);
  });
});
