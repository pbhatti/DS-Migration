/**
 * Shared normalization for Storybook / Figma / Notion name matching.
 */
export function normalizeName(value) {
  return (value || "")
    .toLowerCase()
    .replace(/with/g, " ")
    .replace(/&/g, " and ")
    .replace(/\(.*?\)/g, " ")
    .replace(/single\s*\+\s*duration/g, "range")
    .replace(/date\s*picker/g, "datepicker")
    .replace(/drag\s*&\s*drop/g, "dragdrop")
    .replace(/[^a-z0-9]/g, "");
}
