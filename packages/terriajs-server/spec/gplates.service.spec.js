import { parseGplatesOptions } from "../lib/gplates.js";
import {
  reconstructPointsCzml,
  reconstructCoastlinesCzml
} from "../lib/gplatesCzml.js";

// External-service-only smoke tests. No private POI data or database access:
// these are the two sample coordinates from the public GPlates documentation.
const describeService =
  process.env.GPLATES_SERVICE_TESTS === "1" ? describe : xdescribe;
describeService("GPlates external service CZML smoke tests", () => {
  const rows = [
    {
      id: 1,
      name: "Public example 1",
      description: null,
      x_coord: 95,
      y_coord: 54
    },
    {
      id: 2,
      name: "Public example 2",
      description: null,
      x_coord: 142,
      y_coord: -33
    }
  ];
  const pool = {
    connect: async () => ({
      query: async (q) => ({ rows: typeof q === "object" ? rows : [] }),
      release: () => {}
    })
  };

  for (const time of ["100", "0.1"]) {
    it(`reconstructs public sample points and their motion paths at ${time} Ma`, async () => {
      const packets = await reconstructPointsCzml(
        pool,
        parseGplatesOptions({ time }, "points")
      );
      expect(packets[0].properties.returnedCount).toBe(2);
      expect(packets[0].properties.pathCount).toBe(2);
      const points = packets.filter((p) => p.point);
      const lines = packets.filter((p) => p.polyline);
      for (let i = 0; i < points.length; i++) {
        const path = lines[i].polyline.positions.cartographicDegrees;
        expect(path.slice(0, 3)).toEqual([rows[i].x_coord, rows[i].y_coord, 0]);
        expect(path.slice(-3)).toEqual(points[i].position.cartographicDegrees);
      }
    }, 90000);
  }

  it("converts the public coastline polygons to CZML", async () => {
    const packets = await reconstructCoastlinesCzml(
      parseGplatesOptions({ time: "100" }, "coastlines")
    );
    expect(packets[0].properties.polygonCount).toBeGreaterThan(0);
    expect(packets[0].properties.vertexCount).toBeGreaterThan(0);
    expect(packets.length - 1).toBe(packets[0].properties.polygonCount);
    expect(new Set(packets.map((packet) => packet.id)).size).toBe(
      packets.length
    );
  }, 90000);
});
