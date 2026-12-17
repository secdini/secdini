/**
 * What Argus needs from an access control system.
 *
 * The built-in provider is a webhook: anything that can make an HTTP request
 * posts its reads to `/api/access/reads`. A named provider goes further — it
 * owns the credential register and streams its own events, so the VMS knows
 * which badges are valid without anybody retyping them.
 */

export interface ProviderCredential {
  /** The badge number as it is presented at a reader. */
  tagId: string;
  /** The provider's own identifier, used to reconcile across syncs. */
  externalId: string;
  label: string;
  cardholder: string;
  active: boolean;
  expiresAt: number | null;
  /** Vehicle plate, where the access system records one. */
  plate?: string;
}

export interface ProviderReader {
  externalId: string;
  name: string;
  /** Panel or controller the reader hangs off, for grouping in the UI. */
  panel?: string;
}

export type AccessEventKind =
  | 'granted'
  | 'denied'
  | 'forced'
  | 'held'
  | 'unknown-badge'
  | 'other';

export interface ProviderEvent {
  /** The provider's event identifier, so replays can be discarded. */
  externalId: string;
  at: number;
  kind: AccessEventKind;
  readerExternalId: string;
  readerName: string;
  tagId: string;
  cardholder: string;
  /** The provider's own description, kept verbatim for the event log. */
  description: string;
}

export interface ProviderHealth {
  ok: boolean;
  detail: string;
}

export interface AccessProvider {
  readonly id: string;
  readonly label: string;

  /** Whether the provider is configured enough to be worth contacting. */
  configured(): boolean;

  /** Contact the system and report what happened, without changing anything. */
  test(): Promise<ProviderHealth>;

  /** Every credential the system holds, for reconciling the register. */
  credentials(): Promise<ProviderCredential[]>;

  /** Readers, so they can be mapped onto gates. */
  readers(): Promise<ProviderReader[]>;

  /**
   * Events since the cursor, newest cursor returned alongside. A provider that
   * cannot resume from a cursor returns what it has and a fresh cursor; the
   * caller de-duplicates on `externalId`.
   */
  events(cursor: string): Promise<{ events: ProviderEvent[]; cursor: string }>;
}
