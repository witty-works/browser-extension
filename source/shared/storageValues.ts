import type {FeatureFlag, IDomains} from './types';

/**
 * browser.storage returns `unknown`: a stored value is whatever an earlier
 * version of the extension, or a failed write, left there. These helpers give
 * the code the shape it expects, or the caller's default when the stored value
 * is missing or has another shape.
 */

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const asString = (value: unknown, fallback = ''): string =>
  typeof value === 'string' ? value : fallback;

export const asNumber = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

/**
 * The check delay in milliseconds. Earlier versions stored the dropdown's text
 * ("500"), so numeric text is read as well; anything else, or a negative
 * number, gives the default.
 */
export const asStoredDelay = (value: unknown, fallback: number): number => {
  const delay =
    typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof delay === 'number' && Number.isFinite(delay) && delay >= 0
    ? delay
    : fallback;
};

export const asBoolean = (value: unknown, fallback: boolean): boolean =>
  typeof value === 'boolean' ? value : fallback;

/** The strings of a stored list; an empty list for anything else. */
export const asStringList = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];

/** The entries of a stored object whose value is text; empty for anything else. */
export const asStringRecord = (value: unknown): Record<string, string> =>
  isRecord(value)
    ? Object.fromEntries(
        Object.entries(value).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string'
        )
      )
    : {};

/**
 * A stored `{type, list}` domain list, or undefined without a type. A type
 * without a list gets an empty one, so a malformed allow list locks every
 * domain rather than none (isOrgLocked).
 */
export const asDomains = (value: unknown): IDomains | undefined =>
  isRecord(value) && typeof value.type === 'string'
    ? {type: value.type, list: asStringList(value.list)}
    : undefined;

/**
 * Whether the organisation's domain list switches Witty off on `domain`: it is
 * on a deny list, or missing from an allow list.
 */
export const isOrgLocked = (
  domains: IDomains | undefined,
  domain: string
): boolean =>
  (domains?.type === 'deny' && domains.list.includes(domain)) ||
  (domains?.type === 'allow' && !domains.list.includes(domain));

/**
 * A PostHog invite flag payload: whether the invite is on, and after how many
 * accepted alternatives it is shown. Undefined if it is no object.
 */
export interface InviteFlag {
  active: boolean;
  triggerNumber: number | undefined;
}

export const asInviteFlag = (value: unknown): InviteFlag | undefined =>
  isRecord(value)
    ? {
        active: Boolean(value.active),
        triggerNumber:
          typeof value.triggerNumber === 'number'
            ? value.triggerNumber
            : undefined,
      }
    : undefined;

/**
 * The texts of a PostHog notification flag payload, a missing one as empty
 * text. Null if it is no object.
 */
export const asFeatureFlag = (value: unknown): FeatureFlag | null =>
  isRecord(value)
    ? {
        notificationHeadline_en: asString(value.notificationHeadline_en),
        notificationHeadline_de: asString(value.notificationHeadline_de),
        notificationText_en: asString(value.notificationText_en),
        notificationText_de: asString(value.notificationText_de),
        notificationButton_en: asString(value.notificationButton_en),
        notificationButton_de: asString(value.notificationButton_de),
      }
    : null;
