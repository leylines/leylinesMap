import express from "express";
import pg from "pg";
import request from "supertest";
import initRoutes from "../lib/api.js";
import * as czml from "../lib/createCzml.js";
import * as kml from "../lib/createKml.js";
import { createFeatureInfo } from "../lib/createHTML.js";

describe("Leylines API consistency", () => {
  let app, client, pool, result;
  beforeEach(() => {
    result = [];
    client = {
      escapeIdentifier: pg.escapeIdentifier,
      query: jasmine
        .createSpy("query")
        .and.callFake(async () => ({ rows: result })),
      release: jasmine.createSpy("release")
    };
    pool = {
      on: jasmine.createSpy("on"),
      connect: jasmine.createSpy("connect").and.resolveTo(client)
    };
    app = express();
    app.use("/api", initRoutes({ pool }));
  });

  for (const path of [
    "/sites/leylines/poi/test",
    "/alesia/alesia/sites/test",
    "/interfaithMary/interfaithmary/sites/E6E400",
    "/sacredsites/sacredsites/sites/73C2FB",
    "/starcities/starcities/sites/000000",
    "/poi/leylines/view_poi/type/Pyramid",
    "/megalithic/megalithic/sites/type_id/46",
    "/ramar/ramar/poi/object_type/UFO",
    "/unesco/unesco/sites/category/Natural/CEFF00",
    "/cartedeshautslieux/cartedeshautslieux/sites/category/Must-see/9C27B0"
  ]) {
    it(`returns valid zero-height string-ID points: ${path}`, async () => {
      // Geometry fallback also supports source tables using gid, not id/x/y.
      result = [
        {
          gid: 17,
          name: null,
          _point_geometry: { type: "Point", coordinates: [0, 0] }
        }
      ];
      const res = await request(app).get(`/api${path}`).expect(200);
      expect(res.body.length).toBe(2);
      expect(res.body[1].id).toBe("17");
      expect(res.body[1].position.cartographicDegrees).toEqual([0, 0, 0]);
      expect(JSON.stringify(res.body)).not.toContain("NaN");
      expect(client.release).toHaveBeenCalledTimes(1);
    });
  }

  it("keeps independent router instances and pools isolated", async () => {
    const otherClient = {
      ...client,
      query: jasmine.createSpy("other query").and.resolveTo({ rows: [] })
    };
    const otherPool = {
      on: () => {},
      connect: jasmine.createSpy("other connect").and.resolveTo(otherClient)
    };
    const other = express();
    other.use("/api", initRoutes({ pool: otherPool }));
    await request(other)
      .get("/api/poi/leylines/view_poi/type/Pyramid")
      .expect(200);
    expect(otherClient.query).toHaveBeenCalledTimes(1);
    expect(client.query).not.toHaveBeenCalled();
  });
  it("releases connections even if identifier/query construction fails", async () => {
    spyOn(console, "error");
    spyOn(client, "escapeIdentifier").and.throwError("construction failed");
    await request(app).get("/api/sites/leylines/poi/test").expect(500);
    await request(app).get("/api/areas/leylines/anomalies/test").expect(500);
    expect(client.release).toHaveBeenCalledTimes(2);
  });
  for (const path of ["new-point", "new-line"]) {
    it(`preserves the survey redirect without DB access: ${path}`, async () => {
      const res = await request(app).get(`/api/${path}`).expect(301);
      expect(res.headers.location).toContain("https://survey123.arcgis.com/");
      expect(pool.connect).not.toHaveBeenCalled();
    });
  }

  it("returns uncached JSON for malformed percent-encoded path parameters", async () => {
    const res = await request(app)
      .get("/api/line/history/path/%E0%A4%A/20/1,2,3")
      .expect(400);
    expect(res.body.error).toBe("Invalid URL encoding");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(pool.connect).not.toHaveBeenCalled();
  });

  it("normalizes RGB arrow colors to opaque RGBA", async () => {
    result = [
      {
        name: "Arrow",
        geometry: {
          type: "LineString",
          coordinates: [
            [0, 0],
            [1, 1]
          ]
        }
      }
    ];
    const res = await request(app)
      .get("/api/arrow/history/path/test/20/255,215,0")
      .expect(200);
    expect(res.body[1].polyline.material.polylineArrow.color.rgba).toEqual([
      255, 215, 0, 255
    ]);
  });

  for (const prefix of ["delaunay", "voronoi"]) {
    it(`does not double-quote ${prefix} table names and binds optional groups`, async () => {
      result = [
        {
          geom: JSON.stringify({
            type: "LineString",
            coordinates: [
              [0, 0],
              [1, 1]
            ]
          })
        }
      ];
      const res = await request(app)
        .get(`/api/${prefix}/leylines/poi/12.5/1,2,3/test-group`)
        .expect(200);
      const [sql, values] = client.query.calls.first().args;
      expect(sql).toContain('FROM "leylines"."poi"');
      expect(values).toEqual(["test-group"]);
      expect(res.body[1].corridor.width).toBe(25);
    });
  }

  it("uses the requested table for lines AND nearby POIs, without assuming an id/type column", async () => {
    client.query.and.callFake(async (sql) => ({
      rows: sql.includes("SELECT DISTINCT l.id")
        ? [
            {
              id: 8,
              name: "Preserved POI name",
              x_coord: 0,
              y_coord: 0,
              z_coord: 0
            }
          ]
        : [
            {
              id: "9",
              name: "Route",
              description: "",
              geojson: {
                type: "MultiLineString",
                coordinates: [
                  [
                    [0, 0, 10],
                    [1, 1, 20]
                  ],
                  [
                    [20, 20],
                    [21, 21]
                  ]
                ]
              }
            }
          ]
    }));
    const res = await request(app)
      .get("/api/line/history/path/atlantis/10.5/1,2,3")
      .expect(200);
    expect(client.query.calls.argsFor(0)[0]).toContain(
      'FROM "history"."path" t'
    );
    expect(client.query.calls.argsFor(0)[1]).toEqual(["atlantis"]);
    expect(client.query.calls.argsFor(1)[0]).toContain(
      'INNER JOIN "history"."path" g'
    );
    expect(client.query.calls.argsFor(1)[1]).toEqual(["atlantis", 10.5]);
    expect(res.body[1].corridor.positions.cartographicDegrees).toEqual([
      0, 0, 10, 1, 1, 20
    ]);
    expect(res.body[3].corridor.positions.cartographicDegrees).toEqual([
      20, 20, 0, 21, 21, 0
    ]);
    expect(res.body.at(-1).name).toBe("Preserved POI name");
  });

  it("binds specific line types consistently for line and POI queries", async () => {
    await request(app)
      .get("/api/line/leylines/lines/group/20/1,2,3/major")
      .expect(200);
    expect(client.query.calls.argsFor(0)[1]).toEqual(["group", "major"]);
    expect(client.query.calls.argsFor(1)[1]).toEqual(["group", 15000, "major"]);
  });

  it("preserves holes and multipart boundaries in area responses", async () => {
    const outer = [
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
    result = [
      {
        name: "Area",
        description: "",
        geojson: { type: "MultiPolygon", coordinates: [[outer, hole], [outer]] }
      }
    ];
    const res = await request(app)
      .get("/api/areas/leylines/anomalies/Area")
      .expect(200);
    expect(res.body.length).toBe(3);
    expect(res.body[1].polygon.holes.cartographicDegrees.length).toBe(1);
    expect(res.body[2].polygon.holes).toBeUndefined();
  });

  for (const path of [
    "/line/leylines/lines/test/NaN/1,2,3",
    "/line/leylines/lines/test/1e308/1,2,3",
    "/delaunay/leylines/poi/0/1,2,3",
    "/voronoi/leylines/poi/20/256,2,3",
    "/exportLine/leylines/lines/test/-1/1,2,3",
    "/poi/leylines/view_poi/invalid-field/Pyramid",
    "/createGrid/91/0/0/star/platonic/cube/points",
    "/exportGrid/0/181/0/star/platonic/cube/lines",
    "/createGrid/0/0/NaN/star/platonic/cube/lines/off",
    "/createGrid/0/0/0/star/platonic/cube/unknown",
    "/createGrid/0/0/0/star/platonic/cube/lines/maybe"
  ]) {
    it(`rejects invalid legacy input before DB access: ${path}`, async () => {
      const res = await request(app).get(`/api${path}`).expect(400);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(pool.connect).not.toHaveBeenCalled();
    });
  }

  for (const prefix of ["createGrid", "exportGrid"]) {
    for (const solid of [
      "platonic/missing",
      "constructor/prototype",
      "gravitywells/points"
    ]) {
      it(`returns an uncached 404 for invalid/incomplete models: ${prefix}/${solid}`, async () => {
        const res = await request(app)
          .get(`/api/${prefix}/0/0/0/star/${solid}/points`)
          .expect(404);
        expect(res.headers["cache-control"]).toBe("no-store");
      });
    }
  }
  for (const form of ["star", "triangle", "diamond", "platonic"]) {
    it(`supports existing grid forms for both render and export: ${form}`, async () => {
      const res = await request(app)
        .get(`/api/createGrid/0/0/0/${form}/platonic/cube/lines/off`)
        .expect(200);
      const exported = await request(app)
        .get(`/api/exportGrid/0/0/0/${form}/platonic/cube/lines`)
        .expect(200);
      expect(res.body.length).toBeGreaterThan(1);
      expect(exported.headers["content-type"]).toContain(
        "application/vnd.google-earth.kml+xml"
      );
      expect(exported.text).toContain("<LineString>");
      expect(pool.connect).not.toHaveBeenCalled();
    });
  }

  it("normalizes finite extreme bearings before trigonometry instead of emitting NaN", async () => {
    const res = await request(app)
      .get("/api/createGrid/0/0/1e308/platonic/platonic/cube/points")
      .expect(200);
    for (const packet of res.body.slice(1)) {
      expect(
        packet.position.cartographicDegrees.every(Number.isFinite)
      ).toBeTrue();
    }
  });

  for (const [code, status] of [
    ["42P01", 404],
    ["42703", 400],
    ["22P02", 400],
    ["42501", 403],
    ["57014", 503],
    ["ECONNREFUSED", 503],
    ["other", 500]
  ]) {
    it(`returns consistent uncached JSON errors for ${code}`, async () => {
      spyOn(console, "error");
      client.query.and.rejectWith(
        Object.assign(new Error("private SQL detail"), { code })
      );
      for (const path of [
        "/sites/leylines/poi/test",
        "/exportPoints/leylines/view_poi/Pyramid",
        "/line/leylines/lines/test/20/1,2,3",
        "/exportLine/leylines/lines/test/20/1,2,3"
      ]) {
        const res = await request(app).get(`/api${path}`).expect(status);
        expect(res.headers["cache-control"]).toBe("no-store");
        expect(res.headers["content-type"]).toContain("application/json");
        expect(JSON.stringify(res.body)).not.toContain("private SQL detail");
      }
    });
  }

  it("exports separate line parts and correct XML/rgba styles", async () => {
    result = [
      {
        name: "A & B",
        description: "a ]]> b",
        geojson: {
          type: "MultiLineString",
          coordinates: [
            [
              [0, 0],
              [1, 1]
            ],
            [
              [2, 2],
              [3, 3]
            ]
          ]
        }
      }
    ];
    const res = await request(app)
      .get("/api/exportLine/history/path/A%20%26%20B/20/255,215,0,196")
      .expect(200);
    const sql = client.query.calls.first().args[0];
    expect(sql.text).toContain('FROM "history"."path" t');
    expect(sql.values).toEqual(["A & B"]);
    expect(res.text.match(/<LineString>/g).length).toBe(2);
    expect(res.text).toContain("A &amp; B");
    expect(res.text).toContain("c400d7ff");
    expect(res.text).toContain("]]]]><![CDATA[>");
    const ids = [...res.text.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    for (const [, ref] of res.text.matchAll(
      /<styleUrl>#([^<]+)<\/styleUrl>/g
    )) {
      expect(ids).toContain(ref);
    }
  });
});

describe("Legacy output helpers", () => {
  it("creates valid references instead of treating entity IDs as degrees", async () => {
    const packets = [];
    await czml.createMultiline(
      2,
      [1, 2, 3, 255],
      "origin",
      ["target"],
      packets
    );
    expect(packets[0].polyline.positions).toEqual({
      references: ["origin#position", "target#position"]
    });
  });
  it("keeps KML point styles portable and escapes XML/CDATA", () => {
    const doc =
      kml.getHeader("A & B") +
      kml.getPointStyle('A & "B"') +
      kml.createPoint("<test>", "x ]]> y", 0, 0, 0, 'A & "B"') +
      kml.getFooter();
    expect(doc).not.toContain("localhost");
    expect(doc).toContain("&lt;test&gt;");
    expect(doc).toContain("A &amp; B");
  });
  it("handles absent and numeric feature names without throwing", () => {
    expect(
      createFeatureInfo({ name: null }, "leylines", "internal")
    ).not.toContain("null");
    expect(createFeatureInfo({ name: 7 }, "leylines", "internal")).toContain(
      "7"
    );
  });
  it("escapes scalar popup metadata and rejects unsafe link protocols while retaining rich descriptions", () => {
    const html = createFeatureInfo(
      {
        name: '<img src=x onerror="x">',
        description: "<b>Rich description</b>",
        image: "javascript:alert(1)",
        links: "javascript:alert(1)|https://example.com/?a=1&b=2",
        data_owner: "https://example.com"
      },
      "leylines",
      "internal"
    );
    expect(html).toContain("&lt;img");
    expect(html).not.toContain('src="javascript:');
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain("https://https:");
    expect(html).toContain("a=1&amp;b=2");
    expect(html).toContain("<b>Rich description</b>");
  });
  it("applies all four importance fade thresholds instead of only the first branch", () => {
    for (const [importance, far] of [
      [2, 4000000],
      [4, 6000000],
      [6, 8000000],
      [8, 10000000]
    ]) {
      const packets = [];
      czml.createPoint(
        packets,
        { id: 1, x_coord: 0, y_coord: 0, z_coord: 0 },
        "",
        true,
        importance,
        1,
        "icon.png"
      );
      expect(packets[0].billboard.translucencyByDistance.nearFarScalar[2]).toBe(
        far
      );
      expect(packets[0].position.cartographicDegrees[2]).toBe(0);
    }
  });
});
