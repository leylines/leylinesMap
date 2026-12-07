"use strict";

import express from "express";
import pkg from "pg";
const { Pool } = pkg;
import * as leylines from "./leylines.js";
import { createH3Grid } from "./h3Grid.js";
import { createGplates } from "./gplates.js";
import { createGplatesPoints, createGplatesCoastlines } from "./gplatesCzml.js";
import {
  createSphericalDelaunay,
  createSphericalVoronoi
} from "./sphericalTessellation.js";
import {
  ApiError,
  sendApiError,
  validateLegacyParams
} from "./apiValidation.js";
import { isPointColor, loadPointStyles, pointColor } from "./pointStyles.js";

const redirectToSurvey = (_req, res) => {
  res.redirect(
    301,
    "https://survey123.arcgis.com/share/6313e1587ec34892a4ea0b4dd03ef1c7?portalUrl=https://uzh.maps.arcgis.com"
  );
};

const allowedSchemas = [
  "anomalies",
  "cartedeshautslieux",
  "environment",
  "alesia",
  "history",
  "megalithic",
  "ramar",
  "leylines",
  "unesco",
  "interfaithmary",
  "starcities",
  "sacredsites"
];

const validateIdentifier = (name) => {
  return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name);
};

const validateParams = (req, res, next) => {
  const { schema, table } = req.params;
  if (schema && !allowedSchemas.includes(schema)) {
    return res.status(403).json({ error: "Ungültiges Schema" });
  }
  if (table && !validateIdentifier(table)) {
    return res.status(403).json({ error: "Ungültige Tabelle" });
  }
  try {
    validateLegacyParams(req.params);
    next();
  } catch (error) {
    return res.status(error.status ?? 400).json({ error: error.message });
  }
};

export default function initRoutes({
  pgUser,
  pgPass,
  pgHost,
  pgPort,
  pgDatabase,
  pool: suppliedPool,
  pointStyles,
  pointStylesFile,
  configDir
}) {
  const router = express.Router();
  // Load exactly once, before creating a pool/listening; invalid config fails startup.
  const styles = loadPointStyles({ pointStyles, pointStylesFile, configDir });
  const pointHandlers = new Set([
    leylines.createPointLayer,
    leylines.createGrid,
    leylines.createLine,
    createGplatesPoints
  ]);
  // 1. Pool-Konfiguration mit Shorthand-Properties
  const pool =
    suppliedPool ??
    new Pool({
      host: pgHost,
      port: pgPort,
      user: pgUser,
      password: pgPass,
      database: pgDatabase,
      connectionTimeoutMillis: 10000,
      statement_timeout: 30000
    });

  // Pool-Fehler loggen (wichtig!)
  pool.on("error", (err) => {
    console.error("Unexpected error on idle pool-client", err);
  });

  // 2. Verbesserter Handler mit besserem Error-Handling
  const createHandler =
    (method, cacheTime = 3600) =>
    async (req, res, next) => {
      try {
        if (pointHandlers.has(method)) {
          let apiColor;
          if (req.query.color !== undefined) {
            if (!isPointColor(req.query.color)) {
              throw new ApiError("color must be a 6/8-digit hex color");
            }
            apiColor = pointColor(req.query.color);
          } else if (isPointColor(req.params.image)) {
            apiColor = pointColor(req.params.image);
          }
          req.pointStyling = { config: styles, apiColor };
        }
        if (cacheTime > 0) {
          res.set("Cache-Control", `public, max-age=${cacheTime}`);
        } else {
          res.set("Cache-Control", "no-store"); // Gar kein Cache für dynamische Dinge
        }
        await method(req, res, pool);
      } catch (error) {
        if (res.headersSent) {
          return next(error);
        }
        if (error instanceof ApiError) {
          return sendApiError(res, error);
        }
        console.error(
          `Error in ${method.name || "anonymous function"}:`,
          error
        );
        return sendApiError(res, error);
      }
    };

  // 3. Routen-Definitionen (Scannbar & Sauber)
  const routes = [
    ["get", "/gplates", createGplates],
    ["get", "/gplates/points", createGplatesPoints],
    ["get", "/gplates/coastlines", createGplatesCoastlines],
    ["get", "/h3/grid", createH3Grid],
    ["get", "/sites/:schema/:table{/:image}", leylines.createPointLayer],
    [
      "get",
      "/poi/:schema/:table/:filterField/:type",
      leylines.createPointLayer
    ],
    // http://localhost:3001/api/poi/leylines/view_poi/type/Pyramid
    ["get", "/alesia/:schema/:table{/:image}", leylines.createPointLayer],
    // http://localhost:3001/api/alesia/alesia/sites/star_255-255-66
    [
      "get",
      "/cartedeshautslieux/:schema/:table/:filterField/:type{/:image}",
      leylines.createPointLayer
    ],
    // http://localhost:3001/api/cartedeshautslieux/cartedeshautslieux/sites/category/Must-see places/9C27B0
    [
      "get",
      "/interfaithMary/:schema/:table{/:image}",
      leylines.createPointLayer
    ],
    // http://localhost:3001/api/interfaithMary/interfaithmary/sites/button_yellow
    [
      "get",
      "/megalithic/:schema/:table/:filterField/:type",
      leylines.createPointLayer
    ],
    // http://localhost:3001/api/megalithic/megalithic/sites/type_id/23
    [
      "get",
      "/ramar/:schema/:table/:filterField/:type",
      leylines.createPointLayer
    ],
    // http://localhost:3001/api/ramar/ramar/poi/object_type/UFO
    ["get", "/sacredsites/:schema/:table{/:image}", leylines.createPointLayer],
    // http://localhost:3001/api/sacredSites/sacredsites/sites/button_cyan
    ["get", "/starcities/:schema/:table{/:image}", leylines.createPointLayer],
    // http://localhost:3001/api/starCities/starcities/sites/group/positive/green_button
    [
      "get",
      "/unesco/:schema/:table/:filterField/:type{/:image}",
      leylines.createPointLayer
    ],
    // http://localhost:3001/api/unesco/unesco/sites/category/Natural/green_button
    ["get", "/exportPoints/:schema/:table/:type", leylines.exportPOI],
    [
      "get",
      "/createGrid/:latitude/:longitude/:bearing/:form/:category/:solid/:type{/:pois}",
      leylines.createGrid
    ],
    [
      "get",
      "/exportGrid/:latitude/:longitude/:bearing/:form/:category/:solid/:type",
      leylines.exportGrid
    ],
    [
      "get",
      "/line/:schema/:table/:group/:width/:color{/:type}",
      leylines.createLine
    ],
    [
      "get",
      "/exportLine/:schema/:table/:group/:width/:color{/:type}",
      leylines.exportLine
    ],
    ["get", "/areas/:schema/:table/:name", leylines.createArea],
    [
      "get",
      "/delaunay-spherical/:schema/:table/:width/:color{/:group}",
      createSphericalDelaunay
    ],
    [
      "get",
      "/voronoi-spherical/:schema/:table/:width/:color{/:group}",
      createSphericalVoronoi
    ],
    [
      "get",
      "/delaunay/:schema/:table/:width/:color{/:group}",
      leylines.createDelaunay
    ],
    [
      "get",
      "/voronoi/:schema/:table/:width/:color{/:group}",
      leylines.createVoronoi
    ],
    ["get", "/arrow/:schema/:table/:group/:width/:color", leylines.createArrow],
    ["get", "/new-point", redirectToSurvey],
    ["get", "/new-line", redirectToSurvey]
  ];

  //['get', '/createCircle/:lat1/:lon1/:lat2/:lon2/:type', leylines.createCircle],
  //['get', '/cifex/:type', leylines.createCifex],
  //['get', '/related/:schema/:table', leylines.createRelated],
  //['get', '/points/:schema/:table/:type', leylines.createPOI],

  routes.forEach(([verb, path, handler]) => {
    router[verb](
      path,
      (req, res, next) => {
        // Express json() eventually calls send(). This also covers errors caught
        // inside legacy handlers, and validation failures before the handler.
        const send = res.send;
        res.send = function (body) {
          if (this.statusCode >= 400) {
            this.set("Cache-Control", "no-store");
          } else if (req.pointStyling?.config) {
            this.set("Cache-Control", "no-cache");
            this.set(
              "X-Leylines-Point-Styles",
              req.pointStyling.config.revision
            );
          }
          return send.call(this, body);
        };
        next();
      },
      validateParams,
      createHandler(handler)
    );
  });

  // Express rejects malformed percent-encoded route parameters before handlers.
  router.use((error, _req, res, next) => {
    if (!(error instanceof URIError) || res.headersSent) {
      return next(error);
    }
    return sendApiError(res, new ApiError("Invalid URL encoding"));
  });

  return router;
}
