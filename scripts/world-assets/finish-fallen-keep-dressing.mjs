import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Run after the Blender ballista export. Authoring
// dependencies stay outside the game; village originals retain their warm palette.
const args = process.argv.slice(2);
assert.ok(args.length === 2 && args[0] === '--tool-root', 'Expected --tool-root <gltf-transform installation root>');
const requireTool = createRequire(path.resolve(args[1], 'package.json'));
const { NodeIO } = requireTool('@gltf-transform/core');
const { dedup, prune } = requireTool('@gltf-transform/functions');
const io = new NodeIO();
const folder = 'public/assets/world/shared/models';
const names = ['ballista', 'siege-debris', 'barrel-stack', 'crate', 'crate-open', 'lumber', 'wheelbarrow', 'barrel'];
const report = [];
for (const name of names) {
  const source = name === 'barrel-stack'
    ? 'authoring/local/world-development/source-assets/another-example-public-assets/kaykit-dungeon/barrel_small_stack.gltf'
    : `${folder}/${name === 'ballista' || name === 'siege-debris' ? `fallen-keep-${name}` : `prop-${name}`}.glb`;
  const target = `fallen-keep-${name}`;
  const document = await io.read(source);
  const root = document.getRoot();
  for (const property of [...root.listScenes(), ...root.listNodes(), ...root.listMeshes(), ...root.listMaterials()]) property.setName(property.getName().replace(/\.\d{3}$/, ''));
  for (const material of root.listMaterials()) {
    material.setBaseColorFactor([0.42, 0.5, 0.56, 1]);
    material.setRoughnessFactor(0.94);
  }
  await document.transform(dedup(), prune());
  assert.equal(root.listScenes().length, 1, `${name} must only contain its source scene.`);
  assert.equal(root.listMeshes().length, 1, `${name} must remain one mesh.`);
  await io.write(`${folder}/${target}.glb`, document);
  report.push({ source, target, bytes: (await readFile(`${folder}/${target}.glb`)).length,
    triangles: root.listMeshes().flatMap((mesh) => mesh.listPrimitives()).reduce((n, primitive) => n + primitive.getIndices().getCount() / 3, 0) });
}
await writeFile('authoring/local/fallen-keep/dressing-finish-report.json', JSON.stringify(report, null, 2) + '\n');
console.log(report);
