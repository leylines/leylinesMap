import express from "express";
import request from "supertest";
import initRoutes from "../lib/api.js";
import {
  createCorridor as createGridCorridors,
  createGisCorridor
} from "../lib/createGeometry.js";

describe("Generated grid corridor ground rendering", () => {
  it("clamps fills and polylines without altering coordinates, widths, IDs or colors", () => {
    const points = [
      [0, 179, 10, 1],
      [1, -179, 11, 2]
    ];
    const color = [255, 0, 0, 255];
    const result = createGridCorridors(points, [[0, 1]], 2500, color);
    expect(result.length).toBe(2);
    expect(result[0].id).toBe("1-2c");
    expect(result[0].corridor.width).toBe(5000);
    expect(result[0].corridor.material.solidColor.color.rgba).toEqual([
      255, 0, 0, 64
    ]);
    expect(result[0].corridor.positions.cartographicDegrees).toEqual([
      179, 10, 0, -179, 11, 0
    ]);
    expect(Object.hasOwn(result[0].corridor, "height")).toBeFalse();
    expect(Object.hasOwn(result[0].corridor, "extrudedHeight")).toBeFalse();
    expect(Object.hasOwn(result[0].corridor, "clampToGround")).toBeFalse();
    expect(result[1].polyline.clampToGround).toBeTrue();
    expect(result[1].polyline.positions.cartographicDegrees).toEqual(
      result[0].corridor.positions.cartographicDegrees
    );
    expect(color).toEqual([255, 0, 0, 255]);
  });

  for (const model of [
    "platonic/cube",
    "platonic/octahedron",
    "beckerhagens/basic"
  ]) {
    it(`uses ground corridors on the actual createGrid route: ${model}`, async () => {
      const pool = { on: () => {}, connect: jasmine.createSpy("connect") };
      const app = express();
      app.use("/api", initRoutes({ pool }));
      const result = await request(app)
        .get(`/api/createGrid/0/0/0/triangle/${model}/lines/off`)
        .expect(200);
      const corridors = result.body.filter((packet) => packet.corridor);
      expect(corridors.length).toBeGreaterThan(0);
      for (const packet of corridors) {
        expect(packet.corridor.height).toBeUndefined();
        expect(packet.corridor.extrudedHeight).toBeUndefined();
        expect(
          packet.corridor.positions.cartographicDegrees.every(Number.isFinite)
        ).toBeTrue();
      }
      expect(pool.connect).not.toHaveBeenCalled();
    });
  }

  it("leaves the separate line/tessellation corridor helper unchanged", () => {
    const packets = [];
    createGisCorridor(
      packets,
      "line",
      [0, 0, 0, 1, 1, 0],
      "Line",
      "",
      100,
      [255, 0, 0, 255]
    );
    expect(packets[0].corridor.height).toBe(0);
  });
});
