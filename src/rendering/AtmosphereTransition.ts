import * as THREE from 'three';
import { atmosphereForArea, type AreaAtmosphere } from './Atmosphere';

export const ATMOSPHERE_TRANSITION_SECONDS = 3.5;

export class AtmosphereTransition {
  private from: AreaAtmosphere;
  private readonly current: AreaAtmosphere;
  private to: AreaAtmosphere;
  private targetAreaId: number;
  private elapsed = ATMOSPHERE_TRANSITION_SECONDS;
  private readonly color = new THREE.Color();
  private readonly targetColor = new THREE.Color();

  constructor(areaId: number, private readonly apply: (atmosphere: AreaAtmosphere) => void) {
    const initial = atmosphereForArea(areaId);
    this.from = initial;
    this.to = initial;
    this.current = { ...initial };
    this.targetAreaId = areaId;
    this.apply(this.current);
  }

  setArea(areaId: number): void {
    if (areaId === this.targetAreaId) return;
    this.from = { ...this.current };
    this.to = atmosphereForArea(areaId);
    this.targetAreaId = areaId;
    this.elapsed = 0;
  }

  update(dt: number): void {
    if (this.elapsed >= ATMOSPHERE_TRANSITION_SECONDS) return;
    this.elapsed = Math.min(ATMOSPHERE_TRANSITION_SECONDS, this.elapsed + Math.max(0, dt));
    const progress = this.elapsed / ATMOSPHERE_TRANSITION_SECONDS;
    const amount = progress * progress * (3 - 2 * progress);
    this.blend(amount);
    this.apply(this.current);
  }

  private blend(amount: number): void {
    this.current.fogColor = this.blendColor(this.from.fogColor, this.to.fogColor, amount);
    this.current.fogNear = THREE.MathUtils.lerp(this.from.fogNear, this.to.fogNear, amount);
    this.current.fogFar = THREE.MathUtils.lerp(this.from.fogFar, this.to.fogFar, amount);
    this.current.skyTop = this.blendColor(this.from.skyTop, this.to.skyTop, amount);
    this.current.skyHorizon = this.blendColor(this.from.skyHorizon, this.to.skyHorizon, amount);
    this.current.gradeTint = this.blendColor(this.from.gradeTint, this.to.gradeTint, amount);
    this.current.gradeStrength = THREE.MathUtils.lerp(this.from.gradeStrength, this.to.gradeStrength, amount);
    this.current.hemisphereSky = this.blendColor(this.from.hemisphereSky, this.to.hemisphereSky, amount);
    this.current.hemisphereGround = this.blendColor(this.from.hemisphereGround, this.to.hemisphereGround, amount);
    this.current.hemisphereIntensity = THREE.MathUtils.lerp(this.from.hemisphereIntensity, this.to.hemisphereIntensity, amount);
    this.current.sunColor = this.blendColor(this.from.sunColor, this.to.sunColor, amount);
    this.current.sunIntensity = THREE.MathUtils.lerp(this.from.sunIntensity, this.to.sunIntensity, amount);
  }

  private blendColor(from: number, to: number, amount: number): number {
    this.color.setHex(from);
    this.targetColor.setHex(to);
    return this.color.lerp(this.targetColor, amount).getHex();
  }
}
