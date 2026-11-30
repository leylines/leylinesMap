import express from "express";
import pg from "pg";
import request from "supertest";
import initRoutes from "../lib/api.js";
import { createGplates, parseGplatesOptions } from "../lib/gplates.js";
import {
  createGplatesPoints,
  createGplatesCoastlines
} from "../lib/gplatesCzml.js";

describe("GPlates CZML layers", () => {
  let app, client, rows, fetchSpy, upstream, originalService;
  const json = (value) => new Response(JSON.stringify(value));
  const ring = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 0]
  ];
  const hole = [
    [1, 1],
    [2, 1],
    [2, 2],
    [1, 1]
  ];

  beforeEach(() => {
    originalService = process.env.GPLATES_SERVICE_URL;
    delete process.env.GPLATES_SERVICE_URL;
    rows = [
      {
        id: 7,
        name: "First",
        description: "Description",
        x_coord: 0,
        y_coord: 0
      },
      { id: 9, name: "Second", description: null, x_coord: 10, y_coord: 10 }
    ];
    client = {
      query: jasmine.createSpy("query").and.callFake(async (q) => ({
        rows: typeof q === "object" ? rows : []
      })),
      release: jasmine.createSpy("release")
    };
    const pool = {
      connect: jasmine.createSpy("connect").and.resolveTo(client)
    };
    upstream = async (url, init) => {
      const parsed = new URL(url);
      if (parsed.pathname.endsWith("reconstruct_points/")) {
        const lons = init.body.get("lons").split(",").map(Number);
        const lats = init.body.get("lats").split(",").map(Number);
        return {
          type: "FeatureCollection",
          features: lons.map((lon, i) => ({
            type: "Feature",
            geometry: { type: "Point", coordinates: [lon + 1, lats[i] + 1] },
            properties: { pid: 1, valid_time: [2000, "distant future"] }
          }))
        };
      }
      if (parsed.pathname.endsWith("motion_path/")) {
        const seed = parsed.searchParams
          .get("seedpoints")
          .split(",")
          .map(Number);
        const [, time, step] = parsed.searchParams
          .get("timespec")
          .split(",")
          .map(Number);
        const features = [];
        for (let j = 0; j < seed.length; j += 2) {
          const coords = [];
          for (let i = 0; i * step < time + 0.1; i++) {
            coords.push([
              seed[j] + (i * step) / time,
              seed[j + 1] + (i * step) / time
            ]);
          }
          features.push({
            type: "Feature",
            geometry: { type: "LineString", coordinates: coords.reverse() }
          });
        }
        return { type: "FeatureCollection", features };
      }
      return {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: { type: "Polygon", coordinates: [ring, hole] }
          },
          {
            type: "Feature",
            properties: { name: "Islands" },
            geometry: { type: "MultiPolygon", coordinates: [[ring], [ring]] }
          }
        ]
      };
    };
    fetchSpy = spyOn(globalThis, "fetch").and.callFake(async (url, init) =>
      json(await upstream(url, init))
    );
    app = express();
    app.get("/api/gplates/points", (req, res) =>
      createGplatesPoints(req, res, pool)
    );
    app.get("/api/gplates/coastlines", createGplatesCoastlines);
    app.get("/api/gplates", (req, res) => createGplates(req, res, pool));
  });
  afterEach(() => {
    if (originalService === undefined) {
      delete process.env.GPLATES_SERVICE_URL;
    } else {
      process.env.GPLATES_SERVICE_URL = originalService;
    }
  });

  it("returns CZML vector points and correctly associated paths, grouped by plate", async () => {
    const res = await request(app)
      .get("/api/gplates/points?time=100&color=E6E400")
      .expect(200);
    expect(res.body.length).toBe(5);
    expect(res.body[0]).toEqual(
      jasmine.objectContaining({ id: "document", version: "1.0" })
    );
    expect(res.body[0].properties.pathCount).toBe(2);
    expect(res.body[1].id).toBe("gplates-poi-7");
    expect(res.body[1].point.outlineColor.color).toBeUndefined();
    expect(res.body[1].point.outlineColor.rgba).toEqual([230, 228, 0, 255]);
    expect(res.body[1].point.heightReference).toBe("CLAMP_TO_GROUND");
    expect(res.body[1].position.cartographicDegrees).toEqual([1, 1, 0]);
    expect(res.body[1].properties.validTime).toEqual({
      array: [2000, "distant future"]
    });
    expect(res.body[3].properties.description).toBeUndefined();
    expect(res.body[1].description).toContain("First");
    const line = res.body[2].polyline.positions.cartographicDegrees;
    expect(line.slice(0, 3)).toEqual([0, 0, 0]);
    expect(line.slice(-3)).toEqual([1, 1, 0]);
    expect(res.body[2].polyline.clampToGround).toBeTrue();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy.calls.argsFor(0)[1].body.get("fc")).toBe("true");
    expect(client.release).toHaveBeenCalledBefore(fetchSpy);
  });

  it("accepts a model and applies the same model to reconstruction and paths", async () => {
    await request(app)
      .get("/api/gplates/points?time=1000&model=MULLER2022")
      .expect(200);
    expect(fetchSpy.calls.argsFor(0)[1].body.get("model")).toBe("MULLER2022");
    expect(
      new URL(fetchSpy.calls.argsFor(1)[0]).searchParams.get("model")
    ).toBe("MULLER2022");
  });

  it("chunks large plate groups into bounded GET requests", async () => {
    rows = Array.from({ length: 33 }, (_item, id) => ({
      id,
      name: String(id),
      description: null,
      x_coord: id,
      y_coord: 0
    }));
    const res = await request(app)
      .get("/api/gplates/points?time=100")
      .expect(200);
    expect(res.body[0].properties.pathCount).toBe(33);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    const seeds = new URL(fetchSpy.calls.argsFor(1)[0]).searchParams
      .get("seedpoints")
      .split(",");
    expect(seeds.length).toBe(64);
    expect(res.body.at(-1).properties.poiId).toBe(32);
  });

  it("bounds motion-path concurrency to three requests", async () => {
    rows = Array.from({ length: 5 }, (_item, id) => ({
      id,
      name: String(id),
      description: null,
      x_coord: id * 10,
      y_coord: 0
    }));
    const normal = upstream;
    let active = 0,
      maximum = 0;
    upstream = async (url, init) => {
      const motion = new URL(url).pathname.endsWith("motion_path/");
      if (motion) {
        active++;
        maximum = Math.max(active, maximum);
      }
      const data = await normal(url, init);
      await Promise.resolve();
      if (!motion) {
        data.features.forEach((f, index) => {
          f.properties.pid = index;
        });
      } else {
        active--;
      }
      return data;
    };
    await request(app).get("/api/gplates/points?time=100").expect(200);
    expect(maximum).toBe(3);
  });

  it("rejects malformed or mismatched path endpoints rather than returning a partial layer", async () => {
    const normal = upstream;
    upstream = async (url, init) => {
      const data = await normal(url, init);
      if (new URL(url).pathname.endsWith("motion_path/")) {
        data.features[0].geometry.coordinates[0] = [50, 50];
      }
      return data;
    };
    await request(app).get("/api/gplates/points?time=100").expect(502);
  });

  it("fails safely when a motion-path request times out", async () => {
    const normal = upstream;
    upstream = async (url, init) => {
      if (new URL(url).pathname.endsWith("motion_path/")) {
        throw Object.assign(new Error("private upstream detail"), {
          name: "TimeoutError"
        });
      }
      return normal(url, init);
    };
    const res = await request(app)
      .get("/api/gplates/points?time=100")
      .expect(504);
    expect(JSON.stringify(res.body)).not.toContain("private upstream detail");
  });

  it("also accepts models on the backward-compatible GeoJSON endpoint", async () => {
    upstream = async () => ({
      type: "MultiPoint",
      coordinates: [
        [1, 1],
        [11, 11]
      ]
    });
    const res = await request(app)
      .get("/api/gplates?time=1000&model=PALEOMAP")
      .expect(200);
    expect(res.body.type).toBe("FeatureCollection");
    expect(res.body.metadata.model).toBe("PALEOMAP");
  });

  for (const suffix of ["&paths=false", ""]) {
    it(`does not request paths at time zero (${suffix})`, async () => {
      const res = await request(app)
        .get(`/api/gplates/points?time=0${suffix}`)
        .expect(200);
      expect(res.body[0].properties.pathCount).toBe(0);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });
  }
  it("can disable paths at nonzero times", async () => {
    const res = await request(app)
      .get("/api/gplates/points?time=100&paths=false")
      .expect(200);
    expect(res.body.length).toBe(3);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("omits unreconstructable POIs from points and paths without shifting IDs", async () => {
    const normal = upstream;
    upstream = async (url, init) => {
      const data = await normal(url, init);
      if (new URL(url).pathname.endsWith("reconstruct_points/")) {
        data.features[0].geometry = null;
      }
      return data;
    };
    const res = await request(app)
      .get("/api/gplates/points?time=100")
      .expect(200);
    expect(res.body[0].properties.returnedCount).toBe(1);
    expect(res.body[0].properties.unreconstructedCount).toBe(1);
    expect(res.body[1].id).toBe("gplates-poi-9");
    expect(res.body[2].properties.poiId).toBe(9);
  });

  it("does not extend motion paths beyond a feature's validity period", async () => {
    const normal = upstream;
    upstream = async (url, init) => {
      const data = await normal(url, init);
      if (new URL(url).pathname.endsWith("reconstruct_points/")) {
        data.features[0].properties.valid_time[1] = 50;
      }
      return data;
    };
    const res = await request(app)
      .get("/api/gplates/points?time=100")
      .expect(200);
    expect(res.body[0].properties.pathCount).toBe(1);
    expect(res.body[0].properties.skippedPathCount).toBe(1);
  });

  for (const time of ["0.01", "0.1", "12.3"]) {
    it(`retains exact path endpoints at ${time} Ma, including sub-0.1 Ma times`, async () => {
      const res = await request(app)
        .get(`/api/gplates/points?time=${time}`)
        .expect(200);
      expect(
        res.body[2].polyline.positions.cartographicDegrees.slice(-3)
      ).toEqual([1, 1, 0]);
      expect(fetchSpy.calls.count()).toBe(Number(time) < 0.1 ? 1 : 2);
    });
  }

  it("rejects reversed POI order in motion responses instead of assigning the wrong paths", async () => {
    const normal = upstream;
    upstream = async (url, init) => {
      const data = await normal(url, init);
      if (new URL(url).pathname.endsWith("motion_path/")) {
        data.features.reverse();
      }
      return data;
    };
    const res = await request(app)
      .get("/api/gplates/points?time=100")
      .expect(502);
    expect(res.body.error).toContain("order");
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("rejects missing plate IDs without inventing motion paths", async () => {
    const normal = upstream;
    upstream = async (url, init) => {
      const data = await normal(url, init);
      delete data.features[0].properties.pid;
      return data;
    };
    await request(app).get("/api/gplates/points?time=100").expect(502);
  });

  it("returns separate coastline polygons, preserves holes and needs no database", async () => {
    const res = await request(app)
      .get("/api/gplates/coastlines?time=100&model=MULLER2019&color=112233")
      .expect(200);
    expect(res.body.length).toBe(4);
    expect(res.body[0].properties.polygonCount).toBe(3);
    expect(res.body[1].polygon.positions.cartographicDegrees).toEqual(
      ring.flatMap(([lon, lat]) => [lon, lat, 0])
    );
    expect(res.body[1].polygon.holes.cartographicDegrees).toEqual([
      hole.flatMap(([lon, lat]) => [lon, lat, 0])
    ]);
    expect(res.body[1].polygon.material.solidColor.color.rgba).toEqual([
      17, 34, 51, 204
    ]);
    expect(res.body[1].polygon.extrudedHeight).toBeUndefined();
    expect(client.query).not.toHaveBeenCalled();
    expect(
      new URL(fetchSpy.calls.first().args[0]).searchParams.get("wrap")
    ).toBe("true");
  });

  for (const geometry of [
    null,
    { type: "LineString", coordinates: ring },
    { type: "Polygon", coordinates: [] },
    {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [2, 2]
        ]
      ]
    }
  ]) {
    it(`rejects invalid coastline geometry ${JSON.stringify(geometry)}`, async () => {
      upstream = async () => ({
        type: "FeatureCollection",
        features: [{ type: "Feature", geometry }]
      });
      await request(app).get("/api/gplates/coastlines?time=100").expect(502);
    });
  }

  for (const query of [
    "time=100&model=UNKNOWN",
    "time=411",
    "time=300&model=MULLER2019",
    "time=100&model[]=PALEOMAP",
    "time=100&paths=1",
    "time=100&color=red",
    "time=100&color=112233&color=445566",
    "time=100&url=http://localhost",
    "time=600&model=RODINIA"
  ]) {
    it(`rejects invalid parameters before network/DB access: ${query}`, async () => {
      await request(app).get(`/api/gplates/points?${query}`).expect(400);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(client.query).not.toHaveBeenCalled();
    });
  }
  it("supports Rodinia snapshots without a present-day path", () => {
    expect(
      parseGplatesOptions(
        { time: "600", model: "RODINIA", paths: "false" },
        "points"
      ).paths
    ).toBeFalse();
  });

  it("uses an operator-configured service base URL without exposing host selection in the API", async () => {
    process.env.GPLATES_SERVICE_URL = "https://gplates.leylines.net/";
    await request(app).get("/api/gplates/coastlines?time=100").expect(200);
    expect(new URL(fetchSpy.calls.first().args[0]).origin).toBe(
      "https://gplates.leylines.net"
    );
  });

  it("registers the CZML endpoints on the actual API router", async () => {
    spyOn(pg.Pool.prototype, "connect").and.resolveTo(client);
    const routedApp = express();
    routedApp.use("/api", initRoutes({}));
    await request(routedApp).get("/api/gplates/points?time=100").expect(200);
    await request(routedApp)
      .get("/api/gplates/coastlines?time=100")
      .expect(200);
  });
});
