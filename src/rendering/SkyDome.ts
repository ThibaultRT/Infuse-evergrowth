import * as THREE from 'three';

const RADIUS = 140;

const vertexShader = `
varying vec3 vLocalPosition;
void main() {
  vLocalPosition = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const fragmentShader = `
uniform vec3 topColor;
uniform vec3 horizonColor;
varying vec3 vLocalPosition;
void main() {
  float height = normalize(vLocalPosition).y;
  float blend = pow(clamp(height, 0.0, 1.0), 0.6);
  gl_FragColor = vec4(mix(horizonColor, topColor, blend), 1.0);
}
`;

/**
 * Two-stop gradient sky dome centred on the camera. The horizon stop matches the
 * fog colour so distant terrain dissolves into the sky instead of meeting a void.
 * Outputs linear colour; tone mapping and sRGB conversion happen once in OutputPass.
 */
export class SkyDome {
  readonly mesh: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;

  constructor() {
    const material = new THREE.ShaderMaterial({
      uniforms: {
        topColor: { value: new THREE.Color(0x7fb0d8) },
        horizonColor: { value: new THREE.Color(0xadd8e6) },
      },
      vertexShader,
      fragmentShader,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(RADIUS, 32, 16), material);
    this.mesh.renderOrder = -1;
    this.mesh.frustumCulled = false;
  }

  setStops(top: number, horizon: number): void {
    this.mesh.material.uniforms.topColor.value.setHex(top);
    this.mesh.material.uniforms.horizonColor.value.setHex(horizon);
  }

  follow(cameraPosition: THREE.Vector3): void {
    this.mesh.position.copy(cameraPosition);
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
