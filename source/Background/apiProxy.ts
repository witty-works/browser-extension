import {
  apiKeyFromStorage,
  DefaultBaseUrlKey,
  isDashboardAvailable,
  isStoredEndpointConfigured,
  registerCustomEndpointFromStorage,
  resolveBaseUrl,
  StorageKeys,
  X_KEY,
} from '../shared/constants';
import {
  CHECK_PATH,
  credentialHeaders,
  FEATURES_PATH,
  isTokenRefused,
  JSON_HEADERS,
  LLM_SUGGESTION_TIMEOUT_MS,
  REPHRASE_PATH,
} from '../shared/ApiServices/requests';
import type {Runtime} from 'webextension-polyfill';

import {
  ApiCancelMessage,
  ApiRequestMessage,
  ApiResponse,
} from '../shared/messages';
import {getStorage} from '../shared/platform/storage';
import {readTokens} from '../shared/tokenStore';
import {getNewAccessToken} from '../shared/utils';

/** How long a check or auth request may take before it counts as failed. */
const REQUEST_TIMEOUT_MS = 30_000;

interface Target {
  url: string;
  method: 'GET' | 'POST' | 'PUT';
  body?: string;
  timeout: number;
  /** Aborts the request when the content script cancels it. */
  signal?: AbortSignal;
}

/** Where each kind of request goes. The content script cannot pick a URL. */
const targetFor = (
  message: ApiRequestMessage,
  urlKey: string | undefined
): Target => {
  const {api, dashboard} = resolveBaseUrl(urlKey);
  switch (message.kind) {
    case 'check':
      return {
        url: `${api}${CHECK_PATH}`,
        method: 'POST',
        body: JSON.stringify(message.body),
        timeout: REQUEST_TIMEOUT_MS,
      };
    case 'rephrase':
      return {
        url: `${api}${REPHRASE_PATH}`,
        method: 'POST',
        body: JSON.stringify(message.body),
        timeout: LLM_SUGGESTION_TIMEOUT_MS,
      };
    case 'auth':
      return {
        url: `${api}v2.0/auth`,
        method: 'POST',
        timeout: REQUEST_TIMEOUT_MS,
      };
    case 'features':
      return {
        url: `${api}${FEATURES_PATH}`,
        method: 'GET',
        timeout: REQUEST_TIMEOUT_MS,
      };
    case 'ignoreWord':
      return {
        url: `${dashboard}api/user/language/ignore-words?${new URLSearchParams({
          false_positive: message.term ?? '',
        })}`,
        method: 'PUT',
        timeout: REQUEST_TIMEOUT_MS,
      };
  }
};

const noResponse = (statusText: string): ApiResponse => {
  return {
    ok: false,
    status: 0,
    statusText,
    data: null,
  };
};

const send = async (
  target: Target,
  credentials: {apiKey?: string; token?: string}
): Promise<ApiResponse> => {
  // Cancelled while the token was restored or refreshed: nothing to send.
  if (target.signal?.aborted) return noResponse('AbortError');
  // The timeout or the content script's cancel, whichever comes first
  // (AbortSignal.any needs Chrome 116).
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new DOMException('Timed out', 'TimeoutError')),
    target.timeout
  );
  const cancel = (): void => controller.abort(target.signal?.reason);
  target.signal?.addEventListener('abort', cancel, {once: true});
  try {
    let response: Response;
    try {
      response = await fetch(target.url, {
        method: target.method,
        headers: {...JSON_HEADERS, ...credentialHeaders(credentials)},
        body: target.body,
        signal: controller.signal,
      });
    } catch (error) {
      return noResponse(error instanceof Error ? error.name : 'Network error');
    }

    let data: unknown = null;
    if (response.ok && response.status !== 204) {
      try {
        data = await response.json();
      } catch (error) {
        return noResponse('Invalid JSON');
      }
    }
    return {
      ok: response.ok,
      status: response.status,
      statusText: response.statusText,
      data,
    };
  } finally {
    clearTimeout(timer);
    target.signal?.removeEventListener('abort', cancel);
  }
};

/**
 * Send with the stored bearer token. A refused token is refreshed once, for
 * all callers at once (getNewAccessToken), and the request retried once with
 * the new one.
 */
const sendWithToken = async (target: Target): Promise<ApiResponse> => {
  const stored = await readTokens();
  let {accessToken} = stored;
  // A browser restart or an extension update empties storage.session, where
  // the access token lives, while the refresh token stays in storage.local.
  // Refresh before sending: a request without a token is refused, and the
  // refused-token path below only refreshes a token that was sent.
  if (!accessToken && stored.refreshToken) {
    if ((await getNewAccessToken('')) === 'refreshed') {
      ({accessToken} = await readTokens());
    }
  }
  const response = await send(target, {token: accessToken});
  if (!accessToken || !isTokenRefused(response.status)) {
    if (response.ok) await rememberRefusedAfterRefresh(null);
    return response;
  }
  // Refused straight after a refresh already: refreshing again would not
  // help (an account the API does not let in) and would loop.
  if (accessToken === (await refusedAfterRefresh())) return response;

  if ((await getNewAccessToken(accessToken)) !== 'refreshed') return response;
  const {accessToken: refreshed} = await readTokens();
  if (!refreshed || refreshed === accessToken) return response;
  const retried = await send(target, {token: refreshed});
  await rememberRefusedAfterRefresh(
    isTokenRefused(retried.status) ? refreshed : null
  );
  return retried;
};

/**
 * Credentials go only to the endpoint they were stored for: while the stored
 * endpoint key names nothing, a request goes to the build default without
 * any (storedEndpoint.ts). A refused bearer token is refreshed once, for all
 * callers at once (getNewAccessToken), and the request retried once with the
 * new one.
 */
const proxy = async (
  message: ApiRequestMessage,
  signal: AbortSignal
): Promise<ApiResponse> => {
  const result = await getStorage().local.get(null);
  registerCustomEndpointFromStorage(result);
  const configured = isStoredEndpointConfigured(result);
  const urlKey = configured
    ? (result[StorageKeys.API_ENDPOINT_KEY] as string) || DefaultBaseUrlKey
    : undefined;

  if (message.kind === 'ignoreWord') {
    // The ignore list lives on the user's dashboard: nothing to send it to
    // in API-key mode, nor with credentials meant for another endpoint.
    if (!configured || !isDashboardAvailable(result)) {
      return noResponse('No dashboard');
    }
  }

  const target = {...targetFor(message, urlKey), signal};
  if (!configured) return send(target, {});

  const apiKey = X_KEY || apiKeyFromStorage(result);
  if (apiKey) return send(target, {apiKey});

  return sendWithToken(target);
};

/** The requests a content script may still cancel, by sender and id. */
const cancellable = new Map<string, AbortController>();

const cancelKey = (
  sender: Runtime.MessageSender | undefined,
  requestId: string
): string =>
  `${sender?.tab?.id ?? 'page'}:${sender?.frameId ?? 0}:${requestId}`;

/**
 * Make an API request for a content script, with the credentials only the
 * background holds, and answer with the status and the parsed data. A
 * request with an id can be cancelled by the same tab and frame
 * (cancelApiRequest); it then answers as status 0.
 */
export const proxyApiRequest = async (
  message: ApiRequestMessage,
  sender?: Runtime.MessageSender
): Promise<ApiResponse> => {
  const controller = new AbortController();
  // Registered before anything is awaited: a cancel sent right after the
  // request finds it.
  const key = message.requestId
    ? cancelKey(sender, message.requestId)
    : undefined;
  if (key) cancellable.set(key, controller);
  try {
    return await proxy(message, controller.signal);
  } finally {
    if (key && cancellable.get(key) === controller) cancellable.delete(key);
  }
};

/** Abort a request of the same sender; false if none is under way. */
export const cancelApiRequest = (
  message: ApiCancelMessage,
  sender: Runtime.MessageSender
): boolean => {
  const key = cancelKey(sender, message.requestId);
  const controller = cancellable.get(key);
  if (!controller) return false;
  cancellable.delete(key);
  controller.abort();
  return true;
};

/**
 * A token a refresh produced that the API refused all the same. No refresh is
 * started for it until a request succeeds again or the token expires, so a
 * refusal that passes does not block refreshes for the rest of the browser
 * session. Kept in storage.session, not in memory: an MV3 service worker
 * stops when idle, and would otherwise rotate the token again on every
 * wake-up. Never on disk: without storage.session it is not kept.
 */
interface RefusedToken {
  token: string;
  /** When the token expires (ms since the epoch); 0 if unknown. */
  expiresAt: number;
}

const refusedAfterRefresh = async (): Promise<string | null> => {
  const session = getStorage().session;
  if (!session) return null;
  const stored = (await session.get(StorageKeys.REFUSED_AFTER_REFRESH))[
    StorageKeys.REFUSED_AFTER_REFRESH
  ] as RefusedToken | null | undefined;
  if (!stored?.token) return null;
  if (stored.expiresAt && stored.expiresAt <= Date.now()) return null;
  return stored.token;
};

const rememberRefusedAfterRefresh = async (token: string | null) => {
  const session = getStorage().session;
  if (!session) return;
  if (token === null) {
    // One write per successful request otherwise: read first.
    const stored = await session.get(StorageKeys.REFUSED_AFTER_REFRESH);
    if (!stored[StorageKeys.REFUSED_AFTER_REFRESH]) return;
    await session.set({[StorageKeys.REFUSED_AFTER_REFRESH]: null});
    return;
  }
  const {expiresAt} = await readTokens();
  await session.set({
    [StorageKeys.REFUSED_AFTER_REFRESH]: {token, expiresAt} as RefusedToken,
  });
};
