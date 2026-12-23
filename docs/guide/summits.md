# Summits: one activation or two?

A threshold draws a crisp border, and two blobs at one threshold are often one blob at the next. `surfview/summits` reads the map as terrain instead. It keeps the clusters at every threshold at once, shows where they join, and measures how stable the gap between two peaks is when participants are redrawn.

Try it in the [Summits chapter](https://bbuchsbaum.github.io/surfviewjs/demo/?scenario=summits) of the demo.

## Terms

- A **summit** is a local maximum of the map.
- The **pass** between two places is the lowest point on the best route joining them, where the best route is the one whose lowest point is as high as possible. Two clusters merge when the threshold drops to their pass.
- The **dip** is the lower summit's height minus the pass height, in the map's units.
- A summit's **prominence** is its height above the pass to a higher summit.

## Example

<<< ../../examples/summits.ts

`metric` should be the folded surface in millimetres, not the inflated one, because areas and distances come from it.

## Reading the skyline

Height is the map value. The width of a mountain at any height is the cortical area of that cluster at that threshold, and a valley sits at each pass. Horizontal position carries no value beyond the order you choose with `order`. Summits that rise less than `minProminence` get no mountain of their own. Their area is added to the mountain they join, from the height where they join it, so widths stay exact; if they join nothing above `base` they are not drawn. The tree itself is unchanged.

`SummitSkylineView` emits `threshold` when the line is dragged or moved with the arrow keys, and `select` when a mountain is chosen. Both views take their colours from `--summit-ink`, `--summit-muted`, `--summit-rule`, `--summit-ground`, `--summit-mark`, `--summit-mark-ink` and `--summit-font`.

## What the resampling does

Each resample draws participants with replacement, averages their maps, rebuilds the whole tree, and measures the dip again. Each side is represented by the highest local maximum in its neighbourhood, so a summit may move, and the pass is found afresh. A neighbourhood with no local maximum uses its highest vertex. If a different, higher summit lies inside a neighbourhood, that one is measured: compare `observed.summitA` and `observed.summitB` with the vertices you asked about. `summitNeighborhoods` sets how far a summit may move. The result records the seed, the number of participants and the number of vertices measured in every participant; all other vertices are left out.

`dipSupport(dips, smallestDip)` is the share of resamples with a dip of at least `smallestDip`. You must choose that size, because noise leaves some dip between almost any two points.

## What it does not tell you

Support is a description of stability, not a p-value or the probability that there are two sources. The summits are usually chosen from the same data, a dip can never be negative, and resampling adds noise of its own, so resampled dips tend to be larger than the true one. Smoothing removes dips.

We measured how often this misleads. Each simulated study used the fs_LR 32k left midthickness surface, an effect of height 1 with a 9 mm spatial SD, smooth participant noise with an SD of 0.7, and the pair of summits (at least 12 mm apart) with the largest dip in that study's average. The figures are shares of studies, with 100 resamples each and `smallestDip` 0.2.

| Truth | Participants | Studies | Average shows a dip of 0.2 | Support at least 90% | Support at least 95% |
| --- | ---: | ---: | ---: | ---: | ---: |
| One strip | 12 | 50 | 68% | 18% | 12% |
| One strip | 24 | 100 | 35% | 6% | 3% |
| One strip | 48 | 50 | 18% | 0% | 0% |
| Two centres 40 mm apart | 12 | 30 | 93% | 90% | 87% |
| Two centres 40 mm apart | 24 | 30 | 100% | 100% | 97% |
| Two centres 40 mm apart | 48 | 25 | 100% | 100% | 100% |

`scripts/simulate-summit-support.mjs` in the repository reproduces the table; it pools parts 1 and 2 for the 12-participant strip, 1 to 4 for 24, 1 to 3 for 48 (17, 17 and 16 studies), and 1 and 2 for the 48-participant centres (13 and 12). These are small simulations of one easy contrast. They show the direction of the errors, not error rates for your data. For a confirmatory claim, choose the two locations from independent data.

## Limits

- Clusters use mesh-edge connectivity, as `findClusters` does. For troughs, negate the map.
- Equal values are ordered by vertex index. A flat plateau can therefore hold several summits of zero prominence; a positive `minProminence` removes them.
- Only the participant mean is resampled. Fit any model upstream and pass one estimate per participant.
- Contours are linear within triangles, so they can differ from the vertex clusters by part of a triangle.
