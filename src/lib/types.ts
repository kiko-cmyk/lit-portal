/**
 * Shared types — mirror BACKEND_CONTRACT.md response shapes.
 * Single source of truth for API contracts between FE and BE.
 */

import type {
  FlavorComposition,
  SubscriptionLine,
  SubscriptionShape,
} from "./mix";
import type { ChargeNowWait } from "./charge-now-recent";
import type { FlavorKey } from "./seal-plans";

export type { FlavorComposition, SubscriptionLine, SubscriptionShape };

export type SubscriptionStatus =
  | "active"
  | "paused"
  | "post_cancel"
  | "reactivating"
  | "expired";

export type Frequency =
  | "15d"
  | "1mo"
  | "45d"
  | "2mo"
  | "3mo"
  | "4mo"
  | "5mo"
  | "6mo";

export type CancellationReason =
  | "too_expensive"
  | "too_much_product"
  | "not_using_enough"
  | "taking_a_break"
  | "dont_like"
  | "other";

/**
 * Why a customer is skipping their next order. Captured in the skip retention
 * flow to route the offer (e.g. "too much product" → fewer boxes / longer
 * cadence) and to measure skip reasons + save rate in Klaviyo.
 */
export type SkipReason =
  | "too_much_product"
  | "not_using_enough"
  | "taking_a_break"
  | "traveling_or_break"
  | "budget"
  | "other";

export type DropsAction =
  | "box_shipped"
  | "referral_converted"
  | "monthly_streak"
  | "product_review"
  | "social_share"
  | "whatsapp_optin"
  | "event_checkin"
  | "reward_claim"
  | "cancel_reset"
  // Formulario de perfilado del área personal. Sustantivo como el resto
  // (product_review, social_share, whatsapp_optin). OJO: esta unión, el
  // `DROPS_AMOUNTS` de lib/drops.ts y el CHECK de `drops_events.action` en
  // Postgres tienen que decir lo mismo. Los dos primeros los ata el compilador
  // (DROPS_AMOUNTS es un Record<DropsAction, …>); el tercero NO, y si falta en
  // producción el INSERT revienta DESPUÉS de que el cliente haya contestado.
  | "profile_survey"
  | "manual_adjustment";

export type RewardId = "bottle_500" | "merch_1000" | "event_2500";

export type MerchOption = "socks" | "tee" | "hoodie";

// ============ Subscription ============

export interface Subscription {
  customerId: string;
  sealSubscriptionId: string;
  /**
   * Seal item id of the MAIN subscription line (non-one-time). Exposed so
   * the FE can pass it directly to `/api/subscription/plan` and the
   * backend can skip the 33-page Seal pagination scan when looking up the
   * sub. Saves ~5 s per plan-change call.
   */
  mainItemId: number;
  /** Current variant id of the main item. Exposed for the same reason. */
  currentVariantId: string;
  /**
   * TOTAL boxes per shipment = Σ over lines of (variant box count × quantity), RECORTADO a
   * 1..MAX_BOXES (getBoxCount). Es la cifra del protocolo: la que se guarda en
   * `subscriptions.box_count` (CHECK 1..8) y la que las pantallas devuelven en `boxCount` y
   * `seenBoxCount`. Para enseñársela al cliente, `totalBoxes`.
   */
  boxCount: number;
  /**
   * Las cajas por envío REALES: la misma suma, sin el recorte (1-dic-2026). Es lo que se le
   * ENSEÑA al cliente. Con 1..8 cajas coincide con `boxCount`; por encima (SL90 ×3 = 9,
   * SL90 ×4 = 12, PACK4-4P ×6 = 24, compradas así en el checkout) `boxCount` dice 8 y esto
   * dice las suyas. Solo vuelve al servidor como `seenTotalBoxes`, la señal de que una de
   * esas subs pide bajar a 1..8 cajas (planBoxFields, mix.ts). Obligatorio, como
   * `offerableFlavors`, para que tsc encuentre a todos los que construyen este tipo. Ver
   * boxCountsFromTotal (mix.ts).
   */
  totalBoxes: number;
  /**
   * Every recurring Seal line, dominant (most boxes) first.
   *
   * A subscription holds one line per flavor when the customer splits their boxes
   * ("2× Salty Lemon + 1× Salty Watermelon"). `mainItemId` / `currentVariantId` /
   * `flavor` describe lines[0] only, and exist for clients that predate the mix.
   * Required, not optional, so tsc finds all 3 producers of this type.
   */
  lines: SubscriptionLine[];
  /** Boxes per flavor, aggregated. One entry = a single flavor; 2+ = a mix. */
  composition: FlavorComposition[];
  /** `packed` = one pack-variant line (what every single-flavor sub uses).
   *  `split`  = one 1-box-variant line per flavor, with distributed unit prices. */
  shape: SubscriptionShape;
  /** Customer-facing flavor text: "Salty Lemon" or "2× Lemon · 1× Watermelon".
   *  Use this for display; `flavor` is the dominant label kept for back-compat. */
  flavorSummary: string;
  /** Σ quantity × unit price over recurring lines, in cents. Compared against the
   *  tier price to detect Seal dropping a custom price. */
  chargeTotalCents: number;
  /**
   * Server-computed gate for the mix builder: feature flag AND boxCount >= 2 AND the
   * subscription is active. One field so the FE needs no NEXT_PUBLIC flag and the
   * cohort can change with an env edit. Reading an existing mix is NOT gated by this.
   */
  canEditMix: boolean;
  /**
   * Los sabores que esta pantalla puede OFRECER hoy, calculados con el reloj del
   * servidor (`offerableFlavorKeys`, 2026-10-29): Raw no aparece como destino hasta su
   * lanzamiento aunque ya se lea bien. Mismo patrón que `canEditMix`, y obligatorio por
   * lo mismo: tsc encuentra a los 3 que construyen este tipo. El servidor lo vuelve a
   * mirar al guardar.
   */
  offerableFlavors: FlavorKey[];
  frequency: Frequency;
  frequencyLabel: string;
  /** DOMINANT flavor label. Unchanged for a single-flavor sub. */
  flavor: string;
  nextShipDate: string | null; // ISO
  nextBoxNumber: number | null;
  status: SubscriptionStatus;
  createdAt: string;
  withinCutoff: boolean;
  cutoffEndsAt: string | null;
  /**
   * Adelantar en espera (10-nov-2026): con un cobro de hace menos de 15 días, la tarjeta sale
   * en gris y dice desde qué día se puede (lib/charge-now-recent.ts). Calculado con el reloj del
   * servidor; null cuando ya se puede adelantar. Obligatorio, como `offerableFlavors`, para que
   * tsc encuentre a todos los que construyen este tipo. La ruta lo vuelve a mirar al cobrar.
   */
  chargeNowWait: ChargeNowWait | null;
  shippingAddress: SubscriptionAddress | null;
  payment: {
    cardExpiryMonth: string | null;
    cardExpiryYear: string | null;
    // NO `sealEditUrl` here on purpose. Seal's `edit_url` is a magic link into
    // Seal's OWN customer portal, which we must never expose: the premise of
    // this portal is that the customer never lands there (that UI is not ours,
    // it is not branded, it bypasses the retention wizard, and until
    // 2026-07-28 it also carried a PAUSE button that produced 86 pauses we
    // never saw). No component ever rendered it, but it travelled to the
    // client in every /api/subscription response. Removed 2026-07-28.
  };
  /**
   * Un cambio de líneas que se está terminando de aplicar (14-oct-2026). Presente solo
   * mientras `subscription_line_repairs` lo tiene pendiente: entonces las cajas, el importe
   * y la composición de arriba son los PEDIDOS, no la suma a medias que enseña Seal, y la
   * pantalla debe decirlo y no dejar cambiar nada hasta que termine. `stalled`: se ha quedado
   * a medias por algo que tiene que mirar una persona (y lo de arriba es lo que hay en Seal).
   */
  pendingChange?: { since: string; stalled: boolean } | null;
}

export interface SubscriptionAddress {
  firstName: string;
  lastName: string;
  address1: string;
  address2: string | null;
  city: string;
  postalCode: string;
  province: string | null;
  provinceCode: string | null;
  country: string;
  countryCode: string;
  phone: string | null;
}

export interface PricingResponse {
  currency: "EUR";
  perBox: readonly number[];
  isPlaceholder: boolean;
  lastUpdated: string;
}

export interface SkipResponse {
  skipped: boolean;
  newNextShipDate: string;
  undoExpiresAt: string;
}

export interface ChargeNowResponse {
  charged: boolean;
  // Estimada (hoy + un ciclo). El calendario real lo reconcilia el re-poll
  // tras la regeneración asíncrona de billing_attempts en Seal.
  newNextShipDate: string | null;
  /** La botella de la promo (lib/promo-bottle.ts): si se puso en la sub antes del cobro. */
  promoBottle?: "inactive" | "already" | "added" | "added_unseen" | "failed";
}

export interface CancelStep1Response {
  step: 1;
  data: {
    boxes: number;
    cards: number;
    drops: number;
    monthsInCircle: number;
  };
}

export interface CancelStep4Response {
  cancelled: true;
  lastShipDate: string;
  dropsHeldUntil: string | null; // null if 2nd cancel (immediate reset)
  cardsKept: number;
  cancelCount: number;
  /**
   * True when the customer keeps ANOTHER active subscription after this
   * cancel — the server preserves their sessions in that case, so the FE
   * must NOT log them out of the portal (audit 2026-07-08). Optional for
   * back-compat; absent → treat as false (single-sub exit behaviour).
   */
  retainsActiveSub?: boolean;
}

// ============ Drops ============

export interface DropsBalance {
  balance: number;
  lifetimeEarned: number;
  tierEarned: boolean;
  tierEarnedAt: string | null;
  streakMonths: number;
  claimableRewards: { rewardId: RewardId; threshold: number }[];
}

export interface PuzzleState {
  rewardId: RewardId;
  rewardThreshold: number;
  currentDrops: number;
  piecesRevealed: number;
  totalPieces: 16;
  percentComplete: number;
}

export interface ClaimResponse {
  claimed: true;
  fulfillmentMethod: "next_shipment" | "seat_reserved";
  remainingDrops: number;
}

// ============ Referral ============

/**
 * GET /api/referral/code — la tarjeta «Trae a alguien» de Mi LIT.
 *
 * Sin enlace para compartir a propósito (decisión del 9-oct): el amigo escribe
 * el código en el checkout. Sin ningún dato de los amigos: solo contadores.
 */
export interface ReferralCodeResponse {
  /** Programa abierto para este cliente (flag + no es B2B). Si es false, no se pinta nada. */
  enabled: boolean;
  /**
   * `active` con `code`; `pending` mientras el cron lo da de alta en Shopify (el
   * mismo día o el siguiente); `unavailable` si no se le puede dar (p. ej. B2B).
   */
  status: "active" | "pending" | "unavailable";
  code: string | null;
  /** Importes, para que el copy no los lleve escritos a mano. */
  friendAmountEur: number;
  rewardAmountEur: number;
  /** Amigos que pagaron con su código y cualificaron. */
  friendsJoined: number;
  rewards: {
    /** Esperando su cobro (se aplican 1-48 h antes). */
    queued: number;
    /** Ya puestos en su próximo cobro. */
    applied: number;
    /** Ya descontados en un cobro. */
    consumed: number;
    /** Fecha (ISO) del cobro que lleva aplicado un premio, si lo hay. */
    nextDiscountedChargeAt: string | null;
  };
  /** Página de condiciones del programa (REFERRAL_TERMS_URL), o null si no hay. */
  termsUrl: string | null;
}

// ============ The World ============

export interface EventListItem {
  id: string;
  city: "madrid" | "barcelona";
  title: string; // localized at API boundary
  description: string;
  datetime: string;
  heroImage: string | null;
  ticketUrl: string | null;
  saved: boolean;
}

export interface EventsResponse {
  city: "madrid" | "barcelona";
  heroEvent: EventListItem | null;
  upcoming: EventListItem[];
}

export interface MomentItem {
  id: string;
  imageUrl: string;
  caption: string;
}

export interface StoryItem {
  id: string;
  type: "feature" | "letter" | "recap";
  title: string;
  slug: string;
  coverImage: string | null;
  excerpt: string | null;
}

export interface BarcelonaWaitlistResponse {
  joined: true;
  position: number;
}

// ============ Account ============

export interface CustomerProfile {
  name: string;
  email: string;
  phone: string | null;
  memberSince: string;
  boxesReceived: number;
  languagePref: "en" | "es";
  tierEarned: boolean;
  /**
   * Server-computed from the Shopify customer tag `B2B`. Optional on purpose:
   * read as `=== true` everywhere, so an old cached response or any failure to
   * resolve it degrades to "retail customer", which is the portal as it was.
   */
  isB2B?: boolean;
  /**
   * Estado del formulario de perfilado. Se sirve desde /api/customer y NO desde
   * /api/hub/dashboard (2026-09-15): esa ruta 404ea sin suscripción viva, así
   * que desde allí el banner no llegaba a los pausados ni a los cancelados.
   *
   * Opcional para que una respuesta cacheada de antes del cambio degrade a "no
   * se enseña", que es el lado seguro.
   */
  profileSurvey?: { enabled: boolean; answered: boolean };
  /**
   * Sin botella dada ni prometida según las etiquetas de la máquina de las renovaciones
   * (lib/bottle-upsell.ts). Junto con la suscripción decide el aviso «Con 2 cajas o más, tu
   * próximo envío lleva botella de regalo». Opcional: si falta, no se enseña.
   */
  bottleAvailable?: boolean;
  /**
   * Wholesale account data, read from the customer's own Shopify record. This is
   * NOT the Seal subscription address (`Subscription.shippingAddress`): a
   * partner has no subscription, and these are the addresses that prefill their
   * checkout. Only sent in B2B mode.
   */
  business?: BusinessDetails | null;
}

/** One editable address block in the portal. */
export interface PortalAddress {
  company: string | null;
  address1: string | null;
  address2: string | null;
  city: string | null;
  postalCode: string | null;
  /** Derived from the postal code, never asked for. Read-only in the UI. */
  province: string | null;
  country: string | null;
  phone: string | null;
}

export interface BusinessDetails {
  /**
   * Where the boxes go: the customer's Shopify DEFAULT address, i.e. the one
   * Shopify prefills the shipping step with.
   */
  delivery: PortalAddress;
  /**
   * Fiscal data. `taxId` is the one field Shopify has nowhere to put on a
   * non-Plus customer, so it lives in the `lit_b2b.tax_id` metafield. The
   * address is a second, NON-default entry in the same Shopify address book,
   * pointed at by `lit_b2b.billing_address_id` — addresses carry no type of
   * their own, and keeping it native means it shows on the customer file and
   * can be picked at checkout.
   */
  billing: PortalAddress & {
    /** NIF/CIF. */
    taxId: string | null;
    /** True while there is no separate fiscal address: invoice = delivery. */
    sameAsDelivery: boolean;
  };
}

export interface ShippingAddress {
  street: string;
  city: string;
  postalCode: string;
  country: string;
}

export interface PaymentMethod {
  type: string; // "visa", "mastercard", etc.
  last4: string;
  shopifyUpdateUrl: string;
}

export interface OrderHistoryItem {
  id: string;
  orderNumber: string;
  date: string;
  total: number;
  currency: string;
  status: string;
  invoiceUrl: string | null;
}

export interface OrderAddress {
  firstName: string;
  lastName: string;
  address1: string;
  address2: string | null;
  city: string;
  postalCode: string;
  province: string | null;
  country: string;
  phone: string | null;
}

export interface OrderItem {
  id: string;
  title: string;
  variantTitle: string | null;
  quantity: number;
  price: number;
  imageUrl: string | null;
  sku: string | null;
}

export interface OrderFulfillmentStatus {
  status: "fulfilled" | "in_transit" | "pending" | "cancelled";
  shippedAt: string | null;
  deliveredAt: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  carrier: string | null;
}

export interface OrderDetail extends OrderHistoryItem {
  /** Same as `date` (createdAt) — labelled explicitly so the UI can show a "Fecha de confirmación" row. */
  confirmationDate: string;
  contact: { name: string; email: string; phone: string | null };
  shippingAddress: OrderAddress | null;
  billingAddress: OrderAddress | null;
  items: OrderItem[];
  subtotal: number;
  shippingPrice: number;
  tax: number;
  /** `total` from OrderHistoryItem is already the grand total; this is here for explicitness. */
  fulfillment: OrderFulfillmentStatus | null;
  shippingMethodTitle: string | null;
  cancelledAt: string | null;
  /** True when the order can be re-purchased (not cancelled + customer eligible). */
  canReorder: boolean;
}

// ============ Hub ============

export interface UpcomingShipment {
  /** ISO date of the scheduled shipment (from Seal billing_attempts). */
  date: string;
  /** Box # the customer will receive when this attempt completes. */
  boxNumber: number;
}

export interface HubDashboard {
  subscription: Subscription;
  drops: {
    balance: number;
    tierEarned: boolean;
    activeReward: PuzzleState | null;
    /** When the tier was earned — drives the TierPill "first seen" animation. */
    tierEarnedAt?: string | null;
    /**
     * Post-cancel only: when the 90-day drops hold releases
     * (cancellations.drops_release_at). Null/absent when there is no hold
     * (active sub, 2nd+ cancel, or another sub retained).
     */
    dropsReleaseAt?: string | null;
  };
  nextEvent: EventListItem | null;
  // `profileSurvey` vivía aquí hasta el 2026-09-15. Se fue a CustomerProfile:
  // esta respuesta es 404 cuando no hay suscripción viva, así que desde aquí el
  // formulario no llegaba ni a los pausados ni a los cancelados.
  /**
   * All upcoming shipments Seal has scheduled (pending billing attempts).
   * Excludes the next one already surfaced via `subscription.nextShipDate`.
   * Sorted by date ascending. Seal typically pre-schedules 5–6 in advance.
   */
  upcomingShipments: UpcomingShipment[];
  /**
   * Solo con la tarjeta de reactivar (2026-10-14): de qué baja viene. `unpaid` =
   * Seal la canceló por impago (texto propio: el último pago no pasó y la caja se
   * cobra mañana); `support` = la canceló atención desde el admin de Seal;
   * `portal` = baja hecha desde el portal.
   */
  reactivationKind?: "portal" | "unpaid" | "support" | null;
  /**
   * True while a re-anchor intent is still pending for this customer — i.e. a
   * frequency change is in flight and Seal hasn't finished regenerating +
   * re-anchoring the cadence yet. The Hub shows the "updating your calendar"
   * banner while this is true and keeps silently re-polling until it clears.
   */
  reanchorPending?: boolean;
}

export interface TimelineEntry {
  shipmentId: string;
  status: "scheduled" | "shipped" | "delivered";
  shippedAt: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  deliveredAt: string | null;
  boxNumber: number;
}

// ============ Tier ============

export interface TierResponse {
  earned: boolean;
  earnedAt: string | null;
  name: "INNER_CIRCLE";
}

// ============ Errors ============

export interface ApiError {
  error: string;
  message?: string;
}
