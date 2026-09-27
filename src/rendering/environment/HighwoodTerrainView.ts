import * as THREE from 'three';

/** Reuse the resident forest textures across the shallow, vertex-tinted bank. */
export function fitHighwoodBankMaterial(root: THREE.Object3D, forest: THREE.MeshStandardMaterial | THREE.MeshBasicMaterial): void {
  const bank = root.getObjectByName('A02_SoftRiverbank');
  if (!(bank instanceof THREE.Mesh)) return;
  const material = forest.clone();
  material.color.setHex(0xffffff);
  material.vertexColors = true;
  bank.material = material;
  bank.userData.worldOwnedMaterial = true;
}
