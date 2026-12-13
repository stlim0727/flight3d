# Incheon low-altitude lighting survey (#1299)

Run `node scripts/capture-low-altitude.mjs` with Node 22.23.2, installed Chrome
and a hardware `GPU_ANGLE` as in [browser-gpu.md](browser-gpu.md). The script starts
Vite on loopback, opens an isolated Chrome session and runs the renderer and
shader/readPixels preflight on its CDP endpoint. For example, in PowerShell:

```powershell
$env:CHROME_PATH = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
$env:GPU_ANGLE = 'd3d11'
$env:OUTPUT = '.cache/before'
node scripts/capture-low-altitude.mjs
$env:OUTPUT = '.cache/after'
$env:FLIGHT_ROOT = 'C:\path\to\candidate-worktree'
node scripts/capture-low-altitude.mjs
```

Install dependencies in both roots. Omit `FLIGHT_ROOT` to serve the current checkout.
Set `QUALITY=balanced` to run just one preset. Each preset loads a fresh document
so the renderer uses its startup depth and antialiasing settings. CSS size is
1600 × 900 at DPR 1. The report records the actual drawing buffer.

## Matching the views

The test page freezes C172 physics and moves the hidden aircraft and camera
together along a 4.24 km transect from (-1200, 307, 1500) to (1800, 307, -1500)
in local metres. The camera faces northeast with -5° pitch and 60° vertical FOV.
The altitude is 300 m above the modelled airport elevation. Each of 13 points
records its actual height over terrain. At 17:30 the sun is about 8.5° high.
The PNGs at indices 4, 5 and 6 bracket the transition from cloud cover to an
open sight line toward the sun. Compare them with the same indices at noon.
These are raw canvas captures without HUD overlays, for local comparisons.
The page's normal animation loop keeps running. There is no focus override.

After a warm-up sweep, the script samples the tile under each point and eight
neighbours spaced 500 m apart. The default Incheon source is Esri World Imagery.
Check the host in the report. Each sample records missing base imagery (null),
parent fallback (z10) or base (z11), plus resident detail zoom, blend and target.
`coverage` is the fraction of these 117 samples meeting the requested level.
Repeated samples of the same tile are intentional. This measures readiness at
the sampled positions, not unique map area or visible pixels. Inspect partial
results and compare like-for-like zoom levels before attributing a change to
lighting. Road and green tile counts report loaded geometry only. Inspect the
same landmarks for missing roads and tree cover separately.

## Timing

The default three sweeps per view each advance along the route in 120 frame
intervals. Set `REPEATS` from 1 to 10. This accelerated streaming workload is a
camera benchmark, not a flight dynamics test or a prediction of normal cruise FPS.
Captures and initial loading are outside the timed section. Compare the median
of the per-run p50s and review p95, p99 and frames over 50 ms for streaming stalls.
`frameMs` measures wall time between scene draws, while `gpuMs` covers the scene
render using WebGL2 timer queries. Missing, disjoint or late GPU data yields
null and cannot establish a GPU budget pass. Incomplete frame counts, stopped
simulation clocks and browser errors fail the run. Check for all eight JSON
reports and 24 PNGs in a fresh output directory before comparing both runs.
