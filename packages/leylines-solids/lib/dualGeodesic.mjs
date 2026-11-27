import { dualGeodesicIcosahedronPattern1 } from "./dualGeodesic/dualGeodesicIcosahedronPattern1.mjs";
import { dualGeodesicIcosahedronPattern2 } from "./dualGeodesic/dualGeodesicIcosahedronPattern2.mjs";
import { dualGeodesicIcosahedronPattern3 } from "./dualGeodesic/dualGeodesicIcosahedronPattern3.mjs";
import { dualGeodesicIcosahedronPattern4 } from "./dualGeodesic/dualGeodesicIcosahedronPattern4.mjs";
import { dualGeodesicIcosahedronPattern5 } from "./dualGeodesic/dualGeodesicIcosahedronPattern5.mjs";
import { dualGeodesicIcosahedronPattern7 } from "./dualGeodesic/dualGeodesicIcosahedronPattern7.mjs";
import { dualGeodesicIcosahedronPattern10 } from "./dualGeodesic/dualGeodesicIcosahedronPattern10.mjs";

// Retained for existing createGrid/exportGrid catalog URLs.
import { chamferedDodecahedron } from "./dualGeodesic/chamferedDodecahedron.mjs";
import { truncatedPentakisDodecahedron } from "./dualGeodesic/truncatedPentakisDodecahedron.mjs";
import { truncatedPentakisIcosidodecahedron } from "./dualGeodesic/truncatedPentakisIcosidodecahedron.mjs";

let dualGeodesic = {
  chamferedDodecahedron,
  truncatedPentakisDodecahedron,
  truncatedPentakisIcosidodecahedron
};
dualGeodesic["dualGeodesicIcosahedronPattern1"] =
  dualGeodesicIcosahedronPattern1;
dualGeodesic["dualGeodesicIcosahedronPattern2"] =
  dualGeodesicIcosahedronPattern2;
dualGeodesic["dualGeodesicIcosahedronPattern3"] =
  dualGeodesicIcosahedronPattern3;
dualGeodesic["dualGeodesicIcosahedronPattern4"] =
  dualGeodesicIcosahedronPattern4;
dualGeodesic["dualGeodesicIcosahedronPattern5"] =
  dualGeodesicIcosahedronPattern5;
dualGeodesic["dualGeodesicIcosahedronPattern7"] =
  dualGeodesicIcosahedronPattern7;
dualGeodesic["dualGeodesicIcosahedronPattern10"] =
  dualGeodesicIcosahedronPattern10;

export { dualGeodesic };
