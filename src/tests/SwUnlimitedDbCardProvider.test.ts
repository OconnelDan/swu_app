import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db/db";
import { OFFICIAL_SET_CODES } from "@/generated/officialCardCatalogMeta";
import { SwUnlimitedDbCardProvider } from "@/providers/cardProvider/SwUnlimitedDbCardProvider";

const catalogJson = readFileSync(
  resolve(process.cwd(), "public/data/swu-card-catalog.json"),
  "utf8"
);
const catalog = JSON.parse(catalogJson) as {
  version: number;
  source: string;
  sets: string[];
  cards: Record<string, unknown>;
  aliases: Record<string, string>;
  images: Record<string, string>;
  leaderUnitImages: Record<string, string>;
};

const officialImage = expect.stringMatching(
  /^https:\/\/(?:cdn\.starwarsunlimited\.com\/|cdn\.svc\.asmodee\.net\/production-payload-swu\/card_medias\/)/
);

describe("catálogo de cartas incluido", () => {
  const fetchMock = vi.fn();

  it.each([
    ["SORP", 20],
    ["SHDP", 20],
    ["TWIP", 20],
    ["JTLP", 40],
    ["LOFP", 40],
    ["SECP", 40],
    ["LAWP", 40],
    ["ASHP", 40]
  ])("incluye las %s promos disponibles", (setCode, expectedCount) => {
    const promoAliases = Object.keys(catalog.aliases).filter((id) => id.startsWith(`${setCode}_`));

    expect(promoAliases).toHaveLength(expectedCount);
  });

  it("se genera desde la API oficial e incluye todas sus nomenclaturas publicadas", () => {
    expect(catalog).toMatchObject({
      version: 4,
      source: "https://back.starwarsunlimited.com/api/card-database/cards?locale=en"
    });
    expect(catalog.sets).toEqual(
      expect.arrayContaining(["C24", "C25", "C26", "G25", "GG", "J24", "J25", "MV26", "P25", "P26"])
    );
    expect(catalog.sets).toEqual([...OFFICIAL_SET_CODES]);
    expect(catalog.aliases).toMatchObject({
      P25_097: "JTL_020",
      P26_239: "ASH_243",
      C24_003: "SOR_135",
      J25_019: "SEC_209"
    });
  });

  it("incluye una URL oficial válida para cada carta base y cada impresión", () => {
    const expectedImageIds = new Set([
      ...Object.keys(catalog.cards),
      ...Object.keys(catalog.aliases)
    ]);
    const missingImageIds = [...expectedImageIds].filter((cardId) => !catalog.images[cardId]);
    expect(missingImageIds).toEqual([]);
    expect(Object.keys(catalog.images)).toHaveLength(expectedImageIds.size);
    for (const imageUrl of [
      ...Object.values(catalog.images),
      ...Object.values(catalog.leaderUnitImages)
    ]) {
      expect(imageUrl).toEqual(officialImage);
    }
  });

  beforeAll(() => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        new Response(catalogJson, {
          status: 200,
          headers: { "Content-Type": "application/json" }
        })
      )
    );
    vi.stubGlobal("fetch", fetchMock);
  });

  beforeEach(async () => {
    await db.cardCache.clear();
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it("confirma SEC_262 sin consultar la API remota desde el navegador", async () => {
    const provider = new SwUnlimitedDbCardProvider();

    await expect(provider.getCard("SEC_262")).resolves.toMatchObject({
      cardId: "SEC_262",
      setCode: "SEC",
      cardNumber: "262",
      name: "Ando Commission",
      type: "Unit",
      rarity: "Common"
    });

    expect(fetchMock).toHaveBeenCalledWith("/data/swu-card-catalog.json", {
      cache: "no-cache"
    });
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("api.swu-db.com"));
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining("admin.starwarsunlimited.com")
    );
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining("back.starwarsunlimited.com")
    );
  });

  it("incluye los datos necesarios para buscar y construir mazos sin otra API", async () => {
    const provider = new SwUnlimitedDbCardProvider();
    const cards = await provider.getAllCards();
    const rancorKeeper = cards.find((card) => card.cardId === "ASH_032");
    const vultureDroid = cards.find((card) => card.cardId === "JTL_256");

    expect(cards).toHaveLength(Object.keys(catalog.cards).length);
    expect(rancorKeeper).toMatchObject({
      localizedName: "Cuidador del rancor",
      type: "Unit",
      cost: 2,
      power: 2,
      hp: 4,
      aspects: ["Vigilance", "Aggression"],
      arena: "Ground"
    });
    expect(vultureDroid?.deckLimit).toBe(15);
  });

  it("incluye la imagen y los textos de ambas caras de los líderes", async () => {
    const provider = new SwUnlimitedDbCardProvider();

    await expect(provider.getCard("ASH_001")).resolves.toMatchObject({
      type: "Leader",
      leaderUnitImageUrl: officialImage,
      localizedLeaderEpicAction: expect.stringContaining("despliega este líder"),
      localizedLeaderUnitText: expect.stringContaining("Cuando termine un ataque")
    });
    await expect(provider.getCard("TWI_017")).resolves.toMatchObject({
      type: "Leader",
      leaderBackHorizontal: true,
      leaderUnitImageUrl: officialImage
    });
    expect(catalog.leaderUnitImages.ASH_001).toEqual(officialImage);
  });

  it("convierte una impresión variante en el ID base que utiliza la colección", async () => {
    const provider = new SwUnlimitedDbCardProvider();

    await expect(provider.getCard("SEC_526")).resolves.toMatchObject({
      cardId: "SEC_262",
      name: "Ando Commission",
      imageUrl: officialImage
    });
  });

  it.each(["IBH_015", "IBH_021", "IBH_022", "IBH_023"])(
    "conserva el arte y la referencia de la impresión oficial para %s",
    async (cardId) => {
      const provider = new SwUnlimitedDbCardProvider();
      const info = await provider.getCard(cardId);

      expect(catalog.images[cardId]).toEqual(officialImage);
      expect(info?.imageUrl).toBe(catalog.images[cardId]);
    }
  );

  it("sustituye una URL antigua guardada en IndexedDB por la del catálogo actual", async () => {
    await db.cardCache.put({
      cardId: "IBH_022",
      setCode: "IBH",
      cardNumber: "022",
      name: "GR-75 Medium Transport",
      imageUrl:
        "https://cdn.starwarsunlimited.com/card_I01010022_EN_GR_75_Medium_Transport_a828aba5c6.png"
    });

    const provider = new SwUnlimitedDbCardProvider();

    await expect(provider.getCard("IBH_022")).resolves.toMatchObject({
      cardId: "IBH_022",
      imageUrl: catalog.images.IBH_022
    });
  });

  it.each([
    ["SORP_007", "SOR_226", "Admiral Motti, Brazen and Scornful"],
    ["SHDP_010", "SHD_039", "Calculated Lethality"],
    ["TWIP_004", "TWI_240", "332nd Stalwart"],
    ["JTLP_016", "JTL_197", "Anakin Skywalker, I'll Try Spinning"],
    ["LOFP_008", "LOF_129", "Acolyte of the Beyond"],
    ["SECP_004", "SEC_070", "Armor of Fortune"],
    ["LAWP_020", "LAW_247", "Backed by the Hutts"],
    ["ASHP_016", "ASH_189", "Emperor's Messenger"]
  ])(
    "convierte la promo %s en su carta base y conserva su arte",
    async (requestedCardId, canonicalCardId, name) => {
      const provider = new SwUnlimitedDbCardProvider();

      await expect(provider.getCard(requestedCardId)).resolves.toMatchObject({
        cardId: canonicalCardId,
        name,
        imageUrl: officialImage
      });
      expect(catalog.images[requestedCardId]).toEqual(officialImage);
    }
  );

  it("carga los dos líderes publicados de SKY con arte delantero y trasero", async () => {
    const provider = new SwUnlimitedDbCardProvider();
    await expect(provider.getCard("SKY_003")).resolves.toMatchObject({
      cardId: "SKY_003",
      localizedName: "Kylo Ren, Fuerza mayor",
      type: "Leader",
      cost: 6,
      imageUrl: officialImage,
      leaderUnitImageUrl: officialImage
    });
    await expect(provider.getCard("SKY_014")).resolves.toMatchObject({
      cardId: "SKY_014",
      name: "Rey, All the Jedi",
      type: "Leader",
      cost: 7,
      imageUrl: officialImage,
      leaderUnitImageUrl: officialImage
    });
  });

  it("conserva las cartas de IBH que tienen el mismo nombre pero numeración distinta", async () => {
    const provider = new SwUnlimitedDbCardProvider();
    const cards = await Promise.all(
      ["IBH_043", "IBH_047", "IBH_059", "IBH_071"].map((id) => provider.getCard(id))
    );
    expect(cards.map((card) => card?.cardId)).toEqual(["IBH_043", "IBH_047", "IBH_059", "IBH_071"]);
    expect(cards.map((card) => card?.name)).toEqual([
      "Echo Coordinator",
      "Echo Coordinator",
      "Target the Main Generator",
      "Target the Main Generator"
    ]);
    expect(new Set(cards.map((card) => card?.cardKey)).size).toBe(4);
    expect(cards[0]?.imageUrl).not.toEqual(cards[1]?.imageUrl);
  });
});
