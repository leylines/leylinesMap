import express from "express";
import request from "supertest";
import initRoutes from "../lib/api.js";
import {
  computeSphericalEdges,
  prepareSphericalSites,
  SPHERICAL_LIMITS
} from "../lib/sphericalGeometry.js";
import { runSphericalWorker } from "../lib/sphericalTessellation.js";

const latitude = (Math.asin(1 / Math.sqrt(3)) * 180) / Math.PI;
const tetrahedron = [
  [45, latitude],
  [-135, latitude],
  [-45, -latitude],
  [135, -latitude]
];
const rowsFor = (points) =>
  points.map(([longitude, lat]) => ({ longitude, latitude: lat, srid: 4326 }));
const vector = ([lon, lat]) => {
  const phi = (lat * Math.PI) / 180,
    lambda = (lon * Math.PI) / 180;
  return [
    Math.cos(phi) * Math.cos(lambda),
    Math.cos(phi) * Math.sin(lambda),
    Math.sin(phi)
  ];
};
const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);
const coordinates = (line) =>
  Array.from({ length: line.length / 3 }, (_item, i) =>
    line.slice(i * 3, i * 3 + 2)
  );

describe("Spherical geometry", () => {
  it("deduplicates equivalent dateline/pole sites and reports invalid inputs", () => {
    const data = rowsFor([
      [180, 0],
      [-180, 0],
      [1, 90],
      [150, 90],
      [0, -90],
      [-45, -90],
      [20, 10],
      [NaN, 0],
      [0, 91]
    ]);
    const before = structuredClone(data);
    const result = prepareSphericalSites(data);
    expect(result.points).toEqual([
      [-180, 0],
      [0, -90],
      [0, 90],
      [20, 10]
    ]);
    expect(result.duplicatePointCount).toBe(3);
    expect(result.invalidPointCount).toBe(2);
    expect(data).toEqual(before);
  });
  it("requires WGS84 source geometries instead of silently interpreting projected coordinates", () => {
    expect(() =>
      prepareSphericalSites([{ longitude: 0, latitude: 0, srid: 3857 }])
    ).toThrowError(/EPSG:4326/);
  });
  for (const kind of ["delaunay", "voronoi"]) {
    it(`returns no edges for zero/one site (${kind})`, () => {
      expect(computeSphericalEdges([], kind).edges).toEqual([]);
      expect(computeSphericalEdges([[0, 0]], kind).edges).toEqual([]);
    });
    it(`produces six unique tetrahedron edges with bounded great-circle segments (${kind})`, () => {
      const before = structuredClone(tetrahedron);
      const result = computeSphericalEdges(tetrahedron, kind);
      expect(result.edges.length).toBe(6);
      expect(result.vertexCount).toBe(
        result.edges.reduce((sum, line) => sum + line.length / 3, 0)
      );
      for (const line of result.edges) {
        const points = coordinates(line);
        const a = vector(points[0]),
          b = vector(points.at(-1));
        const normal = [
          a[1] * b[2] - a[2] * b[1],
          a[2] * b[0] - a[0] * b[2],
          a[0] * b[1] - a[1] * b[0]
        ];
        for (let i = 0; i < points.length; i++) {
          expect(Math.abs(points[i][0])).toBeLessThanOrEqual(180);
          expect(Math.abs(points[i][1])).toBeLessThanOrEqual(90);
          expect(Math.abs(dot(normal, vector(points[i])))).toBeLessThan(1e-10);
          if (i > 0) {
            const angle =
              (Math.acos(
                Math.max(
                  -1,
                  Math.min(1, dot(vector(points[i - 1]), vector(points[i])))
                )
              ) *
                180) /
              Math.PI;
            expect(angle).toBeLessThanOrEqual(
              SPHERICAL_LIMITS.arcStepDegrees + 1e-8
            );
          }
        }
      }
      expect(tetrahedron).toEqual(before);
    });
    it(`obeys spherical Euler topology for a global sample (${kind})`, () => {
      const n = 80;
      const points = Array.from({ length: n }, (_value, i) => [
        ((i * 137.50776405003785) % 360) - 180,
        (Math.asin(1 - (2 * (i + 0.5)) / n) * 180) / Math.PI
      ]);
      expect(computeSphericalEdges(points, kind).edges.length).toBe(3 * n - 6);
    });
    it(`rejects a great-circle-only selection explicitly (${kind})`, () => {
      expect(() =>
        computeSphericalEdges(
          [
            [0, 0],
            [30, 0],
            [90, 0],
            [160, 0]
          ],
          kind
        )
      ).toThrowError(/great circle/);
    });
  }
  it("places Voronoi edges at equal spherical distance from the nearest two sites", () => {
    const sites = tetrahedron.map(vector);
    for (const line of computeSphericalEdges(tetrahedron, "voronoi").edges) {
      for (const point of coordinates(line)) {
        const distances = sites
          .map((site) => dot(site, vector(point)))
          .sort((a, b) => b - a);
        expect(Math.abs(distances[0] - distances[1])).toBeLessThan(1e-10);
      }
    }
  });
  it("supports a two-site bisector and an unambiguous Delaunay arc", () => {
    const sites = [
      [0, 0],
      [90, 0]
    ];
    expect(computeSphericalEdges(sites, "delaunay").edges.length).toBe(1);
    const result = computeSphericalEdges(sites, "voronoi");
    expect(result.edges.length).toBe(4);
    for (const line of result.edges) {
      for (const point of coordinates(line)) {
        expect(
          Math.abs(
            dot(vector(sites[0]), vector(point)) -
              dot(vector(sites[1]), vector(point))
          )
        ).toBeLessThan(1e-10);
      }
    }
  });
  it("handles antipodal two-site Voronoi but rejects an ambiguous antipodal Delaunay arc", () => {
    const sites = [
      [0, 90],
      [0, -90]
    ];
    for (const line of computeSphericalEdges(sites, "voronoi").edges) {
      for (const [, lat] of coordinates(line)) {
        expect(Math.abs(lat)).toBeLessThan(1e-10);
      }
    }
    expect(() => computeSphericalEdges(sites, "delaunay")).toThrowError(
      /antipodal/
    );
  });
  it("keeps the short dateline arc rather than crossing the other side of the globe", () => {
    const result = computeSphericalEdges(
      [
        [179, 0],
        [-179, 0]
      ],
      "delaunay"
    );
    for (const [lon] of coordinates(result.edges[0])) {
      expect(Math.abs(lon)).toBeGreaterThanOrEqual(179);
    }
  });
  it("supports three non-degenerate sites, including the full-sphere Voronoi boundary", () => {
    const points = [
      [0, 0],
      [30, 0],
      [10, 30]
    ];
    expect(computeSphericalEdges(points, "delaunay").edges.length).toBe(3);
    expect(computeSphericalEdges(points, "voronoi").edges.length).toBe(6);
  });
  it("omits zero-length dual edges at repeated circumcenters", () => {
    const points = [];
    for (const lat of [-latitude, latitude]) {
      for (const lon of [-135, -45, 45, 135]) {
        points.push([lon, lat]);
      }
    }
    const result = computeSphericalEdges(points, "voronoi");
    expect(result.edges.length).toBe(12);
    expect(result.omittedEdgeCount).toBeGreaterThan(0);
  });
  it("rejects ambiguous co-circular dual edges instead of drawing an arbitrary meridian", () => {
    expect(() =>
      computeSphericalEdges(
        [
          [0, 20],
          [90, 20],
          [180, 20],
          [-90, 20]
        ],
        "voronoi"
      )
    ).toThrowError(/antipodal/);
  });
  it("rejects inputs exceeding the point cap before triangulating", () => {
    expect(() =>
      computeSphericalEdges(
        Array(SPHERICAL_LIMITS.inputPoints + 1).fill([0, 0]),
        "delaunay"
      )
    ).toThrowError(/Too many/);
  });
});

describe("Spherical API", () => {
  let app, client, rows;
  beforeEach(() => {
    rows = rowsFor(tetrahedron);
    client = {
      query: jasmine.createSpy("query").and.callFake(async (query) => ({
        rows: typeof query === "object" ? rows : []
      })),
      release: jasmine.createSpy("release")
    };
    const pool = {
      on: () => {},
      connect: jasmine.createSpy("connect").and.resolveTo(client)
    };
    app = express();
    app.use("/api", initRoutes({ pool }));
  });
  for (const kind of ["delaunay", "voronoi"]) {
    it(`serves ${kind} with the same width/color rules as the legacy endpoint`, async () => {
      const res = await request(app)
        .get(`/api/${kind}-spherical/leylines/poi/12.5/255,215,0`)
        .expect(200);
      expect(res.headers["cache-control"]).toBe("public, max-age=3600");
      expect(res.body[0].properties).toEqual(
        jasmine.objectContaining({
          surface: "sphere",
          inputPointCount: 4,
          uniquePointCount: 4,
          edgeCount: 6
        })
      );
      expect(res.body.length).toBe(13);
      expect(res.body[1].corridor.width).toBe(25);
      expect(res.body[1].corridor.material.solidColor.color.rgba).toEqual([
        255, 215, 0, 64
      ]);
      expect(res.body[2].polyline.width).toBe(3);
      expect(client.query.calls.first().args[0]).toBe("BEGIN READ ONLY");
      expect(client.query.calls.argsFor(1)[0]).toContain(
        "SET LOCAL statement_timeout"
      );
      const query = client.query.calls.argsFor(2)[0];
      expect(query.text).toContain('FROM "leylines"."poi" source');
      expect(query.text).toContain("ST_DumpPoints");
      expect(query.text).not.toContain('source."group"');
      expect(query.values).toEqual([5001]);
      expect(client.query.calls.mostRecent().args[0]).toBe("COMMIT");
      expect(client.release).toHaveBeenCalledTimes(1);
    });
    it(`binds group values and permits tables without id/x/y columns (${kind})`, async () => {
      const group = "x' OR 1=1 --";
      await request(app)
        .get(
          `/api/${kind}-spherical/history/path/50/1,2,3/${encodeURIComponent(group)}`
        )
        .expect(200);
      const query = client.query.calls.argsFor(2)[0];
      expect(query.text).toContain('FROM "history"."path" source');
      expect(query.text).toContain('source."group" = $1');
      expect(query.text).not.toContain(group);
      expect(query.values).toEqual([group, 5001]);
    });
    it(`returns an empty document for an empty selection (${kind})`, async () => {
      rows = [];
      const res = await request(app)
        .get(`/api/${kind}-spherical/leylines/poi/50/1,2,3`)
        .expect(200);
      expect(res.body.length).toBe(1);
      expect(res.body[0].properties.edgeCount).toBe(0);
    });
  }
  it("does not depend on database order and reports deduplication", async () => {
    rows.push({ ...rows[0] });
    const first = await request(app)
      .get("/api/voronoi-spherical/leylines/poi/50/1,2,3")
      .expect(200);
    rows.reverse();
    const second = await request(app)
      .get("/api/voronoi-spherical/leylines/poi/50/1,2,3")
      .expect(200);
    expect(second.body.slice(1)).toEqual(first.body.slice(1));
    expect(first.body[0].properties.duplicatePointCount).toBe(1);
  });
  it("reports invalid source vertices and rejects non-WGS84 input without retaining a DB connection", async () => {
    rows.push({ longitude: NaN, latitude: 0, srid: 4326 });
    const res = await request(app)
      .get("/api/delaunay-spherical/leylines/poi/50/1,2,3")
      .expect(200);
    expect(res.body[0].properties.invalidPointCount).toBe(1);
    rows[0].srid = 3857;
    const rejected = await request(app)
      .get("/api/delaunay-spherical/leylines/poi/50/1,2,3")
      .expect(422);
    expect(rejected.headers["cache-control"]).toBe("no-store");
    expect(client.release).toHaveBeenCalledTimes(2);
  });
  it("does not truncate large inputs and rolls back/releases the source connection", async () => {
    rows = Array(5001).fill(rows[0]);
    const res = await request(app)
      .get("/api/voronoi-spherical/leylines/poi/50/1,2,3")
      .expect(422);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(client.query.calls.mostRecent().args[0]).toBe("ROLLBACK");
    expect(client.release).toHaveBeenCalledTimes(1);
  });
  it("returns uncached 422 for a great-circle-only group", async () => {
    rows = rowsFor([
      [0, 0],
      [30, 0],
      [90, 0]
    ]);
    const res = await request(app)
      .get("/api/delaunay-spherical/leylines/poi/50/1,2,3")
      .expect(422);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body.error).toContain("great circle");
    expect(client.release).toHaveBeenCalledTimes(1);
  });
  for (const path of [
    "/delaunay-spherical/pg_catalog/poi/50/1,2,3",
    "/voronoi-spherical/leylines/bad.table/50/1,2,3",
    "/delaunay-spherical/leylines/poi/NaN/1,2,3",
    "/voronoi-spherical/leylines/poi/0/1,2,3",
    "/voronoi-spherical/leylines/poi/50/256,2,3"
  ]) {
    it(`retains shared identifier/style validation: ${path}`, async () => {
      const res = await request(app).get(`/api${path}`);
      expect([400, 403]).toContain(res.status);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(client.query).not.toHaveBeenCalled();
    });
  }
  it("releases a connection even when rollback fails", async () => {
    spyOn(console, "error");
    const broken = new Error("rollback failed");
    client.query.and.callFake(async (query) => {
      if (query === "ROLLBACK") {
        throw broken;
      }
      if (typeof query === "object") {
        throw Object.assign(new Error("private SQL detail"), { code: "57014" });
      }
      return { rows: [] };
    });
    await request(app)
      .get("/api/delaunay-spherical/leylines/poi/50/1,2,3")
      .expect(503);
    expect(client.release).toHaveBeenCalledOnceWith(broken);
  });
});

describe("Spherical worker lifecycle", () => {
  it("limits concurrency and frees worker capacity after success and input errors", async () => {
    const first = runSphericalWorker(tetrahedron, "delaunay");
    const second = runSphericalWorker(tetrahedron, "voronoi");
    expect(() => runSphericalWorker(tetrahedron, "voronoi")).toThrowError(
      /busy/
    );
    await Promise.all([first, second]);
    await expectAsync(
      runSphericalWorker(
        [
          [0, 0],
          [90, 0],
          [150, 0]
        ],
        "delaunay"
      )
    ).toBeRejectedWith(jasmine.objectContaining({ status: 422 }));
    expect(
      (await runSphericalWorker(tetrahedron, "delaunay")).edges.length
    ).toBe(6);
  });
  it("terminates overdue computations and frees capacity", async () => {
    jasmine.clock().install();
    try {
      const result = runSphericalWorker(tetrahedron, "delaunay");
      const check = expectAsync(result).toBeRejectedWith(
        jasmine.objectContaining({ status: 503 })
      );
      jasmine.clock().tick(SPHERICAL_LIMITS.timeoutMs);
      await check;
    } finally {
      jasmine.clock().uninstall();
    }
    expect(
      (await runSphericalWorker(tetrahedron, "delaunay")).edges.length
    ).toBe(6);
  });
});
