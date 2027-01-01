const API = "https://back.starwarsunlimited.com/api";
const CARD_GROUPS = ["leaders", "bases", "other"];
const PAGE_SIZE = 200;
const MAX_ATTEMPTS = 4;
const MAX_CONCURRENCY = 2;

export const CATALOG_SOURCE = `${API}/card-database/cards?locale=en`;

function describeError(error) {
  const detail = error?.cause;
  return [error.message, detail?.code, detail?.message].filter(Boolean).join(" — ");
}

async function fetchJson(url, label) {
  let lastError;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(90_000)
      });
      if (!response.ok) {
        const error = new Error(`HTTP ${response.status}`);
        error.permanent = response.status < 500 && ![408, 429].includes(response.status);
        throw error;
      }
      return await response.json();
    } catch (error) {
      lastError = error;
      if (error.permanent || attempt === MAX_ATTEMPTS) break;
      console.warn(
        `Reintento ${attempt}/${MAX_ATTEMPTS - 1} para ${label}: ${describeError(error)}`
      );
      await new Promise((resolve) => setTimeout(resolve, attempt * 2_000));
    }
  }
  throw new Error(`No se pudo descargar ${label} (${url}): ${describeError(lastError)}`, {
    cause: lastError
  });
}

export function readPrintingPage(payload, page, expected) {
  const totals = {};
  const docs = [];
  for (const key of CARD_GROUPS) {
    const group = payload?.[key];
    const total = group?.totalDocs;
    const limit = group?.limit;
    if (
      !Array.isArray(group?.docs) ||
      !Number.isInteger(total) ||
      total < 0 ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      group.page !== page ||
      (expected && (expected.totals[key] !== total || expected.limit !== limit)) ||
      group.docs.length !== Math.max(0, Math.min(limit, total - (page - 1) * limit))
    ) {
      throw new Error(`Paginación incompleta o cambiante en ${key}, página ${page}.`);
    }
    totals[key] = total;
    docs.push(...group.docs);
  }
  const limit = payload.leaders.limit;
  if (CARD_GROUPS.some((key) => payload[key].limit !== limit)) {
    throw new Error("Los grupos del catálogo oficial no usan el mismo tamaño de página.");
  }
  return { totals, limit, docs };
}

function listNames(value) {
  return Array.isArray(value)
    ? value.map((entry) => entry?.name).filter((name) => typeof name === "string")
    : [];
}

function cardFace(data, localized = data) {
  return {
    title: localized?.title,
    subtitle: localized?.subtitle,
    text: localized?.abilityText_html,
    auxiliary: localized?.auxiliaryText_html,
    cost: data?.cost,
    power: data?.power,
    hp: data?.hp,
    unique: data?.unique,
    types: listNames(data?.types),
    auxTypes: listNames(data?.auxTypes),
    aspects: listNames(data?.aspects),
    traits: listNames(data?.traits),
    keywords: listNames(data?.keywords),
    arenas: listNames(data?.arenas)
  };
}

function spanishFaces(card) {
  const data = card.defaultCardPrinting?.card;
  if (data?.id !== card.id || !data.es?.title) return undefined;
  return {
    front: cardFace(data, data.es),
    back: data.reverse?.es ? cardFace(data.reverse, data.reverse.es) : undefined
  };
}

function compactPrinting(printing) {
  const { card, set } = printing;
  if (!printing.id || !card?.id || !set?.id || !set?.code || !printing.printingType?.slug) {
    throw new Error("Una impresión de SWU no contiene sus relaciones, IDs o tipo de impresión.");
  }
  const defaultPrinting = card.defaultCardPrinting;
  return {
    id: printing.id,
    cardId: card.id,
    cardUid: card.cardUID,
    legacyUid: printing.legacyUid,
    defaultPrintingId: typeof defaultPrinting === "string" ? defaultPrinting : defaultPrinting?.id,
    cardNumber: printing.cardNumber,
    importId: printing.importId,
    oldSerialId: printing.oldSerialID,
    printingType: printing.printingType.slug,
    variant: printing.variantType?.slug,
    set: {
      id: set.id,
      code: set.code,
      name: set.name,
      releaseDate: set.releaseDate,
      importId: set.importId
    },
    rarity: printing.rarity?.name,
    front: cardFace(card),
    back: card.reverse ? cardFace(card.reverse) : undefined,
    spanish: spanishFaces(card),
    image: printing.cardImage?.url,
    backImage: printing.reverse?.cardImage?.url,
    backOrientation: printing.reverse?.orientation,
    hasFoil: printing.hasFoil === true
  };
}

async function downloadPrintings() {
  async function getPage(page, expected) {
    const url = new URL(CATALOG_SOURCE);
    url.searchParams.set("limit", String(PAGE_SIZE));
    url.searchParams.set("page", String(page));
    // Esta es la opción «Todas las impresiones» del catálogo oficial.
    url.searchParams.set("filters[printingType]", "all");
    const { docs, ...metadata } = readPrintingPage(
      await fetchJson(url, `la página ${page} del catálogo oficial`),
      page,
      expected
    );
    return { ...metadata, printings: docs.map(compactPrinting) };
  }

  const { totals, limit, printings } = await getPage(1);
  const expected = Object.values(totals).reduce((sum, total) => sum + total, 0);
  if (!expected) throw new Error("La API oficial ha devuelto un catálogo vacío.");
  const pages = Math.ceil(Math.max(...Object.values(totals)) / limit);
  if (pages > 250) throw new Error(`La API anuncia un número inusual de páginas: ${pages}.`);
  for (let page = 2; page <= pages; page += MAX_CONCURRENCY) {
    const batch = await Promise.all(
      Array.from({ length: Math.min(MAX_CONCURRENCY, pages - page + 1) }, (_value, index) =>
        getPage(page + index, { totals, limit })
      )
    );
    for (const result of batch) printings.push(...result.printings);
    if (page % 10 === 0 || page + batch.length > pages) {
      console.log(`Descargadas ${printings.length}/${expected} impresiones oficiales.`);
    }
  }
  if (printings.length !== expected || new Set(printings.map(({ id }) => id)).size !== expected) {
    throw new Error(`El catálogo anunciado (${expected}) no coincide con sus impresiones únicas.`);
  }
  return printings;
}

export async function loadOfficialSource() {
  const [printings, legality] = await Promise.all([
    downloadPrintings(),
    fetchJson(
      `${API}/pages/slug/set-rotation-and-card-legality?locale=en&depth=2`,
      "la página oficial de rotación y suspensiones"
    )
  ]);
  return { printings, legality };
}

export async function loadSpanishCard(cardId) {
  const url = `${API}/card-database/card/${encodeURIComponent(cardId)}?locale=es&cardLocale=es`;
  const { card, locale } = await fetchJson(url, `la traducción oficial de ${cardId}`);
  if (card?.id !== cardId) throw new Error(`La traducción devolvió otra carta: ${cardId}.`);
  if (locale !== "es" || !card.title) return undefined;
  return {
    front: cardFace(card),
    back: card.reverse ? cardFace(card.reverse) : undefined
  };
}
