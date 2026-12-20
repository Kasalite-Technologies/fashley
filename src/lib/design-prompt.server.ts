import type { DesignKind } from "./design-options";

/* Studio prompt system, v4.
 *
 * What was wrong with v3: every option in a set shared one long prompt and
 * differed by a single clause (the garment shape), the variant list was the
 * same for every customer, and the style paragraph told the model to
 * override that one clause. The model weighed the shared text and returned
 * near-identical looks.
 *
 * v4 works in two layers:
 *   1. A design plan: one DesignSpec per option. The planner (a vision text
 *      model, see design-planner.server.ts) writes it from the fabric and
 *      the customer's choices. If the planner is unavailable, a shuffled
 *      variation grid writes it instead. Either way each option differs in
 *      silhouette, neckline, sleeves and length (or shape and details for
 *      shoes and bags), and in pose and setting.
 *   2. A renderer per model API. Chat models (Nano Banana) get plain
 *      sentences with every image's role named, the way Google's guide
 *      recommends; Images API models (Muse) get a shorter ordered prompt.
 *
 * Reference images: image 1 is always the customer's material. An optional
 * image 2 is a shape reference (the admin style library or the customer's
 * own inspiration photo): it lends silhouette and construction only, never
 * its colours, print, person or background.
 *
 * Prompts stay server-side; the client only sends preference labels. */

export const PROMPT_VERSION = "studio-v4";

export interface DesignPreferences {
  kind: DesignKind;
  category: string;
  occasion: string;
  style: string;
  hardware: string;
  notes: string;
}

/** One planned option. Every field is a short phrase of visual language. */
export interface DesignSpec {
  /** A short name for the option, e.g. "Off-shoulder mermaid gown". */
  name: string;
  /** Construction: silhouette, neckline, sleeves, length (or shape for products). */
  garment: string;
  /** The one or two details that make this option its own. */
  details: string;
  /** Finishing: accessories, hair, shoes (or styling props for products). */
  styling: string;
  /** Pose (outfits) or camera angle (products). */
  pose: string;
  /** Background and light. */
  setting: string;
}

export type ReferenceRole = "none" | "library" | "inspiration";

export const FABRIC_FIDELITY_BLOCK =
  "The uploaded photo shows the exact fabric this design must be made from. Reproduce its colours, motif shapes, pattern repeat and texture faithfully across the whole design: do not recolour, simplify, invert or replace the print, do not invent a different fabric, and keep the pattern at a realistic garment scale, following seams and curves naturally.";

export const AVOID_BLOCK =
  "Avoid: distorted hands, feet or faces, extra fingers or limbs, warped or melted pattern, blurry or low-detail fabric, text, logos, watermarks, a second person, cropped head or feet, and the fabric shown only as a flat swatch in the background.";

/* ---------- Style and occasion language ---------- */

/* What each style word means visually, as garment language. */
export const STYLE_LANGUAGE: Record<DesignKind, Record<string, string>> = {
  outfits: {
    Elegant:
      "refined and graceful: fluid drape, clean finishing, a defined waist and understated jewellery",
    "Modern minimal":
      "clean architectural lines, an uncluttered silhouette, neat tailoring and restrained details",
    "Bold & dramatic":
      "a statement silhouette with exaggerated volume, dramatic sleeves or tiers and editorial confidence",
    Romantic:
      "soft and feminine: gentle gathers, flowing movement, delicate necklines and light details",
    Traditional:
      "classic West African tailoring: structured, modest proportions and a rich celebratory finish, the print worn with pride",
  },
  shoes: {
    Sporty: "athletic: cushioned sole, breathable panels, dynamic lines",
    Dress: "polished and formal: sleek lines and a refined finish",
    Casual: "relaxed everyday: comfortable proportions and an easy finish",
    Minimal: "clean and pared back: smooth surfaces and quiet detailing",
    Statement: "bold and eye-catching: a sculptural shape or oversized detail",
  },
  bags: {
    Elegant: "refined and polished: structured shape and graceful proportions",
    Minimal: "clean and pared back: smooth surfaces and minimal hardware",
    Everyday: "practical and easy: roomy, comfortable to carry, durable finish",
    Statement: "bold and eye-catching: a sculptural shape or oversized hardware",
    Vintage: "classic retro character: structured silhouette, frame or kiss-lock closure",
  },
};

export const OCCASION_STYLING: Record<string, string> = {
  Everyday: "easy daytime styling, natural grooming and simple footwear",
  Work: "polished professional styling, neat hair, closed shoes and minimal jewellery",
  Church: "respectful, polished styling with refined accessories and a modest finish",
  Wedding: "celebratory guest styling, a gele or elegant hair, refined accessories",
  Party: "festive styling with statement earrings and heeled sandals",
  "Formal event": "formal polish, refined accessories and elegant heels",
};

/* ---------- Variation grid (fallback planner) ---------- */

/* Silhouettes per outfit category. Each entry is a whole garment shape;
   necklines, sleeves, lengths and details are combined with it below. */
const OUTFIT_SILHOUETTES: Record<string, string[]> = {
  Dress: [
    "an A-line dress",
    "a wrap dress",
    "a fit-and-flare dress",
    "a straight column dress",
    "a mermaid dress",
    "a shirt dress with a self-fabric belt",
    "a peplum dress",
    "a tiered dress",
    "a corset-bodice dress",
    "a kaftan-style dress",
  ],
  "Skirt & blouse": [
    "a peplum blouse with a pencil skirt",
    "a fitted blouse with a tiered maxi skirt",
    "a tailored blouse with an A-line skirt",
    "a kaba-style blouse with a wrapped slit skirt",
    "a corset blouse with a mermaid skirt",
    "a cropped blouse with a high-waist pleated skirt",
  ],
  "Two-piece set": [
    "a tailored top with wide-leg trousers",
    "a blouse with palazzo trousers",
    "a cropped jacket top with a pencil skirt",
    "a relaxed shirt with straight trousers",
    "a bustier top with a flared midi skirt",
    "a boxy top with cigarette trousers",
  ],
  "Casual wear": [
    "a relaxed shirt dress",
    "an easy shirt with comfortable trousers",
    "a gathered sundress",
    "a relaxed jumpsuit",
    "a boxy tee-style top with a midi skirt",
    "a loose kaftan top with shorts",
  ],
  "Occasion gown": [
    "a fitted floor-length gown",
    "a gown with a flowing train",
    "a mermaid gown",
    "a ballgown",
    "a corset-bodice gown with a high slit",
    "a draped Grecian-style gown",
  ],
  Jumpsuit: [
    "a tailored wide-leg jumpsuit",
    "a wrap-top jumpsuit with tapered legs",
    "a jumpsuit with a self-fabric waist tie",
    "a palazzo jumpsuit",
    "a utility jumpsuit with patch pockets",
    "a halter jumpsuit",
  ],
  "Men's two-piece": [
    "a short-sleeve shirt with straight trousers",
    "a senator-style tunic with trousers",
    "a structured shirt with tapered trousers",
    "a camp-collar shirt with wide-leg trousers",
    "a longline shirt with slim trousers",
    "a bomber-style top with matching trousers",
  ],
  "Men's shirt & trousers": [
    "a button-up shirt with tailored trousers",
    "a mandarin-collar shirt with straight trousers",
    "an overshirt with pleated trousers",
    "a fitted shirt with slim trousers",
    "a Cuban-collar shirt with relaxed trousers",
    "a longline shirt with tapered trousers",
  ],
  "Men's traditional set": [
    "an agbada-inspired wide-sleeve robe over a tunic and trousers",
    "a long buba tunic with sokoto trousers",
    "a grand boubou over a matching inner set",
    "a tailored kaftan tunic with trousers",
    "a smock-inspired tunic with trousers",
    "a senator-style long tunic with a side placket",
  ],
};

const WOMENS_NECKLINES = [
  "a scoop neckline",
  "a V-neckline",
  "a sweetheart neckline",
  "a high neckline",
  "an off-shoulder neckline",
  "a square neckline",
  "a one-shoulder neckline",
  "a halter neckline",
  "a boat neckline",
];
const WOMENS_SLEEVES = [
  "short puff sleeves",
  "bishop sleeves",
  "sleeveless",
  "three-quarter sleeves",
  "flutter sleeves",
  "long fitted sleeves",
  "dramatic balloon sleeves",
  "cap sleeves",
];
const WOMENS_LENGTHS = ["knee length", "midi length", "ankle length", "floor length"];
const WOMENS_DETAILS = [
  "a sculpted peplum at the waist",
  "a thigh-high slit",
  "ruched panels at the bodice",
  "pleats that open as she moves",
  "a contrast piping trim in a colour taken from the print",
  "an asymmetric hemline",
  "a self-fabric bow at the waist",
  "layered ruffle tiers",
  "a structured corset-style bodice",
  "a dramatic cape-style overlay",
];

const MENS_COLLARS = [
  "a mandarin collar",
  "a classic point collar",
  "a Cuban collar",
  "a round collarless neck",
  "a band collar with a short placket",
];
const MENS_SLEEVES = [
  "short sleeves",
  "long sleeves with neat cuffs",
  "rolled three-quarter sleeves",
];
const MENS_FITS = ["a tailored fit", "a relaxed fit", "a slim fit", "a longline fit"];
const MENS_DETAILS = [
  "a contrast placket in a colour taken from the print",
  "embroidered trim at the neckline",
  "a chest pocket with a clean flap",
  "side slits at the hem",
  "the print placed on the shirt with plain trousers in a matching colour",
  "piped seams",
];

const PRODUCT_SHAPES: Record<string, string[]> = {
  Sneaker: [
    "a low-top lace-up sneaker with a flat sole",
    "a chunky-sole sneaker with layered panels",
    "a sleek minimal sneaker with a slim profile",
    "a high-top sneaker with a padded ankle collar",
    "a slip-on sneaker with elastic gores",
  ],
  Casual: [
    "a casual lace-up shoe with a rounded toe",
    "a slip-on casual shoe with a cushioned sole",
    "an espadrille-style shoe with a braided sole",
    "a boat shoe with side lacing",
  ],
  Boot: [
    "an ankle boot with neat lacing",
    "a Chelsea boot with elastic side panels",
    "a lace-up boot with a chunky tread sole",
    "a heeled ankle boot with a pointed toe",
    "a knee-high boot with a slim heel",
  ],
  Heels: [
    "a high-heel pump with a pointed toe",
    "a strappy stiletto sandal",
    "a block-heel shoe with an ankle strap",
    "a heeled mule with a sculpted heel",
    "a slingback kitten heel",
  ],
  Derby: [
    "a classic derby with open lacing",
    "a brogue derby with perforated detailing",
    "a chunky-sole derby",
    "a wholecut-style derby with clean panels",
  ],
  Loafer: [
    "an apron-toe loafer",
    "a penny loafer",
    "a chunky-sole loafer",
    "a soft unstructured loafer",
    "a horsebit-style loafer",
  ],
  Sandal: [
    "a flat sandal with wide straps",
    "a strappy sandal with a low block heel",
    "a single-strap slide",
    "a gladiator sandal with fine straps",
    "a cross-strap platform sandal",
  ],
  Tote: [
    "a roomy tote with double handles and a structured base",
    "a soft shopper tote with long straps",
    "an east-west tote with a slim profile",
    "an oversized slouchy tote",
  ],
  "Top-handle": [
    "a structured top-handle bag with a flap",
    "a rounded lady-like top-handle bag",
    "a boxy top-handle bag with sharp lines",
    "a trapeze-shaped top-handle bag",
  ],
  Crossbody: [
    "a compact flap crossbody",
    "a camera-style zip crossbody",
    "a saddle-shaped crossbody",
    "a phone-pouch crossbody",
  ],
  Clutch: [
    "a slim envelope clutch",
    "a boxy minaudière",
    "a soft gathered pouch clutch",
    "an oversized folded day clutch",
  ],
  "Shoulder bag": [
    "a classic flap shoulder bag",
    "a crescent hobo",
    "a baguette with a short strap",
    "a structured chain-strap shoulder bag",
  ],
  Backpack: [
    "a compact flap-top backpack",
    "a sleek zip-top backpack",
    "a drawstring backpack with a buckled flap",
    "a structured mini backpack",
  ],
};
const PRODUCT_DETAILS = [
  "contrast stitching in a colour taken from the print",
  "a smooth leather trim framing the fabric panels",
  "a sculpted sole edge in a solid colour from the print",
  "the print placed on the main panels with solid accents",
  "a quilted panel",
  "a braided trim",
  "piped edges",
];

const WOMENS_POSES = [
  "standing facing the camera, weight on one hip, one hand resting lightly at the waist",
  "a three-quarter turn, looking back over the shoulder",
  "mid-stride walking towards the camera so the garment moves",
  "standing tall with arms relaxed, a slight turn of the shoulders",
];
const MENS_POSES = [
  "standing facing the camera, hands relaxed at his sides",
  "a three-quarter turn, one hand in a trouser pocket",
  "mid-stride walking towards the camera",
  "standing tall, adjusting a cuff",
];
const PRODUCT_ANGLES = [
  "a three-quarter front view",
  "a side profile view",
  "a slightly elevated three-quarter view",
  "a front view with a gentle tilt",
];
const OUTFIT_SETTINGS = [
  "a plain warm-grey studio backdrop with soft diffused light",
  "a sunlit terracotta plaster wall with soft late-afternoon light",
  "a minimal off-white gallery space with even daylight",
  "a softly blurred garden courtyard with gentle natural light",
];
const PRODUCT_SETTINGS = [
  "a plain warm-grey studio surface with a soft shadow",
  "a warm sandstone plinth in soft daylight",
  "a clean off-white background with gentle reflections",
  "a soft linen surface in natural window light",
];

const ACCESSORIES = [
  "gold hoop earrings",
  "a slim clutch",
  "a statement necklace",
  "a matching headwrap",
  "minimal stud earrings and a bangle",
  "a beaded bracelet",
];

export type Rng = () => number;

/** Fisher-Yates over a copy. */
function shuffled<T>(items: readonly T[], rng: Rng): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

function at<T>(items: readonly T[], i: number): T {
  return items[i % items.length]!;
}

export function isMenswear(prefs: Pick<DesignPreferences, "kind" | "category">) {
  return prefs.kind === "outfits" && prefs.category.toLowerCase().startsWith("men");
}

function occasionLine(occasion: string) {
  return OCCASION_STYLING[occasion] ?? `styled for ${occasion.toLowerCase()}`;
}

function capitalise(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Distinct options from shuffled axes. Each option takes a different
 * silhouette, neckline, sleeve, length, detail, pose and setting, and a new
 * shuffle on every call means two generations rarely repeat.
 */
export function variationGrid(
  prefs: DesignPreferences,
  count: number,
  rng: Rng = Math.random,
): DesignSpec[] {
  const occasion = occasionLine(prefs.occasion);
  if (prefs.kind === "outfits") {
    const shapes = shuffled(
      OUTFIT_SILHOUETTES[prefs.category] ?? [`a ${prefs.category.toLowerCase()}`],
      rng,
    );
    if (isMenswear(prefs)) {
      const collars = shuffled(MENS_COLLARS, rng);
      const sleeves = shuffled(MENS_SLEEVES, rng);
      const fits = shuffled(MENS_FITS, rng);
      const details = shuffled(MENS_DETAILS, rng);
      const poses = shuffled(MENS_POSES, rng);
      const settings = shuffled(OUTFIT_SETTINGS, rng);
      return Array.from({ length: count }, (_, i) => ({
        name: capitalise(at(shapes, i).replace(/^an? /, "")),
        garment: `${at(shapes, i)}, with ${at(collars, i)}, ${at(sleeves, i)} and ${at(fits, i)}`,
        details: at(details, i),
        styling: `${occasion}, polished leather shoes`,
        pose: at(poses, i),
        setting: at(settings, i),
      }));
    }
    const necklines = shuffled(WOMENS_NECKLINES, rng);
    const sleeves = shuffled(WOMENS_SLEEVES, rng);
    const lengths = shuffled(WOMENS_LENGTHS, rng);
    const details = shuffled(WOMENS_DETAILS, rng);
    const poses = shuffled(WOMENS_POSES, rng);
    const settings = shuffled(OUTFIT_SETTINGS, rng);
    const accessories = shuffled(ACCESSORIES, rng);
    return Array.from({ length: count }, (_, i) => {
      const sleeve = at(sleeves, i);
      return {
        name: capitalise(at(shapes, i).replace(/^an? /, "")),
        garment: `${at(shapes, i)} with ${at(necklines, i)}, ${sleeve === "sleeveless" ? "sleeveless" : sleeve}, ${at(lengths, i)}`,
        details: at(details, i),
        styling: `${occasion}, ${at(accessories, i)}`,
        pose: at(poses, i),
        setting: at(settings, i),
      };
    });
  }
  const shapes = shuffled(
    PRODUCT_SHAPES[prefs.category] ?? [`a ${prefs.category.toLowerCase()}`],
    rng,
  );
  const details = shuffled(PRODUCT_DETAILS, rng);
  const angles = shuffled(PRODUCT_ANGLES, rng);
  const settings = shuffled(PRODUCT_SETTINGS, rng);
  return Array.from({ length: count }, (_, i) => ({
    name: capitalise(at(shapes, i).replace(/^an? /, "")),
    garment: at(shapes, i),
    details: at(details, i),
    styling: `made for ${prefs.occasion.toLowerCase() || "everyday"}`,
    pose: at(angles, i),
    setting: at(settings, i),
  }));
}

/* ---------- Rendering ---------- */

function hardwareLine(prefs: DesignPreferences) {
  return prefs.hardware === "None"
    ? "no visible metal hardware"
    : `${prefs.hardware.toLowerCase()} metal hardware where the design needs it (closure, eyelets, buckle or strap fittings)`;
}

function modelLine(prefs: DesignPreferences) {
  return isMenswear(prefs)
    ? "one adult Black West African man model"
    : "one adult Black West African woman model";
}

function productNoun(prefs: DesignPreferences) {
  return prefs.kind === "shoes" ? "shoe" : "handbag";
}

export interface RenderInput {
  prefs: DesignPreferences;
  spec: DesignSpec;
  /** What the planner saw in the fabric photo, if it ran. */
  fabric?: string | null;
  reference: ReferenceRole;
  /** "chat" for Nano Banana-style models, "images" for the Images API. */
  api: "chat" | "images";
}

function referenceSentence(role: ReferenceRole, api: "chat" | "images") {
  if (role === "none") return "";
  const which = api === "chat" ? "The second image" : "The second reference image";
  const source =
    role === "inspiration" ? "is the customer's inspiration photo" : "is a style reference";
  return `${which} ${source}: borrow only its silhouette, cut and construction ideas. Ignore its colours, print, fabric, person, pose and background entirely; the garment must be made from the first image's fabric.`;
}

/** The image prompt for one option, written for the model's API. */
export function renderDesignPrompt(input: RenderInput): string {
  const { prefs, spec, fabric, reference, api } = input;
  const style = STYLE_LANGUAGE[prefs.kind][prefs.style] ?? prefs.style.toLowerCase();
  const notes = prefs.notes.trim();
  const isOutfit = prefs.kind === "outfits";
  const fabricWords = fabric ? ` (${fabric})` : "";
  const fabricRole =
    api === "chat"
      ? `The first image is the customer's own ${isOutfit ? "fabric" : "material"}${fabricWords}.`
      : `The first reference image is the customer's own ${isOutfit ? "fabric" : "material"}${fabricWords}.`;
  const mustKeep = `Make the whole ${isOutfit ? "outfit" : productNoun(prefs)} from it and keep it exactly as it is: same colours, motif shapes, pattern repeat and texture, at a realistic scale that follows seams and curves. Do not recolour, simplify or replace the print.`;
  const requestLine = notes
    ? ` The customer asked for: ${notes}. This must be clearly visible in the design.`
    : "";
  const refLine = referenceSentence(reference, api);

  if (isOutfit) {
    const subject = `${modelLine(prefs)} wearing ${spec.garment}, with ${spec.details}`;
    const photo = `Full-body vertical photograph, head to toe with shoes in frame, eye-level camera, ${spec.setting}, sharp focus, true colours, photorealistic editorial fashion photography.`;
    if (api === "chat")
      return [
        `Create a photorealistic fashion design photo of a made-to-order ${prefs.category.toLowerCase()} called "${spec.name}".`,
        fabricRole,
        mustKeep,
        refLine,
        `Show ${subject}.${requestLine}`,
        `Style direction: ${style}. Styling: ${spec.styling}. Pose: ${spec.pose}.`,
        photo,
        AVOID_BLOCK,
      ]
        .filter(Boolean)
        .join(" ");
    return [
      `${capitalise(subject)}.${requestLine}`,
      fabricRole,
      mustKeep,
      refLine,
      `${capitalise(style)}. ${capitalise(spec.styling)}. Pose: ${spec.pose}.`,
      photo,
      AVOID_BLOCK,
    ]
      .filter(Boolean)
      .join(" ");
  }

  const noun = productNoun(prefs);
  const subject = `a single ${prefs.category.toLowerCase()} ${noun}: ${spec.garment}, with ${spec.details} and ${hardwareLine(prefs)}, realistic seams and construction`;
  const photo = `Studio product photograph, ${spec.pose}, the whole ${noun} in frame and sharply detailed, ${spec.setting}, true colours, photorealistic.`;
  const only = `No person, no clothing, no second ${noun}.`;
  if (api === "chat")
    return [
      `Create a photorealistic product design photo of a made-to-order ${noun} called "${spec.name}".`,
      fabricRole,
      mustKeep,
      refLine,
      `Show ${subject}.${requestLine}`,
      `Style direction: ${style}. ${capitalise(spec.styling)}.`,
      photo,
      AVOID_BLOCK,
      only,
    ]
      .filter(Boolean)
      .join(" ");
  return [
    `${capitalise(subject)}.${requestLine}`,
    fabricRole,
    mustKeep,
    refLine,
    `${capitalise(style)}. ${capitalise(spec.styling)}.`,
    photo,
    AVOID_BLOCK,
    only,
  ]
    .filter(Boolean)
    .join(" ");
}
