import encounters from '../areas/area-2.json';
import terrain from './highwood.json';
import { HIGHWOOD_ROADS } from './highwood';
import { sampleRoadPoints } from '../../domain/world/WorldRoad';
import { expandWorldScatter, type WorldPropPlacement, type WorldScatterPlacement } from './WorldLayout';

/** Reserve the rendered bends, encounter clearings and landmark footprints. */
export function highwoodClearings(landmarks: readonly WorldPropPlacement[], verge: number): NonNullable<WorldScatterPlacement['exclusions']> {
  return [
    ...encounters.spawns.map((spawn) => ({ center: [spawn.x, spawn.z] as const, radius: (spawn.id === encounters.bossSpawnId ? 3.2 : 1.5) + verge })),
    ...terrain.rockMasses.map(({ center: [x, z], radius }) => ({ center: [x, z] as const, radius: radius + verge })),
    ...HIGHWOOD_ROADS.flatMap((road) => sampleRoadPoints(road.points, (road.points.length - 1) * 32).map((center) => ({ center, radius: road.width / 2 + verge + 0.25 }))),
    ...landmarks.filter(({ prop }) => prop === 'wilds.timberWatchtower' || prop === 'prop.tent').map(({ position: [x, , z] }) => ({ center: [x, z] as const, radius: 2.1 + verge })),
  ];
}

/** Understory follows accepted trees and named pockets, rather than a uniform lawn. */
export function highwoodDressing(trees: readonly WorldScatterPlacement[], landmarks: readonly WorldPropPlacement[]): WorldPropPlacement[] {
  const clearings = highwoodClearings(landmarks, 1.9);
  const clear = (x: number, z: number): boolean => !clearings.some(({ center, radius }) => Math.hypot(x - center[0], z - center[1]) < radius);
  const plants: WorldPropPlacement[] = trees.flatMap(expandWorldScatter).filter((tree) => /A02_(Bare|Pine)/.test(tree.name)).flatMap((tree, index) => {
    if (index % 4 === 0 || !clear(tree.position[0], tree.position[2])) return [];
    return [{ name: `${tree.name}_Understory`, prop: index % 3 === 0 ? 'nature.greenhavenGrassPatch' : index % 3 === 1 ? 'nature.greenhavenShrubA' : 'nature.greenhavenShrubB', position: tree.position, rotation: tree.rotation, scale: Math.min(0.8, tree.scale ?? 1), collision: 'none' }];
  });
  const pockets = [
    ['WestHollow', -64, 7, 5, 5, 24], ['OldLookout', -43, 12, 7, 4, 26],
    ['WestThicket', -41, -18, 5, 4, 20], ['TrailBend', -17, 10, 6, 5, 25],
    ['NorthHollow', 1, -10, 5, 3, 18], ['MidShore', 17, 13, 10, 4, 34],
    ['NorthEast', 33, -18, 7, 4, 24], ['CampEdge', 47, -3, 5, 5, 22],
    ['EastThicket', 65, -15, 5, 5, 24], ['Ruins', 67, 13, 5, 3, 18],
  ] as const;
  pockets.forEach(([name, x, z, width, depth, count], index) => plants.push(...expandWorldScatter({
    prefix: `A02_Understory_${name}`, props: ['nature.greenhavenShrubA', 'nature.greenhavenShrubB', 'nature.greenhavenGrassPatch', 'nature.greenhavenMushrooms'],
    count, bounds: { minX: x - width, maxX: x + width, minZ: z - depth, maxZ: z + depth },
    seed: 2400 + index, scale: [0.65, 1.05], minSpacing: 1.05, exclusions: clearings, collision: 'none',
  })));

  // Uneven clumps leave quiet stretches of wet bank between larger planted shelves.
  terrain.shore.pockets.forEach(([x, z, size], index) => {
    plants.push(...expandWorldScatter({
      prefix: `A02_Shore_Thicket_${index + 1}`, props: ['nature.greenhavenShrubA', 'nature.greenhavenShrubB', 'nature.greenhavenGrassPatch'],
      count: Math.round(size * 5), bounds: { minX: x - size, maxX: x + size, minZ: z - 1.15, maxZ: z + 0.65 },
      seed: 2500 + index, scale: [0.65, 1.1], minSpacing: 0.85, exclusions: clearings, collision: 'none',
    }).map((plant) => ({ ...plant, position: [plant.position[0], 0.035, plant.position[2]] as const })));
    // A few larger anchors with small companions, never a continuous stone border.
    for (let fragment = 0; fragment < (index % 3 === 0 ? 3 : 1); fragment++) {
      const px = x + size * 0.55 + fragment * 0.55, pz = z + 0.5 - fragment * 0.4;
      if (clear(px, pz)) plants.push({ name: `A02_Shore_Stone_${index + 1}_${fragment}`, prop: 'nature.greenhavenBoulder', position: [px, 0.06, pz], rotation: index * 1.7 + fragment, scale: fragment ? 0.28 : 0.55 + (index % 3) * 0.22, collision: 'prop-default' });
    }
  });
  const deadwood = [
    [-63, 7, 0.7], [-42, 12, 1.9], [-17, 12, -0.8], [18, 14, 1.7],
    [31, -18, 0.4], [46, -3, 2.2], [65, -14, -0.6], [67, 15, 1.2],
  ];
  deadwood.forEach(([x, z, rotation], index) => {
    if (!clear(x, z)) return;
    plants.push({ name: `A02_FallenWood_${index + 1}`, prop: index % 3 === 1 ? 'nature.charredStump' : 'nature.charredLog', position: [x, 0, z], rotation, scale: 0.7, collision: 'prop-default' });
    if (clear(x + 0.7, z - 0.6)) plants.push({ name: `A02_FallenWood_${index + 1}_Fungi`, prop: 'nature.greenhavenMushrooms', position: [x + 0.7, 0, z - 0.6], rotation, scale: 1.1, collision: 'none' });
  });
  return plants;
}
