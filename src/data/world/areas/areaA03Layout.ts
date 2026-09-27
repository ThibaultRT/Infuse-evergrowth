import { createWallRun, type AreaWorldLayout } from '../WorldLayout';
import {
  FALLEN_KEEP_CLIFF_CUTOUTS,
  FALLEN_KEEP_CORNER_SCALE,
  FALLEN_KEEP_EAST_HORIZON,
  FALLEN_KEEP_ENCOUNTER_SPOTS,
  FALLEN_KEEP_ROADS,
  fallenKeepCornerPosition,
} from '../fallenKeep';
import areaContent from '../../areas/area-3.json';
import { AREA4_SPEC, RIFT_NORTH_Z, area4RiftCutout } from '../area4';
import keep from '../fallen-keep.json';
import { A03_A04_TRANSITION } from '../transitions/area4RiftTransition';
import { clearTransitionApproaches } from '../transitionTerrainCutouts';
import { FALLEN_KEEP_CLUTTER, FALLEN_KEEP_PARTITIONS, fallenKeepDressing } from '../fallenKeepDressing';

const southGateX = AREA4_SPEC.crossings.fallenKeepLocalX;
const southGateScale = 1;
const southGateHalfWidth = keep.gate.width * southGateScale / 2;
const southWallZ = RIFT_NORTH_Z;

const clearings = [
  ...FALLEN_KEEP_ENCOUNTER_SPOTS.map(({ center, radius }) => ({ center, radius: radius + 1 })),
  ...areaContent.spawns.map(({ x, z }) => ({ center: [x, z] as const, radius: 2 })),
  { center: [7.2, -32] as const, radius: 6 },
];

export const AREA_A03_LAYOUT = {
  kind: 'area', id: 'area:A03', areaId: 3,
  name: 'The Fallen Keep — Citadel of Ash',
  origin: [72, 0, 0],
  playableSize: { width: 72, depth: 72 }, visualSize: { width: 84, depth: 84 },
  terrain: 'cobble',
  // Primary cobble begins at the west/north playable seams. This lets Area 1
  // meadow reach the west wall without two area floors occupying the corridor.
  terrainRegions: [{ name: 'A03_Cobble_Ground', center: [3, 3], size: { width: 78, depth: 78 } }],
  terrainCutouts: [
    { name: 'A03_Mosswater_Riverbed', center: [3, -37.5], size: { width: 78, depth: 8.5 }, elevation: 0 },
    ...FALLEN_KEEP_CLIFF_CUTOUTS,
    area4RiftCutout('A03_South_Rift', [72, 0, 0]),
  ],
  surfaces: [FALLEN_KEEP_EAST_HORIZON],
  roads: [...FALLEN_KEEP_ROADS, { name: 'A03_SouthGate_Approach', points: [[southGateX, 25], [southGateX, southWallZ - AREA4_SPEC.bridge.approachLength]], width: AREA4_SPEC.bridge.width, material: 'cobble' }],
  encounterSpots: FALLEN_KEEP_ENCOUNTER_SPOTS,
  props: [
    { name: 'A03_Weathered_Courts', prop: 'terrain.fallenKeep', position: [0, 0, 0] },
    { name: 'A03_Castle_Ruined', prop: 'ruin.keepHall', position: [18, 0, -24] },
    { name: 'A03_Chapel_Ruin', prop: 'ruin.chapel', position: [0, 0, -22] },
    { name: 'A03_Ruined_Smithy', prop: 'ruin.cottage', position: [-27, 0, -17] },
    { name: 'A03_Ruined_House_West', prop: 'ruin.cottage', position: [-17, 0, 25] },
    { name: 'A03_Ruined_House_East', prop: 'ruin.cottage', position: [27, 0, 24] },
    { name: 'A03_Barracks', prop: 'ruin.barracks', position: [0, 0, 22] },
    { name: 'A03_West_Guardhouse', prop: 'ruin.cottage', position: [-27, 0, -5.5], scale: 0.65 },
    { name: 'A03_Siege_Wreck', prop: 'ruin.siegeDebris', position: [27, 0, -28], rotation: -0.3 },
    { name: 'A03_Rubble_North', prop: 'ruin.rubbleLarge', position: [-27, 0, -28], scale: 1.1 },
    { name: 'A03_Rubble_East', prop: 'ruin.rubbleLarge', position: [30.5, 0, -8], scale: 0.9 },
    { name: 'A03_Rubble_South', prop: 'ruin.rubbleHalf', position: [10, 0, southWallZ - 3], rotation: 0.5, scale: 1.2 },
    { name: 'A03_Rubble_West', prop: 'ruin.rubbleHalf', position: [-30.5, 0, 19], rotation: -0.8 },
    { name: 'A03_Burnt_Tree_Northwest', prop: 'nature.highwoodBareB', position: [-17, 0, -28], scale: 0.72 },
    { name: 'A03_Burnt_Tree_East', prop: 'nature.highwoodBareA', position: [30, 0, 1], scale: 0.78 },
    { name: 'A03_Pine_Southwest', prop: 'nature.highwoodPineA', position: [-30, 0, southWallZ - 3], scale: 0.7 },
    ...FALLEN_KEEP_PARTITIONS,
    ...FALLEN_KEEP_CLUTTER,
    ...fallenKeepDressing(),
    ...createWallRun({ prefix: 'A03_CurtainWall_East', prop: 'ruin.curtainA', brokenProp: 'ruin.curtainB', brokenEvery: 2, from: [35.5, -23.8], to: [35.5, southWallZ - 9], moduleLength: keep.wall.width, scale: 1.08, alignment: 'start' }),
    ...createWallRun({ prefix: 'A03_CurtainWall_South', prop: 'ruin.curtainB', from: [-22.5, southWallZ], to: [southGateX - southGateHalfWidth, southWallZ], moduleLength: keep.wall.width, scale: 1.08, alignment: 'end' }),
    ...createWallRun({ prefix: 'A03_CurtainWall_South', prop: 'ruin.curtainA', from: [southGateX + southGateHalfWidth, southWallZ], to: [25, southWallZ], moduleLength: keep.wall.width, scale: 1.08, alignment: 'start', startIndex: 3 }),
    { name: 'A03_Corner_SE', prop: 'ruin.cornerTower', position: fallenKeepCornerPosition([35.5, southWallZ], Math.PI / 6), rotation: Math.PI / 6, scale: FALLEN_KEEP_CORNER_SCALE },
  ],
  scatters: clearTransitionApproaches([
    { prefix: 'A03_Masonry_Debris', props: ['ruin.rubbleHalf', 'ruin.rubbleLarge'], count: 28, bounds: { minX: -30, maxX: 31, minZ: -29, maxZ: southWallZ - 2 }, seed: 301, scale: [0.18, 0.4], exclusions: clearings },
    { prefix: 'A03_Weeds', props: ['nature.grassTuft', 'nature.forestBushA'], count: 36, bounds: { minX: -32, maxX: 32, minZ: -30, maxZ: southWallZ - 2 }, seed: 302, scale: [0.35, 0.65], exclusions: clearings },
  ], A03_A04_TRANSITION, [72, 0, 0]),
  collision: [],
} as const satisfies AreaWorldLayout;
