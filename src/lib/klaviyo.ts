/**
 * Klaviyo client for LIT.
 *
 * Used for:
 *   - trackEvent: fires custom events that Klaviyo flows can pick up
 *     (tier_unlocked, reward_claimed, winback_d14, winback_d30, confirmation_sent,
 *     first_login_completed)
 *   - upsertProfile: updates profile properties (language_pref, whatsapp_opt_in,
 *     drops_balance, tier_earned)
 *
 * API revision: 2024-10-15. See reference_klaviyo_credentials.md.
 */

const KLAVIYO_API_BASE = "https://a.klaviyo.com/api";
const REVISION = "2024-10-15";

function key(): string {
  const k = process.env.KLAVIYO_PRIVATE_API_KEY;
  if (!k) throw new Error("KLAVIYO_PRIVATE_API_KEY not set");
  return k;
}

export type KlaviyoEvent =
  // Encuesta de perfilado completada (2026-09-22). Dispara el flow de dos
  // emails con el cupón de 5 €. El nombre va con mayúsculas y espacios, a
  // diferencia del resto: es el nombre EXACTO de la métrica que Kiko tiene
  // cableada en Klaviyo, y los emails leen `event.discount_code` y
  // `event.discount_expires_label` literalmente.
  | "Profile Survey Completed"
  // Compra del LIT Discovery Set (2026-09-24). Dispara el flow de cinco emails
  // con el cupón de 4,99 €. Mayúsculas y espacios como el de arriba y por lo
  // mismo: es el nombre EXACTO de la métrica cableada en Klaviyo, y las
  // plantillas leen `event.discount_code` y `event.discount_expires_label`
  // literalmente. Cambiarlo aquí obliga a editar los cinco emails.
  | "Discovery Set Purchased"
  // Discovery Set + suscripción en el MISMO pedido (2026-10-09): en vez del
  // código, los 4,99 € se aplican a su primera renovación en Seal. Sale cuando
  // el crédito ya está puesto (lib/discovery-renewal-credit). Sin flow colgado
  // todavía: existe para poder montar el aviso al cliente sin tocar código.
  | "Discovery Set Renewal Credit"
  | "tier_unlocked"
  | "reward_claimed"
  | "winback_d14"
  | "winback_d30"
  | "confirmation_sent"
  | "first_login_completed"
  | "subscription_cancelled"
  | "retention_discount_accepted"
  | "subscription_reactivated"
  | "subscription_skip"
  | "skip_flow_started"
  | "skip_retained"
  | "subscription_charge_now"
  | "subscription_renewal_reminder"
  | "drops_earned"
  | "email_change_requested"
  // Dunning (2026-07-28). Fired from the Seal webhook when a charge fails, on
  // the FIRST failure of each cycle — see lib/dunning.ts. Seal retries 4 times
  // and then auto-cancels, so this is the trigger that has to beat Seal's own
  // email to the inbox.
  | "payment_failed"
  // Fired when Seal reports a subscription paused. The PAUSE button was removed
  // from Seal's customer portal on 2026-07-28, so new pauses should be rare;
  // the event exists so the 86 already-paused customers can be walked back into
  // the portal to resume.
  | "subscription_paused"
  | "subscription_resumed"
  // Fired from the Seal webhook on subscription/payment_method_updated. Exists so
  // the dunning flow can stop chasing a customer who already fixed their card:
  // without it, the "last chance" email 48 h later goes to people who solved the
  // problem the same day, which is the fastest way to make a rescued customer
  // regret coming back.
  | "payment_method_updated"
  // Referidos, fase 0 (2026-10-10). Los dos van a QUIEN INVITA y NUNCA llevan
  // datos del amigo (ni nombre ni email): decirle a alguien que una persona
  // concreta ha comprado es dar un dato personal de esa persona sin su permiso.
  //
  // referral_friend_joined: un amigo pagó con su código y cualificó. Lo dispara la
  // cualificación (lib/referral-reward.ts) con uniqueId por conversión, así que un
  // reintento no repite el email.
  | "referral_friend_joined"
  // referral_reward_applied: el cron acaba de poner los 10 € en su próximo cobro
  // (se aplican 1-48 h antes). Sirve para un aviso «tu entrega de mañana llega con
  // 10 € menos»; el flow es opcional.
  | "referral_reward_applied"
  // referral_shared: copió su código o lo compartió desde Mi LIT. Solo el canal
  // (copy | whatsapp | native), para medir qué parte de la base comparte.
  | "referral_shared"
  // Un «Adelantar» que la tarjeta rechazó después de que Seal lo aceptara
  // (2026-10-14, lib/charge-now-recovery.ts). Sale cuando el calendario ya está
  // arreglado: `outcome` dice si se reintenta mañana (`retry_tomorrow`) o si el
  // pedido se queda en su fecha porque lo bloqueó el antifraude (`date_kept`).
  // Seal no manda billing_attempt/failed para un cobro manual, así que sin esto
  // el único aviso era el email de Seal.
  | "charge_now_failed"
  // Bajas que NO pasan por el portal (2026-10-14, lib/cancel-notice.ts), al día
  // siguiente y solo si siguen canceladas. Eventos propios y no
  // `subscription_cancelled`: el portal no deja reactivar estas bajas, y el
  // email de ese flow lleva «Reactivar mis pedidos» al portal.
  | "subscription_cancelled_unpaid"
  | "subscription_cancelled_support"
  // Permanencia de 2 entregas (2026-11-30, lib/scheduled-cancel.ts). La baja pedida antes de
  // que se cobre la 2.ª entrega no cancela al momento:
  //  - subscription_cancel_scheduled: al pedirla. `secondDeliveryDate` = el cobro de la 2.ª.
  //    NO es `subscription_cancelled` porque sus flows dicen «Hemos parado tus envíos» y la 2.ª
  //    aún tiene que salir. SIN FLOW todavía: el email de «hemos recibido tu baja» se crea en
  //    Klaviyo (solo por la UI).
  //  - subscription_cancel_withdrawn: el cliente pulsó «Mantener mi plan».
  // Cuando la 2.ª se cobra y la baja se cierra sale el `subscription_cancelled` de siempre, con
  // `afterCommitment: true` y `lastShipDate` = la 2.ª entrega.
  | "subscription_cancel_scheduled"
  | "subscription_cancel_withdrawn"
  // Cambios que el cliente guarda en su suscripción (2026-10-19, lib/sub-change-events).
  // Cada uno dispara un email de confirmación de CRM (SUB-03, SUB-04 y SUB-05): un
  // evento por cambio guardado, solo cuando Seal lo confirma, y nunca en dry run ni si
  // no cambia nada. Los nombres son los EXACTOS de las métricas que ya existen en
  // Klaviyo, y los emails leen sus propiedades literalmente.
  | "subscription_address_updated"
  | "subscription_flavor_updated"
  | "subscription_plan_updated"
  // Pedido que lleva 3 días en un punto de recogida sin recoger (SUB-08, 2026-10-20).
  // Lo emite el cron diario `pickup-reminder` (lib/pickup-reminder) con el estado de
  // entrega de Hive, una vez por pedido. `daysAtPickup` va como NÚMERO: el flow lo filtra así.
  | "pickup_point_reminder";

// Transient-failure retry budget. Klaviyo throttles /events/ (429) and can 5xx
// under load; without a retry a single hiccup on a high-volume day (e.g. the
// renewal-reminder spike) silently drops that profile's event and the daily
// crons can't recover it (their window has moved on). trackEvent/upsertProfile
// are effectively idempotent (event ingestion + profile upsert), so retrying is
// safe. We retry 429/5xx and network errors only; other 4xx fail fast.
const KLAVIYO_MAX_RETRIES = 3;
const KLAVIYO_BACKOFF_MS = 400;
const klaviyoSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

class KlaviyoClient {
  private async req<T>(path: string, init?: RequestInit, attempt = 0): Promise<T> {
    try {
      const res = await fetch(`${KLAVIYO_API_BASE}${path}`, {
        ...init,
        headers: {
          Authorization: `Klaviyo-API-Key ${key()}`,
          revision: REVISION,
          accept: "application/vnd.api+json",
          "content-type": "application/vnd.api+json",
          ...(init?.headers ?? {}),
        },
      });
      if (!res.ok) {
        if (attempt < KLAVIYO_MAX_RETRIES && (res.status === 429 || res.status >= 500)) {
          await klaviyoSleep(KLAVIYO_BACKOFF_MS * (attempt + 1));
          return this.req<T>(path, init, attempt + 1);
        }
        const body = await res.text().catch(() => "");
        throw new Error(`Klaviyo ${res.status}: ${body}`);
      }
      // 202 / 204 returns may have empty body
      if (res.status === 202 || res.status === 204) return undefined as T;
      return res.json() as Promise<T>;
    } catch (err) {
      // fetch() itself rejected (network/DNS/reset). Retry — but never retry an
      // HTTP error we already chose not to retry above, nor a caller abort.
      const name = (err as { name?: string }).name;
      const isHttpError = err instanceof Error && err.message.startsWith("Klaviyo ");
      if (attempt < KLAVIYO_MAX_RETRIES && !isHttpError && name !== "AbortError") {
        await klaviyoSleep(KLAVIYO_BACKOFF_MS * (attempt + 1));
        return this.req<T>(path, init, attempt + 1);
      }
      throw err;
    }
  }

  /**
   * Fire a custom event for a profile (identified by email). Klaviyo flows
   * triggered by `metric=event_name` will fan out from here.
   */
  async trackEvent(
    event: KlaviyoEvent,
    email: string,
    properties: Record<string, unknown> = {},
    opts: {
      /**
       * Clave de deduplicación de Klaviyo. Con ella, un reintento del mismo
       * envío NO vuelve a disparar el flow ni manda un segundo email. Sin ella,
       * Klaviyo trata cada POST como un evento nuevo.
       */
      uniqueId?: string;
      /**
       * Id de cliente de Shopify. Se manda además del email para que el perfil
       * de Klaviyo quede atado al cliente aunque luego cambie de correo.
       */
      externalId?: string;
    } = {},
  ): Promise<void> {
    const profileAttrs: Record<string, unknown> = { email };
    if (opts.externalId) profileAttrs.external_id = opts.externalId;

    const attributes: Record<string, unknown> = {
      properties,
      metric: { data: { type: "metric", attributes: { name: event } } },
      profile: { data: { type: "profile", attributes: profileAttrs } },
    };
    if (opts.uniqueId) attributes.unique_id = opts.uniqueId;

    await this.req("/events/", {
      method: "POST",
      body: JSON.stringify({ data: { type: "event", attributes } }),
    });
  }

  /**
   * Upsert profile properties — used to sync language pref, opt-ins, drops
   * balance, tier status to Klaviyo for use in flow logic and email merge tags.
   */
  async upsertProfile(
    email: string,
    properties: Record<string, unknown>,
  ): Promise<void> {
    await this.req("/profile-import/", {
      method: "POST",
      body: JSON.stringify({
        data: {
          type: "profile",
          attributes: {
            email,
            properties,
          },
        },
      }),
    });
  }
}

export const klaviyo = new KlaviyoClient();
