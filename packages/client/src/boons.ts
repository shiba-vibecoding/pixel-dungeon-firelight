import { type BoonId, createItem, type ItemKind, itemSprite } from '@pd/core';

// The same emblems in the camp and the guide. Unidentified scrolls would all
// have the same appearance outside a run, so use a book and a sword as well.
const EMBLEMS: Record<BoonId, ItemKind> = {
  alchemist: 'potion.healing', scholar: 'tome.mastery', purse: 'gold',
  supplies: 'food.ration', whetstone: 'weapon.sword', cartographer: 'scroll.mapping',
};

export function boonSprite(id: BoonId): number {
  return itemSprite(createItem(EMBLEMS[id]), {});
}
