import { geodesicIcosahedronPattern1 } from "./geodesicIcosahedra/geodesicIcosahedronPattern1.mjs";
import { geodesicIcosahedronPattern2 } from "./geodesicIcosahedra/geodesicIcosahedronPattern2.mjs";
import { geodesicIcosahedronPattern3 } from "./geodesicIcosahedra/geodesicIcosahedronPattern3.mjs";
import { geodesicIcosahedronPattern4 } from "./geodesicIcosahedra/geodesicIcosahedronPattern4.mjs";
import { geodesicIcosahedronPattern5 } from "./geodesicIcosahedra/geodesicIcosahedronPattern5.mjs";

// Retained for existing createGrid/exportGrid catalog URLs.
import { pentakisSnubDodecahedron } from "./geodesicIcosahedra/pentakisSnubDodecahedron.mjs";

let geodesicIcosahedra = { pentakisSnubDodecahedron };
geodesicIcosahedra["geodesicIcosahedronPattern1"] = geodesicIcosahedronPattern1;
geodesicIcosahedra["geodesicIcosahedronPattern2"] = geodesicIcosahedronPattern2;
geodesicIcosahedra["geodesicIcosahedronPattern3"] = geodesicIcosahedronPattern3;
geodesicIcosahedra["geodesicIcosahedronPattern4"] = geodesicIcosahedronPattern4;
geodesicIcosahedra["geodesicIcosahedronPattern5"] = geodesicIcosahedronPattern5;

export { geodesicIcosahedra };
