/**
 * Search step B: price comparison (window.mgxCompare). Port of tryscent.co's assets/pm-compare.js for magyxco.nl,
 * then magyx.pl (Polish fallbacks, PLN; the index sends rp only on PLN requests).
 * There is no shop price feed here: the only other price is the designer perfume's retail price from
 * custom.original_retail_price (index field rp). Rendered into [data-mgx-search-compare] by sections/mgx-search.liquid
 * + assets/mgx-search.js (step A: picking a designer perfume row opens this).
 *
 * Index fields used (templates/collection.mgx-search-index.liquid): id, url, title, image, inspiration, tags, g,
 * rp (designer price, formatted like the product page, "" = none or not a PLN request), di (designer bottle image),
 * v ([[variant id, variant title, price in cents, available], ...], only filled when rp is).
 *
 * The designer price counts as a 100 ml bottle, the store's own convention (magyxco.nl's finder reference line
 * "100 ml / Eau de Parfum"). Our row shows the 100 ml bottle (the theme opens products on it),
 * else 50 ml, else the smallest size. The saving is only shown when our row is the 100 ml bottle.
 *
 * API:
 *   perfumes(items)                designer perfumes with a price: [{ kind: 'perfume', name, house, g, ids }], built
 *                                  once per items array; ids = our scents made after it, available ones first.
 *   find(items, query, limit)      perfume rows for the query (mgxSearchCore.parseQuery result or text), best first.
 *   show(el, { perfume, items })   renders step B; returns Promise<bool> (true = at least one row).
 *   clear(el)                      empties + hides el.
 *   texts(), genderHtml(g)         shared with mgx-search.js (group label and gender pill of the perfume rows).
 *   houseOf(tags)                  shared with mgx-search-core.js (misspelled brands).
 *   _test                          pure helpers for the offline self-check.
 * Texts: [data-mgx-cmp-text="<key>"] in #MgxSearch (locale strings mgx_search.compare.*), Polish fallbacks below.
 * Events: 'mgx:compare:back' (bubbles) on el from the back button. Safe to load twice.
 */
(() => {
  if (window.mgxCompare) return;

  const FALLBACK = {
    group: 'Nasze zapachy',
    title: 'Porównanie cen',
    back: 'Wróć do wyszukiwania',
    shop: 'MAGYX',
    ours: 'Nasza cena',
    oursName: 'MAGYX Nr {number}',
    designer: 'Perfumy markowe',
    per100: '{price} za 100 ml',
    save: 'Oszczędzasz {amount} ({percent}%)',
    viewProduct: 'Zobacz produkt',
    soldOut: 'Wyprzedane',
    man: 'Męskie',
    woman: 'Damskie',
    unisex: 'Unisex',
  };
  const DESIGNER_ML = 100;
  const GENDERS = ['man', 'woman', 'unisex'];

  // Houses as the store tags them; a product's house = its first tag on this list. Keys are folded, values the
  // name shown. Tags that are not a house ("Creed Aventus", "Born in Roma") simply give no house.
  const HOUSE_LIST = [
    'Giorgio Armani', 'Emporio Armani', 'Armani', 'Dior', 'Christian Dior', 'Tom Ford', 'Paco Rabanne', 'Rabanne',
    'Chanel', 'Yves Saint Laurent', 'YSL', 'Saint Laurent', 'Jean Paul Gaultier', 'Carolina Herrera', 'Mugler',
    'Thierry Mugler', 'Valentino', 'Lancôme', 'Maison Francis Kurkdjian', 'Versace', 'Louis Vuitton', 'Dolce & Gabbana',
    'Creed', 'Byredo', 'JOOP!', 'Hermès', 'Prada', 'Le Labo', 'Xerjoff', 'Escentric Molecules', 'Tiziana Terenzi',
    'Narciso Rodriguez', 'Hugo Boss', 'Calvin Klein', 'Viktor & Rolf', 'Kilian', 'By Kilian', 'Gucci', 'Givenchy',
    'Guerlain', 'Bvlgari', 'Burberry', 'Montblanc', 'Azzaro', 'Marc Jacobs', 'Parfums de Marly', 'Initio', 'Amouage',
    'Maison Margiela', 'Kayali', 'Diptyque', 'Jo Malone', 'Nishane',
  ];
  const HOUSE_SHOWN = { YSL: 'Yves Saint Laurent', 'Saint Laurent': 'Yves Saint Laurent', 'Thierry Mugler': 'Mugler', Rabanne: 'Paco Rabanne', 'Christian Dior': 'Dior', 'By Kilian': 'Kilian' };
  // Other ways a perfume name already carries its house ("JPG Le Male", "LV Ombre Nomade"), folded.
  const HOUSE_ALIASES = {
    'Yves Saint Laurent': ['ysl', 'saint laurent'],
    'Jean Paul Gaultier': ['jpg', 'gaultier'],
    'Louis Vuitton': ['lv'],
    'Giorgio Armani': ['armani'],
    'Emporio Armani': ['armani'],
    'Paco Rabanne': ['rabanne'],
    'Dolce & Gabbana': ['dolce gabbana', 'd g'],
    'Maison Francis Kurkdjian': ['mfk', 'kurkdjian'],
    'Carolina Herrera': ['herrera'],
  };

  const core = () => window.mgxSearchCore || null;
  const fold = (value) => {
    const c = core();
    if (c) return c.fold(value);
    return String(value == null ? '' : value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  };
  const fill = (template, values) =>
    String(template == null ? '' : template).replace(/\{(\w+)\}/g, (match, key) => (key in values ? String(values[key]) : match));
  const escapeHtml = (value) =>
    String(value == null ? '' : value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

  const texts = () => {
    const found = {};
    const root = document.getElementById('MgxSearch') || document;
    root.querySelectorAll('[data-mgx-cmp-text]').forEach((node) => {
      const value = node.textContent.trim();
      if (value) found[node.getAttribute('data-mgx-cmp-text')] = value;
    });
    return { ...FALLBACK, ...found };
  };

  // ---------- data ----------
  // Formatted prices ("€285,00", "€1.285,00", "$300.00") -> 285 / 1285 / 300.
  const toNumber = (value) => {
    let text = String(value == null ? '' : value).replace(/[^\d,.]/g, '');
    if (text.includes(',') && text.includes('.')) {
      text = text.lastIndexOf(',') > text.lastIndexOf('.') ? text.replace(/\./g, '').replace(',', '.') : text.replace(/,/g, '');
    } else if (/,\d{1,2}$/.test(text)) {
      text = text.replace(',', '.');
    } else {
      text = text.replace(/,/g, '');
    }
    const number = parseFloat(text);
    return Number.isFinite(number) ? number : 0;
  };

  // Cents in the store's money format (window.pmMoney, assets/pm-base.js), page locale + currency as a fallback.
  const money = (cents) => {
    const value = Math.round(Number(cents) || 0);
    if (typeof window.pmMoney === 'function') {
      try {
        return window.pmMoney(value);
      } catch (e) {}
    }
    const shop = window.Shopify || {};
    const currency = (shop.currency && shop.currency.active) || 'PLN';
    const locale = (document.documentElement && document.documentElement.lang) || shop.locale || 'pl';
    try {
      return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(value / 100);
    } catch (e) {
      return (value / 100).toFixed(2);
    }
  };

  // "30ml", "100ML", "30 ML", "50ml / 24%" -> 30 / 100 / 30 / 50; 0 when the title has no size.
  const parseMl = (title) => {
    const match = String(title || '').match(/(\d+(?:[.,]\d+)?)\s*ml\b/i);
    return match ? Number(match[1].replace(',', '.')) : 0;
  };

  // Our size to show: 100 ml (the store opens products on it), else 50 ml, else the smallest; available ones first
  // within that size, variant order kept between equals. No size in any title: the first available variant.
  const pickVariant = (item) => {
    const variants = (item && Array.isArray(item.v) ? item.v : [])
      .filter((v) => Array.isArray(v) && v[0] != null && Number.isFinite(Number(v[2])))
      .map((v) => ({ id: v[0], title: String(v[1] || ''), ml: parseMl(v[1]), cents: Number(v[2]), available: v[3] !== false }));
    if (!variants.length) return null;
    const sized = variants.filter((v) => v.ml > 0);
    let pool;
    if (!sized.length) pool = variants;
    else if (sized.some((v) => v.ml === 100)) pool = sized.filter((v) => v.ml === 100);
    else if (sized.some((v) => v.ml === 50)) pool = sized.filter((v) => v.ml === 50);
    else {
      const smallest = Math.min(...sized.map((v) => v.ml));
      pool = sized.filter((v) => v.ml === smallest);
    }
    return pool.find((v) => v.available) || pool[0];
  };

  // "Bergamot Ginger Vetiver - Nr. 283" -> "283", "Nr. 040" -> "40", "No. 474W" -> "474W"; '' without a number.
  const scentNumber = (title) => {
    const match = String(title || '').match(/\b(?:Nr|No)\.?\s*0*(\d+[a-z]?)\b/i);
    return match ? match[1].toUpperCase() : '';
  };

  const houseOf = (tags) => {
    const list = Array.isArray(tags) ? tags : [];
    for (let i = 0; i < list.length; i += 1) {
      const tag = String(list[i] || '').trim();
      const hit = HOUSE_LIST.find((house) => fold(house) === fold(tag));
      if (hit) return HOUSE_SHOWN[hit] || hit;
    }
    return '';
  };

  // The name already says the house ("Black Orchid Tom Ford", "JPG Le Male"): show it alone.
  const carriesHouse = (name, house) => {
    if (!house) return true;
    const padded = ` ${fold(name)} `;
    return [fold(house)].concat(HOUSE_ALIASES[house] || []).some((word) => word && padded.includes(` ${word} `));
  };
  // "<house> · <name>" (no em dashes in store copy), or the name alone.
  const fullName = (name, house) => (carriesHouse(name, house) ? name : `${house} · ${name}`);

  // ---------- perfumes (step A rows) ----------
  let cache = null;
  const perfumes = (items) => {
    if (!Array.isArray(items)) return [];
    if (cache && cache.src === items) return cache.list;
    const c = core();
    const byKey = new Map();
    items.forEach((item) => {
      const name = String((item && item.inspiration) || '').trim();
      if (!name || item.id == null || !String(item.rp || '').trim() || !pickVariant(item)) return;
      const key = fold(name);
      if (!key) return;
      let entry = byKey.get(key);
      if (!entry) {
        entry = { kind: 'perfume', name, house: '', g: '', ids: [], soldOut: [], folded: key };
        byKey.set(key, entry);
      }
      if (!entry.house) entry.house = houseOf(item.tags);
      if (!entry.g && GENDERS.includes(item.g)) entry.g = item.g;
      const id = String(item.id);
      if (!entry.ids.includes(id) && !entry.soldOut.includes(id)) (item.available === false ? entry.soldOut : entry.ids).push(id);
    });
    const list = [...byKey.values()];
    list.forEach((entry) => {
      entry.ids = entry.ids.concat(entry.soldOut);
      delete entry.soldOut;
      if (c) {
        entry.hay = c.buildHay(entry.name, entry.house, '');
        entry.houseHay = c.buildHay(entry.house, '', '');
      }
    });
    // Without the matcher (not loaded yet) the haystacks are missing: build again next time.
    if (c) cache = { src: items, list };
    return list;
  };

  // tryscent.co's findPerfumes: name + house through the matcher (folding, word starts, synonyms, so "dior" lists the
  // whole house). Name starts with the query > a word of the name does > house match > the rest; then A-Z.
  let collator = null;
  try {
    collator = new Intl.Collator((document.documentElement && document.documentElement.lang) || 'pl');
  } catch (e) {}
  const byName = (a, b) => (collator ? collator.compare(a, b) : a < b ? -1 : a > b ? 1 : 0);
  const find = (items, rawQuery, limit) => {
    const c = core();
    if (!c) return [];
    const query = rawQuery && Array.isArray(rawQuery.terms) ? rawQuery : c.parseQuery(rawQuery);
    if (!query.terms.length) return [];
    const joined = query.terms.join(' ');
    const wordStarts = (folded) => query.terms.every((term) => ` ${folded}`.includes(` ${term}`));
    const scored = [];
    perfumes(items).forEach((entry) => {
      if (!entry.hay || !c.matches(entry.hay, query)) return;
      let tier = 3;
      if (entry.folded.startsWith(joined)) tier = 0;
      else if (wordStarts(entry.folded)) tier = 1;
      else if (entry.house && c.matches(entry.houseHay, query)) tier = 2;
      scored.push([tier, entry]);
    });
    scored.sort((a, b) => a[0] - b[0] || byName(a[1].name, b[1].name));
    return scored.slice(0, limit > 0 ? limit : 8).map((entry) => entry[1]);
  };

  // ---------- html ----------
  const svg = (body, size = 16) =>
    `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
  const ICON_BACK = svg('<path d="M19 12H5"/><path d="M12 19l-7-7 7-7"/>');
  const ICON_BOTTLE = svg('<path d="M10 3h4v3h-4z"/><path d="M9 6h6l1 3v10a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2V9z"/><path d="M8 13h8"/>', 24);

  const genderHtml = (gender, text) => {
    const t = text || texts();
    return GENDERS.includes(gender) && t[gender]
      ? `<span class="mgx-search__gender mgx-search__gender--${gender}">${escapeHtml(t[gender])}</span>`
      : '';
  };

  const safeUrl = (value) => (/^(\/(?!\/)|https:\/\/)/.test(String(value || '')) ? String(value) : '');
  const imageUrl = (value) => (/^(https:)?\/\//.test(String(value || '')) ? String(value) : '');
  const productHref = (url, variantId) => (url ? `${url}${url.includes('?') ? '&' : '?'}variant=${variantId}` : '');

  // Price block: "100 ml - €27,00" on one line, the price per 100 ml under it.
  const priceHtml = (price, ml, unit) =>
    `<span class="mgx-cmp__price">${ml ? `<span class="mgx-cmp__ml">${escapeHtml(ml)} ml - </span>` : ''}${escapeHtml(price)}</span>` +
    (unit ? `<small class="mgx-cmp__size">${escapeHtml(unit)}</small>` : '');

  const mediaHtml = (src, blur) => {
    const image = imageUrl(src);
    return (
      `<span class="mgx-cmp__media${image ? '' : ' mgx-cmp__media--empty'}${image && blur ? ' mgx-cmp__media--blur' : ''}">` +
      (image ? `<img src="${escapeHtml(image)}" alt="" width="104" height="104" loading="lazy" decoding="async">` : ICON_BOTTLE) +
      `</span>`
    );
  };

  // Saving against the designer bottle: only for our 100 ml bottle (same size), never negative. Percent rounded down.
  const saving = (variant, designerCents) => {
    if (!variant || variant.ml !== DESIGNER_ML || !(designerCents > variant.cents)) return null;
    const amount = designerCents - variant.cents;
    return { amount, percent: Math.floor((amount * 100) / designerCents) };
  };

  // Our row (tryscent.co's own row): shop + tag, "MAGYX Nr. <n>", price + per 100 ml, "View product"; a tap anywhere
  // on it opens the product (data-mgx-cmp-href). The saving runs along its bottom edge.
  const oursRowHtml = (item, text) => {
    const variant = pickVariant(item);
    const url = safeUrl(item.url);
    const href = variant && url ? productHref(url, variant.id) : url;
    const number = scentNumber(item.title);
    const name = number ? fill(text.oursName, { number }) : String(item.title || '');
    const unit = variant && variant.ml ? fill(text.per100, { price: money((variant.cents / variant.ml) * 100) }) : '';
    const save = saving(variant, Math.round(toNumber(item.rp) * 100));
    return (
      `<li class="mgx-cmp__row mgx-cmp__row--ours"${href ? ` data-mgx-cmp-href="${escapeHtml(href)}"` : ''}>` +
      mediaHtml(item.image, false) +
      `<span class="mgx-cmp__main"><span class="mgx-cmp__shop">${escapeHtml(text.shop)} <span class="mgx-cmp__tag">${escapeHtml(text.ours)}</span></span>` +
      `<span class="mgx-cmp__name">${escapeHtml(name)}</span></span>` +
      `<span class="mgx-cmp__side">` +
      (variant ? priceHtml(money(variant.cents), variant.ml, unit) : item.price ? priceHtml(item.price, 0, '') : '') +
      (variant && !variant.available ? `<span class="mgx-cmp__soldout">${escapeHtml(text.soldOut)}</span>` : '') +
      (href ? `<span class="mgx-cmp__actions"><a class="mgx-cmp__link" href="${escapeHtml(href)}">${escapeHtml(text.viewProduct)}</a></span>` : '') +
      `</span>` +
      (save ? `<span class="mgx-cmp__save">${escapeHtml(fill(text.save, { amount: money(save.amount), percent: save.percent }))}</span>` : '') +
      `</li>`
    );
  };

  // The designer perfume's row (tryscent.co's shop row, pinned): its blurred bottle, "Designer perfume",
  // "<house> · <name>", its retail price as a 100 ml bottle. No button: nothing to buy there.
  const designerRowHtml = (perfume, item, text) => {
    const cents = Math.round(toNumber(item.rp) * 100);
    const unit = cents > 0 ? fill(text.per100, { price: money(cents) }) : '';
    return (
      `<li class="mgx-cmp__row mgx-cmp__row--designer">` +
      mediaHtml(item.di, true) +
      `<span class="mgx-cmp__main"><span class="mgx-cmp__shop">${escapeHtml(text.designer)}</span>` +
      `<span class="mgx-cmp__name">${escapeHtml(fullName(perfume.name, perfume.house))}</span></span>` +
      `<span class="mgx-cmp__side">${priceHtml(item.rp, DESIGNER_ML, unit)}</span>` +
      `</li>`
    );
  };

  const pageHtml = (perfume, ours, text) => {
    const head =
      `<div class="mgx-cmp__head">` +
      `<h3 class="mgx-cmp__title"><span>${escapeHtml(text.title)}</span> ${genderHtml(perfume.g, text)}</h3>` +
      `<button type="button" class="mgx-cmp__back" data-mgx-cmp-back>${ICON_BACK}<span>${escapeHtml(text.back)}</span></button>` +
      `</div>`;
    return (
      `<div class="mgx-cmp">` +
      head +
      `<ul class="mgx-cmp__list" data-mgx-cmp-list>` +
      ours.map((item) => oursRowHtml(item, text)).join('') +
      designerRowHtml(perfume, ours[0], text) +
      `</ul></div>`
    );
  };

  // ---------- events ----------
  const bound = new WeakSet();
  const bind = (el) => {
    if (bound.has(el)) return;
    bound.add(el);
    el.addEventListener('click', (event) => {
      const target = event.target && event.target.closest ? event.target : null;
      if (!target) return;
      const back = target.closest('[data-mgx-cmp-back]');
      if (back && el.contains(back)) {
        event.preventDefault();
        el.dispatchEvent(new CustomEvent('mgx:compare:back', { bubbles: true }));
        return;
      }
      // Our own row: a tap anywhere on it (picture, name, price) opens the product page, like "View product".
      const row = target.closest('li[data-mgx-cmp-href]');
      if (row && el.contains(row) && !target.closest('a,button')) window.location.href = row.getAttribute('data-mgx-cmp-href');
    });
  };

  const show = (el, options) => {
    if (!el) return Promise.resolve(false);
    bind(el);
    const opts = options || {};
    const perfume = opts.perfume;
    const items = Array.isArray(opts.items) ? opts.items : [];
    const text = texts();
    const byId = new Map(items.map((item) => [String(item.id), item]));
    const ours = (perfume && Array.isArray(perfume.ids) ? perfume.ids : [])
      .map((id) => byId.get(String(id)))
      .filter((item) => item && String(item.rp || '').trim());
    el.hidden = false;
    if (!perfume || !ours.length) {
      el.innerHTML = '';
      return Promise.resolve(false);
    }
    el.innerHTML = pageHtml(perfume, ours, text);
    el.setAttribute('aria-label', `${text.title}: ${fullName(perfume.name, perfume.house)}`);
    return Promise.resolve(true);
  };

  const clear = (el) => {
    if (!el) return;
    el.innerHTML = '';
    el.hidden = true;
    el.removeAttribute('aria-label');
  };

  window.mgxCompare = {
    perfumes,
    find,
    show,
    clear,
    texts,
    genderHtml: (gender) => genderHtml(gender),
    houseOf,
    _test: { toNumber, parseMl, pickVariant, scentNumber, houseOf, fullName, saving, money, oursRowHtml, designerRowHtml },
  };
})();
