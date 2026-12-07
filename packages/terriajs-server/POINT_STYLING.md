# Configurable Leylines CZML point styles

Styles are **loaded once at server startup**, not watched or reloaded. After
the initial software deployment, changing styles requires only a config edit
and a server/container restart, not a new build or image. Restart all replicas.
Reload the map/layer afterward: entities already loaded in a browser do not
change automatically.

## Activate

Use **one** of these settings in your private `serverconfig.json`:

```json
{
  "pointStylesFile": "styles/points.json"
}
```

The file is JSON or JSON5, at most 256 KiB. Relative paths resolve next to the
resolved serverconfig file (following symlinks), not the shell working directory.
For programmatic `initRoutes`, pass `configDir` explicitly if using relative
paths. In Docker, paths refer to the **container filesystem**: mount the styling
file or its directory alongside the serverconfig, e.g. `/app/styles/points.json`
when using `/app/serverconfig.json`. Keep it outside `wwwroot`.

**The filename must match exactly.** If the setting is `pointStyles.json`, a file
called `points.json` will not be used. A separate file starts directly with the
style object, e.g. `{"sources": {...}}`. The fragment `"pointStyles": {...}`
belongs inside `serverconfig.json`, not in the separate file; neither that
fragment nor an outer `{"pointStyles": {...}}` wrapper is accepted as a style file.

Or put the entire style object directly under `pointStyles`:

```json
{
  "pointStyles": {
    "sources": {
      "gplates.points": {
        "symbol": "point",
        "pixelSize": 9,
        "scaleByDistance": {
          "near": 1500,
          "nearValue": 1,
          "far": 10000000,
          "farValue": 0.7
        },
        "translucencyByDistance": null,
        "importanceScale": null
      }
    }
  }
}
```

This conservative starter makes GPlates points larger from far away without
changing any other source. `point-styles.example.json` contains the same starter
as a separate file. At 10,000 km the marker is 9 × 0.7 = **6.3 pixels**, compared
with the old 7 × 0.1 = 0.7 pixels. The values interpolate between near and far;
this is camera distance in meters, not map zoom level or geologic time.

Do not set both `pointStyles` and `pointStylesFile`. Missing files, invalid JSON5,
unknown options, invalid colors/ranges/templates and unsupported versions fail
startup clearly. No invalid configuration is silently activated. File contents
and server credentials are not included in parse/read errors or exposed by the
public `/api/v1/serverconfig` endpoint.

## Compatibility, priority and caching

Without configuration (or with `enabled: false`) the historical visual defaults
are retained. The usual API URLs still work. Color/image path segments on the
point-source aliases are now optional, for example:

```text
/api/interfaithMary/interfaithmary/sites
/api/interfaithMary/interfaithmary/sites/E6E400
/api/interfaithMary/interfaithmary/sites?color=00FF00
```

Effective priority, from lowest to highest:

1. Historical style, unless `replaceLegacy: true`.
2. `defaults`.
3. Matching `sources`: broad patterns before more-specific ones.
4. Matching `rules`, in list order; later rules override earlier rules.
5. Explicit API color for point/star outlines (or explicitly enabled icon tint):
   `?color=` wins over a hexadecimal color in `/:image`.

Query/path point colors are 6/8-digit RGB/RGBA hex values (`#` is allowed if
URL-encoded). The color overrides the **outline** of vector points/generated stars, not their
fill. **Icons keep their own colors by default**: `color` and API colors do not
tint them, even if a global point color is configured. Image-name path segments
remain available as legacy defaults; configured symbol/image settings take
precedence.

To deliberately tint icons, set **`tintColor`** to a color or `"source"`.
An explicit API color then overrides that tint. Set `tintColor: null` to disable
an inherited tint. Tint multiplies image colors, as in Cesium; white icons work
best for exact tint colors. Existing precolored icons do not need `color`,
`fillColor`, or `tintColor` settings.

Line endpoint path colors still control lines and their matching POI color;
`?color=` can override just those POI markers. Grid query colors affect markers,
not the mathematical grid's line colors. GPlates `?color=` continues to control
its paths too, while style-file marker changes do not restyle motion paths.
An RGBA point override changes vector-marker alpha (or opted-in icon tint alpha); motion-path alpha retains its
existing fixed setting.

Configured marker responses use **`Cache-Control: no-cache`** (revalidate on a
new request), including when a configured profile is disabled. The header
`X-Leylines-Point-Styles` identifies the loaded configuration revision, not its
contents. This prevents a one-hour browser cache from hiding a restarted styling
configuration. On first activation, old cached responses may still need a forced
refresh. Unconfigured responses retain their historical cache headers.

## Source names

| Source             | Applies to                                                                                        |
| ------------------ | ------------------------------------------------------------------------------------------------- |
| `<schema>.<table>` | Ordinary database point layers, e.g. `interfaithmary.sites`, `leylines.view_poi`, `unesco.sites`. |
| `gplates.points`   | Reconstructed GPlates markers only; independent of modern-day POI styling.                        |
| `grid.points`      | Generated solid/grid vertices, including Becker–Hagens point groups.                              |
| `grid.poi`         | Database POIs found near a generated grid.                                                        |
| `line.poi`         | Database POIs found near a line layer.                                                            |

Patterns such as `leylines.*`, `*.points` and `*` are supported. Names are
case-sensitive. KML exports, H3/spherical edge meshes, coastline areas and motion
paths are not point markers and are not restyled by this configuration.

## Style fields

| Field                       | Meaning                                                                                                                                             |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `symbol`                    | `point`, `icon` or generated SVG `star`; independent of size/scale zero.                                                                            |
| `color`                     | Point/star outline: hex RGB/RGBA, integer `[R,G,B]`/`[R,G,B,A]`, or `"source"` to keep the originating grid/line color. Ignored for ordinary icons. |
| `fillColor`                 | Point/star fill, same color formats; defaults to white.                                                                                             |
| `tintColor`                 | Optional icon tint, same color formats or `"source"`; absent/null means preserve the image's own colors.                                            |
| `pixelSize`, `outlineWidth` | Point/star size and outline width in pixels (0–1024 and 0–100).                                                                                     |
| `image`                     | Root-relative or HTTP(S) icon URL/template. Unsafe schemes are rejected.                                                                            |
| `scale`                     | Icon/star base scale (0–100).                                                                                                                       |
| `pixelOffset`               | Icon/star offset `[x,y]` in pixels.                                                                                                                 |
| `show`                      | Boolean visibility.                                                                                                                                 |
| `heightReference`           | `NONE`, `CLAMP_TO_GROUND`, `RELATIVE_TO_GROUND`. Coordinates/heights themselves are not rewritten.                                                  |
| `scaleByDistance`           | `{near, nearValue, far, farValue}`; size multipliers, applied by Cesium.                                                                            |
| `translucencyByDistance`    | Same shape, opacity values 0–1 (1 = opaque).                                                                                                        |
| `distanceDisplayCondition`  | `{near, far}`; hard visibility interval in meters.                                                                                                  |
| `importanceScale`           | `{field, default, base, factor, min, max}`; scales point pixels or icon/star scale.                                                                 |

All distance ranges require finite, nonnegative distances and `far > near`.
Use `null` on the three distance fields or `importanceScale` to remove that
behavior, including legacy behavior. Object-valued options replace the whole
option; they are not recursively merged with a previous distance/importance map.

Importance size multiplier:

```text
clamp(base + factor × row[field], min, max)
```

Defaults: field `importance`, fallback value 0, base 1, factor 0, min 0, max 10.
Missing/null/blank/non-numeric values use `default`; numeric zero is a real value.
**Raw database values** are used, not the old endpoint-specific doubled value.
GPlates markers now retain their original POI importance for this purpose; it is
not sent to the external GPlates service.

With `replaceLegacy: false` (default), unspecified options inherit historical
rendering, including icon base sizes that may already include legacy importance
scaling. Set explicit `scale`/`pixelSize`, or use **`replaceLegacy: true`** for a
fully config-driven setup without accidentally combining old and new factors.

Image templates use `{field}` or `{field|lower}`. Values are URL-encoded as path
components, not evaluated as code or slugified. Missing fields become `default`.
Ordinary point layers also expose template fields `schema`, `table`, `icon`,
`activeIconName`, and `type` (the row's type, falling back to the filter value).
`icon` uses the database's `row.icon` if available; `activeIconName` is the
legacy lowercased effective name, including its fallback. Other conditions use
fields actually present in the point row; nearby POIs have fewer metadata fields
than the full database point layers. GPlates exposes reconstruction properties
such as `timeMa`, `model`, `plateId`, source coordinates, original POI ID and
`importance`.

## Example: completely config-driven rules

```json
{
  "version": 1,
  "replaceLegacy": true,
  "defaults": {
    "symbol": "point",
    "color": "E6E400",
    "fillColor": "FFFFFF",
    "pixelSize": 7,
    "outlineWidth": 1,
    "heightReference": "CLAMP_TO_GROUND",
    "importanceScale": {
      "field": "importance",
      "default": 0,
      "base": 1,
      "factor": 0.1,
      "min": 1,
      "max": 2
    },
    "scaleByDistance": {
      "near": 1500,
      "nearValue": 1,
      "far": 10000000,
      "farValue": 0.1
    }
  },
  "sources": {
    "leylines.*": {
      "symbol": "icon",
      "image": "/images/poi/{type|lower}.png",
      "scale": 0.04
    },
    "interfaithmary.sites": { "color": "E6E400" },
    "sacredsites.sites": { "color": "73C2FB" },
    "grid.points": { "color": "source", "importanceScale": null },
    "grid.poi": {
      "symbol": "star",
      "color": "source",
      "pixelSize": 18,
      "scale": 1
    },
    "line.poi": {
      "symbol": "star",
      "color": "source",
      "pixelSize": 18,
      "scale": 1
    },
    "gplates.points": {
      "pixelSize": 9,
      "importanceScale": null,
      "scaleByDistance": {
        "near": 1500,
        "nearValue": 1,
        "far": 10000000,
        "farValue": 0.7
      }
    }
  },
  "rules": [
    {
      "source": "leylines.*",
      "when": { "importance": { "lt": 3 } },
      "style": {
        "translucencyByDistance": {
          "near": 1000000,
          "nearValue": 1,
          "far": 6000000,
          "farValue": 0
        }
      }
    },
    {
      "source": "leylines.view_poi",
      "when": { "type": "Pyramid", "importance": { "gte": 4 } },
      "style": { "symbol": "point", "pixelSize": 10, "color": "FFD700" }
    }
  ]
}
```

Conditions within a rule are ANDed. A primitive is shorthand for `eq`.
Comparators: `eq`, `ne`, `in`, `gt`, `gte`, `lt`, `lte`, `exists`. No regex,
JavaScript or SQL evaluation is performed. Missing values do not match numeric
comparisons; `exists: false` matches absent/null values. Conditions do not use
the importance fallback value (only `importanceScale` does).

## Generated stars for line/grid POIs

`line.poi` and `grid.poi` are the matched database POIs, **not** the line meshes
or mathematical grid vertices (`grid.points`). With `replaceLegacy: true`,
these need explicit source profiles or they receive the general defaults.

```json
"line.poi": {
  "symbol": "star",
  "color": "source",
  "fillColor": "FFFFFF",
  "pixelSize": 18,
  "outlineWidth": 2,
  "scale": 1
},
"grid.poi": {
  "symbol": "star",
  "color": "source",
  "fillColor": "FFFFFF",
  "pixelSize": 18,
  "outlineWidth": 2,
  "scale": 1
}
```

The star is a five-point **white-filled shape with a colored outline and a
transparent exterior**, not a white rectangular background. `color: "source"`
follows the line/grid color; API color overrides still apply to its outline.
The backend creates a safe, numeric-only SVG embedded as a CZML image data URI.
There is no dependency on a prebuilt `star_R-G-B.svg` file for this symbol.
Ordinary icons remain untinted; generated stars also have no extra billboard
tint (`tintColor` and `image` are ignored for `star`).

`pixelSize` sets billboard width/height. Its displayed size is then multiplied
by `scale`, the optional `importanceScale` multiplier, and `scaleByDistance`.
Set an explicit `scale: 1` to avoid inheriting old icon scales when keeping the
legacy base. `show`, distance visibility/fading, pixel offsets and height
references work as with ordinary icons. `pixelSize: 0` hides the star safely.

`outlineWidth` is the nominal border width at base scale; the outline scales
with the image. To retain a valid star at tiny sizes, borders are limited to a
quarter of `pixelSize`. SVG textures are rasterized at at least 64 pixels for
crisp downscaling (larger base sizes get a larger texture). Identical color/fill/
size/border combinations share an image URI; importance changes only billboard
scale, not the texture. The server's SVG cache is bounded to 128 combinations.

The default server CSP already permits `img-src data:`. If using a stricter
custom policy, allow data images or the browser cannot display these markers.
Configured profiles use generated stars; unconfigured legacy fallbacks are
retained until the legacy styling migration is finished.

To additionally scale by raw POI importance, put this in the respective source:

```json
"importanceScale": {
  "field": "importance", "default": 0,
  "base": 1, "factor": 0.1, "min": 1, "max": 2
}
```

## Filtered sources: UNESCO and per-row icons

Keep the source name **`unesco.sites`** and distinguish categories with rules.
Nested `sources.unesco.sites.cultural` objects and source names such as
`unesco.sites.natural` are not required/supported by this format. `when` uses
the selected row's actual fields, so the same rules work on filtered URLs and
on an unfiltered table. Values are case-sensitive (`Cultural`, `Natural`, `Mixed`).

Add these rules to your existing `rules` array:

```json
[
  {
    "source": "unesco.sites",
    "when": { "category": "Cultural" },
    "style": { "symbol": "point", "color": "CD7F32" }
  },
  {
    "source": "unesco.sites",
    "when": { "category": "Natural" },
    "style": { "symbol": "point", "color": "CEFF00" }
  }
]
```

Use `/api/unesco/unesco/sites/category/Natural` for the configured color.
`.../category/Natural/FF0000` still explicitly overrides it to red.
`Mixed` retains the general `unesco.sites` style unless given its own rule.

For Megalithic icons, use the **per-row icon** rather than the type name/ID:

```json
"megalithic.sites": {
  "symbol": "icon",
  "image": "/images/megalithic/{icon}.png"
}
```

For example, `type_id=46` currently includes `row.icon` values such as `tr46`,
`tg46`, and `to46`; the respective PNGs carry their own colors. These values
are basenames without an extension, so the template appends `.png` exactly once.
Other sources may use different icon formats; choose their templates accordingly.

## Tests

To validate your configuration before starting the dev environment, from the
repository root:

```sh
make check-point-styles
```

`make dev-config` checks the shared config before changing local links and the
generated dev config afterward. The same preflight is available directly:

```sh
node packages/terriajs-server/scripts/check-point-styles.mjs /absolute/path/to/serverconfig.json
```

This does not start a listener, connect to the database or write output files.

```sh
pnpm --filter terriajs-server exec jasmine spec/pointStyles.spec.js
```

Tests cover startup loading/no reload, invalid configs, precedence, independent
sources, rules/templates, sizes/importance, visibility, color overrides,
GPlates icon switching, cache behavior and public-config filtering. No live
style edits or production/private configuration changes are required by tests.
