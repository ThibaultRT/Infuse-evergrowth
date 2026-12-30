import * as THREE from 'three';
import type { DamageType } from '../types';

type EffectMesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
type Effect = { root: EffectMesh; age: number; duration: number; velocity: THREE.Vector3 };

/** Small capped pool for cosmetic combat and resurrection feedback. */
export class EffectManager {
  private readonly effects: Effect[] = [];
  private readonly pool: EffectMesh[] = [];
  private readonly geometries = {
    impact: new THREE.RingGeometry(.08, .18, 8),
    piercing: new THREE.BoxGeometry(.035, .035, .75),
    resurrection: new THREE.RingGeometry(.35, .48, 24),
    boss: new THREE.OctahedronGeometry(.07, 0),
    gate: new THREE.RingGeometry(.55, .68, 24),
  };
  constructor(private readonly scene: THREE.Scene, private readonly cap = 28) {}

  impact(position: THREE.Vector3, type: DamageType): void {
    const color = type === 'blunt' ? 0xc7b58c : type === 'slash' ? 0xc8e9ff : 0xf4d27a;
    const mesh = this.acquire(type === 'piercing' ? this.geometries.piercing : this.geometries.impact, color, .72, THREE.DoubleSide);
    mesh.position.copy(position).add(new THREE.Vector3(0, 1.35, 0)); mesh.rotation.x = Math.PI / 2;
    this.add(mesh, type === 'blunt' ? .42 : .25, new THREE.Vector3(0, type === 'blunt' ? .35 : .1, 0));
  }

  resurrection(position: THREE.Vector3): void {
    const ring = this.acquire(this.geometries.resurrection, 0x8fffd2, .8, THREE.DoubleSide);
    ring.position.copy(position).add(new THREE.Vector3(0, .04, 0)); ring.rotation.x = -Math.PI / 2;
    this.add(ring, .9, new THREE.Vector3(0, .15, 0));
  }

  bossDefeat(position: THREE.Vector3): void {
    for (let index = 0; index < 8; index++) {
      const shard = this.acquire(this.geometries.boss, 0xffd37a, .82);
      shard.position.copy(position).add(new THREE.Vector3(0, 1.2, 0));
      const angle = index / 8 * Math.PI * 2;
      this.add(shard, 1.15, new THREE.Vector3(Math.cos(angle) * .75, .45, Math.sin(angle) * .75));
    }
  }

  gateOpening(position: THREE.Vector3): void {
    const ring = this.acquire(this.geometries.gate, 0xffdc91, .65, THREE.DoubleSide);
    ring.position.copy(position).add(new THREE.Vector3(0, .06, 0)); ring.rotation.x = -Math.PI / 2;
    this.add(ring, 1.4, new THREE.Vector3(0, .08, 0));
  }

  update(dt: number): void {
    for (let i = this.effects.length - 1; i >= 0; i--) {
      const effect = this.effects[i]; effect.age += dt; effect.root.position.addScaledVector(effect.velocity, dt);
      effect.root.scale.setScalar(1 + effect.age * 1.5);
      effect.root.material.opacity = Math.max(0, 1 - effect.age / effect.duration);
      if (effect.age >= effect.duration) {
        this.scene.remove(effect.root);
        this.effects.splice(i, 1);
        this.pool.push(effect.root);
      }
    }
  }

  private acquire(geometry: THREE.BufferGeometry, color: number, opacity: number, side: THREE.Side = THREE.FrontSide): EffectMesh {
    if (this.effects.length >= this.cap) {
      const oldest = this.effects.shift()!;
      this.scene.remove(oldest.root);
      this.pool.push(oldest.root);
    }
    const mesh = this.pool.pop() ?? new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ transparent: true }));
    if (mesh.material.side !== side) { mesh.material.side = side; mesh.material.needsUpdate = true; }
    mesh.geometry = geometry;
    mesh.material.color.setHex(color);
    mesh.material.opacity = opacity;
    mesh.position.set(0, 0, 0);
    mesh.rotation.set(0, 0, 0);
    mesh.scale.setScalar(1);
    return mesh;
  }

  private add(root: EffectMesh, duration: number, velocity: THREE.Vector3): void {
    this.scene.add(root); this.effects.push({ root, age: 0, duration, velocity });
  }
  dispose(): void {
    const meshes = [...this.effects.map((effect) => effect.root), ...this.pool];
    this.effects.length = 0; this.pool.length = 0;
    for (const mesh of meshes) { mesh.removeFromParent(); mesh.material.dispose(); }
    for (const geometry of Object.values(this.geometries)) geometry.dispose();
  }
}
