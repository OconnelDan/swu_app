import { decodeHTML } from "entities";
import { CATALOG_SOURCE } from "./swu-official-source.mjs";

const LEGACY_WEEKLY_CODES = { "01": "SOR", "02": "SHD", "03": "TWI" };
const GAME_CARD_TYPES = new Set(["Leader", "Base", "Unit", "Upgrade", "Event"]);
const POLICY_FORMATS = { Premier: "premier", Eternal: "eternal", "Twin Suns": "twinSuns" };
const FORMATS = ["premier", "twinSuns", "eternal"];
const OFFICIAL_ART_HOST = "cdn.svc.asmodee.net";
const OFFICIAL_ART_PREFIX = "/production-payload-swu/card_medias/";
const ASPECT_LABELS = {
  vigilance: ["Vigilance", "Vigilancia"],
  command: ["Command", "Mando"],
  aggression: ["Aggression", "Agresividad"],
  cunning: ["Cunning", "Astucia"],
  villainy: ["Villainy", "Maldad"],
  heroism: ["Heroism", "Heroísmo"]
};

function sorted(record) {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)));
}

function readCode(value) {
  if (typeof value !== "string" || !/^[A-Z][A-Z0-9]{1,9}$/.test(value)) {
    throw new Error(`Código de colección oficial inválido: ${value}.`);
  }
  return value;
}

function uid(value) {
  if (value == null || value === "") return undefined;
  const key = String(value);
  if (!/^\d{1,10}$/.test(key)) throw new Error(`Identidad de juego no reconocida: ${key}.`);
  // Payload ha quitado ceros de la izquierda de algunas identidades antiguas.
  return key.padStart(10, "0");
}

export function getPrintedId(printing) {
  let code = readCode(printing.set.code);
  const serial = String(printing.oldSerialId ?? "").replace(/[a-z]$/i, "");
  const apiNumber = Number(printing.cardNumber);
  const serialNumber = Number(serial.slice(apiNumber >= 1000 ? -4 : -3));
  const importNumber = Number(/^(\d{1,4})[ab]?_/i.exec(printing.importId ?? "")?.[1]);
  // La numeración editorial corrige erratas (p. ej. IC27 576 en vez de 567).
  const number = serialNumber || importNumber || apiNumber;
  if (!Number.isInteger(number) || number <= 0 || number > 9999) {
    throw new Error(`Número de impresión inválido: ${printing.id} en ${code}.`);
  }

  if (code.endsWith("WP") && printing.variant?.startsWith("weekly-play")) {
    code = `${code.slice(0, -2)}P`;
  } else if (number <= 20 && Object.values(LEGACY_WEEKLY_CODES).includes(code)) {
    // Parte de las primeras promos Weekly Play figura como Hyperspace en la
    // nueva API (su serial de 7 cifras conserva el prefijo de esa tirada).
    if (
      printing.variant?.startsWith("weekly-play") ||
      (printing.variant === "hyperspace" &&
        /^(01|02|03)02\d{3}$/.test(serial) &&
        LEGACY_WEEKLY_CODES[serial.slice(0, 2)] === code &&
        number > 2)
    ) {
      code += "P";
    }
  }
  return `${code}_${String(number).padStart(3, "0")}`;
}

function artUrl(value) {
  if (!value) return undefined;
  const url = new URL(value);
  if (
    url.origin !== `https://${OFFICIAL_ART_HOST}` ||
    url.username ||
    url.password ||
    !url.pathname.startsWith(OFFICIAL_ART_PREFIX)
  ) {
    throw new Error(`Imagen fuera del CDN oficial de cartas: ${value}.`);
  }
  return url.href;
}

export function textFromOfficialHtml(html, locale = "en") {
  if (typeof html !== "string") return "";
  const exhaust = locale === "es" ? "Agota" : "Exhaust";
  return decodeHTML(
    html
      .replace(/<i\b[^>]*\bdata-icon="([^"]+)"[^>]*>[\s\S]*?<\/i>/gi, (_match, icon) => {
        if (/^cost_\d+$/.test(icon)) {
          const number = icon.slice(5);
          return locale === "es"
            ? ` ${number} recurso${number === "1" ? "" : "s"} `
            : ` ${number} resource${number === "1" ? "" : "s"} `;
        }
        if (icon === "exhaust") return ` ${exhaust} `;
        const label = ASPECT_LABELS[icon]?.[locale === "es" ? 1 : 0] ?? icon.replaceAll("_", " ");
        return ` ${label} `;
      })
      .replace(/<span\b[^>]*\bclass="[^"]*\bcardtag\b[^"]*"[^>]*>([\s\S]*?)<\/span>/gi, " $1 ")
      .replace(/<\/(?:p|li|div|ul|ol)>|<br\s*\/?>/gi, "\n")
      .replace(/<[^>]*>/g, "")
  )
    .replace(/[^\S\n]+/g, " ")
    .replace(/([([]) +/g, "$1")
    .replace(/ +([)\],.:;])/g, "$1")
    .replace(/([\p{L}.])\(/gu, "$1 (")
    .replace(/(\d)(?=or more\b|cards?\b)/gi, "$1 ")
    .replace(/,\s*(?=\S)/g, ", ")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");
}

function makeTuple(printing, cardKey, previous, localized) {
  const { front, back, backOrientation, rarity } = printing;
  const type = front.types[0];
  if (!GAME_CARD_TYPES.has(type) || typeof front.title !== "string" || !front.title.trim()) {
    throw new Error(`Tipo o título de carta no reconocido: ${getPrintedId(printing)}.`);
  }
  if (!rarity) throw new Error(`Falta la rareza de ${getPrintedId(printing)}.`);
  const number = (value, old) => (Number.isFinite(value) ? value : (old ?? null));
  const from = (side, key, locale, old) => textFromOfficialHtml(side?.[key], locale) || old || "";
  const joined = (side, locale, old) =>
    [from(side, "text", locale), from(side, "auxiliary", locale)].filter(Boolean).join("\n") ||
    old ||
    "";
  const list = (value, old = []) => [...old, ...value.filter((item) => !old.includes(item))];
  const aspects = list(front.aspects, previous?.[7]);
  const rulesText =
    type === "Leader"
      ? from(front, "text", "en", previous?.[10])
      : joined(front, "en", previous?.[10]);
  // El API devuelve la cara localizada al revés para el Palpatine histórico.
  // Conservamos los textos ya comprobados si no podemos garantizar su orden.
  const spanish =
    type === "Leader" && backOrientation === "horizontal" && previous ? undefined : localized;
  const limit = /deck can have up to (\d+) copies of this card/i.exec(rulesText)?.[1];
  const unlimited = /include any number of (?:copies of )?this card in your deck/i.test(rulesText);
  const epic = type === "Leader" ? from(front, "auxiliary", "en", previous?.[20]) : "";
  const deploymentCost = /if you control (\d+)\s+or more resources/i.exec(epic)?.[1];
  const horizontal =
    type === "Leader" &&
    (backOrientation === "horizontal" || (backOrientation == null && previous?.[24] === true));
  const noUnitStats = type === "Event" || type === "Upgrade" || horizontal;

  return [
    // Los nombres ingleses existentes también son las claves de enlace con
    // Cardmarket. Un cambio tipográfico en la API no rompe ese enlace.
    previous?.[0] ?? front.title,
    previous?.[1] ?? front.subtitle ?? "",
    spanish?.front?.title ?? previous?.[2] ?? "",
    spanish?.front?.subtitle ?? previous?.[3] ?? "",
    type,
    rarity,
    type === "Leader"
      ? horizontal
        ? (previous?.[6] ?? null)
        : number(back?.cost, deploymentCost ? Number(deploymentCost) : previous?.[6])
      : type === "Base" && front.cost === 0
        ? (previous?.[6] ?? null)
        : number(front.cost, previous?.[6]),
    aspects,
    list(front.traits, previous?.[8]),
    front.arenas[0] ?? back?.arenas?.[0] ?? previous?.[9] ?? "",
    rulesText,
    type === "Leader"
      ? from(spanish?.front, "text", "es", previous?.[11])
      : joined(spanish?.front, "es", previous?.[11]),
    noUnitStats || (type === "Base" && front.power === 0)
      ? (previous?.[12] ?? null)
      : number(front.power, previous?.[12]),
    noUnitStats ? (previous?.[13] ?? null) : number(front.hp, previous?.[13]),
    previous?.[14] ?? null,
    previous?.[15] ?? null,
    front.unique === true || (front.unique == null && previous?.[16] === true),
    list(front.keywords, previous?.[17]),
    cardKey,
    limit ? Number(limit) : unlimited ? 99 : (previous?.[19] ?? 3),
    epic,
    type === "Leader" ? from(spanish?.front, "auxiliary", "es", previous?.[21]) : "",
    type === "Leader" ? joined(back, "en", previous?.[22]) : "",
    type === "Leader" ? joined(spanish?.back, "es", previous?.[23]) : "",
    type === "Leader" ? horizontal : (previous?.[24] ?? backOrientation === "horizontal")
  ];
}

function isBasePrinting(printing) {
  return printing.printingType === "standard" || printing.printingType === "reprint";
}

export function buildCatalog(printings, previous, translations = new Map()) {
  const cards = {};
  const aliases = { ...previous.aliases };
  const images = { ...previous.images };
  const leaderUnitImages = { ...previous.leaderUnitImages };
  const setNames = { ...previous.setNames };
  const printingsById = new Map();
  const sourceSets = new Map();
  const canonicalById = new Map();
  const canonicalByCardId = new Map();
  const canonicalByPrinting = new Map();
  const ambiguous = new Set(previous.ambiguousPrintCodes);
  let normalizedNumbers = 0;

  for (const printing of printings) {
    if ([...printing.front.types, ...printing.front.auxTypes].includes("Token")) continue;
    const printedId = getPrintedId(printing);
    const code = printedId.split("_")[0];
    if (Number(printedId.split("_")[1]) !== Number(printing.cardNumber)) normalizedNumbers += 1;
    const existingSet = sourceSets.get(printing.set.id);
    if (existingSet && existingSet.code !== printing.set.code) {
      throw new Error(
        `La API cambió el código de la colección ${printing.set.id} durante la descarga.`
      );
    }
    sourceSets.set(printing.set.id, printing.set);
    setNames[code] ??= printing.set.name ?? code;
    if (!printingsById.has(printedId)) printingsById.set(printedId, []);
    printingsById.get(printedId).push(printing);

    if (!isBasePrinting(printing)) continue;
    if (canonicalById.has(printedId) || previous.aliases[printedId]) {
      throw new Error(`El código de carta base ${printedId} está duplicado o era un alias.`);
    }
    // Algunos adelantos aún no tienen UID. El código impreso sirve hasta
    // que llegue el UID real; no cambia el ID con el que se guarda la carta.
    const old = previous.cards[printedId];
    const newKey = uid(printing.cardUid);
    if (old && old[18] !== printedId && !newKey) {
      throw new Error(`La API no devuelve la identidad publicada de ${printedId}.`);
    }
    const key = newKey ?? old?.[18] ?? printedId;
    if (old && old[18] !== key && old[18] !== printedId) {
      throw new Error(`La API reasigna ${printedId} de ${old[18]} a ${key}; necesita revisión.`);
    }
    if (
      old &&
      (old[4] !== printing.front.types[0] || (!printing.cardUid && old[0] !== printing.front.title))
    ) {
      throw new Error(`La nueva API no coincide con la carta publicada ${printedId}.`);
    }
    const record = { printing, printedId, key };
    canonicalById.set(printedId, record);
    canonicalByPrinting.set(printing.id, record);
    if (!canonicalByCardId.has(printing.cardId)) canonicalByCardId.set(printing.cardId, []);
    canonicalByCardId.get(printing.cardId).push(record);
    cards[printedId] = makeTuple(
      printing,
      key,
      old,
      translations.get(printing.cardId) ?? printing.spanish
    );
    const front = artUrl(printing.image);
    const back = printing.front.types[0] === "Leader" ? artUrl(printing.backImage) : undefined;
    if (front) images[printedId] = front;
    if (back) leaderUnitImages[printedId] = back;
  }

  const missing = Object.keys(previous.cards).filter((id) => !canonicalById.has(id));
  if (missing.length) {
    throw new Error(
      `La API no devuelve ${missing.length} cartas base existentes: ${missing.slice(0, 12).join(", ")}.`
    );
  }

  function resolveVariant(printing) {
    const candidates = canonicalByCardId.get(printing.cardId) ?? [];
    const group = candidates.filter((record) => record.printing.set.code === printing.set.code);
    if (group.length === 1) return group[0];
    const originals = candidates.filter(({ printing }) => printing.printingType === "standard");
    return (
      candidates.find((candidate) => candidate.printing.id === printing.defaultPrintingId) ??
      (originals.length === 1 ? originals[0] : undefined) ??
      (candidates.length === 1 ? candidates[0] : undefined)
    );
  }

  for (const [printedId, group] of printingsById) {
    const oldTarget = previous.aliases[printedId];
    const existing = canonicalById.get(printedId);
    const variantCandidates = group
      .filter((printing) => !isBasePrinting(printing))
      .map((printing) => ({ printing, target: resolveVariant(printing) }));
    if (oldTarget) {
      // Una reimpresión puede cambiar la impresión por defecto de la API,
      // pero no se mueve el alias que ya guardan la colección y el escáner.
      const historical = canonicalById.get(oldTarget);
      if (!historical) throw new Error(`Falta la carta base del alias ${printedId}.`);
      if (
        !variantCandidates.some(
          ({ target }) => target?.printing.cardId === historical.printing.cardId
        )
      ) {
        throw new Error(
          `Ninguna de las impresiones de ${printedId} coincide con su alias publicado.`
        );
      }
    }
    if (!variantCandidates.length || existing) {
      if (
        existing &&
        variantCandidates.some(({ target }) => target?.printing.cardId !== existing.printing.cardId)
      ) {
        ambiguous.add(printedId);
      }
      continue;
    }
    if (!oldTarget && ambiguous.has(printedId)) continue;
    if (variantCandidates.some(({ target }) => !target)) {
      throw new Error(`No se pudo identificar la carta base de ${printedId}.`);
    }
    const ids = new Set(variantCandidates.map(({ target }) => target.printedId));
    if (!oldTarget && (ids.size !== 1 || ambiguous.has(printedId))) {
      ambiguous.add(printedId);
      continue;
    }
    const target = oldTarget ?? ids.values().next().value;
    aliases[printedId] = target;
    const cardId = canonicalById.get(target).printing.cardId;
    const artwork = variantCandidates
      .filter(({ target }) => target.printing.cardId === cardId)
      .sort(
        (left, right) =>
          Number(Boolean(right.printing.image)) - Number(Boolean(left.printing.image)) ||
          Number(left.printing.hasFoil) - Number(right.printing.hasFoil) ||
          left.printing.id.localeCompare(right.printing.id)
      )[0]?.printing;
    const image = artUrl(artwork?.image);
    const back = cards[target][4] === "Leader" ? artUrl(artwork?.backImage) : undefined;
    if (image) images[printedId] = image;
    if (back) leaderUnitImages[printedId] = back;
  }

  const sets = [
    ...new Set([...Object.keys(cards), ...Object.keys(aliases)].map((id) => id.split("_")[0]))
  ].sort();
  for (const id of [...Object.keys(cards), ...Object.keys(aliases)]) {
    if (!images[id] || (cards[id]?.[4] === "Leader" && !leaderUnitImages[id])) {
      throw new Error(`El catálogo final pierde el arte de ${id}.`);
    }
  }
  return {
    canonicalById,
    canonicalByCardId,
    canonicalByPrinting,
    sourceSets,
    normalizedNumbers,
    catalog: {
      version: 4,
      source: CATALOG_SOURCE,
      sets,
      setNames: sorted(setNames),
      cards: sorted(cards),
      aliases: sorted(aliases),
      images: sorted(images),
      leaderUnitImages: sorted(leaderUnitImages),
      ambiguousPrintCodes: [...ambiguous].sort()
    }
  };
}

function getSetId(logo) {
  const url = new URL(logo.externalUrl ?? "", "https://www.starwarsunlimited.com");
  return url.pathname.endsWith("/card-database") ? url.searchParams.get("sets[0]") : null;
}

export function buildLegality(policy, data, previousSuspensions) {
  const tabs = policy?.pageBuilderContent?.pageContent?.sections?.flatMap(
    (section) => section.tabs ?? []
  );
  const formatTabs = new Map(tabs?.map((tab) => [POLICY_FORMATS[tab.tabName], tab]));
  const premier = formatTabs.get("premier");
  const legalLogos = premier?.sections.find((section) => section.title === "Legal Sets")?.logos;
  if (!Array.isArray(legalLogos) || !legalLogos.length) {
    throw new Error("No se encontró la lista oficial de colecciones válidas en Premier.");
  }
  const premierSets = new Set(
    legalLogos.map((logo) => {
      const set = data.sourceSets.get(getSetId(logo));
      if (!set)
        throw new Error("La lista oficial de Premier incluye una colección no identificada.");
      return set.code;
    })
  );
  const suspendedCards = {};
  for (const format of FORMATS) {
    const tab = formatTabs.get(format);
    if (!tab && format === "twinSuns") {
      // La web nueva no tiene pestaña Twin Suns. Ausencia de datos no
      // significa que se hayan levantado suspensiones anteriores.
      suspendedCards[format] = previousSuspensions[format] ?? [];
      continue;
    }
    const suspension = tab?.sections.find((section) => section.title === "Suspended Cards");
    const entries = suspension?.cards;
    if (!Array.isArray(entries)) {
      throw new Error(`Falta la lista de suspensiones de ${format} en la página oficial.`);
    }
    suspendedCards[format] = entries.map(({ gameCardPrinting }) => {
      const { id, cardId } = gameCardPrinting ?? {};
      const record = data.canonicalByPrinting.get(id);
      const fallback = data.canonicalByCardId.get(cardId);
      const resolved = record ?? (fallback?.length === 1 ? fallback[0] : undefined);
      if (!resolved || (cardId && resolved.printing.cardId !== cardId)) {
        throw new Error(`No se pudo identificar una carta suspendida de ${format}: ${id}.`);
      }
      const [title, subtitle] = data.catalog.cards[resolved.printedId];
      return {
        cardId: resolved.printedId,
        cardKey: resolved.key,
        name: subtitle ? `${title}, ${subtitle}` : title
      };
    });
  }

  const coreSets = [...data.sourceSets.values()]
    .filter((set) => /^SWH\d{2,3}$/.test(set.importId ?? ""))
    .sort((a, b) => Number(a.importId.slice(3)) - Number(b.importId.slice(3)));
  if (coreSets.length < 3) throw new Error("No se reconocen suficientes colecciones principales.");
  // La fuente oficial, no el volumen de cartas reveladas, marca la rotación.
  // Una colección futura anunciada en la API no mueve este punto de corte.
  const newestLegalCoreIndex = coreSets.findLastIndex((set) => premierSets.has(set.code));
  if (newestLegalCoreIndex < 2)
    throw new Error("Premier no identifica sus colecciones principales.");
  const coreSetSequence = coreSets.slice(0, newestLegalCoreIndex + 1).map((set) => set.code);
  const rotatedCoreSetCodes = coreSetSequence.filter((code) => !premierSets.has(code));
  const nonPremierSpecialSetCodes = [];
  const unreviewedSpecialSetCodes = [];
  for (const code of new Set(
    [...data.canonicalById.values()].map(({ printing }) => printing.set.code)
  )) {
    if (premierSets.has(code) || coreSets.some((set) => set.code === code)) continue;
    // TS26 se anunció como exclusivo de formatos sin rotación. Un producto
    // nuevo sin confirmación no se vuelve legal solo por entrar al catálogo.
    (code === "TS26" ? nonPremierSpecialSetCodes : unreviewedSpecialSetCodes).push(code);
  }

  return {
    premierSetCodes: [...premierSets].sort(),
    coreSetSequence,
    rotatedCoreSetCodes,
    nonPremierSpecialSetCodes: nonPremierSpecialSetCodes.sort(),
    unreviewedSpecialSetCodes: unreviewedSpecialSetCodes.sort(),
    suspendedCards
  };
}

export function buildScannerMeta(data, previousTotals, previousRanges) {
  const totals = { ...previousTotals };
  const ranges = { ...previousRanges };
  const numberedCore = new Set(
    [...data.sourceSets.values()]
      .filter((set) => /^SWH\d{2,3}$/.test(set.importId ?? ""))
      .map((set) => set.code)
  );
  const baseNumbers = new Map();
  for (const id of data.canonicalById.keys()) {
    const [set, number] = id.split("_");
    if (!baseNumbers.has(set)) baseNumbers.set(set, []);
    baseNumbers.get(set).push(Number(number));
  }
  const allNumbers = new Map();
  for (const id of [...Object.keys(data.catalog.cards), ...Object.keys(data.catalog.aliases)]) {
    const [set, number] = id.split("_");
    if (!allNumbers.has(set)) allNumbers.set(set, []);
    allNumbers.get(set).push(Number(number));
  }
  for (const [set, numbers] of allNumbers) {
    const standard = baseNumbers.get(set) ?? [];
    if (
      numberedCore.has(set) &&
      standard.length >= 200 &&
      Math.min(...standard) === 1 &&
      Math.max(...standard) === standard.length
    ) {
      totals[set] = Math.max(totals[set] ?? 0, standard.length);
    }
    // Los adelantos de un set principal no definen por sí solos su rango;
    // así el escáner no confunde una variante truncada con una carta normal.
    if (totals[set] || numberedCore.has(set)) continue;
    const [oldMin, oldMax] = ranges[set] ?? [Infinity, -Infinity];
    ranges[set] = [Math.min(oldMin, ...numbers), Math.max(oldMax, ...numbers)];
  }
  return { totals: sorted(totals), ranges: sorted(ranges) };
}

export function getDeckExceptions(cards) {
  const copyLimits = {};
  const deckSizeModifiers = {};
  for (const entry of Object.values(cards)) {
    const [, , , , type, , , , , , text, , , , , , , , cardKey, deckLimit] = entry;
    if (deckLimit !== 3) copyLimits[cardKey] = deckLimit;
    if (type !== "Base") continue;
    // La fuente nueva publica estas excepciones en el texto oficial de
    // las bases, en vez de exponer la tabla antigua `/deck-rule`.
    const modifier = /your minimum deck size is (increased|decreased) by (\d+) cards?/i.exec(text);
    if (modifier) {
      deckSizeModifiers[cardKey] =
        (modifier[1].toLowerCase() === "increased" ? 1 : -1) * Number(modifier[2]);
    }
  }
  return { copyLimits: sorted(copyLimits), deckSizeModifiers: sorted(deckSizeModifiers) };
}
