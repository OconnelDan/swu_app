import { describe, expect, it } from "vitest";
import {
  buildCatalog,
  buildLegality,
  getDeckExceptions,
  getPrintedId,
  textFromOfficialHtml
} from "../../scripts/swu-catalog-data.mjs";
import { readPrintingPage } from "../../scripts/swu-official-source.mjs";

const image = (name) =>
  `https://cdn.svc.asmodee.net/production-payload-swu/card_medias/${name}.png`;
const set = (code, importId) => ({ id: `set-${code}`, code, name: code, importId });

function printing(setData, number, key, props = {}) {
  return {
    id: `${setData.code}-${number}`,
    set: setData,
    cardId: `card-${key}`,
    cardUid: key,
    cardNumber: number,
    printingType: "standard",
    variant: "standard",
    front: {
      title: `Carta ${key}`,
      types: ["Unit"],
      auxTypes: [],
      text: "<p>Official &amp; tested.</p>",
      aspects: ["Command"],
      arenas: ["Ground"],
      traits: ["Droid"],
      keywords: []
    },
    rarity: "Rare",
    image: image(`${setData.code}-${number}`),
    ...props
  };
}

const sor = set("SOR", "SWH01");
const shd = set("SHD", "SWH02");
const twi = set("TWI", "SWH03");
const jtl = set("JTL", "SWH04");
const icons = set("IC27", "SWHA");
const sky = set("SKY", "SWH10");
const gift = set("G26", "SWHA029");
const appCatalog = {
  cards: {},
  aliases: {},
  images: {},
  leaderUnitImages: {},
  setNames: {},
  ambiguousPrintCodes: []
};

const initialCards = [
  printing(sor, 4, "0000000001"),
  printing(shd, 5, "0000000002"),
  printing(twi, 6, "0000000003"),
  printing(jtl, 7, "0000000004")
];

describe("sincronización oficial de SWU", () => {
  it("valida las tres paginaciones, incluidos los grupos ya agotados", () => {
    const group = (totalDocs, page, docs) => ({ totalDocs, page, limit: 2, docs });
    const p1 = readPrintingPage(
      { leaders: group(1, 1, [1]), bases: group(0, 1, []), other: group(3, 1, [2, 3]) },
      1
    );
    expect(p1.docs).toEqual([1, 2, 3]);
    expect(
      readPrintingPage(
        { leaders: group(1, 2, []), bases: group(0, 2, []), other: group(3, 2, [4]) },
        2,
        p1
      ).docs
    ).toEqual([4]);
    expect(() =>
      readPrintingPage(
        { leaders: group(1, 2, []), bases: group(0, 2, []), other: group(3, 2, []) },
        2,
        p1
      )
    ).toThrow(/Paginación incompleta/);
  });

  it("corrige números impresos y mantiene el código de las dos generaciones de Weekly Play", () => {
    expect(getPrintedId(printing(icons, 576, "4", { importId: "0567_SWHA_Example" }))).toBe(
      "IC27_567"
    );
    expect(
      getPrintedId(printing(sor, 7, "4", { oldSerialId: "0102007", variant: "hyperspace" }))
    ).toBe("SORP_007");
    expect(
      getPrintedId(printing(sor, 1, "4", { oldSerialId: "0102001", variant: "hyperspace" }))
    ).toBe("SOR_001");
    expect(
      getPrintedId(printing(set("JTLWP", "SWOP04"), 16, "4", { variant: "weekly-play" }))
    ).toBe("JTLP_016");
  });

  it("mantiene los códigos previos, une reimpresiones por UID y no mueve alias existentes", () => {
    const oldPromo = printing(gift, 1, "0000000001", {
      defaultPrintingId: "IC27-9",
      printingType: "variant"
    });
    const preview = printing(sky, 3, null, {
      front: {
        ...initialCards[0].front,
        title: "Líder",
        types: ["Leader"],
        text: '<p>Action [<i data-icon="exhaust">exhaust</i>]: Draw.</p>',
        auxiliary: "<p>Epic Action: If you control 6or more resources, deploy this leader.</p>"
      },
      backImage: image("sky-back")
    });
    const base = buildCatalog(initialCards, appCatalog).catalog;
    base.aliases.G26_001 = "SOR_004";
    base.images.G26_001 = image("previous");
    const newBase = printing(icons, 9, "0000000001", {
      cardUid: "1",
      printingType: "reprint"
    });
    const v2 = buildCatalog([...initialCards, newBase, oldPromo, preview], base).catalog;

    expect(v2.aliases.G26_001).toBe("SOR_004");
    expect(v2.images.G26_001).toBe(image("G26-1"));
    expect(v2.cards.IC27_009[18]).toBe(v2.cards.SOR_004[18]);
    expect(v2.cards.SKY_003[18]).toBe("SKY_003");
    expect(v2.cards.SKY_003[6]).toBe(6);
    expect(v2.leaderUnitImages.SKY_003).toBe(image("sky-back"));
  });

  it("se detiene si la fuente pierde una carta existente o cambia su identidad", () => {
    const before = buildCatalog(initialCards, appCatalog).catalog;
    expect(() => buildCatalog(initialCards.slice(1), before)).toThrow(/no devuelve 1 cartas base/);
    expect(() => buildCatalog([printing(sor, 4, "567"), ...initialCards.slice(1)], before)).toThrow(
      /reasigna SOR_004/
    );
  });

  it("lee suspensiones de la página de legalidad y no adelanta la rotación por los adelantos", () => {
    const data = buildCatalog([...initialCards, printing(sky, 3, "5")], appCatalog);
    const section = (tabName, sections) => ({ tabName, sections });
    const susp = (cards) => ({
      title: "Suspended Cards",
      cards: cards.map((p) => ({ gameCardPrinting: { id: p.id, cardId: p.cardId } }))
    });
    const previousTwinSuns = [{ cardId: "SHD_005", cardKey: "0000000002", name: "Carta" }];
    const policy = {
      pageBuilderContent: {
        pageContent: {
          sections: [
            {
              tabs: [
                section("Premier", [
                  {
                    title: "Legal Sets",
                    logos: [{ externalUrl: "/card-database?sets[0]=set-JTL" }]
                  },
                  susp([])
                ]),
                section("Eternal", [susp([initialCards.at(-1)])])
              ]
            }
          ]
        }
      }
    };
    const result = buildLegality(policy, data, { twinSuns: previousTwinSuns });
    expect(result.premierSetCodes).toEqual(["JTL"]);
    expect(result.coreSetSequence).toEqual(["SOR", "SHD", "TWI", "JTL"]);
    expect(result.suspendedCards.eternal).toEqual([
      { cardId: "JTL_007", cardKey: "0000000004", name: "Carta 0000000004" }
    ]);
    expect(result.suspendedCards.twinSuns).toEqual(previousTwinSuns);

    const eternal = policy.pageBuilderContent.pageContent.sections[0].tabs[1];
    eternal.sections = [susp([{ id: "unknown", cardId: "unknown" }])];
    expect(() => buildLegality(policy, data, { twinSuns: [] })).toThrow(/carta suspendida/);
  });

  it("preserva texto, iconos y excepciones de tamaño y copias", () => {
    expect(
      textFromOfficialHtml(
        '<p><strong>Acción [</strong><i data-icon="exhaust">exhaust</i>]: Dale <span class="cardtag">Tesón</span>al aliado &amp; roba.</p>',
        "es"
      )
    ).toBe("Acción [Agota]: Dale Tesón al aliado & roba.");
    const unit = printing(jtl, 256, "2177194044");
    unit.front.text = "<p>A deck can have up to 15 copies of this card.</p>";
    const base = printing(jtl, 25, "4301437393");
    base.front.types = ["Base"];
    base.front.text = "<p>Your minimum deck size is <strong>decreased by 5 cards</strong>.</p>";
    const { catalog } = buildCatalog([unit, base], appCatalog);
    expect(getDeckExceptions(catalog.cards)).toEqual({
      copyLimits: { 2177194044: 15 },
      deckSizeModifiers: { 4301437393: -5 }
    });
  });
});
