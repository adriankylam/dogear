// Shopping lists: reading "2 onions" or "500g mince", adding up the same item, sorting by
// supermarket aisle, and links to Woolworths and Coles. Shared by the browser (/list/, the
// app) and the Worker (recipes from Mealie, sync), so it has no DOM and no imports.
//
// The stores have no public API for putting things in a basket, so a store button is a plain
// link: to the product you picked for that item, or else to the store's search for it.

const FRACTIONS = { '½': 0.5, '¼': 0.25, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3, '⅛': 0.125 };

// Units we add up, by family; amounts are kept in the family's base unit (g, ml, or count).
const UNITS = [
  { re: /^(kg|kgs|kilos?|kilograms?)$/i, unit: 'g', mul: 1000 },
  { re: /^(g|gm|gms|grams?)$/i, unit: 'g', mul: 1 },
  { re: /^(l|lt|litres?|liters?)$/i, unit: 'ml', mul: 1000 },
  { re: /^(ml|millilitres?|milliliters?)$/i, unit: 'ml', mul: 1 },
  { re: /^(cups?)$/i, unit: 'cup', mul: 1 },
  { re: /^(tbsp|tablespoons?|tbs)$/i, unit: 'tbsp', mul: 1 },
  { re: /^(tsp|teaspoons?)$/i, unit: 'tsp', mul: 1 },
  { re: /^(packs?|packets?|pkts?)$/i, unit: 'pack', mul: 1 },
  { re: /^(cans?|tins?)$/i, unit: 'can', mul: 1 },
  { re: /^(bunch|bunches)$/i, unit: 'bunch', mul: 1 },
  { re: /^(bottles?)$/i, unit: 'bottle', mul: 1 },
  { re: /^(jars?)$/i, unit: 'jar', mul: 1 },
  { re: /^(bags?)$/i, unit: 'bag', mul: 1 },
  { re: /^(dozen)$/i, unit: 'dozen', mul: 1 },
];
const PLURAL = { pack: 'packs', can: 'cans', bunch: 'bunches', bottle: 'bottles', jar: 'jars', bag: 'bags', cup: 'cups', dozen: 'dozen', tbsp: 'tbsp', tsp: 'tsp' };

function num(s) {
  if (s == null) return null;
  s = String(s).trim();
  if (FRACTIONS[s] != null) return FRACTIONS[s];
  let m = /^(\d+)\s*([½¼¾⅓⅔⅛])$/.exec(s);
  if (m) return Number(m[1]) + FRACTIONS[m[2]];
  m = /^(\d+)\/(\d+)$/.exec(s);
  if (m) return Number(m[2]) ? Number(m[1]) / Number(m[2]) : null;
  const n = Number(s.replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

const QTY = String.raw`(\d+\s*[½¼¾⅓⅔⅛]|\d+\/\d+|\d+(?:[.,]\d+)?|[½¼¾⅓⅔⅛])`;
const LEAD = new RegExp(`^${QTY}\\s*([a-zA-Z]+\\b)?\\s*(?:x\\s+|×\\s*|of\\s+)?(.+)$`);
const TRAIL = new RegExp(`^(.+?)\\s*(?:x|×)\\s*${QTY}$`, 'i');

// "2 onions" -> { qty: 2, unit: null, name: 'onions' }; "1.5kg potatoes" -> { qty: 1500, unit: 'g', ... }.
// Text with no amount -> { qty: null, unit: null, name }.
export function parseItem(text) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim().replace(/^(\d\S*)\s*[x×]\s+/i, '$1 ');
  let m = TRAIL.exec(raw);
  if (m && num(m[2]) != null) return { qty: num(m[2]), unit: null, name: m[1].trim() };
  m = LEAD.exec(raw);
  if (m) {
    const q = num(m[1]);
    const word = m[2] || '';
    const u = word && UNITS.find((x) => x.re.test(word));
    if (q != null && u) return { qty: q * u.mul, unit: u.unit, name: m[3].trim() };
    if (q != null) return { qty: q, unit: null, name: `${word ? `${word} ` : ''}${m[3]}`.trim() };
  }
  return { qty: null, unit: null, name: raw };
}

// What two items must share to be added up: "Onions", "onion" and "brown onions " differ only
// in the first two.
export function itemKey(name) {
  let s = String(name || '').toLowerCase().replace(/\(.*?\)/g, ' ').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  s = s.split(' ').map((w) => (w.length > 3 && /(ches|shes|sses|xes|oes)$/.test(w) ? w.slice(0, -2)
    : w.length > 3 && /ies$/.test(w) ? `${w.slice(0, -3)}y`
      : w.length > 2 && /[^s]s$/.test(w) ? w.slice(0, -1) : w)).join(' ');
  return s;
}

function round(n) { return Math.round(n * 100) / 100; }

function fmtAmount(qty, unit) {
  if (qty == null) return '';
  if (unit === 'g') return qty >= 1000 ? `${round(qty / 1000)}kg` : `${round(qty)}g`;
  if (unit === 'ml') return qty >= 1000 ? `${round(qty / 1000)}L` : `${round(qty)}ml`;
  if (unit) return `${round(qty)} ${qty > 1 ? PLURAL[unit] || unit : unit}`;
  return String(round(qty));
}

export function formatItem({ qty, unit, name }) {
  const a = fmtAmount(qty, unit);
  return a ? `${a} ${name}` : name;
}

// Adds `adding` onto `existing` when they're the same thing in compatible amounts:
// "2 onions" + "1 onion" -> "3 onions"; "500g mince" + "1kg mince" -> "1.5kg mince";
// "Milk" + "Milk" -> "Milk" (already there). Returns the new text, or null when they differ.
export function mergeText(existing, adding) {
  const a = parseItem(existing);
  const b = parseItem(adding);
  if (!a.name || itemKey(a.name) !== itemKey(b.name)) return null;
  if (b.qty == null) return existing;
  if (a.qty == null) return adding;
  if (a.unit !== b.unit) return null;
  return formatItem({ qty: a.qty + b.qty, unit: a.unit, name: b.qty > a.qty ? b.name : a.name });
}

// Aisles in the order most Australian supermarkets lay them out, with the words that put an
// item there. `heads` are section titles in a list that mean the same aisle ("Fridge").
export const AISLES = [
  { id: 'fruitveg', name: 'Fruit and veg', heads: ['fruit', 'veg', 'produce'], words: 'apple, banana, orange, mandarin, lemon, lime, grape, berry, strawberry, blueberry, raspberry, pear, peach, plum, nectarine, mango, pineapple, melon, watermelon, kiwi, avocado, tomato, potato, sweet potato, onion, shallot, spring onion, garlic, ginger, carrot, celery, broccoli, broccolini, cauliflower, cabbage, lettuce, cos, iceberg, spinach, kale, rocket, salad, cucumber, zucchini, capsicum, chilli, eggplant, pumpkin, mushroom, corn, bean, snow pea, pea, asparagus, beetroot, leek, fennel, herb, parsley, coriander, basil, mint, thyme, rosemary, dill, chive, bok choy, choy, sprout, radish, turnip, parsnip' },
  { id: 'bakery', name: 'Bakery', heads: ['bakery', 'bread'], words: 'bread, loaf, roll, bun, wrap, tortilla, pita, naan, baguette, croissant, muffin, crumpet, bagel, sourdough, scroll' },
  { id: 'meat', name: 'Meat and seafood', heads: ['meat', 'seafood', 'butcher', 'fish'], words: 'beef, steak, mince, chicken, thigh, breast, drumstick, wing, lamb, chop, pork, sausage, bacon, ham, turkey, veal, fish, salmon, tuna, barramundi, prawn, shrimp, mussel, calamari, squid, fillet, rib, roast, schnitzel' },
  { id: 'deli', name: 'Deli', heads: ['deli'], words: 'salami, prosciutto, chorizo, olive, hummus, dip, antipasto, pastrami' },
  { id: 'dairy', name: 'Dairy, eggs and fridge', heads: ['dairy', 'fridge', 'egg', 'chilled'], words: 'milk, cheese, cheddar, parmesan, mozzarella, feta, haloumi, ricotta, butter, yoghurt, yogurt, cream, sour cream, egg, custard, margarine, tofu, fresh pasta, gnocchi, juice' },
  { id: 'frozen', name: 'Frozen', heads: ['frozen', 'freezer'], words: 'frozen, ice cream, icecream, ice block, pizza, chip, fries, frozen pea, frozen berry' },
  { id: 'pantry', name: 'Pantry', heads: ['pantry', 'grocery', 'groceries', 'cupboard', 'baking'], words: 'pasta, spaghetti, penne, noodle, rice, flour, sugar, salt, pepper, oil, olive oil, vinegar, sauce, soy sauce, stock, tin, tomato, tinned tomato, bean, lentil, chickpea, cereal, oat, muesli, honey, jam, peanut butter, vegemite, spread, spice, cumin, paprika, curry paste, coconut milk, baking powder, yeast, cocoa, chocolate, biscuit, cracker, nut, almond, walnut, cashew, seed, raisin, sultana, tea, coffee, mayonnaise, mustard, ketchup, tomato sauce, breadcrumb, couscous, quinoa' },
  { id: 'snacks', name: 'Snacks and drinks', heads: ['snack', 'drink', 'beverage'], words: 'chip, crisp, popcorn, lolly, lollies, chocolate bar, soft drink, soda, water, sparkling, mineral water, cordial, beer, wine, kombucha' },
  { id: 'household', name: 'Household', heads: ['household', 'cleaning', 'laundry'], words: 'toilet paper, paper towel, tissue, dishwashing, detergent, dishwasher tablet, laundry, washing powder, bleach, spray, sponge, bin bag, garbage bag, cling wrap, foil, baking paper, zip bag, battery, light globe' },
  { id: 'health', name: 'Health and beauty', heads: ['health', 'beauty', 'personal', 'pharmacy'], words: 'shampoo, conditioner, soap, body wash, toothpaste, toothbrush, floss, deodorant, razor, sunscreen, moisturiser, panadol, paracetamol, ibuprofen, vitamin, bandaid, tampon, pad' },
  { id: 'baby', name: 'Baby and pets', heads: ['baby', 'pet'], words: 'nappy, nappies, wipe, formula, baby food, dog food, cat food, kitty litter, pet' },
];
export const OTHER = { id: 'other', name: 'Other', heads: [], words: '' };

const WORDS = (() => {
  const out = [];
  for (const a of AISLES) for (const w of a.words.split(/\s*,\s*/)) if (w) out.push([itemKey(w), a]);
  // Longer phrases first ("tomato sauce" before "tomato", "frozen pea" before "pea").
  return out.sort((x, y) => y[0].length - x[0].length);
})();

// Which aisle an item is in; OTHER when unsure. Matches whole words of the item's name.
export function aisleOf(text) {
  const name = ` ${itemKey(parseItem(text).name)} `;
  for (const [w, a] of WORDS) if (name.includes(` ${w} `)) return a;
  return OTHER;
}

// Which aisle a list's section heading stands for, or null ("Fridge" -> dairy).
export function aisleOfHeading(text) {
  const t = String(text || '').toLowerCase();
  return AISLES.find((a) => a.heads.some((h) => t.includes(h))) || null;
}

// Where a new item goes in a list of blocks: after the last item under the heading for its
// aisle, if the list has one. Returns a block id to add after, or '' for "the end".
export function placeFor(blocks, text) {
  const aisle = aisleOf(text);
  if (aisle === OTHER) return '';
  let inSection = false;
  let last = '';
  for (const b of blocks) {
    if (/^h[123]$/.test(b.type)) {
      if (inSection) break;
      inSection = aisleOfHeading(plainText(b.text)) === aisle;
      if (inSection) last = b.id;
    } else if (inSection && b.type === 'todo') last = b.id;
  }
  return last;
}

export function plainText(html) {
  return String(html || '').replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
}

// ---------- Stores ----------
export const STORES = {
  woolworths: {
    name: 'Woolworths', short: 'W',
    search: (q) => `https://www.woolworths.com.au/shop/search/products?searchTerm=${encodeURIComponent(q)}`,
    product: /^https:\/\/(www\.)?woolworths\.com\.au\/shop\/productdetails\/\d+(\/[^\s?#]*)?$/,
  },
  coles: {
    name: 'Coles', short: 'C',
    search: (q) => `https://www.coles.com.au/search/products?q=${encodeURIComponent(q)}`,
    product: /^https:\/\/(www\.)?coles\.com\.au\/product\/[a-z0-9-]+-\d+$/,
  },
};

// What to search the store for: the name without amounts or notes in brackets.
export function searchTerm(text) {
  return parseItem(plainText(text)).name.replace(/\(.*?\)/g, ' ').replace(/,.*$/, '').replace(/\s+/g, ' ').trim();
}

// A product page link someone pasted, tidied (no tracking query), or null if it isn't one.
export function cleanProductUrl(store, url) {
  const s = STORES[store];
  if (!s) return null;
  let u;
  try { u = new URL(String(url).trim()); } catch { return null; }
  const clean = `https://${u.hostname.toLowerCase()}${u.pathname.replace(/\/$/, '')}`;
  return s.product.test(clean) ? clean : null;
}

// The link for one item at one store: the product picked for it before, else a search.
export function storeLink(store, text, products = {}) {
  const k = itemKey(searchTerm(text));
  const picked = products[k] && products[k][store];
  return picked || STORES[store].search(searchTerm(text));
}

// The items still to buy, as plain text for pasting into a store's assistant or list.
export function listAsText(blocks, { grouped = false, title = '' } = {}) {
  const left = blocks.filter((b) => b.type === 'todo' && !b.checked).map((b) => plainText(b.text).trim()).filter(Boolean);
  if (!grouped) return [title, ...left.map((t) => `- ${t}`)].filter(Boolean).join('\n');
  const groups = new Map();
  for (const t of left) {
    const a = aisleOf(t);
    if (!groups.has(a)) groups.set(a, []);
    groups.get(a).push(t);
  }
  const order = [...AISLES, OTHER].filter((a) => groups.has(a));
  return [title, ...order.map((a) => `${a.name}\n${groups.get(a).map((t) => `- ${t}`).join('\n')}`)].filter(Boolean).join('\n\n');
}

// Mealie ingredient -> one line of text ("2 tbsp olive oil").
export function ingredientText(ing, scale = 1) {
  if (!ing || typeof ing !== 'object') return '';
  const food = ing.food && ing.food.name;
  const unit = ing.unit && (ing.unit.abbreviation || ing.unit.name);
  if (food) {
    const q = Number(ing.quantity) ? round(Number(ing.quantity) * scale) : null;
    const t = [q, unit, food].filter((x) => x != null && x !== '').join(' ');
    return t.trim();
  }
  const text = String(ing.display || ing.originalText || ing.note || '').trim();
  if (!text || scale === 1) return text;
  const p = parseItem(text);
  return p.qty != null ? formatItem({ ...p, qty: p.qty * scale }) : text;
}
