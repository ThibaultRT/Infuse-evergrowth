import encounters from '../areas/area-3.json';
import { sampleRoadPoints } from '../../domain/world/WorldRoad';
import { FALLEN_KEEP_ENCOUNTER_SPOTS, FALLEN_KEEP_ROADS } from './fallenKeep';
import { createWallRun, expandWorldScatter, type WorldPropPlacement } from './WorldLayout';

/** Short, roofless partitions reuse the keep's masonry and semantic wall proxies. */
export const FALLEN_KEEP_PARTITIONS: readonly WorldPropPlacement[] = [
  ...createWallRun({ prefix: 'A03_SmithyLane_North', prop: 'ruin.curtainB', from: [-21, -14], to: [-8.4, -14], moduleLength: 14, scale: 0.45 }),
  ...createWallRun({ prefix: 'A03_SmithyLane_South', prop: 'ruin.curtainB', from: [-20, -6.5], to: [-8.8, -6.5], moduleLength: 14, scale: 0.4 }),
  { name: 'A03_BarracksLane_West', prop: 'ruin.curtainB', position: [0, 0, 12.3], rotation: Math.PI / 2, scale: 0.45 },
  { name: 'A03_BarracksLane_East', prop: 'ruin.curtainB', position: [6, 0, 12.8], rotation: Math.PI / 2, scale: 0.45 },
  // The keep's east side supplies the third side of this south-facing enemy pocket.
  { name: 'A03_EastPocket_Back', prop: 'ruin.curtainB', position: [27.7, 0, -23.3], scale: 0.6 },
  { name: 'A03_EastPocket_Side', prop: 'ruin.curtainB', position: [32, 0, -18.9], rotation: Math.PI / 2, scale: 0.65 },
];

export const FALLEN_KEEP_CLUTTER: readonly WorldPropPlacement[] = [
  { name: 'A03_Smithy_Lumber', prop: 'ruin.lumber', position: [-29.5, 0, -19.6], rotation: 0.12, scale: 0.8 },
  { name: 'A03_Smithy_OpenCrate', prop: 'ruin.crateOpen', position: [-29.5, 0, -15], rotation: -0.18, scale: 0.9 },
  { name: 'A03_Smithy_Wheelbarrow', prop: 'ruin.wheelbarrow', position: [-24.8, 0, -19], rotation: 0.65, scale: 0.85 },
  { name: 'A03_Smithy_StoneStock', prop: 'ruin.rubbleHalf', position: [-23.8, 0, -25.7], scale: 0.32 },
  { name: 'A03_SmithyLane_Rubble', prop: 'ruin.rubbleHalf', position: [-16, 0, -14.6], rotation: 0.2, scale: 0.7 },
  { name: 'A03_SmithyLane_Crate', prop: 'ruin.crate', position: [-9.3, 0, -15], rotation: 0.3, scale: 0.8 },
  { name: 'A03_Guardhouse_Barrels', prop: 'ruin.barrelStack', position: [-28.7, 0, -6.5], rotation: Math.PI / 2, scale: 0.85 },
  { name: 'A03_Guardhouse_Crate', prop: 'ruin.crateOpen', position: [-26.5, 0, -7], rotation: 0.2, scale: 0.8 },
  { name: 'A03_WestCourt_AbandonedStores', prop: 'ruin.barrelStack', position: [-32.3, 0, 9], rotation: -0.2, scale: 1.05 },
  { name: 'A03_WestCourt_Crate', prop: 'ruin.crate', position: [-31.6, 0, 11.3], rotation: -0.15, scale: 1 },
  { name: 'A03_WestCourt_SplitCrate', prop: 'ruin.crateOpen', position: [-33.1, 0, 12.1], rotation: 0.3, scale: 0.75 },
  { name: 'A03_WestCourt_Lumber', prop: 'ruin.lumber', position: [-32.3, 0, 15], rotation: -0.25, scale: 0.9 },
  { name: 'A03_Chapel_WestFall', prop: 'ruin.rubbleHalf', position: [-7.3, 0, -17.1], rotation: 1.1, scale: 0.65 },
  { name: 'A03_Chapel_NorthFall', prop: 'ruin.rubbleHalf', position: [3.5, 0, -30.1], rotation: 0.5, scale: 0.7 },
  { name: 'A03_Keep_Stores', prop: 'ruin.barrelStack', position: [20.8, 0, -28.5], rotation: -0.1, scale: 0.85 },
  { name: 'A03_Keep_OpenCrate', prop: 'ruin.crateOpen', position: [21.8, 0, -26.4], rotation: 0.4, scale: 0.75 },
  { name: 'A03_EastPocket_Ballista', prop: 'ruin.ballistaDebris', position: [28.4, 0, -21.1], rotation: 0.2, scale: 0.85 },
  { name: 'A03_EastPocket_Rubble', prop: 'ruin.rubbleHalf', position: [31.3, 0, -15.5], rotation: 1.2, scale: 0.65 },
  { name: 'A03_EastCourt_BrokenCart', prop: 'ruin.wheelbarrow', position: [32.2, 0, 10], rotation: 1.9, scale: 1 },
  { name: 'A03_EastCourt_Lumber', prop: 'ruin.lumber', position: [32.6, 0, 12], rotation: 0.6, scale: 0.95 },
  { name: 'A03_EastCourt_Crate', prop: 'ruin.crateOpen', position: [31.9, 0, 14.2], rotation: -0.4, scale: 0.9 },
  { name: 'A03_BarracksLane_Barrels', prop: 'ruin.barrelStack', position: [-1.1, 0, 10.5], rotation: Math.PI / 2, scale: 0.85 },
  { name: 'A03_BarracksLane_Rubble', prop: 'ruin.rubbleHalf', position: [6.8, 0, 13.8], rotation: -0.5, scale: 0.65 },
  { name: 'A03_Barracks_Stores', prop: 'ruin.barrelStack', position: [-3.7, 0, 19.3], rotation: Math.PI / 2, scale: 0.8 },
  { name: 'A03_Barracks_Crate', prop: 'ruin.crate', position: [-3.7, 0, 23.3], rotation: 0.1, scale: 0.75 },
  { name: 'A03_Barracks_AbandonedLumber', prop: 'ruin.lumber', position: [3.5, 0, 24.6], rotation: 0.2, scale: 0.7 },
  { name: 'A03_SouthwestHouse_Stores', prop: 'ruin.barrelStack', position: [-19.6, 0, 23.1], rotation: 0.2, scale: 0.8 },
  { name: 'A03_SoutheastHouse_Crate', prop: 'ruin.crateOpen', position: [24.5, 0, 22], rotation: 0.1, scale: 0.8 },
  { name: 'A03_SoutheastHouse_Barrel', prop: 'ruin.barrel', position: [24.6, 0, 23.4], scale: 0.9 },
  { name: 'A03_Northwest_Ballista', prop: 'ruin.ballistaDebris', position: [-19.5, 0, -29.6], rotation: -0.9 },
];

/** Debris and weeds collect beside masonry; avenues and fighting space stay readable. */
export function fallenKeepDressing(): WorldPropPlacement[] {
  const exclusions = [
    ...encounters.spawns.map(({ x, z }) => ({ center: [x, z] as const, radius: 1.65 })),
    ...FALLEN_KEEP_ENCOUNTER_SPOTS.map(({ center, radius }) => ({ center, radius: radius + 0.5 })),
    ...FALLEN_KEEP_ROADS.flatMap((road) => sampleRoadPoints(road.points, (road.points.length - 1) * 24).map((center) => ({ center, radius: road.width / 2 + 0.3 }))),
    ...FALLEN_KEEP_CLUTTER.map(({ position: [x, , z] }) => ({ center: [x, z] as const, radius: 1.1 })),
    { center: [7.2, -32] as const, radius: 5 },
    { center: [14, 27] as const, radius: 4 },
  ];
  const pockets = [
    ['Smithy', -28, -22.5, 5, 2.3, 20], ['SmithyLane', -14, -15.5, 5.5, 0.9, 16],
    ['Guardhouse', -27, -10, 5, 1.5, 16], ['NorthWall', -12, -31, 8, 1.1, 22],
    ['ChapelWest', -7.2, -23, 1.1, 6, 16], ['EastPocket', 33.2, -20, 0.65, 8, 24],
    ['EastWall', 33.2, 4, 0.8, 14, 28], ['WestWall', -33.6, 13, 0.7, 8, 22],
    ['WestHouse', -18, 20.8, 4, 0.8, 16], ['BarracksWest', -6.5, 19, 0.7, 5, 18],
    ['BarracksLane', 7.1, 12, 0.55, 3, 12], ['EastHouse', 28, 19.6, 4, 0.7, 16],
  ] as const;
  return pockets.flatMap(([name, x, z, halfWidth, halfDepth, count], index) => expandWorldScatter({
    prefix: `A03_Dressing_${name}`, props: ['nature.greenhavenGrassPatch', 'nature.greenhavenShrubA', 'ruin.rubbleHalf', 'nature.rockMedium2'],
    count, bounds: { minX: x - halfWidth, maxX: x + halfWidth, minZ: z - halfDepth, maxZ: z + halfDepth },
    seed: 3300 + index, scale: [0.18, 0.48], minSpacing: 0.7, exclusions, collision: 'none',
  }));
}
