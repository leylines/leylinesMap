import express from "express";
import pg from "pg";
import request from "supertest";
import initRoutes from "../lib/api.js";
import { createGplates, GPLATES } from "../lib/gplates.js";

describe("GPlates reconstruction API", () => {
  let app, client, pool, rows, fetchSpy;
  const response = (coordinates) =>
    new Response(JSON.stringify({ type: "MultiPoint", coordinates }));

  beforeEach(() => {
    rows = [
      {
        id: 7,
        name: "First",
        description: "Local description",
        x_coord: 95,
        y_coord: 54
      },
      { id: 9, name: "Second", description: null, x_coord: 142, y_coord: -33 }
    ];
    client = {
      query: jasmine.createSpy("query").and.callFake(async (query) => ({
        rows: typeof query === "object" ? rows : []
      })),
      release: jasmine.createSpy("release")
    };
    pool = { connect: jasmine.createSpy("connect").and.resolveTo(client) };
    fetchSpy = spyOn(globalThis, "fetch").and.callFake(async () =>
      response([
        [75, 59],
        [125, -65]
      ])
    );
    app = express();
    app.get("/api/gplates", (req, res) => createGplates(req, res, pool));
  });

  it("returns reconstructed GeoJSON and posts only coordinates to the fixed model", async () => {
    const res = await request(app)
      .get("/api/gplates?time=140")
      .expect(200)
      .expect("Content-Type", /application\/geo\+json/);
    expect(res.headers["cache-control"]).toBe("public, max-age=3600");
    expect(res.body.type).toBe("FeatureCollection");
    expect(res.body.features.map((feature) => feature.id)).toEqual([7, 9]);
    expect(res.body.features[0]).toEqual({
      type: "Feature",
      id: 7,
      geometry: { type: "Point", coordinates: [75, 59] },
      properties: {
        id: 7,
        name: "First",
        description: "Local description",
        sourceLongitude: 95,
        sourceLatitude: 54,
        timeMa: 140,
        model: "ZAHIROVIC2022"
      }
    });
    expect(res.body.metadata).toEqual({
      source: "leylines.poi",
      timeMa: 140,
      model: "ZAHIROVIC2022",
      inputCount: 2,
      returnedCount: 2,
      invalidSourceCount: 0,
      unreconstructedCount: 0
    });
    const [url, options] = fetchSpy.calls.first().args;
    expect(url).toBe(GPLATES.endpoint);
    expect(options.method).toBe("POST");
    expect(options.redirect).toBe("error");
    expect(Object.fromEntries(options.body)).toEqual({
      time: "140",
      model: "ZAHIROVIC2022",
      lats: "54,-33",
      lons: "95,142",
      return_null_points: "true"
    });
    expect(options.signal).toBeDefined();
    expect(client.query.calls.first().args[0]).toBe("BEGIN READ ONLY");
    expect(client.query.calls.argsFor(1)[0]).toContain(
      "SET LOCAL statement_timeout"
    );
    expect(client.query.calls.argsFor(2)[0].text).toContain(
      "FROM leylines.poi ORDER BY id"
    );
    expect(client.query.calls.argsFor(2)[0].values).toEqual([
      GPLATES.maxPoints + 1
    ]);
    expect(client.query.calls.mostRecent().args[0]).toBe("COMMIT");
    expect(client.release).toHaveBeenCalledBefore(fetchSpy);
    expect(rows[0].x_coord).toBe(95);
  });

  for (const time of ["0", "0.01", "410"]) {
    it(`accepts time=${time}`, async () => {
      await request(app).get(`/api/gplates?time=${time}`).expect(200);
    });
  }
  for (const query of [
    "",
    "time=",
    "time=-1",
    "time=411",
    "time=NaN",
    "time=Infinity",
    "time=0x10",
    "time=10&time=20",
    "time[x]=1",
    "time=10&model=UNKNOWN",
    "time=0;SELECT%201",
    "time=%20"
  ]) {
    it(`rejects invalid parameters before accessing DB or GPlates: ${query}`, async () => {
      const res = await request(app).get(`/api/gplates?${query}`).expect(400);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(pool.connect).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  }

  for (const unavailable of [null, [null, null], [999.99, 999.99]]) {
    it(`skips unavailable points without shifting POI identities: ${JSON.stringify(unavailable)}`, async () => {
      fetchSpy.and.callFake(async () => response([unavailable, [125, -65]]));
      const res = await request(app).get("/api/gplates?time=140").expect(200);
      expect(res.body.features.map((feature) => feature.id)).toEqual([9]);
      expect(res.body.features[0].properties.name).toBe("Second");
      expect(res.body.metadata.unreconstructedCount).toBe(1);
    });
  }

  it("skips invalid source coordinates, not valid zero coordinates", async () => {
    rows[0].x_coord = null;
    rows[1].x_coord = 0;
    rows[1].y_coord = 0;
    fetchSpy.and.callFake(async () => response([[0, 0]]));
    const res = await request(app).get("/api/gplates?time=0").expect(200);
    expect(res.body.features[0].id).toBe(9);
    expect(res.body.metadata.invalidSourceCount).toBe(1);
    expect(fetchSpy.calls.first().args[1].body.get("lons")).toBe("0");
  });

  it("does not contact GPlates for an empty table", async () => {
    rows = [];
    const res = await request(app).get("/api/gplates?time=10").expect(200);
    expect(res.body.features).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("batches sequentially and preserves IDs across batch boundaries", async () => {
    rows = Array.from({ length: 501 }, (_value, id) => ({
      id,
      name: String(id),
      description: null,
      x_coord: 0,
      y_coord: 0
    }));
    fetchSpy.and.callFake(async (_url, options) =>
      response(
        options.body
          .get("lons")
          .split(",")
          .map(() => [10, 20])
      )
    );
    const res = await request(app).get("/api/gplates?time=10").expect(200);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(
      fetchSpy.calls.argsFor(0)[1].body.get("lons").split(",").length
    ).toBe(500);
    expect(res.body.features.length).toBe(501);
    expect(res.body.features[500].id).toBe(500);
  });

  it("rejects oversized tables without truncation or sending data", async () => {
    rows = Array(GPLATES.maxPoints + 1).fill(rows[0]);
    await request(app).get("/api/gplates?time=10").expect(422);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(client.query.calls.mostRecent().args[0]).toBe("ROLLBACK");
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  for (const data of [
    { type: "MultiPoint", coordinates: [[75, 59]] },
    {
      type: "MultiPoint",
      coordinates: [
        [null, 59],
        [125, -65]
      ]
    },
    {
      type: "MultiPoint",
      coordinates: [
        [181, 59],
        [125, -65]
      ]
    },
    {
      type: "MultiPoint",
      coordinates: [
        ["75", 59],
        [125, -65]
      ]
    },
    { type: "Point", coordinates: [75, 59] },
    null
  ]) {
    it(`rejects malformed or mismatched responses: ${JSON.stringify(data)}`, async () => {
      fetchSpy.and.callFake(async () => new Response(JSON.stringify(data)));
      const res = await request(app).get("/api/gplates?time=140").expect(502);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(res.body.features).toBeUndefined();
    });
  }

  it("does not return partial data if a later batch fails", async () => {
    rows = Array.from({ length: 501 }, (_value, id) => ({ ...rows[0], id }));
    fetchSpy.and.callFake(async () =>
      fetchSpy.calls.count() === 1
        ? response(Array(500).fill([10, 20]))
        : new Response("error", { status: 500 })
    );
    const res = await request(app).get("/api/gplates?time=10").expect(502);
    expect(res.body.features).toBeUndefined();
  });

  it("handles non-JSON and oversized responses", async () => {
    for (const body of ["not JSON", "x".repeat(GPLATES.maxResponseBytes + 1)]) {
      fetchSpy.and.callFake(async () => new Response(body));
      await request(app).get("/api/gplates?time=10").expect(502);
    }
  });

  for (const [name, status] of [
    ["TimeoutError", 504],
    ["AbortError", 504],
    ["TypeError", 502]
  ]) {
    it(`handles ${name} without leaking upstream details`, async () => {
      fetchSpy.and.rejectWith(
        Object.assign(new Error("private upstream detail"), { name })
      );
      const res = await request(app).get("/api/gplates?time=10").expect(status);
      expect(JSON.stringify(res.body)).not.toContain("private upstream detail");
    });
  }

  it("handles SQL timeouts and releases the client without sending data", async () => {
    client.query.and.callFake(async (query) => {
      if (typeof query === "object") {
        throw Object.assign(new Error("private SQL"), { code: "57014" });
      }
      return { rows: [] };
    });
    await request(app).get("/api/gplates?time=10").expect(503);
    expect(client.query.calls.mostRecent().args[0]).toBe("ROLLBACK");
    expect(client.release).toHaveBeenCalledTimes(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns a safe error for a failed database connection", async () => {
    spyOn(console, "error");
    pool.connect.and.rejectWith(new Error("private DB detail"));
    const res = await request(app).get("/api/gplates?time=10").expect(500);
    expect(JSON.stringify(res.body)).not.toContain("private DB detail");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("registers the endpoint on the real API router", async () => {
    spyOn(pg.Pool.prototype, "connect").and.resolveTo(client);
    const routedApp = express();
    routedApp.use("/api", initRoutes({}));
    await request(routedApp).get("/api/gplates?time=140").expect(200);
  });
});
