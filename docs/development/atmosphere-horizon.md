# Haze and the horizon (#751)

## Directional haze and cloud shafts (#1299)

`CloudLight.js` supplies the screen sky, ocean and streamed terrain. Balanced
and high tint the existing height fog toward the sun. High also attenuates
scattered sunlight in the shadow of the actual cumulus field. Performance
and ultraLow keep the original colours. Only high allocates the opacity map.

The 256 × 256 light plane spans 48 km. A sample of density ρ and volume V
contributes 0.012 ρ V / A to optical depth, with V in cubic metres, A the
texel area in square metres, and the same extinction coefficient in inverse
metres as CloudLayer. Bilinear weights distribute each contribution. The R8
texture holds 1 − exp(−depth). Its projection follows the sun and the deck's
regional altitude offset. Camera motion alone does not rebuild it.

Ten midpoint samples estimate the fraction of the direct scattering path
in shadow. The path ends at the surface, the lower deck or 12 km, whichever
comes first. Clear gaps retain the sky's brightness. Terrain and ocean apply
the correction alongside their existing display-space fog. This is a
bounded approximation. The map cannot separate overlapping cloud heights,
so shafts fade out below the deck. No full-screen overlay is drawn over the
aircraft or instruments. This does not change collision, weather or sunlight
on the ground.

Run `node --test tests/cloudLight.test.js tests/aerialPerspective.test.js
tests/screenSky.test.js` and compare Incheon looking northeast from local
(50, 307, 250) at noon and 17:30. Check the ocean rim, terrain silhouette,
night, and switching from high to balanced, performance, ultraLow and back.
Use [hardware Chrome](browser-gpu.md) for visual and timing comparisons.

## One haze law

`src/environment/AerialPerspective.js` holds it, as GLSL and as JS mirrors that
`tests/aerialPerspective.test.js` checks against numerical integration.

- Haze density falls with height as `exp(-0.00068 * y)`.
- A sight line accumulates the density integrated along it. Contrast falls as the square
  of that, the FogExp2 form the scene was tuned with.
- `scene.fog.density` is the density at the eye, as before. `SkyAtmosphere.updateSun`
  sets it from the time of day and the camera's altitude.

`installHeightFog()` replaces three's four `fog_*` chunks, so every fogged material
integrates along its own sight line. Stock three fog applies the eye's density to the
whole line, so from altitude the ground stayed clear while the sea, whose shader
integrated, hazed over. The replaced chunks also measure distance from the eye rather
than along the view axis, as the sea does, so fog no longer changes as the camera turns.

The sea mesh (`WaterOcean`) keeps its own shader with the same integral. Both blend the
haze colour in display space, after tone mapping, which is where three's fog chunk puts
it. The sea used to blend before tone mapping and so faded to a greyer colour than the
land beside it.

A custom `ShaderMaterial` with `fog: true` must include the four `fog_*` chunks and define
`mvPosition`; `vFogDepth` no longer exists.

## The far sea

No mesh reaches the horizon: the sea mesh is a 17 km disc that follows the camera, the
coastal terrain is 22 km across. `ScreenSky` already rebuilds each pixel's view ray. Where
the ray strikes sea level on a sphere of 6,371 km it draws `oceanFarColor` (in
`WaterOcean.js`), the sea with every ripple unresolved, under the haze that ray has
crossed (`aerialSeaReach`).

The sea mesh blends into those same two functions between 70% and 95% of its half-size,
so the two passes paint identical pixels where the mesh ends and its rim cannot be seen.
The blend applies only where the sight line strikes the sphere, decided as the sky pass
decides it. Below about 90 m eye height the flat mesh's rim lies past the sphere's
horizon: those lines strike nothing, the mesh keeps its own shading and fog out to the
rim, and the rim is itself the horizon. Feeding such a line to `aerialSeaReach` returns
almost no haze and clears the far water.

The haze colour the meshes fade to (`fogColor`) and the sky model's horizon colour are
tuned separately and differ, most of all at sunset. Over the far sea the haze colour
therefore runs from `fogColor` at the mesh rim to the sky's own colour at the horizon, so
the surface joins the mesh at one end and the sky at the other. The sky above the horizon
is drawn unchanged. Low down, where rim and horizon are a fraction of a degree apart, a
faint horizon line remains.

Regions that hide the sea mesh (Lukla, valley) get a flat land colour beyond their
terrain instead, seen through the same haze. It is a backdrop, not terrain. Physics there
is unchanged: Lukla still extrapolates its DEM edge, which #751 tracks.

## Checking a change

Unit tests cover the math and that both passes call the shared functions. Seams are a
rendering property: render fixed poses over open sea (for example x = z = 60 km) at 1, 3
and 10 km altitude and compare adjacent pixels down a screen column with `gl.readPixels`.
A step at the rim's depression angle, `atan(altitude / 17100)`, marks a seam. Check 2 m
and 10 m too, zoomed to about half a degree of vertical field: the rim band is under a
pixel tall at a normal field of view, and it is where the flat mesh and the sphere part.
