import express from "express";
import pg from "pg";
import request from "supertest";
import initRoutes from "../lib/api.js";
import { createCorridor } from "../lib/createCzml.js";
import { boundaryPositions, createH3Grid, H3_LIMITS } from "../lib/h3Grid.js";

describe("H3 grid API", () => {
  let app, client, pool, rows;
  beforeEach(() => {
    rows = [
      {
        id: "cell-a-cell-b",
        boundary: "((48,9),(49,10),(50,11))",
        cell_count: 1
      }
    ];
    client = {
      query: jasmine.createSpy("query").and.callFake(async (query) => ({
        rows: typeof query === "object" ? rows : []
      })),
      release: jasmine.createSpy("release")
    };
    pool = { connect: jasmine.createSpy("connect").and.resolveTo(client) };
    app = express();
    app.get("/api/h3/grid", (req, res) => createH3Grid(req, res, pool));
  });

  it("returns only unique corridor packets, a CZML header and metadata", async () => {
    const res = await request(app).get("/api/h3/grid?resolution=2").expect(200);
    expect(res.headers["cache-control"]).toBe("public, max-age=3600");
    expect(res.body.length).toBe(2);
    expect(res.body[0]).toEqual(
      jasmine.objectContaining({ id: "document", version: "1.0" })
    );
    expect(res.body[0].properties).toEqual({
      h3Resolution: 2,
      scope: "global",
      cellCount: 1,
      edgeCount: 1
    });
    expect(res.body[1].corridor.positions.cartographicDegrees).toEqual([
      9, 48, 0, 10, 49, 0, 11, 50, 0
    ]);
    expect(res.body[1].polyline).toBeUndefined();
    // height: 0 would disable Cesium's ground geometry path and can produce
    // triangular visibility artifacts on long, narrow corridors.
    expect(res.body[1].corridor.height).toBeUndefined();
    expect(res.body[1].corridor.extrudedHeight).toBeUndefined();
    expect(client.query.calls.first().args[0]).toBe("BEGIN READ ONLY");
    expect(client.query.calls.argsFor(1)[0]).toContain(
      "SET LOCAL statement_timeout"
    );
    expect(client.query.calls.argsFor(2)[0].text).toContain(
      "DISTINCT ON (first_cell, second_cell)"
    );
    expect(client.query.calls.argsFor(2)[0].values).toEqual([2]);
    expect(client.query.calls.mostRecent().args[0]).toBe("COMMIT");
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("binds disk parameters in latitude/longitude order and accepts styles", async () => {
    const res = await request(app)
      .get("/api/h3/grid")
      .query({
        scope: "disk",
        resolution: 15,
        lat: -90,
        lon: 180,
        k: 0,
        width: 0.1,
        color: "255,0,100,200"
      })
      .expect(200);
    expect(client.query.calls.argsFor(2)[0].values).toEqual([15, -90, 180, 0]);
    expect(res.body[1].corridor.width).toBe(0.1);
    expect(res.body[1].corridor.material.solidColor.color.rgba).toEqual([
      255, 0, 100, 200
    ]);
  });

  for (const query of [
    "",
    "resolution=",
    "resolution=NaN",
    "resolution=Infinity",
    "resolution=1.5",
    "resolution=-1",
    "resolution=16",
    "resolution=1&resolution=2",
    "resolution[x]=1",
    "resolution=0&scope=unknown",
    "resolution=0&lat=48",
    "resolution=0&unknown=20",
    "resolution=0&bearing=Infinity",
    "resolution=0&bearing=361",
    "resolution=0&bearing=-361",
    "resolution=0&bearing=1&bearing=2",
    "resolution=0&sourceLatitude=91",
    "resolution=0&sourceLongitude=-181",
    "resolution=0&targetLatitude=-91",
    "resolution=0&targetLongitude=181",
    "resolution=0&targetLongitude=NaN",
    "resolution=0&targetLatitude=",
    "resolution=0&width=0",
    "resolution=0&width=100001",
    "resolution=0&color=red",
    "resolution=0&color=256,0,0,0",
    "resolution=0&color=1,2,3",
    "resolution=0&scope=disk",
    "resolution=0&scope=disk&lat=91&lon=0",
    "resolution=0&scope=disk&lat=0&lon=-181",
    "resolution=0&scope=disk&lat=0&lon=0&k=45",
    "resolution=0&scope=disk&lat=0&lon=0&k=-1",
    "resolution=0;SELECT%201"
  ]) {
    it(`rejects invalid parameters before accessing the DB: ${query}`, async () => {
      const res = await request(app).get(`/api/h3/grid?${query}`).expect(400);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(pool.connect).not.toHaveBeenCalled();
    });
  }

  it("rejects high global resolutions before querying", async () => {
    await request(app).get("/api/h3/grid?resolution=3").expect(422);
    expect(pool.connect).not.toHaveBeenCalled();
  });

  it("preserves corridor output exactly for an explicit identity rotation", async () => {
    const original = await request(app)
      .get("/api/h3/grid?resolution=1")
      .expect(200);
    for (const bearing of [0, 360, -360]) {
      const identity = await request(app)
        .get("/api/h3/grid")
        .query({ resolution: 1, bearing })
        .expect(200);
      expect(identity.body.slice(1)).toEqual(original.body.slice(1));
      expect(identity.body[0].properties.h3IndexSpace).toBe("source");
      expect(identity.body[0].properties.transformation).toEqual({
        sourceLatitude: 0,
        sourceLongitude: 0,
        targetLatitude: 0,
        targetLongitude: 0,
        bearing
      });
    }
    expect(original.body[0].properties.transformation).toBeUndefined();
  });

  it("maps the anchor and all extra edge vertices without changing source selection or IDs", async () => {
    const res = await request(app)
      .get("/api/h3/grid")
      .query({
        scope: "disk",
        resolution: 7,
        lat: 48,
        lon: 9,
        k: 5,
        sourceLatitude: 48,
        sourceLongitude: 9,
        targetLatitude: 30,
        targetLongitude: 20,
        bearing: 15
      })
      .expect(200);
    const corridor = res.body[1].corridor;
    const positions = corridor.positions.cartographicDegrees;
    expect(positions.length).toBe(9);
    expect(positions[0]).toBeCloseTo(20, 10);
    expect(positions[1]).toBeCloseTo(30, 10);
    expect(positions[3]).not.toBe(10);
    expect(positions[6]).not.toBe(11);
    expect([positions[2], positions[5], positions[8]]).toEqual([0, 0, 0]);
    expect(corridor.height).toBeUndefined();
    expect(res.body[1].id).toBe("h3-cell-a-cell-b");
    expect(client.query.calls.argsFor(2)[0].values).toEqual([7, 48, 9, 5]);
    expect(res.body[0].properties.transformation.bearing).toBe(15);
  });

  it("rotates clockwise from north around the default anchor", async () => {
    rows[0].boundary = "((10,0),(20,0))";
    const res = await request(app)
      .get("/api/h3/grid?resolution=1&bearing=90")
      .expect(200);
    const positions = res.body[1].corridor.positions.cartographicDegrees;
    expect(positions[0]).toBeCloseTo(10, 10);
    expect(positions[1]).toBeCloseTo(0, 10);
    expect(positions[3]).toBeCloseTo(20, 10);
    expect(positions[4]).toBeCloseTo(0, 10);
  });

  it("preserves angular distances and can be inverted through the API", async () => {
    const before = [9, 48, 0, 10, 49, 0, 11, 50, 0];
    const forward = await request(app)
      .get("/api/h3/grid")
      .query({
        resolution: 1,
        sourceLatitude: 48,
        sourceLongitude: 9,
        targetLatitude: -35,
        targetLongitude: 179,
        bearing: 123
      })
      .expect(200);
    const after = forward.body[1].corridor.positions.cartographicDegrees;
    const unit = (lon, lat) => {
      const phi = (lat * Math.PI) / 180,
        theta = (lon * Math.PI) / 180;
      return [
        Math.cos(phi) * Math.cos(theta),
        Math.cos(phi) * Math.sin(theta),
        Math.sin(phi)
      ];
    };
    const dotEndpoints = (p) => {
      const a = unit(p[0], p[1]),
        b = unit(p[6], p[7]);
      return a.reduce((sum, value, i) => sum + value * b[i], 0);
    };
    expect(dotEndpoints(after)).toBeCloseTo(dotEndpoints(before), 12);
    // Simulate transformed points as the source geometry for an inverse request.
    rows[0].boundary = `(${[0, 3, 6].map((i) => `(${after[i + 1]},${after[i]})`).join(",")})`;
    const inverse = await request(app)
      .get("/api/h3/grid")
      .query({
        resolution: 1,
        sourceLatitude: -35,
        sourceLongitude: 179,
        targetLatitude: 48,
        targetLongitude: 9,
        bearing: -123
      })
      .expect(200);
    inverse.body[1].corridor.positions.cartographicDegrees.forEach(
      (value, i) => {
        expect(value).toBeCloseTo(before[i], 10);
      }
    );
  });

  it("keeps shared vertices identical and returns bounded coordinates at poles and dateline", async () => {
    rows = [
      { id: "a-b", boundary: "((89,179),(90,180))", cell_count: 2 },
      { id: "a-c", boundary: "((90,180),(-89,-179))", cell_count: 2 }
    ];
    const res = await request(app)
      .get("/api/h3/grid")
      .query({
        resolution: 1,
        sourceLatitude: 90,
        sourceLongitude: 180,
        targetLatitude: -90,
        targetLongitude: -180,
        bearing: -37
      })
      .expect(200);
    const first = res.body[1].corridor.positions.cartographicDegrees;
    const second = res.body[2].corridor.positions.cartographicDegrees;
    expect(first.slice(3)).toEqual(second.slice(0, 3));
    for (const positions of [first, second]) {
      for (let i = 0; i < positions.length; i += 3) {
        expect(Number.isFinite(positions[i])).toBeTrue();
        expect(Math.abs(positions[i])).toBeLessThanOrEqual(180);
        expect(Math.abs(positions[i + 1])).toBeLessThanOrEqual(90);
      }
    }
  });

  it("discards connections when rollback fails instead of reusing a broken transaction", async () => {
    const rollbackError = new Error("connection lost during rollback");
    client.query.and.callFake(async (query) => {
      if (query === "ROLLBACK") {
        throw rollbackError;
      }
      if (typeof query === "object") {
        throw Object.assign(new Error("timeout"), { code: "57014" });
      }
      return { rows: [] };
    });
    await request(app).get("/api/h3/grid?resolution=0").expect(503);
    expect(client.release).toHaveBeenCalledOnceWith(rollbackError);
  });

  it("rolls back and releases the client on timeout", async () => {
    client.query.and.callFake(async (query) => {
      if (typeof query === "object") {
        throw Object.assign(new Error("private SQL detail"), { code: "57014" });
      }
      return { rows: [] };
    });
    const res = await request(app).get("/api/h3/grid?resolution=0").expect(503);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(JSON.stringify(res.body)).not.toContain("private SQL detail");
    expect(client.query.calls.mostRecent().args[0]).toBe("ROLLBACK");
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("reports missing extensions without leaking SQL details", async () => {
    client.query.and.rejectWith(
      Object.assign(new Error("function missing"), { code: "42883" })
    );
    await request(app).get("/api/h3/grid?resolution=0").expect(503);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("does not return partial grids when cell limits are exceeded", async () => {
    rows[0].cell_count = H3_LIMITS.cells + 1;
    await request(app).get("/api/h3/grid?resolution=0").expect(422);
    expect(client.query.calls.mostRecent().args[0]).toBe("ROLLBACK");
  });

  it("does not return partial grids when edge limits are exceeded", async () => {
    rows = Array(H3_LIMITS.edges + 1).fill(rows[0]);
    await request(app).get("/api/h3/grid?resolution=0").expect(422);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("fails safely and releases the client for malformed database geometry", async () => {
    spyOn(console, "error");
    rows[0].boundary = "invalid";
    await request(app).get("/api/h3/grid?resolution=0").expect(500);
    expect(client.query.calls.mostRecent().args[0]).toBe("ROLLBACK");
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("handles a failed connection without leaking details", async () => {
    spyOn(console, "error");
    pool.connect.and.rejectWith(new Error("private connection detail"));
    const res = await request(app).get("/api/h3/grid?resolution=0").expect(500);
    expect(JSON.stringify(res.body)).not.toContain("private connection detail");
  });

  it("is registered on the real API router", async () => {
    spyOn(pg.Pool.prototype, "connect").and.resolveTo(client);
    const routedApp = express();
    routedApp.use("/api", initRoutes({}));
    await request(routedApp).get("/api/h3/grid?resolution=0").expect(200);
  });
});

describe("Corridor ground rendering", () => {
  it("keeps the low-level corridor helper's historical height unless the caller requests ground rendering", () => {
    const packets = [];
    createCorridor(
      "legacy",
      "legacy",
      "",
      1000,
      [0, 255, 255, 64],
      [0, 0, 0, 1, 1, 0],
      packets
    );
    expect(packets[0].corridor.height).toBe(0);
  });

  it("omits height entirely for ground corridors without changing the boundary", () => {
    const packets = [];
    const positions = [0, 0, 0, 1, 1, 0, 2, 1, 0];
    createCorridor(
      "ground",
      "ground",
      "",
      1000,
      [0, 255, 255, 64],
      positions,
      packets,
      { clampToGround: true }
    );
    expect(Object.hasOwn(packets[0].corridor, "height")).toBeFalse();
    expect(packets[0].corridor.positions.cartographicDegrees).toEqual(
      positions
    );
  });
});

describe("H3 core boundary decoding", () => {
  it("keeps polar and antimeridian vertices, including extra face-crossing points", () => {
    expect(boundaryPositions("((90,180),(8e1,-179.9),(-90,-180))")).toEqual([
      180, 90, 0, -179.9, 80, 0, -180, -90, 0
    ]);
  });
  it("rejects malformed, non-finite and out-of-range values", () => {
    for (const boundary of [
      null,
      "((0,0))",
      "junk((1,2),(3,4))",
      "((91,0),(0,0))",
      "((0,181),(0,0))",
      "((NaN,0),(0,0))"
    ]) {
      expect(() => boundaryPositions(boundary)).toThrow();
    }
  });
});
