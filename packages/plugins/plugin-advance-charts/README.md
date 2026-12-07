# plugin-advance-charts

Advanced chart types for NocoBase Data visualization.

This plugin registers an `Advanced Charts` group in the v2 chart builder. It reuses the existing Data visualization query pipeline, so collection filters, data scope, ACL, and data sources continue to work through `charts:queryData`. All chart components are self-contained React + SVG + Ant Design v5 components with zero external async chunk dependencies.

> Compatibility note: the v2 configuration adapter currently uses internal modules from
> `@nocobase/plugin-data-visualization`. Keep both plugins on the same NocoBase 2.x release
> and run the plugin test/build checks when upgrading NocoBase.

Included chart types:

- **Advanced Statistic Card**: Supports `first`/`last`/`sum`/`avg`/`min`/`max`/`count` aggregations, comparison deltas, inverted trend colors, target progress bar, prefix/suffix, precision, compact numbers, and safe links.
- **Progress KPI Card**: Supports single KPI or multi-row progress list (`labelField`), `line`/`circle`/`dashboard` modes, threshold-based semantic colors, over-achievement (>100%) readout, and remaining/exceeded gap tags.
- **Ranked Table**: Supports podium rank badges, inline proportional bars, `%` share of total, secondary comparison column, summary footer (`Total`, `Avg`), and formatted values.
- **Timeline**: Supports semantic status color mapping, tags, metadata, relative time hints, layout modes (`left`/`alternate`/`right`), and configurable row limit with scroll.
- **Sparkline Card**: Supports `Tiny.Line`, `Tiny.Area`, `Tiny.Column`, and `Tiny.Ring`, secondary comparison series (`extraField`), period-over-period trend badge, Min/Avg/Max summary, and interactive hover/focus point readout.
- **Gauge**: Supports custom min/max range, target marker with gap readout, multi-zone threshold bands (`Healthy`/`Warning`/`Critical`), inverted thresholds, and hover summary.
- **Heatmap**: Supports duplicate cell aggregation (`sum`/`avg`/`max`/`min`/`count`), `Square`/`Rounded`/`Circle` shapes, color scheme presets and custom `colorRange`, WCAG contrast cell labels, row/column hover highlight with `% of row`/`% of total`, and gradient legend.
- **Radar**: Supports `radar` (polygon) and `polar` (circular) coordinates, multi-series comparison (`seriesField`) with interactive legend toggling, area fill, vertex markers, value labels, axis hover breakdown, and strongest/weakest axis summary.
