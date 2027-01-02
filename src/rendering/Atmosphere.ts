export type AreaAtmosphere = {
  fogColor: number;
  fogNear: number;
  fogFar: number;
  skyTop: number;
  skyHorizon: number;
  gradeTint: number;
  gradeStrength: number;
  hemisphereSky: number;
  hemisphereGround: number;
  hemisphereIntensity: number;
  sunColor: number;
  sunIntensity: number;
};

/**
 * Per-area mood as plain data. Fog colour always matches the sky horizon stop so
 * terrain edges dissolve into the sky. Grade tint/strength feed the post stack;
 * light values keep each area's key/fill coherent with its fog and sky.
 */
export const AREA_ATMOSPHERE: Readonly<Record<number, AreaAtmosphere>> = {
  1: {
    fogColor: 0xadd8e6, fogNear: 48, fogFar: 88,
    skyTop: 0x7fb0d8, skyHorizon: 0xadd8e6,
    gradeTint: 0xffdfae, gradeStrength: 0.1,
    hemisphereSky: 0xe9f8ff, hemisphereGround: 0x567044, hemisphereIntensity: 2.45,
    sunColor: 0xfff2cc, sunIntensity: 3.1,
  },
  2: {
    fogColor: 0x8d968a, fogNear: 42, fogFar: 82,
    skyTop: 0x6e7a70, skyHorizon: 0x8d968a,
    gradeTint: 0xbfc9b8, gradeStrength: 0.12,
    hemisphereSky: 0xdfe8dc, hemisphereGround: 0x4c5844, hemisphereIntensity: 2.2,
    sunColor: 0xf4ead2, sunIntensity: 2.6,
  },
  3: {
    fogColor: 0x93b8cf, fogNear: 42, fogFar: 82,
    skyTop: 0x7495b8, skyHorizon: 0x93b8cf,
    gradeTint: 0xb8cce4, gradeStrength: 0.1,
    hemisphereSky: 0xdaf2ff, hemisphereGround: 0x51613f, hemisphereIntensity: 2.2,
    sunColor: 0xfff0d2, sunIntensity: 2.8,
  },
  4: {
    fogColor: 0x1c1518, fogNear: 30, fogFar: 65,
    skyTop: 0x0b090b, skyHorizon: 0x1c1518,
    gradeTint: 0xff7a40, gradeStrength: 0.14,
    hemisphereSky: 0x40303a, hemisphereGround: 0x241a16, hemisphereIntensity: 1.35,
    sunColor: 0xff9a5c, sunIntensity: 1.6,
  },
};

export function atmosphereForArea(areaId: number): AreaAtmosphere {
  return AREA_ATMOSPHERE[areaId] ?? AREA_ATMOSPHERE[1];
}
