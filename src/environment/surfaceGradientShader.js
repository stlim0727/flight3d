/**
 * Surface-gradient bump mapping (Mikkelsen, "Surface Gradient-Based Bump Mapping
 * Framework", JCGT 2020) for terrain shaders. A height field h perturbs a normal
 * n by its surface gradient: the part of ∇h that lies in the surface. No tangents
 * or UVs are needed, so world-space and triplanar heights work alike.
 *
 * `RasterRegionSurface` used this with ∇h from screen derivatives of a procedural
 * height (blocky per 2×2 pixel quad). The terrain layers know ∇h exactly from
 * their normal maps, so only the volume-gradient form is shared:
 *
 * - `surfaceGradientFromVolumeGradient(n, g)`: n and g in the same space. g is a
 *   covector, so carry it into view space with `normalMatrix`.
 * - `perturbNormalBySurfaceGradient(n, surfaceGradient)`.
 */
export const SURFACE_GRADIENT_GLSL = `
    vec3 surfaceGradientFromVolumeGradient(vec3 n, vec3 gradient) {
      return gradient - dot(n, gradient) * n;
    }

    vec3 perturbNormalBySurfaceGradient(vec3 n, vec3 surfaceGradient) {
      return normalize(n - surfaceGradient);
    }
`;
