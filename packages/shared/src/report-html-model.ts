/**
 * The pieces of the report model that the renderers need.
 *
 * Kept separate from `report.ts` so the renderers do not have to import the
 * schemas, and so the escaping helper has one home.
 */

/** Escapes text for inclusion in HTML. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export type { ReportDocument, ReportStep } from './report.js';
