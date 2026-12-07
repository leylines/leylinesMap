import express from "express";
import pg from "pg";
import request from "supertest";
import { starImage } from "../lib/svgMarkers.js";
import { compilePointStyles } from "../lib/pointStyles.js";
import { createPoint } from "../lib/createCzml.js";
import initRoutes from "../lib/api.js";

const decode = (uri) =>
  Buffer.from(uri.split(",")[1], "base64").toString("utf8");
const white = [255, 255, 255, 255];

describe("Generated SVG stars", () => {
  it("generates a deterministic five-point white star with a source-colored outline and no external resources", () => {
    const image = starImage([255, 215, 0, 196], white, 18, 2);
    expect(image).toMatch(/^data:image\/svg\+xml;base64,/);
    const svg = decode(image);
    expect(svg).toContain('fill="#ffffff"');
    expect(svg).toContain('stroke="#ffd700"');
    expect(svg).toContain(`stroke-opacity="${196 / 255}"`);
    expect(svg).toContain('viewBox="0 0 64 64"');
    expect(svg).not.toContain("<script");
    expect(svg).not.toContain("<image");
    expect(svg).not.toContain("<rect"); // Transparent outside the star, not a white square.
    const points = svg.match(/points="([^"]+)"/)[1].split(" ");
    expect(points.length).toBe(10);
    expect(
      points.every((p) => p.split(",").every((v) => Number.isFinite(Number(v))))
    ).toBeTrue();
    expect(starImage([255, 215, 0, 196], white, 18, 2)).toBe(image);
  });
  it("keeps fill/outline opacity independent and adapts raster resolution for large markers", () => {
    const svg = decode(
      starImage([0, 255, 255, 255], [255, 255, 255, 128], 200, 3)
    );
    expect(svg).toContain('width="200"');
    expect(svg).toContain('stroke-opacity="1"');
    expect(svg).toContain(`fill-opacity="${128 / 255}"`);
  });
  for (const args of [
    ["<script>", white, 18, 2],
    [[256, 0, 0, 255], white, 18, 2],
    [[0, 0, 0, 255], white, NaN, 2],
    [[0, 0, 0, 255], white, 18, Infinity],
    [[0, 0, 0, 255], white, -1, 2]
  ]) {
    it(`rejects unsafe or invalid SVG inputs: ${JSON.stringify(args)}`, () => {
      expect(() => starImage(...args)).toThrow();
    });
  }
  it("retains a valid star geometry even with a tiny size and a very wide border", () => {
    const svg = decode(starImage([0, 0, 0, 255], white, 1, 100));
    expect(svg).not.toContain("NaN");
    expect(svg).not.toContain("Infinity");
    expect(
      svg
        .match(/points="([^"]+)"/)[1]
        .split(/[ ,]/)
        .every((n) => Number(n) > 0 && Number(n) < 64)
    ).toBeTrue();
  });
});

describe("Configurable star styling", () => {
  function render(extra = {}, importance = 3, apiColor) {
    const config = compilePointStyles({
      replaceLegacy: true,
      defaults: { tintColor: "FF0000" },
      sources: {
        "line.poi": {
          symbol: "star",
          color: "source",
          fillColor: "FFFFFF",
          pixelSize: 18,
          outlineWidth: 2,
          scale: 1,
          importanceScale: { base: 1, factor: 0.1, min: 1, max: 2 },
          scaleByDistance: {
            near: 1500,
            nearValue: 1,
            far: 1e7,
            farValue: 0.5
          },
          ...extra
        }
      }
    });
    const packets = [];
    createPoint(
      packets,
      { id: 1, x_coord: 10, y_coord: 20, importance },
      "",
      true,
      10,
      0.03,
      "/legacy-star.svg",
      [0, 0],
      { config, source: "line.poi", sourceColor: [0, 255, 255, 255], apiColor }
    );
    return packets[0];
  }
  it("uses pixel size, raw importance and distance scaling without tinting or changing the coordinates", () => {
    const result = render();
    expect(result.point).toBeUndefined();
    expect(result.position.cartographicDegrees).toEqual([10, 20, 0]);
    expect(result.billboard.width).toBe(18);
    expect(result.billboard.height).toBe(18);
    expect(result.billboard.scale).toBeCloseTo(1.3, 10);
    expect(result.billboard.scaleByDistance.nearFarScalar).toEqual([
      1500, 1, 1e7, 0.5
    ]);
    expect(result.billboard.color).toBeUndefined();
    expect(decode(result.billboard.image)).toContain('stroke="#00ffff"');
    expect(decode(result.billboard.image)).toContain('fill="#ffffff"');
  });
  it("lets API colors override just the star outline", () => {
    const result = render({}, 0, [0, 255, 0, 255]);
    expect(decode(result.billboard.image)).toContain('stroke="#00ff00"');
    expect(decode(result.billboard.image)).toContain('fill="#ffffff"');
  });
  it("reuses SVG textures when only importance changes the displayed size", () => {
    const lower = render({}, 1),
      higher = render({}, 5);
    expect(lower.billboard.image).toBe(higher.billboard.image);
    expect(lower.billboard.scale).toBeCloseTo(1.1, 10);
    expect(higher.billboard.scale).toBeCloseTo(1.5, 10);
  });
  it("can hide or fade stars and does not emit an invalid zero-size SVG", () => {
    const result = render({
      pixelSize: 0,
      show: false,
      translucencyByDistance: { near: 1e6, nearValue: 1, far: 6e6, farValue: 0 }
    });
    expect(result.billboard.scale).toBe(0);
    expect(result.billboard.show).toBeFalse();
    expect(result.billboard.width).toBe(1);
    expect(result.billboard.translucencyByDistance.nearFarScalar).toEqual([
      1e6, 1, 6e6, 0
    ]);
    expect(decode(result.billboard.image)).not.toContain("NaN");
  });
});

describe("Line/grid POI star endpoints", () => {
  let rows, client, app;
  beforeEach(() => {
    rows = [
      { id: 8, name: "POI", importance: 3, x_coord: 0, y_coord: 0, z_coord: 0 }
    ];
    client = {
      escapeIdentifier: pg.escapeIdentifier,
      release: jasmine.createSpy("release"),
      query: jasmine.createSpy("query").and.callFake(async (sql) => ({
        rows:
          sql.includes("SELECT DISTINCT l.id") ||
          sql.includes("SELECT id, name")
            ? rows
            : [
                {
                  id: 1,
                  name: "Line",
                  geojson: {
                    type: "LineString",
                    coordinates: [
                      [0, 0],
                      [1, 1]
                    ]
                  }
                }
              ]
      }))
    };
    const pool = { on: () => {}, connect: async () => client };
    const pointStyles = {
      replaceLegacy: true,
      defaults: { symbol: "point", color: "000000" },
      sources: {
        "line.poi": {
          symbol: "star",
          color: "source",
          fillColor: "FFFFFF",
          pixelSize: 18,
          outlineWidth: 2,
          scale: 1
        },
        "grid.poi": {
          symbol: "star",
          color: "source",
          fillColor: "FFFFFF",
          pixelSize: 20,
          outlineWidth: 2,
          scale: 1
        }
      }
    };
    app = express();
    app.use("/api", initRoutes({ pool, pointStyles }));
  });
  it("emits line POIs as inline SVGs following the requested line color", async () => {
    const res = await request(app)
      .get("/api/line/history/path/atlantis/20/255,215,0,196")
      .expect(200);
    const marker = res.body.at(-1).billboard;
    expect(marker.image).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(marker.width).toBe(18);
    expect(marker.scale).toBe(1);
    expect(decode(marker.image)).toContain('stroke="#ffd700"');
    expect(marker.color).toBeUndefined();
    expect(res.headers["cache-control"]).toBe("no-cache");
  });
  it("emits grid POIs as SVG stars and honors an explicit marker-only color override", async () => {
    const res = await request(app)
      .get("/api/createGrid/0/0/0/platonic/platonic/cube/lines/on?color=00FF00")
      .expect(200);
    const marker = res.body.at(-1).billboard;
    expect(marker.width).toBe(20);
    expect(decode(marker.image)).toContain('stroke="#00ff00"');
    expect(decode(marker.image)).toContain('fill="#ffffff"');
    expect(marker.color).toBeUndefined();
    expect(res.body[1].corridor).toBeDefined();
  });
  it("reuses the same SVG for multiple POIs", async () => {
    rows.push({ ...rows[0], id: 9, importance: 5 });
    const res = await request(app)
      .get("/api/line/history/path/atlantis/20/1,2,3")
      .expect(200);
    const icons = res.body.filter((packet) => packet.billboard);
    expect(icons.length).toBe(2);
    expect(icons[0].billboard.image).toBe(icons[1].billboard.image);
  });
});
