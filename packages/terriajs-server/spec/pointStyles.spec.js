import {
  mkdtempSync,
  writeFileSync,
  rmSync,
  mkdirSync,
  readFileSync,
  symlinkSync
} from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import express from "express";
import pg from "pg";
import request from "supertest";
import initRoutes from "../lib/api.js";
import makeServer from "../lib/makeserver.js";
import { createPoint } from "../lib/createCzml.js";
import { compilePointStyles, loadPointStyles } from "../lib/pointStyles.js";

const profile = (sources = {}, defaults = {}, rules = []) => ({
  version: 1,
  defaults,
  sources,
  rules
});
function render(config, row = {}, context = {}, icon = false) {
  const packets = [];
  createPoint(
    packets,
    { id: 1, x_coord: 0, y_coord: 0, ...row },
    "description",
    true,
    2,
    icon ? 0.2 : 0,
    icon ? "/images/poi/default.png" : "E6E400",
    [0, 0],
    config || Object.keys(context).length
      ? { config, source: "leylines.view_poi", ...context }
      : undefined
  );
  return packets[0];
}

describe("Point style configuration", () => {
  it("leaves the legacy rendering unchanged without configuration or when disabled", () => {
    const legacy = render(undefined);
    expect(render(compilePointStyles({ enabled: false }))).toEqual(legacy);
    expect(
      render(compilePointStyles(profile()), {}, { source: "other.points" })
    ).toEqual(legacy);
  });
  it("applies defaults, broad/specific sources and ordered rules in that order", () => {
    const config = compilePointStyles(
      profile(
        {
          "leylines.view_poi": { pixelSize: 9 },
          "leylines.*": { pixelSize: 8 }
        },
        { pixelSize: 6 },
        [
          {
            source: "leylines.*",
            when: { importance: { gte: 3, lt: 5 } },
            style: { pixelSize: 11 }
          },
          { when: { type: "Pyramid" }, style: { outlineWidth: 3 } }
        ]
      )
    );
    expect(render(config).point.pixelSize).toBe(9);
    const result = render(config, { importance: 4, type: "Pyramid" });
    expect(result.point.pixelSize).toBe(11);
    expect(result.point.outlineWidth).toBe(3);
    expect(render(config).point.pixelSize).toBe(9); // No per-row/config mutation.
  });
  it("uses raw importance values, including zero, and configurable defaults/clamps", () => {
    const config = compilePointStyles(
      profile(
        {},
        {
          pixelSize: 10,
          importanceScale: {
            field: "importance",
            default: 4,
            base: 1,
            factor: 0.5,
            min: 1,
            max: 3
          }
        }
      )
    );
    expect(render(config, { importance: 0 }).point.pixelSize).toBe(10);
    expect(render(config, { importance: 2 }).point.pixelSize).toBe(20);
    expect(render(config).point.pixelSize).toBe(30);
    expect(render(config, { importance: -100 }).point.pixelSize).toBe(10);
    expect(render(config, { importance: 1e308 }).point.pixelSize).toBe(30);
    expect(render(config, { importance: "bad" }).point.pixelSize).toBe(30);
  });
  it("can completely replace legacy sizes/fades rather than combining hidden scaling rules", () => {
    const config = compilePointStyles({
      replaceLegacy: true,
      defaults: { symbol: "icon", image: "/images/test.png", scale: 0.1 }
    });
    const result = render(config, { importance: 1 }, {}, true);
    expect(result.billboard.scale).toBe(0.1);
    expect(result.billboard.translucencyByDistance).toBeUndefined();
    expect(result.billboard.scaleByDistance).toBeUndefined();
  });
  it("supports switching icons/points, encoded templates and raw-field importance scaling", () => {
    const config = compilePointStyles(
      profile(
        {},
        {
          symbol: "icon",
          image: "/images/{type|lower}/{icon}.png",
          scale: 0.1,
          color: "FFFFFF",
          pixelOffset: [2, -3],
          importanceScale: { base: 1, factor: 0.5 }
        }
      )
    );
    const result = render(config, {
      type: "A/B",
      icon: "test ?",
      importance: 2
    });
    expect(result.point).toBeUndefined();
    expect(result.billboard.image).toBe("/images/a%2Fb/test%20%3F.png");
    expect(result.billboard.scale).toBe(0.2);
    expect(result.billboard.pixelOffset.cartesian2).toEqual([2, -3]);
    expect(
      render(compilePointStyles(profile({}, { symbol: "point" })), {}, {}, true)
        .billboard
    ).toBeUndefined();
  });
  it("supports source colors and gives API color priority without recoloring the fill", () => {
    const config = compilePointStyles(
      profile({}, { color: "source", fillColor: "112233" })
    );
    const context = { sourceColor: [1, 2, 3], apiColor: [0, 255, 0, 196] };
    const result = render(config, {}, context);
    expect(result.point.outlineColor.rgba).toEqual([0, 255, 0, 196]);
    expect(result.point.color.rgba).toEqual([17, 34, 51, 255]);
    expect(
      render(config, {}, { sourceColor: [1, 2, 3] }).point.outlineColor.rgba
    ).toEqual([1, 2, 3, 255]);
  });
  it("preserves untinted legacy icons when only size is overridden", () => {
    const result = render(
      compilePointStyles(profile({}, { scale: 0.3 })),
      {},
      {},
      true
    );
    expect(result.billboard.color).toBeUndefined();
    expect(result.billboard.scale).toBe(0.3);
  });
  it("supports distance scaling, hard visibility, fading and clearing legacy values", () => {
    const config = compilePointStyles(
      profile(
        {},
        {
          scaleByDistance: { near: 10, nearValue: 1, far: 1000, farValue: 0.7 },
          translucencyByDistance: null,
          distanceDisplayCondition: { near: 20, far: 2000 },
          show: false
        }
      )
    );
    const result = render(config, {}, {}, true).billboard;
    expect(result.scaleByDistance.nearFarScalar).toEqual([10, 1, 1000, 0.7]);
    expect(result.distanceDisplayCondition.distanceDisplayCondition).toEqual([
      20, 2000
    ]);
    expect(result.translucencyByDistance).toBeUndefined();
    expect(result.show).toBeFalse();
  });
  it("keeps precolored icons untouched despite inherited point colors and API colors", () => {
    const config = compilePointStyles(
      profile(
        {},
        { symbol: "icon", image: "/images/test.png", color: "000000" }
      )
    );
    expect(
      render(config, {}, { apiColor: [255, 0, 0, 255] }).billboard.color
    ).toBeUndefined();
    expect(
      render(undefined, {}, { apiColor: [255, 0, 0, 255] }, true).billboard
        .color
    ).toBeUndefined();
  });
  it("can opt in to icon tinting and explicitly disable inherited tinting", () => {
    const config = compilePointStyles(
      profile(
        { "leylines.view_poi": { tintColor: "source" } },
        { symbol: "icon", image: "/images/test.png", tintColor: "FF0000" }
      )
    );
    expect(
      render(config, {}, { apiColor: [0, 255, 0, 255] }).billboard.color.rgba
    ).toEqual([0, 255, 0, 255]);
    expect(
      render(config, {}, { source: "other.points" }).billboard.color.rgba
    ).toEqual([255, 0, 0, 255]);
    const noTint = compilePointStyles(
      profile(
        { "leylines.view_poi": { tintColor: null } },
        { symbol: "icon", image: "/images/test.png", tintColor: "FF0000" }
      )
    );
    expect(
      render(noTint, {}, { apiColor: [0, 255, 0, 255] }).billboard.color
    ).toBeUndefined();
  });
  it("supports primitive, range, membership, not-equal and exists criteria", () => {
    const config = compilePointStyles(
      profile({}, {}, [
        {
          when: {
            type: { in: ["Pyramid", "Temple"] },
            importance: { gt: 0, lte: 3 },
            country: { ne: "XX" },
            icon: { exists: false }
          },
          style: { pixelSize: 19 }
        }
      ])
    );
    expect(
      render(config, { type: "Temple", importance: "2", country: "CH" }).point
        .pixelSize
    ).toBe(19);
    expect(
      render(config, { type: "Temple", importance: null }).point.pixelSize
    ).toBe(7);
    expect(
      render(config, { type: "Temple", importance: "" }).point.pixelSize
    ).toBe(7);
    expect(
      render(config, { type: "Temple", importance: true }).point.pixelSize
    ).toBe(7);
  });
  for (const bad of [
    { version: 2 },
    { typo: true },
    { enabled: "true" },
    { defaults: { pixelSize: -1 } },
    { defaults: { color: "not a color" } },
    { defaults: { tintColor: "not a color" } },
    { defaults: { color: [256, 0, 0] } },
    { defaults: { symbol: "circle" } },
    { defaults: { image: "javascript:alert(1)" } },
    { defaults: { image: "//example.com/icon.png" } },
    { defaults: { image: "/images/{name|eval}.png" } },
    { defaults: { image: "/images/{constructor}.png" } },
    { defaults: { heightReference: "BAD" } },
    { defaults: { pixelOffset: [1] } },
    {
      defaults: {
        scaleByDistance: { near: 10, far: 1, nearValue: 1, farValue: 0 }
      }
    },
    {
      defaults: {
        translucencyByDistance: { near: 0, far: 10, nearValue: 2, farValue: 0 }
      }
    },
    { defaults: { importanceScale: { min: 3, max: 1 } } },
    { sources: { "[bad].points": {} } },
    { rules: [{ when: { importance: { eval: "code" } }, style: {} }] },
    { rules: [{ when: { importance: { eq: NaN } }, style: {} }] }
  ]) {
    it(`rejects invalid configuration at startup: ${JSON.stringify(bad)}`, () => {
      expect(() => compilePointStyles(bad)).toThrowError(/Invalid pointStyles/);
    });
  }
});

describe("Point style startup loading", () => {
  let directory;
  beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), "point-styles-test-"));
  });
  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it("resolves JSON5 files relative to the config directory and reloads only when explicitly loaded again", () => {
    mkdirSync(path.join(directory, "styles"));
    const file = path.join(directory, "styles", "points.json");
    writeFileSync(
      file,
      "{ // comments are supported\n defaults: {pixelSize:9}, }"
    );
    const original = loadPointStyles({
      pointStylesFile: "styles/points.json",
      configDir: directory
    });
    writeFileSync(file, "{defaults:{pixelSize:15}}");
    expect(render(original).point.pixelSize).toBe(9);
    const next = loadPointStyles({
      pointStylesFile: "styles/points.json",
      configDir: directory
    });
    expect(render(next).point.pixelSize).toBe(15);
    expect(original.revision).not.toBe(next.revision);
  });
  it("rejects missing/oversized/malformed files without including their contents in errors", () => {
    const file = path.join(directory, "bad.json");
    expect(() => loadPointStyles({ pointStylesFile: file })).toThrowError(
      /Unable to read/
    );
    writeFileSync(file, "private-secret ".repeat(30000));
    expect(() => loadPointStyles({ pointStylesFile: file })).toThrowError(
      /256 KiB/
    );
    writeFileSync(file, '{"private-secret" broken}');
    expect(() => loadPointStyles({ pointStylesFile: file })).toThrowError(
      "Invalid JSON5 in pointStylesFile"
    );
  });
  it("rejects ambiguous inline/file configuration before creating a pool", () => {
    expect(() =>
      initRoutes({ pointStyles: {}, pointStylesFile: "points.json" })
    ).toThrowError(/not both/);
  });
  it("rejects an inline wrapper in a separate file with an actionable error", () => {
    const file = path.join(directory, "points.json");
    writeFileSync(file, JSON.stringify({ pointStyles: profile() }));
    expect(() => loadPointStyles({ pointStylesFile: file })).toThrowError(
      /without a "pointStyles" wrapper/
    );
  });
  it("validates referenced styles through the CLI without exposing private settings", () => {
    const configFile = path.join(directory, "serverconfig.json");
    const styleFile = path.join(directory, "pointStyles.json");
    writeFileSync(
      configFile,
      JSON.stringify({
        pointStylesFile: "pointStyles.json",
        pgPass: "private-secret"
      })
    );
    writeFileSync(styleFile, JSON.stringify(profile({}, { pixelSize: 9 })));
    const checker = fileURLToPath(
      new URL("../scripts/check-point-styles.mjs", import.meta.url)
    );
    const ok = spawnSync(process.execPath, [checker, configFile], {
      encoding: "utf8"
    });
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain("Point styles OK");
    expect(ok.stdout + ok.stderr).not.toContain("private-secret");
    writeFileSync(styleFile, '"pointStyles": {"sources": {}}');
    const bad = spawnSync(process.execPath, [checker, configFile], {
      encoding: "utf8"
    });
    expect(bad.status).not.toBe(0);
    expect(bad.stderr).toContain("complete object");
    expect(bad.stdout + bad.stderr).not.toContain("private-secret");
  });
  it("ships a valid conservative starter profile for larger distant GPlates points", () => {
    const example = JSON.parse(
      readFileSync(
        new URL("../point-styles.example.json", import.meta.url),
        "utf8"
      )
    );
    const result = render(
      compilePointStyles(example),
      {},
      { source: "gplates.points" }
    ).point;
    expect(result.pixelSize).toBe(9);
    expect(result.scaleByDistance.nearFarScalar).toEqual([
      1500, 1, 10000000, 0.7
    ]);
    expect(render(compilePointStyles(example))).toEqual(render(undefined));
  });
  it("resolves styles beside the actual serverconfig when its path is a symlink", async () => {
    const configDir = path.join(directory, "private");
    mkdirSync(configDir);
    writeFileSync(path.join(configDir, "serverconfig.json"), "{}");
    writeFileSync(
      path.join(configDir, "points.json"),
      JSON.stringify(profile({ "interfaithmary.sites": { pixelSize: 13 } }))
    );
    const configLink = path.join(directory, "serverconfig.json");
    symlinkSync(path.join(configDir, "serverconfig.json"), configLink);
    const client = {
      escapeIdentifier: pg.escapeIdentifier,
      release: () => {},
      query: async () => ({
        rows: [{ id: 1, name: "Point", x_coord: 0, y_coord: 0 }]
      })
    };
    spyOn(pg.Pool.prototype, "connect").and.resolveTo(client);
    const app = makeServer({
      configFile: configLink,
      settings: { pointStylesFile: "points.json" }
    });
    const res = await request(app)
      .get("/api/interfaithMary/interfaithmary/sites")
      .expect(200);
    expect(res.body[1].point.pixelSize).toBe(13);
  });
});

describe("Configured point API", () => {
  let client, pool, rows;
  beforeEach(() => {
    rows = [
      {
        id: 1,
        name: "Point",
        type: "Pyramid",
        importance: 3,
        x_coord: 0,
        y_coord: 0,
        z_coord: 0
      }
    ];
    client = {
      escapeIdentifier: pg.escapeIdentifier,
      query: jasmine.createSpy("query").and.callFake(async (q) => ({
        rows:
          typeof q === "string" && /^(BEGIN|SET LOCAL|COMMIT|ROLLBACK)/.test(q)
            ? []
            : rows
      })),
      release: jasmine.createSpy("release")
    };
    pool = { on: () => {}, connect: async () => client };
  });
  const buildApp = (pointStyles) => {
    const app = express();
    app.use("/api", initRoutes({ pool, pointStyles }));
    return app;
  };

  it("makes URL colors optional and keeps explicit path/query colors as overrides", async () => {
    const app = buildApp(
      profile({ "interfaithmary.sites": { pixelSize: 11, color: "112233" } })
    );
    const configured = await request(app)
      .get("/api/interfaithMary/interfaithmary/sites")
      .expect(200);
    expect(configured.body[1].point.outlineColor.rgba).toEqual([
      17, 34, 51, 255
    ]);
    expect(configured.body[1].point.pixelSize).toBe(11);
    expect(configured.headers["cache-control"]).toBe("no-cache");
    expect(configured.headers["x-leylines-point-styles"]).toMatch(
      /^[a-f0-9]{16}$/
    );
    const overridden = await request(app)
      .get("/api/interfaithMary/interfaithmary/sites/FF0000?color=00FF00")
      .expect(200);
    expect(overridden.body[1].point.outlineColor.rgba).toEqual([
      0, 255, 0, 255
    ]);
  });
  it("styles different sources independently and does not leak per-row changes", async () => {
    rows.push({ ...rows[0], id: 2, importance: 5 });
    const app = buildApp(
      profile({ "leylines.view_poi": { symbol: "point", pixelSize: 8 } }, {}, [
        {
          source: "leylines.*",
          when: { importance: { lt: 4 } },
          style: { pixelSize: 4 }
        }
      ])
    );
    const res = await request(app)
      .get("/api/poi/leylines/view_poi/type/Pyramid")
      .expect(200);
    expect(res.body[1].point.pixelSize).toBe(4);
    expect(res.body[2].point.pixelSize).toBe(8);
  });
  it("distinguishes UNESCO categories by row attributes, including filtered URLs and explicit color overrides", async () => {
    const app = buildApp(
      profile({ "unesco.sites": { symbol: "point", color: "112233" } }, {}, [
        {
          source: "unesco.sites",
          when: { category: "Cultural" },
          style: { color: "CD7F32" }
        },
        {
          source: "unesco.sites",
          when: { category: "Natural" },
          style: { color: "CEFF00" }
        }
      ])
    );
    rows = ["Cultural", "Natural", "Mixed"].map((category, index) => ({
      ...rows[0],
      id: index + 1,
      category
    }));
    const all = await request(app).get("/api/sites/unesco/sites").expect(200);
    expect(all.body[1].point.outlineColor.rgba).toEqual([205, 127, 50, 255]);
    expect(all.body[2].point.outlineColor.rgba).toEqual([206, 255, 0, 255]);
    expect(all.body[3].point.outlineColor.rgba).toEqual([17, 34, 51, 255]);
    rows = [rows[1]];
    const natural = await request(app)
      .get("/api/unesco/unesco/sites/category/Natural")
      .expect(200);
    expect(natural.body[1].point.outlineColor.rgba).toEqual([206, 255, 0, 255]);
    const explicit = await request(app)
      .get("/api/unesco/unesco/sites/category/Natural/FF0000")
      .expect(200);
    expect(explicit.body[1].point.outlineColor.rgba).toEqual([255, 0, 0, 255]);
  });
  it("uses per-row Megalithic icons rather than the type name or type ID, without tinting", async () => {
    const settings = {
      replaceLegacy: true,
      defaults: { color: "000000" },
      sources: {
        "megalithic.sites": {
          symbol: "icon",
          image: "/images/megalithic/{icon}.png"
        }
      }
    };
    rows = ["tr46", "tg46"].map((icon, index) => ({
      ...rows[0],
      id: index + 1,
      type: "ancient cross",
      type_id: "46",
      icon
    }));
    const result = await request(buildApp(settings))
      .get("/api/megalithic/megalithic/sites/type_id/46?color=FF0000")
      .expect(200);
    expect(result.body[1].billboard.image).toBe("/images/megalithic/tr46.png");
    expect(result.body[2].billboard.image).toBe("/images/megalithic/tg46.png");
    expect(result.body[1].billboard.color).toBeUndefined();
    settings.sources["megalithic.sites"].image =
      "/images/megalithic/{activeIconName}.png";
    const alias = await request(buildApp(settings))
      .get("/api/megalithic/megalithic/sites/type_id/46")
      .expect(200);
    expect(alias.body[1].billboard.image).toBe("/images/megalithic/tr46.png");
  });
  it("validates color overrides before querying the DB", async () => {
    const app = buildApp({});
    for (const suffix of ["?color=BAD", "?color=FF0000&color=00FF00"]) {
      await request(app)
        .get(`/api/interfaithMary/interfaithmary/sites${suffix}`)
        .expect(400);
    }
    expect(client.query).not.toHaveBeenCalled();
  });
  it("styles mathematical grid points without altering their coordinates", async () => {
    const app = buildApp(
      profile({
        "grid.points": { symbol: "point", color: "source", pixelSize: 12 }
      })
    );
    const res = await request(app)
      .get("/api/createGrid/0/0/0/platonic/platonic/cube/points")
      .expect(200);
    expect(res.body[1].point.pixelSize).toBe(12);
    expect(res.body[1].point.outlineColor.rgba).toEqual([0, 255, 255, 255]);
    expect(
      res.body[1].position.cartographicDegrees.every(Number.isFinite)
    ).toBeTrue();
    expect(client.query).not.toHaveBeenCalled();
  });
  it("uses separate contexts for POIs near grids and near arbitrary line sources", async () => {
    const app = buildApp(
      profile({
        "grid.poi": { symbol: "point", pixelSize: 13, color: "source" },
        "line.poi": { symbol: "point", pixelSize: 14, color: "source" }
      })
    );
    const grid = await request(app)
      .get("/api/createGrid/0/0/0/platonic/platonic/cube/lines/on?color=00FF00")
      .expect(200);
    expect(grid.body.at(-1).point.pixelSize).toBe(13);
    expect(grid.body.at(-1).point.outlineColor.rgba).toEqual([0, 255, 0, 255]);
    client.query.and.callFake(async (query) => ({
      rows: query.includes("SELECT DISTINCT l.id")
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
    }));
    const line = await request(app)
      .get("/api/line/history/path/atlantis/20/255,215,0")
      .expect(200);
    expect(line.body.at(-1).point.pixelSize).toBe(14);
    expect(line.body.at(-1).point.outlineColor.rgba).toEqual([
      255, 215, 0, 255
    ]);
  });
  it("can switch GPlates markers to icons and use original POI importance/IDs", async () => {
    spyOn(globalThis, "fetch").and.callFake(
      async () =>
        new Response(
          JSON.stringify({
            type: "FeatureCollection",
            features: [
              {
                type: "Feature",
                geometry: { type: "Point", coordinates: [10, 20] },
                properties: { pid: 1, valid_time: [1000, "distant future"] }
              }
            ]
          })
        )
    );
    const app = buildApp(
      profile(
        {
          "gplates.points": {
            symbol: "icon",
            image: "/images/test.png",
            color: "FFFFFF",
            scale: 0.1,
            importanceScale: { base: 1, factor: 0.5 }
          }
        },
        {},
        [{ source: "gplates.points", when: { id: 1 }, style: { scale: 0.2 } }]
      )
    );
    const res = await request(app)
      .get("/api/gplates/points?time=100&paths=false")
      .expect(200);
    expect(res.body[1].point).toBeUndefined();
    expect(res.body[1].billboard.scale).toBe(0.5); // .2 * (1 + .5 * 3)
    expect(res.body[1].position.cartographicDegrees).toEqual([10, 20, 0]);
    expect(res.headers["cache-control"]).toBe("no-cache");
  });
  it("passes inline server settings through makeServer while keeping them out of the public config", async () => {
    spyOn(pg.Pool.prototype, "connect").and.resolveTo(client);
    const app = makeServer({
      settings: {
        pointStyles: profile({ "interfaithmary.sites": { pixelSize: 15 } })
      }
    });
    const res = await request(app)
      .get("/api/interfaithMary/interfaithmary/sites")
      .expect(200);
    expect(res.body[1].point.pixelSize).toBe(15);
    const publicConfig = await request(app)
      .get("/api/v1/serverconfig")
      .expect(200);
    expect(publicConfig.body.pointStyles).toBeUndefined();
    expect(publicConfig.body.pointStylesFile).toBeUndefined();
  });
});
