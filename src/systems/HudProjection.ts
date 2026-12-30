import type { EquipmentDefinition, SaveData, WeaponSlotId } from '../types';
import { attackProfile, ascendCopies, EQUIPMENT_BY_ID } from './EquipmentSystem';
import { maxHeroHp } from './HeroStatProjection';

export type ProgressionHudProjection = {
  soulCatcherAvailable: boolean;
  highestUnlockedSoulLayer: number;
  hasUnlockedMinionSlots: boolean;
  quickSlots: Record<WeaponSlotId, EquipmentDefinition | null>;
};

export function createHudProjection(state: SaveData): {
  maxHp: number; attacks: { slot: WeaponSlotId; damage: number; damageType: import('../types').DamageType }[];
} {
  return { maxHp: maxHeroHp(state.stats), attacks: (['hand1', 'orbit1', 'orbit2', 'orbit3'] as const).flatMap((slot) => {
    const profile = attackProfile(state, slot);
    return profile ? [{ slot, damage: profile.damage, damageType: profile.damageType }] : [];
  }) };
}

export function createProgressionHudProjection(state: SaveData, soulCatcherAvailable: boolean): ProgressionHudProjection {
  const quickSlots: Record<WeaponSlotId, EquipmentDefinition | null> = { hand1: null, orbit1: null, orbit2: null, orbit3: null };
  for (const slot of ['hand1', 'orbit1', 'orbit2', 'orbit3'] as const) {
    const itemId = state.inventory.equipped[slot];
    quickSlots[slot] = itemId ? EQUIPMENT_BY_ID.get(itemId) ?? null : null;
  }
  return {
    soulCatcherAvailable,
    highestUnlockedSoulLayer: state.soulCatcher.highestUnlockedLayer,
    hasUnlockedMinionSlots: Object.values(state.minions.unlockedSlots).some(Boolean),
    quickSlots,
  };
}

export function equipmentDropCopiesRequired(itemId: string, ascend: number): number {
  return ascendCopies(EQUIPMENT_BY_ID.get(itemId)!, ascend);
}
