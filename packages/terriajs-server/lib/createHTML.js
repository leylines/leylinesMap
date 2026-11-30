"use strict";

import * as utils from "./utils.js";

const text = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
      })[char]
  );
function safeUrl(value) {
  try {
    const url = new URL(String(value), "https://maps.leylines.net/");
    return ["http:", "https:"].includes(url.protocol) ? String(value) : null;
  } catch {
    return null;
  }
}

export function createFeatureInfo(row, rowtype, imagetype) {
  const name = String(row.name ?? row.site ?? "");
  const imagePath =
    row.image ||
    (rowtype === "leylines" ? `/popup/${name.replace(/ /g, "_")}.jpg` : null);
  const imagealt = name;

  const wikipedialink =
    name && rowtype === "leylines"
      ? `<a href="https://en.wikipedia.org/wiki/${encodeURIComponent(name.replace(/ /g, "_"))}">${text(name)}</a>`
      : null;

  let description = `<table><tr><th style="width: 360px" colspan="2">${text(name)}</th></tr>`;

  const hasImage =
    row.image ||
    (rowtype === "leylines" && utils.imageExistsInCache(imagePath));

  if (hasImage) {
    const imageUrl = row.image
      ? row.image
      : imagetype === "external"
        ? `https://maps.leylines.net/images${imagePath}`
        : `/images${imagePath}`;
    if (safeUrl(imageUrl)) {
      description += `<tr><td colspan="2"><img src="${text(imageUrl)}" alt="${text(imagealt)}" style="width:360px" /></td></tr>`;
    }
  }

  if (row.place) {
    description += `<tr><td style="width: 360px; padding: 4px" colspan="2">${text(row.place)}</td></tr>`;
  }
  if (row.description) {
    // Descriptions intentionally support existing rich HTML content. Escape
    // scalar metadata/attributes, but do not turn those descriptions into text.
    description += `<tr><td style="width: 360px; padding: 4px" colspan="2">${row.description}</td></tr>`;
  }
  if (row.type && row.type !== "unknown") {
    description += `<tr><td style="width: 120px; padding: 4px">Type:</td><td style="width: 240px">${text(row.type)}</td></tr>`;
  }
  if (row.sub_type && row.sub_type !== "unknown") {
    description += `<tr><td style="width: 120px; padding: 4px">Subtype:</td><td style="width: 240px">${text(row.sub_type)}</td></tr>`;
  }
  if (row.importance_value) {
    description += `<tr><td style="width: 120px; padding: 4px">Importance:</td><td style="width: 240px">${text(row.importance_value)}</td></tr>`;
  }
  if (wikipedialink) {
    description += `<tr><td style="width: 120px; padding: 4px">Wikipedia:</td><td style="width: 240px">${wikipedialink}</td></tr>`;
  }
  if (row.data_owner) {
    const owner = String(row.data_owner);
    const url = safeUrl(
      /^[a-z][a-z0-9+.-]*:/i.test(owner) ? owner : `https://${owner}`
    );
    description += `<tr><td style="width: 120px; padding: 4px">Custodian:</td><td style="width: 240px">${url ? `<a href="${text(url)}">${text(owner)}</a>` : text(owner)}</td></tr>`;
  }
  if (row.links) {
    const links = String(row.links)
      .split("|")
      .map((link) => link.trim())
      .filter((link) => link && safeUrl(link))
      .map((link) => `<a href="${text(link)}">${text(link)}</a>`)
      .join("<br/>");
    description += `<tr><td style="width: 120px; padding: 4px">Links:</td><td style="width: 240px">${links}</td></tr>`;
  }
  if (row.country) {
    description += `<tr><td style="width: 120px; padding: 4px">Country:</td><td style="width: 240px">${text(row.country)}</td></tr>`;
  }

  description += `</table>`;

  return description;
}
