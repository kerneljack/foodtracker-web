// Sanity checks on a product from Open Food Facts, run on its per-100g values before the person can use them. Two levels:
//   blockers  - impossible values: the entry has an error and cannot be used as it is;
//   warnings  - suspicious values: shown plainly, and the person decides (label calories are rounded, and some foods really are unusual).
import type { LookupProduct } from './product.ts';

export interface ProductChecks {
  blockers: string[];
  warnings: string[];
}

const g = (value: number) => String(Number(value.toFixed(2)));

export function checkProduct(product: LookupProduct): ProductChecks {
  const blockers: string[] = [];
  const warnings: string[] = [];
  const { carbs, fat, protein, fiber, sugars, saturates, salt, energyKcal } = product;

  if (carbs === null && fat === null && protein === null) {
    blockers.push('This entry has no nutrition values (no carbohydrate, fat or protein). Use the label scan or type the values.');
    return { blockers, warnings };
  }
  if (sugars !== null && carbs !== null && sugars > carbs + 0.05) {
    blockers.push(`Sugars (${g(sugars)} g) are more than carbohydrate (${g(carbs)} g), so this entry has an error. Use the label scan or type the values.`);
  }
  if (saturates !== null && fat !== null && saturates > fat + 0.05) {
    blockers.push(`Saturated fat (${g(saturates)} g) is more than fat (${g(fat)} g), so this entry has an error. Use the label scan or type the values.`);
  }
  for (const [label, value] of [['Carbohydrate', carbs], ['Fat', fat], ['Protein', protein], ['Fiber', fiber], ['Sugars', sugars], ['Saturated fat', saturates], ['Salt', salt]] as const) {
    if (value !== null && value > 100) blockers.push(`${label} of ${g(value)} g in 100 g is impossible, so this entry has an error. Use the label scan or type the values.`);
  }
  if (energyKcal !== null && energyKcal > 910) blockers.push(`${Math.round(energyKcal)} kcal in 100 g is impossible (pure fat is about 900), so this entry has an error. Use the label scan or type the values.`);
  const total = (carbs ?? 0) + (fat ?? 0) + (protein ?? 0) + (fiber ?? 0);
  if (total > 101) {
    blockers.push(`Carbohydrate, fat, protein and fiber add up to ${g(total)} g in 100 g, which is impossible, so this entry has an error. Use the label scan or type the values.`);
  }

  if (energyKcal !== null && carbs !== null && fat !== null && protein !== null) {
    const worked = 4 * carbs + 4 * protein + 9 * fat + 2 * (fiber ?? 0);
    if (Math.abs(energyKcal - worked) > Math.max(10, 0.2 * Math.max(energyKcal, worked))) {
      warnings.push(`The entry says ${Math.round(energyKcal)} kcal, but its carbohydrate, fat and protein work out to about ${Math.round(worked)} kcal: one of the numbers may be wrong. Check it against the packet.`);
    }
  }
  if (salt !== null && salt > 20) warnings.push(`Salt of ${g(salt)} g in 100 g is unusually high: check it against the packet.`);
  if (salt !== null && fat !== null && salt > 5 && salt === fat) warnings.push('Salt and fat have exactly the same value: one may have been copied into the other. Check it against the packet.');
  if (fiber !== null && fiber > 50) warnings.push(`Fiber of ${g(fiber)} g in 100 g is unusually high: check it against the packet.`);
  return { blockers, warnings };
}
