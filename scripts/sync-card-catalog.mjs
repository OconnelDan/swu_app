import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { format } from "prettier";
import {
  OFFICIAL_LEGACY_PROMO_BY_SET,
  OFFICIAL_PRINTED_BASE_TOTALS,
  OFFICIAL_STANDALONE_NUMBER_RANGES
} from "../src/generated/officialCardCatalogMeta.ts";
import {
  OFFICIAL_FORMAT_RULES_LAST_UPDATED,
  OFFICIAL_PREMIER_SET_CODES,
  OFFICIAL_SUSPENDED_CARDS
} from "../src/generated/officialFormatRules.ts";
import {
  buildCatalog,
  buildLegality,
  buildScannerMeta,
  getDeckExceptions
} from "./swu-catalog-data.mjs";
import { loadOfficialSource, loadSpanishCard } from "./swu-official-source.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CATALOG = "public/data/swu-card-catalog.json";
const SCANNER_META = "src/generated/officialCardCatalogMeta.ts";
const RULES = "src/generated/officialFormatRules.ts";

async function writeOutput(relativePath, contents) {
  const path = resolve(ROOT, relativePath);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents, "utf8");
}

function emitConstants(values) {
  return format(
    [
      "// Archivo generado por `npm run catalog:sync`. No editar manualmente.",
      ...Object.entries(values).map(
        ([name, value]) =>
          `export const ${name} = ${JSON.stringify(value, null, 2)}${typeof value === "object" ? " as const" : ""};`
      ),
      ""
    ].join("\n"),
    { parser: "typescript" }
  );
}

const [previous, source] = await Promise.all([
  readFile(resolve(ROOT, CATALOG), "utf8").then(JSON.parse),
  loadOfficialSource()
]);
if (previous.version !== 4)
  throw new Error("El catálogo publicado no es compatible con esta sincronización.");

let data = buildCatalog(source.printings, previous);
const toTranslate = new Set(
  [...data.canonicalById.values()]
    .filter(({ printedId, printing }) => !previous.cards[printedId]?.[2] && !printing.spanish)
    .map(({ printing }) => printing.cardId)
);
if (toTranslate.size) {
  const translations = new Map();
  const ids = [...toTranslate];
  for (let index = 0; index < ids.length; index += 2) {
    await Promise.all(
      ids.slice(index, index + 2).map(async (id) => translations.set(id, await loadSpanishCard(id)))
    );
  }
  data = buildCatalog(source.printings, previous, translations);
}

const { catalog, normalizedNumbers } = data;
const policy = buildLegality(source.legality, data, OFFICIAL_SUSPENDED_CARDS);
const meta = buildScannerMeta(
  data,
  OFFICIAL_PRINTED_BASE_TOTALS,
  OFFICIAL_STANDALONE_NUMBER_RANGES
);
const { copyLimits, deckSizeModifiers } = getDeckExceptions(catalog.cards);
const signature = (suspensions) =>
  Object.entries(suspensions)
    .flatMap(([pool, cards]) => cards.map(({ cardKey }) => `${pool}:${cardKey}`))
    .sort()
    .join(",");
// El endpoint de la página pública no expone updatedAt. Solo movemos el
// sello cuando la lista de suspensiones o los sets legales sí han cambiado.
const policyChanged =
  signature(policy.suspendedCards) !== signature(OFFICIAL_SUSPENDED_CARDS) ||
  policy.premierSetCodes.join(",") !== OFFICIAL_PREMIER_SET_CODES.join(",");
const updated = policyChanged
  ? `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`
  : OFFICIAL_FORMAT_RULES_LAST_UPDATED;

const [metaSource, rulesSource] = await Promise.all([
  emitConstants({
    OFFICIAL_SET_CODES: catalog.sets,
    OFFICIAL_PRINTED_BASE_TOTALS: meta.totals,
    OFFICIAL_STANDALONE_NUMBER_RANGES: meta.ranges,
    OFFICIAL_LEGACY_PROMO_BY_SET
  }),
  emitConstants({
    OFFICIAL_FORMAT_RULES_LAST_UPDATED: updated,
    OFFICIAL_CORE_SET_SEQUENCE: policy.coreSetSequence,
    OFFICIAL_PREMIER_SET_CODES: policy.premierSetCodes,
    OFFICIAL_ROTATED_CORE_SET_CODES: policy.rotatedCoreSetCodes,
    OFFICIAL_NON_PREMIER_SPECIAL_SET_CODES: policy.nonPremierSpecialSetCodes,
    OFFICIAL_UNREVIEWED_SPECIAL_SET_CODES: policy.unreviewedSpecialSetCodes,
    OFFICIAL_SUSPENDED_CARDS: policy.suspendedCards,
    OFFICIAL_CARD_COPY_LIMITS: copyLimits,
    OFFICIAL_DECK_SIZE_MODIFIERS: deckSizeModifiers
  })
]);

// No se escribe ningún archivo si falla la descarga, el mapeo o sus controles.
await writeOutput(CATALOG, `${JSON.stringify(catalog)}\n`);
await writeOutput(SCANNER_META, metaSource);
await writeOutput(RULES, rulesSource);

for (const set of policy.unreviewedSpecialSetCodes) {
  console.warn(`::warning::${set} no tiene legalidad confirmada en Premier.`);
}
console.log(
  [
    `Catálogo oficial actualizado: ${Object.keys(catalog.cards).length} cartas base`,
    `${Object.keys(catalog.aliases).length} alias inequívocos`,
    `${Object.keys(catalog.images).length} imágenes`,
    `${Object.keys(catalog.leaderUnitImages).length} reversos de líder`,
    `${catalog.sets.length} códigos de colección`,
    `${catalog.ambiguousPrintCodes.length} códigos ambiguos`,
    `${normalizedNumbers} números corregidos por su referencia editorial`,
    `${policy.premierSetCodes.length} colecciones confirmadas en Premier`,
    `${Object.values(policy.suspendedCards).flat().length} suspensiones oficiales`
  ].join(", ") + "."
);
