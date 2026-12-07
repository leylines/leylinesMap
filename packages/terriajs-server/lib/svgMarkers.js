// Generated SVGs are used as CZML image data URIs. Only validated numeric/color
// values enter the markup: no arbitrary SVG, scripts or external resources.
const cache = new Map();
const cacheLimit = 128;

function rgba(value) {
  if (
    !Array.isArray(value) ||
    value.length !== 4 ||
    !value.every(
      (channel) => Number.isInteger(channel) && channel >= 0 && channel <= 255
    )
  ) {
    throw new Error("SVG marker color must be a validated RGBA array");
  }
  return {
    hex: `#${value
      .slice(0, 3)
      .map((channel) => channel.toString(16).padStart(2, "0"))
      .join("")}`,
    opacity: value[3] / 255
  };
}

export function starImage(color, fillColor, pixelSize, outlineWidth) {
  const stroke = rgba(color),
    fill = rgba(fillColor);
  if (
    !Number.isFinite(pixelSize) ||
    pixelSize < 0 ||
    pixelSize > 1024 ||
    !Number.isFinite(outlineWidth) ||
    outlineWidth < 0 ||
    outlineWidth > 100
  ) {
    throw new Error("Invalid SVG marker size or outline width");
  }
  const key = JSON.stringify([color, fillColor, pixelSize, outlineWidth]);
  if (cache.has(key)) {
    const image = cache.get(key);
    cache.delete(key);
    cache.set(key, image);
    return image;
  }
  const size = Math.max(1, pixelSize);
  // Rasterize small markers at >=64px for clean scaled-down edges. Billboard
  // width/height set the configured screen size, not the texture dimensions.
  const resolution = Math.max(64, Math.ceil(size));
  const strokeWidth = (Math.min(outlineWidth, size / 4) * 64) / size;
  const outer = (64 - strokeWidth) / 2 - 2.56;
  const inner = outer * 0.45;
  const points = Array.from({ length: 10 }, (_value, index) => {
    const angle = -Math.PI / 2 + (index * Math.PI) / 5;
    const radius = index % 2 === 0 ? outer : inner;
    return `${(32 + radius * Math.cos(angle)).toFixed(4)},${(32 + radius * Math.sin(angle)).toFixed(4)}`;
  }).join(" ");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${resolution}" height="${resolution}" viewBox="0 0 64 64"><polygon points="${points}" fill="${fill.hex}" fill-opacity="${fill.opacity}" stroke="${stroke.hex}" stroke-opacity="${stroke.opacity}" stroke-width="${strokeWidth}" stroke-linejoin="round"/></svg>`;
  const image = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
  cache.set(key, image);
  if (cache.size > cacheLimit) {
    cache.delete(cache.keys().next().value);
  }
  return image;
}
