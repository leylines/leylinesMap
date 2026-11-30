"use strict";

// XML 1.0 forbids most control characters even inside CDATA sections.
const cleanXml = (value) =>
  Array.from(String(value ?? ""))
    .filter((char) => {
      const code = char.codePointAt(0);
      return code >= 32 || code === 9 || code === 10 || code === 13;
    })
    .join("");
const xml = (value) =>
  cleanXml(value).replace(
    /[&<>"']/g,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;"
      })[char]
  );
const cdata = (value) => cleanXml(value).replace(/\]\]>/g, "]]]]><![CDATA[>");
// KML IDs must be XML names, not arbitrary group/type labels containing spaces.
const styleId = (name) => `style-${Buffer.from(String(name)).toString("hex")}`;

// Statischer Header
export function getHeader(name) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2">
<Document>
  <name>${xml(name)}</name>`;
}

// Statischer Footer
export function getFooter() {
  return `</Document>\n</kml>`;
}

// Styles für Linien (jetzt ohne unnötige Arrays)
export function getLineStyle(name, styles) {
  // KML Farben sind AABBGGRR (Hex)
  const [r, g, b, a = 255] = styles.color;
  const rgb = [a, b, g, r].map((e) => e.toString(16).padStart(2, "0")).join("");
  const width = styles.distance / 20000 >= 1 ? styles.distance / 20000 : 1;
  const id = styleId(name);
  const highlightColor = styles.highlight?.color ?? rgb;
  const highlightWidth = styles.highlight?.width ?? Math.max(5, width);

  return `
  <Style id="${id}0">
    <LineStyle>
      <color>${rgb}</color>
      <width>${width}</width>
    </LineStyle>
  </Style>
  <Style id="${id}highlight"><LineStyle><color>${xml(highlightColor)}</color><width>${highlightWidth}</width></LineStyle></Style>`;
}

// Styles für Icons
//<href>https://maps.leylines.net/images/poi/${category.toLowerCase()}.png</href>
export function getPointStyle(category) {
  return `
  <Style id="${styleId(category)}">
    <IconStyle>
      <scale>2</scale>
      <Icon>
        <href>https://maps.leylines.net/images/poi/${encodeURIComponent(String(category).toLowerCase())}.png</href>
      </Icon>
    </IconStyle>
  </Style>`;
}

// Ein einzelner Punkt
export function createPoint(name, description, x, y, z, type) {
  return `
    <Placemark>
      <name>${xml(name)}</name>
      <description><![CDATA[${cdata(description)}]]></description>
      <styleUrl>#${styleId(type)}</styleUrl>
      <Point>
        <coordinates>${x},${y},${z || 0}</coordinates>
      </Point>
    </Placemark>`;
}

// Eine Linie (nutzt tessellate für Erdkrümmung)
export function createLine(name, description, styleName, coordinatesArray) {
  // coordinatesArray erwartet: [[lon, lat], [lon, lat]...] oder [lon, lat, lon, lat]
  // Wir wandeln es in den KML-String "lon,lat,0 lon,lat,0" um
  const coordString = coordinatesArray.join(" ");

  return `
    <Placemark>
      <name>${xml(name)}</name>
      <description><![CDATA[${cdata(description)}]]></description>
      <styleUrl>#${styleId(styleName)}</styleUrl>
      <LineString>
        <tessellate>1</tessellate>
        <coordinates>${coordString}</coordinates>
      </LineString>
    </Placemark>`;
}

export function getLineStyleMap(name) {
  const id = styleId(name);
  return `
  <StyleMap id="${id}">
    <Pair><key>normal</key><styleUrl>#${id}0</styleUrl></Pair>
    <Pair><key>highlight</key><styleUrl>#${id}highlight</styleUrl></Pair>
  </StyleMap>`;
}

export function getGeometry(
  solids,
  points,
  category,
  solid,
  type,
  lat,
  lon,
  bear
) {
  let output = `  <Folder>
    <name>${xml(solid)} ${xml(type)}</name>
    <description>Lat: ${xml(lat)}, Lon: ${xml(lon)}, Bearing: ${xml(bear)}</description>`;

  if (type === "points") {
    // Wandelt das points-Objekt/Array in Placemarks um
    points.forEach((p, i) => {
      output += `
    <Placemark>
      <name>Point ${i}</name>
      <Point><coordinates>${p[1]},${p[2]},0</coordinates></Point>
    </Placemark>`;
    });
  } else {
    // Linien aus den solids-Definitionen
    solids.lines.forEach((line) => {
      const p1 = points[line[0]];
      const p2 = points[line[1]];
      output += `
    <Placemark>
      <name>${line[0]} - ${line[1]}</name>
      <styleUrl>#${styleId(`${category}-${solid}-${type}`)}</styleUrl>
      <LineString>
        <tessellate>1</tessellate>
        <coordinates>${p1[1]},${p1[2]},0 ${p2[1]},${p2[2]},0</coordinates>
      </LineString>
    </Placemark>`;
    });
  }

  output += `\n  </Folder>`;
  return output;
}

// Ordner-Struktur (optional)
export function getFolderOpen(name, desc) {
  return `  <Folder>\n    <name>${xml(name)}</name>\n    <description>${xml(desc)}</description>`;
}

export function getFolderClose() {
  return `  </Folder>`;
}
