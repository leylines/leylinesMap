import { parentPort, workerData } from "node:worker_threads";
import { computeSphericalEdges } from "./sphericalGeometry.js";
import { ApiError } from "./apiValidation.js";

try {
  parentPort.postMessage({
    result: computeSphericalEdges(workerData.points, workerData.kind)
  });
} catch (error) {
  parentPort.postMessage({
    error:
      error instanceof ApiError
        ? error.message
        : "Unable to compute spherical diagram",
    status: error instanceof ApiError ? error.status : 500
  });
} finally {
  parentPort.close();
}
