import express from "express";
import pg from "pg";
import request from "supertest";
import initRoutes from "../lib/api.js";
import { createArrow } from "../lib/leylines.js";

describe("Leylines arrow API", () => {
  const url = "/api/arrow/history/path/atlantis/20/255,215,0,196";
  let app, rows, client, pool;
  beforeEach(() => {
    rows = [
      {
        name: "Atlantis",
        description: "Route",
        geometry: {
          type: "MultiLineString",
          coordinates: [
            [
              [10, 20],
              [30, 40]
            ]
          ]
        }
      }
    ];
    client = {
      query: jasmine.createSpy("query").and.callFake(async () => ({ rows })),
      release: jasmine.createSpy("release")
    };
    pool = { connect: jasmine.createSpy("connect").and.resolveTo(client) };
    app = express();
    app.get("/api/arrow/:schema/:table/:group/:width/:color", (req, res) =>
      createArrow(req, res, pool)
    );
  });

  it("queries the separately quoted schema/table and returns valid numeric CZML", async () => {
    const res = await request(app).get(url).expect(200);
    const [sql, values] = client.query.calls.first().args;
    expect(sql).toContain('FROM "history"."path" WHERE "group" = $1');
    expect(sql).toContain("ST_AsGeoJSON(geom)::json");
    expect(sql).not.toContain('""history""');
    expect(values).toEqual(["atlantis"]);
    expect(res.body[0]).toEqual(
      jasmine.objectContaining({ id: "document", version: "1.0" })
    );
    const polyline = res.body[1].polyline;
    expect(polyline.width).toBe(20);
    expect(polyline.material.polylineArrow.color.rgba).toEqual([
      255, 215, 0, 196
    ]);
    expect(polyline.positions.cartographicDegrees).toEqual([
      10, 20, 0, 30, 40, 0
    ]);
    expect(polyline.clampToGround).toBeTrue();
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("keeps disconnected MultiLineString parts separate and preserves their direction", async () => {
    rows[0].geometry.coordinates.push([
      [80, -20],
      [70, -10]
    ]);
    const res = await request(app).get(url).expect(200);
    expect(res.body.length).toBe(3);
    expect(res.body[1].polyline.positions.cartographicDegrees).toEqual([
      10, 20, 0, 30, 40, 0
    ]);
    expect(res.body[2].polyline.positions.cartographicDegrees).toEqual([
      80, -20, 0, 70, -10, 0
    ]);
    expect(new Set(res.body.map((p) => p.id)).size).toBe(3);
  });

  it("supports LineStrings, Z coordinates and very small numeric coordinates", async () => {
    rows[0].geometry = {
      type: "LineString",
      coordinates: [
        [1e-8, -20, 100],
        [30, 40, 200]
      ]
    };
    const res = await request(app).get(url).expect(200);
    expect(res.body[1].polyline.positions.cartographicDegrees).toEqual([
      1e-8, -20, 100, 30, 40, 200
    ]);
  });

  it("returns deterministic packet IDs for repeated identical requests", async () => {
    const first = await request(app).get(url).expect(200);
    const second = await request(app).get(url).expect(200);
    expect(second.body).toEqual(first.body);
  });

  it("returns only the document for an empty group, null or empty geometries", async () => {
    for (const data of [
      [],
      [{ geometry: null }],
      [
        {
          name: "Empty",
          geometry: { type: "MultiLineString", coordinates: [[]] }
        }
      ]
    ]) {
      rows = data;
      const res = await request(app).get(url).expect(200);
      expect(res.body.length).toBe(1);
    }
  });

  for (const width of ["0", "-1", "NaN", "Infinity", "%20"]) {
    it(`rejects invalid width ${width} without DB access`, async () => {
      const res = await request(app)
        .get(url.replace("/20/", `/${width}/`))
        .expect(400);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(pool.connect).not.toHaveBeenCalled();
    });
  }
  for (const color of [
    "256,0,0,255",
    "-1,0,0,255",
    "255,215,,196",
    "red",
    "1.5,0,0,255"
  ]) {
    it(`rejects invalid RGBA ${color} without DB access`, async () => {
      await request(app).get(url.replace("255,215,0,196", color)).expect(400);
      expect(pool.connect).not.toHaveBeenCalled();
    });
  }

  it("keeps the group as a bound SQL value", async () => {
    const group = "atlantis' OR 1=1 --";
    await request(app)
      .get(url.replace("/atlantis/", `/${encodeURIComponent(group)}/`))
      .expect(200);
    expect(client.query.calls.first().args[1]).toEqual([group]);
    expect(client.query.calls.first().args[0]).not.toContain(group);
  });

  for (const geometry of [
    { type: "Point", coordinates: [10, 20] },
    { type: "LineString", coordinates: [[0, 0]] },
    {
      type: "LineString",
      coordinates: [
        [0, 0],
        [181, 30]
      ]
    },
    {
      type: "LineString",
      coordinates: [
        [0, 0],
        [10, 91]
      ]
    },
    {
      type: "LineString",
      coordinates: [
        [0, 0],
        [10, 20, null]
      ]
    }
  ]) {
    it(`rejects invalid geometry and releases its connection: ${JSON.stringify(geometry)}`, async () => {
      spyOn(console, "error");
      rows[0].geometry = geometry;
      const res = await request(app).get(url).expect(500);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(client.release).toHaveBeenCalledTimes(1);
    });
  }

  it("releases its connection when SQL fails and returns no DB details", async () => {
    spyOn(console, "error");
    client.query.and.rejectWith(new Error("private SQL detail"));
    const res = await request(app).get(url).expect(500);
    expect(res.body).toEqual({ error: "Internal Server Error" });
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("works on the actual API router and retains schema validation", async () => {
    spyOn(pg.Pool.prototype, "connect").and.resolveTo(client);
    const routedApp = express();
    routedApp.use("/api", initRoutes({}));
    await request(routedApp).get(url).expect(200);
    await request(routedApp)
      .get(url.replace("/history/", "/pg_catalog/"))
      .expect(403);
  });
});
