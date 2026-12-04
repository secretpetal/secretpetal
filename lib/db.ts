import { supabase } from './supabase';
import { Product, Category, Subcategory, Banner, Order, SiteSettings, Coupon, CartItem } from './types';

// ==========================================
// 1. EVENT NOTIFICATIONS & CROSS-TAB SYNC
// ==========================================
const SYNC_CHANNEL_NAME = 'secretpetal_sync';
let syncChannel: BroadcastChannel | null = null;

function getSyncChannel(): BroadcastChannel | null {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return null;
  if (!syncChannel) {
    try {
      syncChannel = new BroadcastChannel(SYNC_CHANNEL_NAME);
    } catch (_) {
      return null;
    }
  }
  return syncChannel;
}

// Clear any legacy bloated localStorage DB caches on browser startup
if (typeof window !== 'undefined') {
  try {
    const legacyKeys = [
      'sp_cached_products',
      'sp_cached_categories',
      'sp_cached_subcategories',
      'sp_cached_banners',
      'sp_cached_orders',
      'sp_cached_coupons',
      'sp_cached_settings',
      '__trigger_sp_products_updated',
      '__trigger_sp_categories_updated',
      '__trigger_sp_orders_updated',
      '__trigger_sp_banners_updated',
      '__trigger_sp_coupons_updated',
      '__trigger_sp_settings_updated',
    ];
    for (const key of legacyKeys) {
      localStorage.removeItem(key);
    }
  } catch (_) {}
}

export function notifyUpdate(eventName: string) {
  invalidateCacheByEvent(eventName);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(eventName));
    try {
      getSyncChannel()?.postMessage({ type: eventName, ts: Date.now() });
    } catch (_) {}
  }
}

export function subscribeToBroadcastUpdate(eventName: string, callback: () => void) {
  if (typeof window === 'undefined') return () => {};
  const ch = getSyncChannel();
  if (!ch) return () => {};
  const handler = (ev: MessageEvent) => {
    if (ev.data?.type === eventName) {
      invalidateCacheByEvent(eventName);
      callback();
    }
  };
  ch.addEventListener('message', handler);
  return () => ch.removeEventListener('message', handler);
}

// ==========================================
// 1B. IN-MEMORY SINGLE-FLIGHT DEDUP + SHORT TTL CACHE (ZERO LOCALSTORAGE)
// ==========================================
const CACHE_TTL_MS = 60_000; // 60s storefront catalog cache
const QUERY_TIMEOUT_MS = 6_000; // 6s fast timeout to prevent stuck skeletons

interface CacheEntry<T> {
  data: T;
  ts: number;
}

const memoryCache = new Map<string, CacheEntry<any>>();
const inFlight = new Map<string, Promise<any>>();

function invalidateCache(prefixes: string[]) {
  Array.from(memoryCache.keys()).forEach((key) => {
    if (prefixes.some((p) => key.startsWith(p))) {
      memoryCache.delete(key);
    }
  });
}

function invalidateCacheByEvent(eventName: string) {
  if (eventName === 'sp_products_updated') invalidateCache(['products']);
  else if (eventName === 'sp_categories_updated') invalidateCache(['categories', 'subcategories']);
  else if (eventName === 'sp_banners_updated') invalidateCache(['banners']);
  else if (eventName === 'sp_coupons_updated') invalidateCache(['coupons']);
  else if (eventName === 'sp_settings_updated') invalidateCache(['site_settings']);
}

async function withTimeout<T>(promise: PromiseLike<T>, ms: number = QUERY_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve(promise),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Supabase query timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function cachedFetch<T>(
  cacheKey: string,
  fetcher: () => Promise<{ data: T | null; error: any }>,
  fallbackValue: T,
  forceRefresh: boolean = false
): Promise<T> {
  const existing = memoryCache.get(cacheKey) as CacheEntry<T> | undefined;
  if (!forceRefresh && existing && Date.now() - existing.ts < CACHE_TTL_MS) {
    return existing.data;
  }

  if (!forceRefresh && inFlight.has(cacheKey)) {
    return inFlight.get(cacheKey) as Promise<T>;
  }

  const reqPromise = (async () => {
    try {
      const { data, error } = await withTimeout(fetcher());
      if (!error && data !== null && data !== undefined) {
        memoryCache.set(cacheKey, { data, ts: Date.now() });
        return data;
      }
    } catch (_) {}

    // Fallback to stale in-memory data if available, otherwise static seed defaults
    return existing ? existing.data : fallbackValue;
  })().finally(() => {
    inFlight.delete(cacheKey);
  });

  inFlight.set(cacheKey, reqPromise);
  return reqPromise;
}

// Subscribe to Supabase Realtime Postgres Changes
export function subscribeToStoreChanges(table: string, callback: () => void) {
  if (typeof window === 'undefined') return () => {};
  try {
    const channel = supabase
      .channel(`realtime_${table}_${Date.now()}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table },
        () => {
          callback();
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  } catch (e) {
    return () => {};
  }
}

// ==========================================
// 2. SEED FALLBACK DATA
// ==========================================
export const DEFAULT_SITE_SETTINGS: SiteSettings = {
  store_name: 'Secret Petal',
  tagline: 'Inner Beauty, Every Day',
  announcement_text: 'FREE Shipping across Pakistan on orders above Rs. 2,500',
  helpline_phone: '0326-6228304',
  whatsapp_number: '0326-6228304',
  email: 'secretpetal62@gmail.com',
  warehouse_address: 'Shahzada Shaheed Chuman Shah Road, Street No. 7, Gujranwala',
  base_shipping_rate: 200,
  free_shipping_threshold: 2500,
  cod_enabled: true,
  jazzcash_title: 'Secret Petal Official',
  jazzcash_number: '0326-6228304',
  easypaisa_title: 'Secret Petal Official',
  easypaisa_number: '0326-6228304',
  bank_name: 'Meezan Bank',
  bank_title: 'Secret Petal',
  bank_iban: 'PK00MEZN0000000000000000'
};

export const DEFAULT_CATEGORIES: Category[] = [
  {
    id: 'CAT-1',
    name: 'Comfort & Posture Bras',
    slug: 'comfort-posture-bras',
    image_url: '/images/products/c355ef86a15549c03989a4d67a7b406a.jpg.webp',
    show_in_top_categories: true,
    display_order: 1
  },
  {
    id: 'CAT-2',
    name: 'Plush & Cozy Sets',
    slug: 'plush-cozy-sets',
    image_url: '/images/products/item_2026-08-27_at_4.55.32_pm_1.webp',
    show_in_top_categories: true,
    display_order: 2
  },
  {
    id: 'CAT-3',
    name: 'Daily Cotton Bras',
    slug: 'daily-cotton-bras',
    image_url: '/images/products/item_2026-10-09_at_1.39.46_am.webp',
    show_in_top_categories: true,
    display_order: 3
  },
  {
    id: 'CAT-4',
    name: 'Everyday Panties',
    slug: 'everyday-panties',
    image_url: '/images/products/item_2026-08-27_at_5.38.10_pm.webp',
    show_in_top_categories: true,
    display_order: 4
  },
  {
    id: 'CAT-5',
    name: 'Bridal & Luxury Lace',
    slug: 'bridal-luxury-lace',
    image_url: '/images/products/item_2026-10-03_at_12.32.52_am.webp',
    show_in_top_categories: true,
    display_order: 5
  },
  {
    id: 'CAT-6',
    name: 'Seamless Shapewear',
    slug: 'seamless-shapewear',
    image_url: '/images/products/item_2026-10-09_at_1.39.49_am_1_.webp',
    show_in_top_categories: true,
    display_order: 6
  }
];

export const DEFAULT_SUBCATEGORIES: Subcategory[] = [
  { id: 'SUB-1', category_id: 'CAT-1', name: 'Butterfly Front-Closure', slug: 'butterfly-front-closure', display_order: 1 },
  { id: 'SUB-2', category_id: 'CAT-1', name: 'Wireless Posture Support', slug: 'wireless-posture-support', display_order: 2 },
  { id: 'SUB-3', category_id: 'CAT-2', name: 'Bunny Furry Sets', slug: 'bunny-furry-sets', display_order: 1 },
  { id: 'SUB-4', category_id: 'CAT-2', name: 'Velvet Lounge Sets', slug: 'velvet-lounge-sets', display_order: 2 },
  { id: 'SUB-5', category_id: 'CAT-3', name: 'Breathable Net Bras', slug: 'breathable-net-bras', display_order: 1 },
  { id: 'SUB-6', category_id: 'CAT-3', name: 'Teen & Starter Bras', slug: 'teen-starter-bras', display_order: 2 },
  { id: 'SUB-7', category_id: 'CAT-4', name: 'Seamless Laser-Cut', slug: 'seamless-laser-cut', display_order: 1 },
  { id: 'SUB-8', category_id: 'CAT-4', name: 'Pure Cotton Briefs (Pack of 3)', slug: 'pure-cotton-briefs-pack-of-3', display_order: 2 }
];

export const DEFAULT_PRODUCTS: Product[] = [
  {
    id: 'PROD-1',
    title: 'Butterfly Lace Front-Closure Wireless Posture Bra',
    slug: 'butterfly-lace-front-closure-wireless-posture-bra',
    sku: 'SP-BRA-001',
    category_id: 'CAT-1',
    subcategory_id: 'SUB-1',
    price: 2450,
    sale_price: 1850,
    stock: 30,
    thumbnail_url: '/images/products/item_2026-10-09_at_1.39.46_am.webp',
    gallery_urls: [
      '/images/products/item_2026-10-09_at_1.39.46_am.webp',
      '/images/products/item_2026-10-09_at_1.39.48_am.webp',
      '/images/products/item_2026-10-09_at_1.39.48_am_2_.webp'
    ],
    sizes: ['34B', '36B', '38B', '40B', '42B'],
    colors: ['Dusty Rose', 'Classic Black', 'Nude Skin', 'Teal Green'],
    description: 'Designed with reinforced criss-cross back posture corrective bands and convenient front snap-buckles. Seamless, wire-free comfort that prevents shoulder grooving and eases back tension all day.',
    features: [
      'Criss-cross back posture support',
      'Instant front clasp closure (no reaching behind)',
      '100% Wireless zero-pinch cup design',
      'Breathable honeycomb inner lining'
    ],
    is_featured: true,
    is_flash_deal: true,
    is_active: true,
    created_at: '2026-11-20T10:00:00.000Z'
  },
  {
    id: 'PROD-2',
    title: 'Cute Plush Bunny Furry Intimate Lounge Set',
    slug: 'cute-plush-bunny-furry-intimate-lounge-set',
    sku: 'SP-SET-002',
    category_id: 'CAT-2',
    subcategory_id: 'SUB-3',
    price: 3200,
    sale_price: 2499,
    stock: 20,
    thumbnail_url: '/images/products/item_2026-08-27_at_4.55.32_pm_1.webp',
    gallery_urls: [
      '/images/products/item_2026-08-27_at_4.55.32_pm_1.webp',
      '/images/products/item_2026-08-27_at_4.55.32_pm_2.webp'
    ],
    sizes: ['Small', 'Medium', 'Large'],
    colors: ['Baby Pink', 'Snow White'],
    description: 'Ultra-soft plush fleece lingerie and sleepwear set with darling embroidered bunny face and soft elastic bands. Keeps you warm, cute, and delightfully comfortable indoors.',
    features: [
      'Plush faux-fur velvet touch',
      'Comfort-stretch gentle waistband',
      'Adorable embroidered ears and carrot accents',
      'Double lined cotton crotch gusset'
    ],
    is_featured: true,
    is_flash_deal: true,
    is_active: true,
    created_at: '2026-11-20T09:00:00.000Z'
  },
  {
    id: 'PROD-3',
    title: 'Seamless Wireless Daily Support Bra',
    slug: 'seamless-wireless-daily-support-bra',
    sku: 'SP-BRA-003',
    category_id: 'CAT-1',
    subcategory_id: 'SUB-2',
    price: 1950,
    sale_price: 1450,
    stock: 45,
    thumbnail_url: '/images/products/item_2026-10-09_at_1.39.48_am.webp',
    gallery_urls: [
      '/images/products/item_2026-10-09_at_1.39.48_am.webp',
      '/images/products/c355ef86a15549c03989a4d67a7b406a.jpg.webp'
    ],
    sizes: ['32B', '34B', '36B', '38B', '40B'],
    colors: ['Soft Pink', 'Nude Skin', 'Lavender Grey'],
    description: 'Your everyday go-to seamless bra. Zero seams, buttery soft microfibre fabric that leaves no lines under eastern lawn kurtas or western tees.',
    features: [
      'Invisible under tight clothes',
      'Molded wireless foam cups',
      'Non-slip wide adjustable shoulder straps',
      'Sweat-wicking cooling fabric'
    ],
    is_featured: true,
    is_flash_deal: false,
    is_active: true,
    created_at: '2026-11-19T10:00:00.000Z'
  },
  {
    id: 'PROD-4',
    title: 'Luxe Butterfly Wing Posture Corrector Bra',
    slug: 'luxe-butterfly-wing-posture-corrector-bra',
    sku: 'SP-BRA-004',
    category_id: 'CAT-1',
    subcategory_id: 'SUB-2',
    price: 2650,
    sale_price: 1999,
    stock: 25,
    thumbnail_url: '/images/products/item_2026-10-09_at_1.39.48_am_2_.webp',
    gallery_urls: [
      '/images/products/item_2026-10-09_at_1.39.48_am_2_.webp',
      '/images/products/item_2026-10-09_at_1.39.46_am.webp'
    ],
    sizes: ['34C', '36C', '38C', '40C', '42C'],
    colors: ['Mint Green', 'Rose Coral', 'Midnight Black'],
    description: 'Butterfly winged back panels provide gentle compression across the upper back and shoulder blades to naturally align spine posture.',
    features: [
      'X-cross reinforced back posture bands',
      'Wide supportive side wings (smooths side bulge)',
      'Front hook closure with 3 adjustment levels',
      'Lace trim feminine finish'
    ],
    is_featured: true,
    is_flash_deal: true,
    is_active: true,
    created_at: '2026-11-19T09:00:00.000Z'
  },
  {
    id: 'PROD-5',
    title: 'Pure Cotton Daily Comfort Briefs (Pack of 3)',
    slug: 'pure-cotton-daily-comfort-briefs-pack-of-3',
    sku: 'SP-PNT-005',
    category_id: 'CAT-4',
    subcategory_id: 'SUB-8',
    price: 1650,
    sale_price: 1250,
    stock: 50,
    thumbnail_url: '/images/products/item_2026-08-27_at_5.38.10_pm.webp',
    gallery_urls: [
      '/images/products/item_2026-08-27_at_5.38.10_pm.webp'
    ],
    sizes: ['Small', 'Medium', 'Large', 'XL'],
    colors: ['Multi Pastel Pack', 'All Nude Pack'],
    description: 'Made from 95% combed cotton and 5% elastane for complete breathability during humid weather. Soft lace waistband that won’t dig into skin.',
    features: [
      '95% Combed organic cotton',
      'Full rear coverage fit',
      'Anti-chafing flatlock seams',
      'Breathable natural hygiene'
    ],
    is_featured: true,
    is_flash_deal: false,
    is_active: true,
    created_at: '2026-11-18T10:00:00.000Z'
  },
  {
    id: 'PROD-6',
    title: 'High-Waist Tummy Control Shaping Brief',
    slug: 'high-waist-tummy-control-shaping-brief',
    sku: 'SP-SHP-006',
    category_id: 'CAT-6',
    subcategory_id: 'SUB-7',
    price: 2200,
    sale_price: 1650,
    stock: 30,
    thumbnail_url: '/images/products/item_2026-10-09_at_1.39.49_am_1_.webp',
    gallery_urls: [
      '/images/products/item_2026-10-09_at_1.39.49_am_1_.webp'
    ],
    sizes: ['Medium', 'Large', 'XL', '2XL'],
    colors: ['Nude Beige', 'Jet Black'],
    description: 'Discreetly flattens the tummy and sculpts the waistline for dresses, party wear, and lawn suits without rolling down.',
    features: [
      'Anti-roll silicone grip band',
      'Medium firm compression',
      'Cotton gusset lining',
      'Zero panty lines'
    ],
    is_featured: true,
    is_flash_deal: false,
    is_active: true,
    created_at: '2026-11-18T09:00:00.000Z'
  },
  {
    id: 'PROD-7',
    title: 'Air-Net Breathable Summer Bra',
    slug: 'air-net-breathable-summer-bra',
    sku: 'SP-BRA-007',
    category_id: 'CAT-3',
    subcategory_id: 'SUB-5',
    price: 1850,
    sale_price: 1399,
    stock: 40,
    thumbnail_url: '/images/products/c355ef86a15549c03989a4d67a7b406a.jpg.webp',
    gallery_urls: [
      '/images/products/c355ef86a15549c03989a4d67a7b406a.jpg.webp'
    ],
    sizes: ['32B', '34B', '36B', '38B', '40B'],
    colors: ['Soft Lavender', 'Ivory White', 'Blush Pink'],
    description: 'Micro-pore mesh net design allows 360-degree airflow, making it the ultimate bra for hot humid weather.',
    features: [
      'Air-cooling net fabric',
      'Non-padded natural shape',
      'Sturdy side support'
    ],
    is_featured: true,
    is_flash_deal: false,
    is_active: true,
    created_at: '2026-11-17T10:00:00.000Z'
  },
  {
    id: 'PROD-8',
    title: 'Velvet Romance Cozy Winter Lounge Set',
    slug: 'velvet-romance-cozy-winter-lounge-set',
    sku: 'SP-SET-008',
    category_id: 'CAT-2',
    subcategory_id: 'SUB-4',
    price: 3500,
    sale_price: 2750,
    stock: 15,
    thumbnail_url: '/images/products/item_2026-08-27_at_4.55.32_pm_2.webp',
    gallery_urls: [
      '/images/products/item_2026-08-27_at_4.55.32_pm_2.webp'
    ],
    sizes: ['Small', 'Medium', 'Large'],
    colors: ['Rose Wine', 'Emerald Night'],
    description: 'Plush crushed velvet cami top and matching sleep shorts with delicate lace trims.',
    features: [
      'Crushed stretch velvet',
      'Eyelash lace trim',
      'Adjustable satin straps'
    ],
    is_featured: true,
    is_flash_deal: true,
    is_active: true,
    created_at: '2026-11-17T09:00:00.000Z'
  }
];

export const DEFAULT_BANNERS: Banner[] = [
  {
    id: 'BAN-1',
    title: 'Butterfly Lace Comfort & Posture Support',
    image_url: '/images/banners/banner_butterfly_posture_desktop.webp',
    mobile_image_url: '/images/banners/banner_butterfly_posture_mobile.webp',
    link_url: '/shop',
    display_order: 1,
    is_active: true
  },
  {
    id: 'BAN-2',
    title: 'Winter Cozy Plush Bunny Lingerie Sets',
    image_url: '/images/banners/banner_plush_bunny_desktop.webp',
    mobile_image_url: '/images/banners/banner_plush_bunny_mobile.webp',
    link_url: '/shop',
    display_order: 2,
    is_active: true
  },
  {
    id: 'BAN-3',
    title: '100% Discreet Packaging & Cash on Delivery',
    image_url: '/images/banners/banner_discreet_delivery_desktop.webp',
    mobile_image_url: '/images/banners/banner_discreet_delivery_mobile.webp',
    link_url: '/shop',
    display_order: 3,
    is_active: true
  }
];

export const DEFAULT_COUPONS: Coupon[] = [
  { id: 'CPN-1', code: 'SECRET300', discount_type: 'fixed', discount_value: 300, min_spend: 2000, free_shipping: false, is_active: true },
  { id: 'CPN-2', code: 'FREESHIP', discount_type: 'fixed', discount_value: 200, min_spend: 2500, free_shipping: true, is_active: true },
  { id: 'CPN-3', code: 'WELCOME10', discount_type: 'percentage', discount_value: 10, min_spend: 1500, free_shipping: false, is_active: true }
];

// Projection Fields
const PRODUCT_FIELDS = 'id, title, slug, sku, category_id, subcategory_id, price, sale_price, stock, thumbnail_url, gallery_urls, sizes, colors, description, features, is_featured, is_flash_deal, is_active, created_at, updated_at';
const CATEGORY_FIELDS = 'id, name, slug, image_url, show_in_top_categories, show_in_header, display_order, created_at';
const SUBCATEGORY_FIELDS = 'id, category_id, name, slug, display_order, created_at';
const BANNER_FIELDS = 'id, title, image_url, mobile_image_url, link_url, display_order, is_active, created_at';
const ORDER_FIELDS = 'id, order_number, customer_name, phone, whatsapp, province, city, delivery_address, order_notes, items, subtotal, delivery_charges, discount_amount, grand_total, payment_method, payment_status, payment_screenshot_url, order_status, created_at';
const SETTINGS_FIELDS = 'id, store_name, tagline, announcement_text, helpline_phone, whatsapp_number, email, warehouse_address, base_shipping_rate, free_shipping_threshold, cod_enabled, jazzcash_title, jazzcash_number, easypaisa_title, easypaisa_number, bank_name, bank_title, bank_iban';
const COUPON_FIELDS = 'id, code, discount_type, discount_value, min_spend, free_shipping, is_active, created_at';

// ==========================================
// 3. PRODUCTS CRUD (SUPABASE SOURCE OF TRUTH)
// ==========================================
function ensureUniqueSlug(
  baseSlug: string,
  items: Array<{ id: string; slug: string }>,
  currentId: string
): string {
  const clean = (baseSlug || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)+/g, '') || `item-${Date.now()}`;
  let candidate = clean;
  let counter = 2;
  while (items.some((item) => item.slug === candidate && item.id !== currentId)) {
    candidate = `${clean}-${counter}`;
    counter++;
  }
  return candidate;
}

export async function getProducts(options?: {
  categoryId?: string;
  subcategoryId?: string;
  isFeatured?: boolean;
  isFlashDeal?: boolean;
  includeInactive?: boolean;
  forceRefresh?: boolean;
  limit?: number;
  offset?: number;
  search?: string;
}): Promise<Product[]> {
  const includeInactive = Boolean(options?.includeInactive);
  const cacheKey = includeInactive ? 'products:all' : 'products:active';

  const rawList = await cachedFetch<Product[]>(
    cacheKey,
    async () => {
      let query = supabase
        .from('products')
        .select(PRODUCT_FIELDS)
        .order('created_at', { ascending: false });

      if (!includeInactive) {
        query = query.eq('is_active', true);
      }

      const { data, error } = await query;
      return { data: !error && Array.isArray(data) ? (data as Product[]) : null, error };
    },
    DEFAULT_PRODUCTS,
    Boolean(options?.forceRefresh)
  );

  const fullList = [...rawList].sort((a, b) => {
    const dateA = a.created_at ? new Date(a.created_at).getTime() : 0;
    const dateB = b.created_at ? new Date(b.created_at).getTime() : 0;
    return dateB - dateA;
  });

  let filtered = fullList;

  if (options?.categoryId) {
    filtered = filtered.filter(p => p.category_id === options.categoryId);
  }
  if (options?.subcategoryId) {
    filtered = filtered.filter(p => p.subcategory_id === options.subcategoryId);
  }
  if (options?.isFeatured !== undefined) {
    filtered = filtered.filter(p => p.is_featured === options.isFeatured);
  }
  if (options?.isFlashDeal !== undefined) {
    filtered = filtered.filter(p => p.is_flash_deal === options.isFlashDeal);
  }
  if (options?.search) {
    const q = options.search.toLowerCase().trim();
    filtered = filtered.filter(p =>
      p.title.toLowerCase().includes(q) ||
      (p.sku && p.sku.toLowerCase().includes(q)) ||
      (p.description && p.description.toLowerCase().includes(q))
    );
  }

  if (options?.limit) {
    const from = options.offset || 0;
    return filtered.slice(from, from + options.limit);
  }

  return filtered;
}

export async function getProductBySlug(slug: string): Promise<Product | null> {
  const cleanSlug = slug.trim().toLowerCase();

  // Check active in-memory cache first for instant 0ms navigation
  const cachedActive = memoryCache.get('products:active') as CacheEntry<Product[]> | undefined;
  if (cachedActive && Date.now() - cachedActive.ts < CACHE_TTL_MS) {
    const found = cachedActive.data.find(p => p.slug.toLowerCase() === cleanSlug);
    if (found) return found;
  }

  try {
    const { data, error } = await withTimeout(
      supabase
        .from('products')
        .select(PRODUCT_FIELDS)
        .eq('slug', cleanSlug)
        .single()
    );
    if (!error && data) return data as Product;
  } catch (e) {}

  const all = await getProducts();
  return all.find(p => p.slug.toLowerCase() === cleanSlug) || null;
}

export async function saveProduct(product: Partial<Product>): Promise<{ data: Product; error: any }> {
  const existingList = await getProducts({ includeInactive: true });
  const id = product.id || `PROD-${Date.now()}`;
  const title = (product.title || 'Untitled Product').trim();
  const rawSlug = product.slug || title;
  const slug = ensureUniqueSlug(rawSlug, existingList, id);

  const hasSizes = product.has_sizes ?? (product.sizes ? product.sizes.length > 0 : true);
  const hasColors = product.has_colors ?? (product.colors ? product.colors.length > 0 : true);

  const categoryId = product.category_id && product.category_id.trim() ? product.category_id.trim() : null;
  const subcategoryId = product.subcategory_id && product.subcategory_id.trim() ? product.subcategory_id.trim() : null;

  const hasValidSale =
    product.sale_price !== undefined &&
    product.sale_price !== null &&
    (product.sale_price as any) !== '' &&
    Number.isFinite(Number(product.sale_price)) &&
    Number(product.sale_price) > 0;

  const completeProduct: any = {
    id,
    title,
    slug,
    sku: (product.sku || `SP-PROD-${Math.floor(100 + Math.random() * 900)}`).trim(),
    category_id: categoryId,
    subcategory_id: subcategoryId,
    price: Math.max(0, Number(product.price) || 0),
    sale_price: hasValidSale ? Number(product.sale_price) : null,
    stock: product.stock !== undefined ? Math.max(0, Number(product.stock) || 0) : 20,
    thumbnail_url: product.thumbnail_url || '/images/products/c355ef86a15549c03989a4d67a7b406a.jpg.webp',
    gallery_urls: Array.isArray(product.gallery_urls) ? product.gallery_urls.filter(Boolean) : [],
    has_sizes: hasSizes,
    sizes: hasSizes ? (product.sizes || []) : [],
    has_colors: hasColors,
    colors: hasColors ? (product.colors || []) : [],
    description: product.description || '',
    features: Array.isArray(product.features) ? product.features : [],
    is_featured: product.is_featured ?? true,
    is_flash_deal: product.is_flash_deal ?? false,
    is_active: product.is_active ?? true,
    created_at: product.created_at || new Date().toISOString(),
    updated_at: new Date().toISOString()
  };

  try {
    let { data, error } = await supabase
      .from('products')
      .upsert(completeProduct)
      .select(PRODUCT_FIELDS)
      .single();

    // Auto-recover if concurrent slug collision (23505) occurred
    if (error && error.code === '23505' && String(error.message || '').includes('slug')) {
      completeProduct.slug = `${slug}-${Date.now().toString().slice(-4)}`;
      const retry = await supabase
        .from('products')
        .upsert(completeProduct)
        .select(PRODUCT_FIELDS)
        .single();
      data = retry.data;
      error = retry.error;
    }

    if (!error && data) {
      notifyUpdate('sp_products_updated');
      return { data: data as Product, error: null };
    } else if (error) {
      console.error('Supabase saveProduct error:', error);
      return { data: completeProduct as Product, error };
    }
  } catch (err: any) {
    console.error('Supabase saveProduct exception:', err);
    return { data: completeProduct as Product, error: err };
  }

  return { data: completeProduct as Product, error: null };
}

export async function deleteProduct(id: string): Promise<boolean> {
  try {
    const { error } = await supabase.from('products').delete().eq('id', id);
    if (error) {
      console.error('Supabase deleteProduct error:', error);
      return false;
    }
    notifyUpdate('sp_products_updated');
    return true;
  } catch (e) {
    console.error('Supabase deleteProduct exception:', e);
    return false;
  }
}

// ==========================================
// 4. CATEGORIES & SUBCATEGORIES CRUD
// ==========================================
export async function getCategories(options?: { forceRefresh?: boolean }): Promise<Category[]> {
  return cachedFetch<Category[]>(
    'categories',
    async () => {
      const { data, error } = await supabase
        .from('categories')
        .select(CATEGORY_FIELDS)
        .order('display_order', { ascending: true });
      return { data: !error && Array.isArray(data) ? (data as Category[]) : null, error };
    },
    DEFAULT_CATEGORIES,
    Boolean(options?.forceRefresh)
  );
}

export async function saveCategory(category: Partial<Category>): Promise<{ data: Category; error: any }> {
  const list = await getCategories();
  const id = category.id || `CAT-${Date.now()}`;
  const name = (category.name || 'Category').trim();
  const slug = ensureUniqueSlug(category.slug || name, list, id);

  const item: Category = {
    id,
    name,
    slug,
    image_url: category.image_url || '/images/products/c355ef86a15549c03989a4d67a7b406a.jpg.webp',
    show_in_top_categories: category.show_in_top_categories ?? true,
    show_in_header: category.show_in_header ?? true,
    display_order: category.display_order || list.length + 1,
    created_at: category.created_at || new Date().toISOString()
  };

  try {
    let { data, error } = await supabase.from('categories').upsert(item).select(CATEGORY_FIELDS).single();
    if (error && error.code === '23505' && String(error.message || '').includes('slug')) {
      item.slug = `${slug}-${Date.now().toString().slice(-4)}`;
      const retry = await supabase.from('categories').upsert(item).select(CATEGORY_FIELDS).single();
      data = retry.data;
      error = retry.error;
    }
    if (error) {
      console.error('Supabase saveCategory error:', error);
      return { data: item, error };
    }
    notifyUpdate('sp_categories_updated');
    return { data: (data as Category) || item, error: null };
  } catch (e: any) {
    console.error('Supabase saveCategory exception:', e);
    return { data: item, error: e };
  }
}

export async function deleteCategory(id: string): Promise<boolean> {
  try {
    const { error } = await supabase.from('categories').delete().eq('id', id);
    if (error) {
      console.error('Supabase deleteCategory error:', error);
      return false;
    }
    notifyUpdate('sp_categories_updated');
    return true;
  } catch (e) {
    console.error('Supabase deleteCategory exception:', e);
    return false;
  }
}

export async function getSubcategories(categoryId?: string, options?: { forceRefresh?: boolean }): Promise<Subcategory[]> {
  const all = await cachedFetch<Subcategory[]>(
    'subcategories:all',
    async () => {
      const { data, error } = await supabase
        .from('subcategories')
        .select(SUBCATEGORY_FIELDS)
        .order('display_order', { ascending: true });
      return { data: !error && Array.isArray(data) ? (data as Subcategory[]) : null, error };
    },
    DEFAULT_SUBCATEGORIES,
    Boolean(options?.forceRefresh)
  );

  if (categoryId) return all.filter(s => s.category_id === categoryId);
  return all;
}

export async function saveSubcategory(sub: Partial<Subcategory>): Promise<{ data: Subcategory; error: any }> {
  const list = await getSubcategories();
  const id = sub.id || `SUB-${Date.now()}`;
  const name = (sub.name || 'Subcategory').trim();
  const slug = (sub.slug || name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)+/g, '')).trim();

  const item: Subcategory = {
    id,
    category_id: (sub.category_id || '').trim(),
    name,
    slug,
    display_order: sub.display_order || list.length + 1,
    created_at: sub.created_at || new Date().toISOString()
  };

  if (!item.category_id) {
    return { data: item, error: new Error('Parent category is required') };
  }

  try {
    const { data, error } = await supabase.from('subcategories').upsert(item).select(SUBCATEGORY_FIELDS).single();
    if (error) {
      console.error('Supabase saveSubcategory error:', error);
      return { data: item, error };
    }
    notifyUpdate('sp_categories_updated');
    return { data: (data as Subcategory) || item, error: null };
  } catch (e: any) {
    console.error('Supabase saveSubcategory exception:', e);
    return { data: item, error: e };
  }
}

export async function deleteSubcategory(id: string): Promise<boolean> {
  try {
    const { error } = await supabase.from('subcategories').delete().eq('id', id);
    if (error) {
      console.error('Supabase deleteSubcategory error:', error);
      return false;
    }
    notifyUpdate('sp_categories_updated');
    return true;
  } catch (e) {
    console.error('Supabase deleteSubcategory exception:', e);
    return false;
  }
}

// ==========================================
// 5. BANNERS CRUD
// ==========================================
export async function getBanners(options?: { includeInactive?: boolean; forceRefresh?: boolean }): Promise<Banner[]> {
  const includeInactive = Boolean(options?.includeInactive);
  const cacheKey = includeInactive ? 'banners:all' : 'banners:active';
  const fallback = includeInactive ? DEFAULT_BANNERS : DEFAULT_BANNERS.filter(b => b.is_active);

  return cachedFetch<Banner[]>(
    cacheKey,
    async () => {
      let query = supabase
        .from('banners')
        .select(BANNER_FIELDS)
        .order('display_order', { ascending: true });

      if (!includeInactive) {
        query = query.eq('is_active', true);
      }

      const { data, error } = await query;
      return { data: !error && Array.isArray(data) ? (data as Banner[]) : null, error };
    },
    fallback,
    Boolean(options?.forceRefresh)
  );
}

export async function saveBanner(banner: Partial<Banner>): Promise<{ data: Banner; error: any }> {
  const list = await getBanners({ includeInactive: true });
  const id = banner.id || `BAN-${Date.now()}`;

  const item: Banner = {
    id,
    title: (banner.title || 'Promotional Banner').trim(),
    image_url: banner.image_url || '/images/banners/banner_butterfly_posture_desktop.webp',
    mobile_image_url: banner.mobile_image_url || banner.image_url || '/images/banners/banner_butterfly_posture_mobile.webp',
    link_url: (banner.link_url || '/shop').trim(),
    display_order: banner.display_order || (banner.id ? list.find(b => b.id === banner.id)?.display_order || 1 : list.length + 1),
    is_active: banner.is_active ?? true,
    created_at: banner.created_at || new Date().toISOString()
  };

  try {
    const { data, error } = await supabase.from('banners').upsert(item).select(BANNER_FIELDS).single();
    if (error) {
      console.error('Supabase saveBanner error:', error);
      return { data: item, error };
    }
    notifyUpdate('sp_banners_updated');
    return { data: (data as Banner) || item, error: null };
  } catch (e: any) {
    console.error('Supabase saveBanner exception:', e);
    return { data: item, error: e };
  }
}

export async function deleteBanner(id: string): Promise<boolean> {
  try {
    const { error } = await supabase.from('banners').delete().eq('id', id);
    if (error) {
      console.error('Supabase deleteBanner error:', error);
      return false;
    }
    notifyUpdate('sp_banners_updated');
    return true;
  } catch (e) {
    console.error('Supabase deleteBanner exception:', e);
    return false;
  }
}

// ==========================================
// 6. ORDERS CRUD
// ==========================================
export async function getOrders(): Promise<Order[]> {
  try {
    const { data, error } = await withTimeout(
      supabase
        .from('orders')
        .select(ORDER_FIELDS)
        .order('created_at', { ascending: false })
    );

    if (!error && Array.isArray(data)) {
      return data as Order[];
    }
  } catch (e) {}

  return [];
}

export async function getOrderByNumber(orderNumber: string): Promise<Order | null> {
  const clean = orderNumber.trim().toUpperCase();
  try {
    const { data, error } = await withTimeout(
      supabase
        .from('orders')
        .select(ORDER_FIELDS)
        .eq('order_number', clean)
        .single()
    );
    if (!error && data) return data as Order;
  } catch (e) {}

  return null;
}

export async function createOrder(order: Omit<Order, 'id' | 'order_number' | 'created_at'>): Promise<{ data: Order; error: any }> {
  const orderNumber = 'SP-' + Math.floor(100000 + Math.random() * 900000);
  const id = `ORD-${Date.now()}`;
  const fullOrder: Order = {
    ...order,
    id,
    order_number: orderNumber,
    order_status: 'Pending',
    payment_status: order.payment_status || 'pending',
    created_at: new Date().toISOString()
  };

  try {
    const { data, error } = await supabase
      .from('orders')
      .insert(fullOrder)
      .select(ORDER_FIELDS)
      .single();

    if (!error && data) {
      notifyUpdate('sp_orders_updated');
      return { data: data as Order, error: null };
    } else if (error) {
      console.error('Supabase createOrder error:', error);
      return { data: fullOrder, error };
    }
  } catch (err: any) {
    console.error('Supabase createOrder exception:', err);
    return { data: fullOrder, error: err };
  }

  return { data: fullOrder, error: null };
}

export async function updateOrder(order: Partial<Order> & { id: string }): Promise<{ data: Order; error: any }> {
  const orders = await getOrders();
  const existing = orders.find(o => o.id === order.id || o.order_number === order.id || (order.order_number && o.order_number === order.order_number));
  const updatedOrder: Order = {
    ...(existing || {} as Order),
    ...order
  };

  try {
    const { data, error } = await supabase
      .from('orders')
      .upsert(updatedOrder)
      .select(ORDER_FIELDS)
      .single();

    if (!error && data) {
      notifyUpdate('sp_orders_updated');
      return { data: data as Order, error: null };
    } else if (error) {
      console.error('Supabase updateOrder error:', error);
      return { data: updatedOrder, error };
    }
  } catch (err: any) {
    console.error('Supabase updateOrder exception:', err);
    return { data: updatedOrder, error: err };
  }

  return { data: updatedOrder, error: null };
}

export async function updateOrderStatus(id: string, status: Order['order_status'], paymentStatus?: Order['payment_status']): Promise<boolean> {
  const payload: any = { order_status: status };
  if (paymentStatus) payload.payment_status = paymentStatus;

  try {
    const { error } = await supabase.from('orders').update(payload).or(`id.eq.${id},order_number.eq.${id}`);
    if (error) {
      console.error('Supabase updateOrderStatus error:', error);
      return false;
    }
    notifyUpdate('sp_orders_updated');
    return true;
  } catch (e) {
    console.error('Supabase updateOrderStatus exception:', e);
    return false;
  }
}

export async function deleteOrder(id: string): Promise<boolean> {
  try {
    const { error } = await supabase.from('orders').delete().or(`id.eq.${id},order_number.eq.${id}`);
    if (error) {
      console.error('Supabase deleteOrder error:', error);
      return false;
    }
    notifyUpdate('sp_orders_updated');
    return true;
  } catch (e) {
    console.error('Supabase deleteOrder exception:', e);
    return false;
  }
}

// ==========================================
// 7. COUPONS CRUD & VALIDATION
// ==========================================
export async function getCoupons(options?: { forceRefresh?: boolean }): Promise<Coupon[]> {
  return cachedFetch<Coupon[]>(
    'coupons',
    async () => {
      const { data, error } = await supabase
        .from('coupons')
        .select(COUPON_FIELDS)
        .order('created_at', { ascending: false });
      return { data: !error && Array.isArray(data) ? (data as Coupon[]) : null, error };
    },
    DEFAULT_COUPONS,
    Boolean(options?.forceRefresh)
  );
}

export async function saveCoupon(coupon: Partial<Coupon>): Promise<{ data: Coupon; error: any }> {
  const list = await getCoupons();
  const code = (coupon.code || 'COUPON').trim().toUpperCase();
  // Reuse existing coupon ID if same code is submitted without ID
  const existingByCode = list.find(c => c.code === code);
  const id = coupon.id || existingByCode?.id || `CPN-${Date.now()}`;

  const item: Coupon = {
    id,
    code,
    discount_type: coupon.discount_type || 'fixed',
    discount_value: Math.max(0, Number(coupon.discount_value) || 0),
    min_spend: Math.max(0, Number(coupon.min_spend) || 0),
    free_shipping: coupon.free_shipping ?? false,
    is_active: coupon.is_active ?? true,
    created_at: coupon.created_at || existingByCode?.created_at || new Date().toISOString()
  };

  try {
    const { data, error } = await supabase.from('coupons').upsert(item).select(COUPON_FIELDS).single();
    if (error) {
      console.error('Supabase saveCoupon error:', error);
      return { data: item, error };
    }
    notifyUpdate('sp_coupons_updated');
    return { data: (data as Coupon) || item, error: null };
  } catch (e: any) {
    console.error('Supabase saveCoupon exception:', e);
    return { data: item, error: e };
  }
}

export async function deleteCoupon(id: string): Promise<boolean> {
  try {
    const { error } = await supabase.from('coupons').delete().or(`id.eq.${id},code.eq.${id}`);
    if (error) {
      console.error('Supabase deleteCoupon error:', error);
      return false;
    }
    notifyUpdate('sp_coupons_updated');
    return true;
  } catch (e) {
    console.error('Supabase deleteCoupon exception:', e);
    return false;
  }
}

export async function validateCoupon(code: string, subtotal: number): Promise<{
  isValid: boolean;
  message: string;
  discountAmount: number;
  freeShipping: boolean;
  coupon?: Coupon;
}> {
  const cleanCode = code.trim().toUpperCase();
  const coupons = await getCoupons();
  const found = coupons.find(c => c.code === cleanCode && c.is_active);

  if (!found) {
    return { isValid: false, message: 'Invalid or expired coupon code', discountAmount: 0, freeShipping: false };
  }

  if (subtotal < found.min_spend) {
    return {
      isValid: false,
      message: `Minimum order value for ${found.code} is Rs. ${found.min_spend.toLocaleString()}`,
      discountAmount: 0,
      freeShipping: false
    };
  }

  let discount = 0;
  if (found.discount_type === 'percentage') {
    discount = Math.round((subtotal * found.discount_value) / 100);
  } else {
    discount = Math.min(found.discount_value, subtotal);
  }

  return {
    isValid: true,
    message: `Coupon "${found.code}" applied successfully!`,
    discountAmount: discount,
    freeShipping: found.free_shipping,
    coupon: found
  };
}

// ==========================================
// 8. SITE SETTINGS CRUD
// ==========================================
export async function getSiteSettings(options?: { forceRefresh?: boolean }): Promise<SiteSettings> {
  return cachedFetch<SiteSettings>(
    'site_settings',
    async () => {
      const { data, error } = await supabase
        .from('site_settings')
        .select(SETTINGS_FIELDS)
        .eq('id', 'current')
        .single();
      return { data: !error && data ? (data as SiteSettings) : null, error };
    },
    DEFAULT_SITE_SETTINGS,
    Boolean(options?.forceRefresh)
  );
}

export async function saveSiteSettings(settings: Partial<SiteSettings>): Promise<{ data: SiteSettings; error: any }> {
  const current = await getSiteSettings();
  const baseShipping = settings.base_shipping_rate !== undefined
    ? Number(settings.base_shipping_rate)
    : Number(current.base_shipping_rate ?? 200);
  const freeThreshold = settings.free_shipping_threshold !== undefined
    ? Number(settings.free_shipping_threshold)
    : Number(current.free_shipping_threshold ?? 2500);

  const payload: SiteSettings = {
    ...current,
    ...settings,
    id: 'current',
    base_shipping_rate: Number.isFinite(baseShipping) ? Math.max(0, baseShipping) : 200,
    free_shipping_threshold: Number.isFinite(freeThreshold) ? Math.max(0, freeThreshold) : 2500,
  };

  try {
    const { data, error } = await supabase.from('site_settings').upsert({
      ...payload,
      updated_at: new Date().toISOString()
    }).select(SETTINGS_FIELDS).single();

    if (error) {
      console.error('Supabase saveSiteSettings error:', error);
      return { data: payload, error };
    }

    const saved = (data as SiteSettings) || payload;
    notifyUpdate('sp_settings_updated');
    return { data: saved, error: null };
  } catch (e: any) {
    console.error('Supabase saveSiteSettings exception:', e);
    return { data: payload, error: e };
  }
}

// ==========================================
// 9. CLIENT-SIDE WEBP MEDIA UPLOAD TO SUPABASE STORAGE
// ==========================================
export async function uploadMedia(file: File, folder: string = 'uploads'): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read selected image file'));
    reader.onload = (e) => {
      const img = new Image();
      img.onerror = () => reject(new Error('Unsupported or corrupted image format'));
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let width = img.width;
        let height = img.height;
        const maxDim = folder === 'banners' ? 1600 : 1000;

        if (width > maxDim || height > maxDim) {
          if (width > height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }

        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, width, height);
        }

        canvas.toBlob(
          async (blob) => {
            if (!blob) {
              reject(new Error('Image compression failed'));
              return;
            }

            const fileName = `${folder}/${Date.now()}_${Math.random().toString(36).substring(2, 8)}.webp`;

            try {
              const { error } = await supabase.storage
                .from('secretpetal-media')
                .upload(fileName, blob, {
                  contentType: 'image/webp',
                  cacheControl: '31536000',
                  upsert: true
                });

              if (!error) {
                const { data: publicUrlData } = supabase.storage
                  .from('secretpetal-media')
                  .getPublicUrl(fileName);

                if (publicUrlData?.publicUrl) {
                  resolve(publicUrlData.publicUrl);
                  return;
                }
              }

              console.error('Supabase Storage upload error:', error);
              reject(new Error(error?.message || 'Storage upload failed'));
            } catch (err: any) {
              console.error('Supabase Storage upload exception:', err);
              reject(new Error(err?.message || 'Storage upload exception'));
            }
          },
          'image/webp',
          0.8
        );
      };
      img.src = e.target?.result as string;
    };
    reader.readAsDataURL(file);
  });
}
