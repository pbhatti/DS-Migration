/**
 * Shared Figma artboard ↔ Notion component Type matching (same normalization as Storybook audit).
 */
import { normalizeName } from "./normalize-name.js";

export const FIGMA_PAGE_ATOMS = "Atoms";
export const FIGMA_PAGE_MOLECULES = "Molecules";
export const FIGMA_PAGE_ORGANISMS = "Organisms";

export const NOTION_TYPE_ATOMS = "Atoms";
export const NOTION_TYPE_MOLECULES = "Molecules";
export const NOTION_TYPE_ORGANISMS = "Organisms";
export const NOTION_TYPE_NOT_DEFINED = "not defined";

/**
 * Reject substring partials where the shorter normalized name is tiny vs the longer one
 * (e.g. "nav" matching "navigation", "mod" matching "modal") — those are usually false positives
 * when the same concept exists as a full frame on Organisms.
 */
function isWeakSubstringPartial(taskNorm, entryNorm) {
  if (!taskNorm || !entryNorm || taskNorm === entryNorm) {
    return false;
  }
  const a = taskNorm.length;
  const b = entryNorm.length;
  const shorter = Math.min(a, b);
  const longer = Math.max(a, b);
  if (longer === 0) {
    return false;
  }
  if (shorter < 4 && longer >= shorter * 2) {
    return true;
  }
  if (shorter <= 3 && longer >= 5) {
    return true;
  }
  if (shorter / longer < 0.45) {
    return true;
  }
  return false;
}

/**
 * @param {string} componentName
 * @param {{ displayName: string, norm: string }[]} entries
 * @param {{ allowPartialMatch?: boolean }} [opts]
 * @returns {{ kind: "empty" } | { kind: "exact", matchedName: string } | { kind: "partial", matchedName: string } | { kind: "ambiguous", count: number } | { kind: "none" }}
 */
export function matchOnPage(componentName, entries, opts = {}) {
  const allowPartialMatch = opts.allowPartialMatch !== false;
  const taskNorm = normalizeName(componentName);
  if (!taskNorm) {
    return { kind: "empty" };
  }

  const exact = entries.find((e) => e.norm === taskNorm);
  if (exact) {
    return { kind: "exact", matchedName: exact.displayName };
  }

  if (!allowPartialMatch) {
    return { kind: "none" };
  }

  const partials = entries.filter((e) => {
    const inc = e.norm.includes(taskNorm) || taskNorm.includes(e.norm);
    if (!inc) {
      return false;
    }
    if (isWeakSubstringPartial(taskNorm, e.norm)) {
      return false;
    }
    return true;
  });

  if (partials.length === 1) {
    return { kind: "partial", matchedName: partials[0].displayName };
  }
  if (partials.length > 1) {
    return { kind: "ambiguous", count: partials.length };
  }
  return { kind: "none" };
}

/** When multiple tiers have an exact match (same normalized name on different pages), pick deterministically. */
const EXACT_TIE_PAGE_ORDER = [
  FIGMA_PAGE_ATOMS,
  FIGMA_PAGE_MOLECULES,
  FIGMA_PAGE_ORGANISMS
];

/** When multiple partials tie on length distance, prefer middle tier (reduces “all Atoms / all Organisms”). */
const PARTIAL_TIE_PAGE_ORDER = [
  FIGMA_PAGE_MOLECULES,
  FIGMA_PAGE_ATOMS,
  FIGMA_PAGE_ORGANISMS
];

function rankByPageOrder(page, order) {
  const i = order.indexOf(page);
  return i === -1 ? 999 : i;
}

function pickFromExactTies(exacts) {
  if (exacts.length === 1) {
    return { chosen: exacts[0], note: null };
  }
  const sorted = [...exacts].sort(
    (a, b) => rankByPageOrder(a.page, EXACT_TIE_PAGE_ORDER) - rankByPageOrder(b.page, EXACT_TIE_PAGE_ORDER)
  );
  const chosen = sorted[0];
  const pages = exacts.map((e) => e.page).join(", ");
  return {
    chosen,
    note: `same normalized name on multiple Figma pages (${pages}); using ${chosen.page} (tie-break order)`
  };
}

function pickFromPartialTies(partials, taskNorm) {
  if (partials.length === 1) {
    return { chosen: partials[0], note: null };
  }
  let best = partials[0];
  let bestDiff = Math.abs(normalizeName(partials[0].m.matchedName).length - taskNorm.length);
  for (let i = 1; i < partials.length; i++) {
    const p = partials[i];
    const len = normalizeName(p.m.matchedName).length;
    const diff = Math.abs(len - taskNorm.length);
    if (diff < bestDiff) {
      best = p;
      bestDiff = diff;
    } else if (diff === bestDiff) {
      const rBest = rankByPageOrder(best.page, PARTIAL_TIE_PAGE_ORDER);
      const rP = rankByPageOrder(p.page, PARTIAL_TIE_PAGE_ORDER);
      if (rP < rBest) {
        best = p;
      }
    }
  }
  const others = partials.filter((p) => p.page !== best.page).map((p) => p.page);
  return {
    chosen: best,
    note:
      others.length > 0
        ? `multiple partial matches; picked closest name length to "${taskNorm}" (${best.page} over ${others.join(", ")})`
        : null
  };
}

/**
 * Unified classification (no single-tier order bias):
 * 1) **Exact** on any page beats **partial** on any page.
 * 2) Multiple **exact** matches (duplicate frame names across pages): tie-break Atoms → Molecules → Organisms + note.
 * 3) If no exact: use **partial** matches only; multiple partials → closest normalized length to the component, then tie-break Molecules → Atoms → Organisms.
 * 4) Weak substring rules still apply inside `matchOnPage`.
 */
export function classifyByFigmaPages(
  componentName,
  { atomEntries, moleculeEntries, organismEntries },
  opts = {}
) {
  const allowPartialMatch = opts.allowPartialMatch !== false;
  const taskNorm = normalizeName(componentName);
  if (!taskNorm) {
    return {
      notionType: NOTION_TYPE_NOT_DEFINED,
      matchedFigmaPage: "none",
      confidence: "none",
      matchedFigmaArtboard: null,
      note: "empty component name"
    };
  }

  const tiers = [
    { page: FIGMA_PAGE_ATOMS, notionType: NOTION_TYPE_ATOMS, entries: atomEntries },
    { page: FIGMA_PAGE_MOLECULES, notionType: NOTION_TYPE_MOLECULES, entries: moleculeEntries },
    { page: FIGMA_PAGE_ORGANISMS, notionType: NOTION_TYPE_ORGANISMS, entries: organismEntries }
  ];

  const withMatches = tiers.map((t) => ({
    ...t,
    m: matchOnPage(componentName, t.entries, { allowPartialMatch })
  }));

  const exacts = withMatches.filter((t) => t.m.kind === "exact");
  if (exacts.length > 0) {
    const { chosen, note } = pickFromExactTies(exacts);
    return {
      notionType: chosen.notionType,
      matchedFigmaPage: chosen.page,
      confidence: "exact",
      matchedFigmaArtboard: chosen.m.matchedName,
      note
    };
  }

  if (!allowPartialMatch) {
    return {
      notionType: NOTION_TYPE_NOT_DEFINED,
      matchedFigmaPage: "none",
      confidence: "none",
      matchedFigmaArtboard: null,
      note: "no exact artboard name match (exact-only: FIGMA_CLASSIFY_PARTIAL=0)"
    };
  }

  const partials = withMatches.filter((t) => t.m.kind === "partial");
  if (partials.length > 0) {
    const { chosen, note } = pickFromPartialTies(partials, taskNorm);
    return {
      notionType: chosen.notionType,
      matchedFigmaPage: chosen.page,
      confidence: "partial",
      matchedFigmaArtboard: chosen.m.matchedName,
      note
    };
  }

  return {
    notionType: NOTION_TYPE_NOT_DEFINED,
    matchedFigmaPage: "none",
    confidence: "none",
    matchedFigmaArtboard: null,
    note: "no exact or single-partial match on Atoms, Molecules, or Organisms"
  };
}
