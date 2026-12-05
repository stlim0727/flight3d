# Flight3d

A real-time 3D flight simulator that runs in the browser, built with Three.js and Vite. Fly from an airport runway, follow a PAPI approach, or set down on a short Himalayan strip.

**[Play on GitHub Pages](https://stlim0727.github.io/flight3d/)** · [Flight selector](https://stlim0727.github.io/flight3d/flights.html) · [Architecture](ARCHITECTURE.md)

![Cockpit with sunlight and shadows](cockpit_sunlight_showcase.png)

## Fly something

- **Boeing 737-800** — 66-ton airliner with CFM56 turbofans, hydraulic rate limits, reverse thrust, and engine failure simulation.
- **Cessna 172 Skyhawk** — light high-wing trainer with fixed landing gear.
- **F-16 Fighting Falcon** — fighter flight and missions with a crewed cockpit and telemetry-driven gear.

Destinations include Pacific Coastal International, Incheon, Neon City, a valley, and **Lukla Airport (VNLK)** — a 527 m runway with an 11.7% slope at 2,845 m, using real SRTM elevation and satellite textures.

## Controls

- `W/S`, `A/D`, `Q/E` — pitch, roll, yaw
- `=`/`-` — throttle, `X`/`Z` — TOGA/idle
- `F`/`V` — flaps, `G` — landing gear, `B` — spoilers, `R` — reverse thrust
- `1`–`8` — cameras, mouse drag — look around
- `P` — demo, `M` — audio, `Esc` — lobby

See the in-game help for the full key list.

## Links

- [Flight selector: aircraft, terrain, scenario, and AI pilot cases](https://stlim0727.github.io/flight3d/flights.html)
- [Flight URL parameters](docs/flight-urls.md)
- [Multiplayer](docs/multiplayer.md) and [host setup](host/SETUP.md)
- [Agent and development docs](docs/development/), [architecture](ARCHITECTURE.md)

## Development

Node.js 22.23.2+ is required for local builds.

```bash
npm ci
npm run check
npm test
npm run build
```

Browser flight scenarios need separate setup and are not part of the default CI gate. WebGL/3D checks require hardware GPU acceleration; see [browser GPU](docs/development/browser-gpu.md) and [CI](docs/development/ci.md).

## License

Code is [MIT](LICENSE). External 3D models and audio have their own licenses; the F-16 asset is **CC BY-NC-SA 4.0 (noncommercial only)**. See [CREDITS.md](CREDITS.md) and [F-16 notes](docs/development/f16.md).
