import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { OCEAN_SURFACE_GLSL } from './WaterOcean.js';
import { CLOUD_LIGHT_GLSL, cloudLightUniforms } from './CloudLight.js';

// three's Sky is a box anchored at the world origin. Once the camera is more than half
// its size away it is outside the box and the black clear colour replaces the whole sky
// above the horizon; a chase camera hovering at that distance flickers in and out of it
// (#636). Moving the box with the camera would keep a second hazard: the shader forces
// gl_Position.z = w, which moves the near clip plane to w = 0, so the faces that cross
// the camera plane clip to vertices at infinity, the case mobile GPUs rasterise worst.
//
// Draw the same scattering shader on one clip-space triangle instead. Its vertices sit
// at w = 1, so nothing ever clips, and each pixel's view ray is rebuilt from the
// projection. On a fixed-depth plane that ray is affine in NDC, so it interpolates
// exactly and stays free of the camera's world position.

const WORLD_POSITION = /vec4 worldPosition = modelMatrix \* vec4\( position, 1\.0 \);\s*vWorldPosition = worldPosition\.xyz;/;
const CLIP_POSITION = /gl_Position = projectionMatrix \* modelViewMatrix \* vec4\( position, 1\.0 \);\s*gl_Position\.z = gl_Position\.w;[^\n]*/;
const VIEW_DIRECTION = 'vec3 direction = normalize( vWorldPosition - cameraPosition );';
const MAIN = 'void main() {';
const OUTPUT = /gl_FragColor = vec4\( texColor, 1\.0 \);\s*#include <tonemapping_fragment>\s*#include <colorspace_fragment>/;

function replaceOnce(source, pattern, replacement, label) {
  const result = source.replace(pattern, replacement);
  if (result === source) throw new Error(`Sky shader no longer contains the ${label} it rewrites`);
  return result;
}

export function createScreenSky() {
  const sky = new Sky();
  sky.geometry.dispose();
  sky.geometry = new THREE.BufferGeometry();
  sky.geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  sky.frustumCulled = false;

  const material = sky.material;
  material.side = THREE.DoubleSide;
  // vWorldPosition now carries the world-space view ray rather than a point on the box.
  material.vertexShader = replaceOnce(material.vertexShader, WORLD_POSITION, `
			vec3 viewRay = vec3(
				( position.x + projectionMatrix[ 2 ][ 0 ] ) / projectionMatrix[ 0 ][ 0 ],
				( position.y + projectionMatrix[ 2 ][ 1 ] ) / projectionMatrix[ 1 ][ 1 ],
				- 1.0 );
			vWorldPosition = transpose( mat3( viewMatrix ) ) * viewRay;`, 'world position');
  // Same far-plane depth as before, so the depth test against the scene is unchanged.
  material.vertexShader = replaceOnce(material.vertexShader, CLIP_POSITION,
    'gl_Position = vec4( position.xy, 1.0, 1.0 );', 'clip position');
  material.fragmentShader = replaceOnce(material.fragmentShader, VIEW_DIRECTION,
    'vec3 direction = normalize( vWorldPosition );', 'view direction');

  // Below the horizon the stock shader repeats its horizon colour, so every mesh that
  // ended short of the horizon showed its edge against it (#751). Each pixel's view ray
  // is already here: where it strikes sea level, draw the surface that lies there under
  // the haze law the meshes use.
  Object.assign(material.uniforms, {
    ...cloudLightUniforms,
    uHazeColor: { value: new THREE.Color(0xc8def4) },
    uHazeDensity: { value: 0.0002 }, // at sea level
    uSeaRim: { value: 17100 },       // radius of the sea mesh's disc: no mesh lies beyond
    uSeaBelow: { value: 1 },         // 1: open sea beyond the meshes, 0: land
    uLandColor: { value: new THREE.Color(0x4a5a48) },
    uSunColor: { value: new THREE.Color(0xffeedd) },
    uDeepColor: { value: new THREE.Color(0x0a284a) },
    uShallowColor: { value: new THREE.Color(0x136a8a) },
    uRoughness: { value: 0.252 },
    uDaylightScale: { value: 1.0 },
  });
  material.fragmentShader = replaceOnce(material.fragmentShader, MAIN, `
    ${CLOUD_LIGHT_GLSL}
		uniform vec3 uHazeColor;
		uniform float uHazeDensity;
		uniform float uSeaRim;
		uniform float uSeaBelow;
		uniform vec3 uLandColor;
		uniform vec3 uSunColor;
		uniform vec3 uDeepColor;
		uniform vec3 uShallowColor;
		uniform float uRoughness;
		uniform float uDaylightScale;
		${OCEAN_SURFACE_GLSL}

		float cirrusHash( vec2 p ) {
			p = fract( p * vec2( 123.34, 456.21 ) );
			p += dot( p, p + 45.32 );
			return fract( p.x * p.y );
		}

		float cirrusNoise( vec2 p ) {
			vec2 i = floor( p );
			vec2 f = fract( p );
			f = f * f * ( 3.0 - 2.0 * f );
			return mix( mix( cirrusHash( i ), cirrusHash( i + vec2( 1.0, 0.0 ) ), f.x ),
			            mix( cirrusHash( i + vec2( 0.0, 1.0 ) ), cirrusHash( i + vec2( 1.0, 1.0 ) ), f.x ), f.y );
		}

		// Curved-earth high-altitude cirrus filaments (15.5 km, tailfin parity).
		vec3 applyCirrusLayer( vec3 skyColor, vec3 dir, vec3 sunDir, vec3 sunColor, vec3 hazeColor, float eyeY, float daylight ) {
			if ( dir.y <= 0.015 || daylight <= 0.02 ) return skyColor;
			float altDiff = max( 900.0, 15500.0 - eyeY );
			float radial = ( 1.0 - dir.y * dir.y ) * 2.0 / AERIAL_EARTH_RADIUS;
			float tC = altDiff * 2.0 / ( dir.y + sqrt( dir.y * dir.y + altDiff * radial ) );
			vec2 pt = cameraPosition.xz + dir.xz * tC;
			vec2 p = vec2( dot( pt, vec2( 0.78, 0.62 ) ), dot( pt, vec2( -0.62, 0.78 ) ) );
			float weather = cirrusNoise( pt * 1.6e-5 );
			vec2 iceUv = p * vec2( 3.2e-5, 4.6e-5 ) + weather * 0.29;
			float drift = cirrusNoise( iceUv * 1.8 );
			vec2 rib = vec2( iceUv.x + iceUv.y * 0.35, iceUv.y - iceUv.x * 0.18 ) * vec2( 1.1, 3.4 ) + drift * 0.22;
			float fil = cirrusNoise( rib * 2.4 );
			float fib = cirrusNoise( rib * vec2( 4.0, 7.6 ) + fil * 0.35 );
			float streaks = fil * 0.38 + fib * 0.23 + drift * 0.39;
			float wisp = smoothstep( 0.44, 0.78, streaks ) * smoothstep( 0.22, 0.74, weather );
			float alpha = clamp( wisp * smoothstep( 0.015, 0.25, dir.y ) * daylight * 0.34, 0.0, 0.48 );
			vec3 cirrusCol = mix( hazeColor * 1.06, sunColor, pow( max( dot( dir, sunDir ), 0.0 ), 3.2 ) * 0.5 + 0.32 );
			return mix( skyColor, cirrusCol, alpha );
		}

		void main() {`, 'main entry');
  material.fragmentShader = replaceOnce(material.fragmentShader, OUTPUT, `
			float eyeY = max( cameraPosition.y, 0.5 );
			float drop = 2.0 * eyeY / AERIAL_EARTH_RADIUS;
			float grazing2 = direction.y * direction.y - drop;
			// One pixel of antialiasing on the horizon, which is otherwise a hard step in clear air.
			float sea = direction.y < 0.0 ? clamp( grazing2 / max( fwidth( grazing2 ), 1e-12 ), 0.0, 1.0 ) : 0.0;

			gl_FragColor = vec4( texColor, 1.0 );
			#include <tonemapping_fragment>
			#include <colorspace_fragment>

			// High-altitude cirrus wisps above the horizon (zero extra texture taps).
			gl_FragColor.rgb = applyCirrusLayer( gl_FragColor.rgb, direction, vSunDirection, uSunColor, uHazeColor, eyeY, uDaylightScale );

			// The sky above the horizon stays as the sky model draws it: that model already
			// depicts the atmosphere the scene is tuned for, sunsets included.
			float airDistance = 12000.0;
			float airHaze = 0.0;
			if ( sea > 0.0 ) {
				grazing2 = max( grazing2, 0.0 );
				// Haze goes on after tone mapping, in display space, as three's fog chunk puts
				// it on every mesh. Over the far surface it is the meshes' haze colour where the
				// sea mesh ends, and from there turns into the sky's own horizon colour by the
				// horizon: the surface joins the mesh at one end and the sky at the other
				// without a line at either.
				vec3 hazeColor = linearToOutputTexel( vec4( uHazeColor, 1.0 ) ).rgb;
				float rimDy = eyeY / length( vec2( eyeY, uSeaRim ) );
				float rimDistance = AERIAL_EARTH_RADIUS * ( rimDy - sqrt( max( rimDy * rimDy - drop, 0.0 ) ) );
				float seaDistance = AERIAL_EARTH_RADIUS * ( - direction.y - sqrt( grazing2 ) );
				float horizonDistance = AERIAL_EARTH_RADIUS * sqrt( drop );
				vec3 land = uLandColor * mix( 0.08, 0.7, smoothstep( -0.04, 0.15, vSunDirection.y ) );
				vec3 ocean = oceanFarColor( direction, grazing2, vSunDirection, uSunColor, uHazeColor, uDeepColor, uShallowColor, uRoughness, uDaylightScale );
				vec4 surface = vec4( mix( land, ocean, uSeaBelow ), 1.0 );
				#if defined( TONE_MAPPING )
					surface.rgb = toneMapping( surface.rgb );
				#endif
				surface = linearToOutputTexel( surface );
				float reach = uHazeDensity * aerialSeaReach( eyeY, direction.y, grazing2 );
				float horizonBlend = smoothstep( rimDistance, max( horizonDistance, rimDistance + 1.0 ), seaDistance );
				float skyDistanceFade = smoothstep( 44000.0, 138000.0, seaDistance );
				// Start from exact hazeColor at the sea-mesh rim to preserve seam continuity,
				// then shift toward the Rayleigh limb color approaching the horizon.
				vec3 haze = mix( hazeColor, gl_FragColor.rgb, horizonBlend );
				vec3 seaHaze = mix( haze, haze * vec3( 0.92, 0.98, 1.08 ), horizonBlend * uDaylightScale * 0.35 );
				vec3 rayleighExt = mix( vec3( 1.0 ), vec3( 0.80, 0.96, 1.18 ), uDaylightScale * 0.5 );
				vec3 seaTransmission = exp( - ( reach * reach ) * rayleighExt ) * ( 1.0 - skyDistanceFade );
				airDistance = seaDistance;
				airHaze = sea * (1.0 - exp(-reach * reach)) * (1.0 - horizonBlend);
				gl_FragColor.rgb = mix( gl_FragColor.rgb, mix( seaHaze, surface.rgb, seaTransmission ), sea );
			}
			gl_FragColor.rgb += airLight(direction, airDistance, airHaze);`, 'colour output');
  return sky;
}
