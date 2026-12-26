import type { QuotaWindow } from '../server/quota/types.js';

/** Older adapters put the model on either side of the period in the label. */
export function windowFamily(window: QuotaWindow): string {
  return window.modelName ?? window.label.split(' · ')
    .filter(part => !/^(?:5-hour|5h|weekly|7-day|7d)(?: window)?$/i.test(part)).join(' · ');
}
