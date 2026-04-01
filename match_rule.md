# Figma → Notion `Type` matching rules

This document describes how **`classify-component-type`** assigns **Atoms**, **Molecules**, **Organisms**, or **not defined** from Figma artboard names. The implementation lives in **`src/figma-type-match.js`** (source of truth).

## Normalization

Component names and Figma frame names are compared using **`normalizeName()`** from **`src/normalize-name.js`** (same normalization as the Storybook ↔ Notion audit). Matching is done on these normalized strings.

## Per-page matching (`matchOnPage`)

For each Figma page (**Atoms**, **Molecules**, **Organisms**), artboards are collected as top-level **FRAME** names (and names inside **GROUP** children), same as the Figma fetch in the classify script.

1. **Exact** — one artboard’s normalized name equals the component’s normalized name → **exact** match.
2. **Partial** (only if partial matching is enabled — see below) — substring match in either direction (`includes`), **after** filtering **weak** substring pairs (see below).
3. **Single partial** — if exactly one artboard survives the filters → **partial** match.
4. **Ambiguous** — if more than one partial candidate on **that page alone** → no usable partial for that page (treated as no match there for classification; other pages can still contribute).

### Weak substring partials (`isWeakSubstringPartial`)

Some short/long substring pairs are rejected to avoid false positives (e.g. **`nav`** vs **`navigation`**, **`mod`** vs **`modal`**). A pair is treated as weak when rules like very short vs long length, or length ratio below ~45%, apply. Exact matches are never treated as weak.

### Partial matching toggle

- **Default:** partial matching is **on** (exact **or** single partial per page).
- **Exact-only:** set **`FIGMA_CLASSIFY_PARTIAL=0`** or **`false`** in `.env`. Then only **exact** artboard names match; classification uses exacts only, then **`not defined`** if none.

## Unified classification (`classifyByFigmaPages`)

Tier order **alone** does not decide the winner. All three pages are evaluated, then:

### 1. Exact beats partial (globally)

If **any** page has an **exact** match, that beats **every** partial on **any** page.

*Example:* an exact **Badge** on **Atoms** wins over a partial like **Status Badge** on **Organisms**.

### 2. Multiple exact matches (duplicate names across pages)

If the **same** normalized name appears as an exact artboard on **more than one** page, tie-break in this order:

**Atoms → Molecules → Organisms**

A note is attached when this happens so you can fix duplicate frames in Figma if needed.

### 3. No exact match → use partials only

If there is **no** exact on any page, consider pages that returned a **single** partial (per-page logic above).

- **One** partial across all pages → use that tier and **partial** confidence.
- **Several** partials on **different** pages:
  1. Prefer the artboard whose normalized name **length** is **closest** to the component’s normalized name (smallest absolute length difference).
  2. If still tied, tie-break: **Molecules → Atoms → Organisms** (helps avoid everything collapsing into only Atoms or only Organisms).

### 4. No qualifying match

If there is no exact and no usable partial → **`not defined`**.

## Notion output

The **`Type`** property is set to one of: **Atoms**, **Molecules**, **Organisms**, **not defined**.

## Commands

- Dry run (no Notion writes): `npm run classify:type:dry-run`
- Apply: `npm run classify:type`
