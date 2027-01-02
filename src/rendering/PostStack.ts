import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import type { RenderScale } from './RenderingQuality';

const GradeVignetteShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    tint: { value: new THREE.Color(0xffffff) },
    strength: { value: 0 },
    vignette: { value: 0.35 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform vec3 tint;
    uniform float strength;
    uniform float vignette;
    varying vec2 vUv;
    void main() {
      vec4 texel = texture2D(tDiffuse, vUv);
      float luminance = dot(texel.rgb, vec3(0.2126, 0.7152, 0.0722));
      texel.rgb = mix(texel.rgb, tint * luminance, strength);
      float fromCentre = distance(vUv, vec2(0.5));
      float light = 1.0 - smoothstep(0.25, 0.75, fromCentre);
      texel.rgb *= mix(1.0, light, vignette);
      gl_FragColor = texel;
    }
  `,
};

/**
 * RenderPass → UnrealBloomPass → grade/vignette ShaderPass → OutputPass.
 * The composer renders into linear HalfFloat targets, so tone mapping and sRGB
 * conversion happen exactly once, in OutputPass, from the renderer's settings.
 * Reduced quality disables the bloom and grade passes; OutputPass always runs.
 */
export class PostStack {
  private readonly composer: EffectComposer;
  private readonly bloomPass: UnrealBloomPass;
  private readonly gradePass: ShaderPass;
  private readonly passes: { dispose(): void }[];

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
  ) {
    // MSAA on the composer targets preserves the renderer's antialias quality,
    // which would otherwise be lost when rendering into offscreen buffers.
    const size = renderer.getSize(new THREE.Vector2());
    const renderTarget = new THREE.WebGLRenderTarget(size.width, size.height, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(renderer, renderTarget);
    this.composer.addPass(new RenderPass(scene, camera));
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.4, 0.5, 0.85);
    this.composer.addPass(this.bloomPass);
    this.gradePass = new ShaderPass(GradeVignetteShader);
    this.composer.addPass(this.gradePass);
    this.composer.addPass(new OutputPass());
    this.passes = [...this.composer.passes] as { dispose(): void }[];
    // Aggregate draw calls and triangles across every pass for the dev stats.
    renderer.info.autoReset = false;
  }

  setGrade(tint: number, strength: number): void {
    (this.gradePass.uniforms.tint.value as THREE.Color).setHex(tint);
    this.gradePass.uniforms.strength.value = strength;
  }

  setQuality(renderScale: RenderScale): void {
    const full = renderScale === 1;
    this.bloomPass.enabled = full;
    this.gradePass.enabled = full;
  }

  setSize(width: number, height: number, pixelRatio: number): void {
    this.composer.setPixelRatio(pixelRatio);
    this.composer.setSize(width, height);
  }

  createWarmupTarget(): THREE.WebGLRenderTarget {
    const target = this.composer.renderTarget1.clone();
    target.setSize(1, 1);
    return target;
  }

  render(deltaTime: number): void {
    this.renderer.info.reset();
    this.composer.render(deltaTime);
  }

  dispose(): void {
    for (const pass of this.passes) pass.dispose();
    this.composer.dispose();
  }
}
