import React, {useEffect, useState} from 'react';
import browser from 'webextension-polyfill';
import {useTranslation} from 'react-i18next';

import {namespaces} from '../i18n/i18n.constants';
import CheckPreferences from '../shared/components/CheckPreferences/CheckPreferences';
import {
  applyLevelToDisabled,
  AuthMode,
  BaseUrl,
  BaseUrls,
  CUSTOM_BASE_URL_KEY,
  DefaultBaseUrlKey,
  HelpLinks,
  isAcceptableEndpointUrl,
  ProficiencyLevel,
  registerCustomEndpoint,
  registerCustomEndpointFromStorage,
  StorageKeys,
} from '../shared/constants';
import {
  logOut,
  signOutThroughBackground,
  storeInLocalStorage,
} from '../shared/utils';
import {
  confirmBeforeChecking,
  ConfirmBeforeChecking,
} from '../shared/confirmBeforeChecking';
import {
  getCategories,
  getConfigOptions,
  setApiKey,
  setBaseUrls,
} from '../shared/ApiServices/requests';
import {
  ICategoriesResponse,
  ICategory,
  ICategoryGroup,
  IConfigOption,
  IConfigOptionsResponse,
} from '../shared/types';
import {sendErrorToSentry} from '../shared/errorUtils';
import './Options.scss';
import {asString, isRecord} from '../shared/storageValues';

/**
 * Options page: connection, customisation and category settings.
 *
 * This page used to double as the OAuth landing page — the dashboard redirected
 * here with `access_token` in the query string and the component wrote it
 * straight into storage. `options.html` was web-accessible at the time, so any
 * website could navigate to it and inject its own tokens. Sign-in now runs
 * through `identity.launchWebAuthFlow` in the background worker, where the
 * browser hands the redirect only to the extension.
 *
 * Invariants (AUTH_SECURITY_PLAN.md §4):
 *
 *  1. Credentials and endpoints change only through deliberate action *here*.
 *  2. Changing either clears the other — a key or token issued by one
 *     deployment must never reach another.
 *  3. `https` is required, loopback excepted, so credentials never travel in
 *     plaintext.
 *  4. A custom endpoint never becomes the build default.
 */
const Options: React.FC = () => {
  const {t} = useTranslation(namespaces.options);

  const [mode, setMode] = useState<AuthMode>('account');
  const [dashboard, setDashboard] = useState('');
  const [api, setApi] = useState('');
  const [clientId, setClientId] = useState('');
  const [apiKeyValue, setApiKeyValue] = useState('');
  const [current, setCurrent] = useState<string>(DefaultBaseUrlKey);

  const [orthography, setOrthography] = useState(true);
  const [llmAlternatives, setLlmAlternatives] = useState(false);
  const [confirmChecking, setConfirmChecking] = useState<ConfirmBeforeChecking>(
    {enabled: false, forced: false, pending: false}
  );
  const [categories, setCategories] = useState<ICategory[]>([]);
  const [categoryGroups, setCategoryGroups] = useState<ICategoryGroup[]>([]);
  const [categoriesError, setCategoriesError] = useState(false);
  // The endpoint is resolved from storage asynchronously. Without this flag the
  // category fetch runs on mount while BASE_URL_API is still empty, bails out,
  // and never retries — `current` keeps its initial value, so nothing re-triggers
  // the effect.
  const [endpointReady, setEndpointReady] = useState(false);
  const [configOptions, setConfigOptions] = useState<
    Record<string, IConfigOption>
  >({});
  const [languageFormat, setLanguageFormat] = useState<Record<string, string>>(
    {}
  );
  const [disabledCategories, setDisabledCategories] = useState<string[]>([]);

  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const redirectUri = browser.identity?.getRedirectURL
    ? browser.identity.getRedirectURL()
    : '';

  useEffect(() => {
    browser.storage.local
      .get(null)
      .then((result) => {
        // The options page makes its own API call (the category list), so it has
        // to resolve the endpoint like every other context does — otherwise
        // BASE_URL_API is empty and the request is silently skipped.
        registerCustomEndpointFromStorage(result);
        setBaseUrls(
          (result[StorageKeys.API_ENDPOINT_KEY] as string) || DefaultBaseUrlKey
        );

        const stored = result[StorageKeys.CUSTOM_ENDPOINT] as
          BaseUrl | undefined;
        if (stored) {
          setDashboard(stored.dashboard || '');
          setApi(stored.api || '');
          setClientId(stored.oauth_client_id || '');
        }
        setMode(
          result[StorageKeys.AUTH_MODE] === 'apiKey' ? 'apiKey' : 'account'
        );
        const storedApiKey = result[StorageKeys.API_KEY];
        setApiKeyValue(
          isRecord(storedApiKey) ? asString(storedApiKey.value) : ''
        );
        setCurrent(
          asString(result[StorageKeys.API_ENDPOINT_KEY]) || DefaultBaseUrlKey
        );
        setEndpointReady(true);
        setOrthography(result[StorageKeys.ORTHOGRAPHY] !== false);
        setLlmAlternatives(!!result[StorageKeys.LLM_ALTERNATIVES]);
        setConfirmChecking(confirmBeforeChecking(result));
        setDisabledCategories(
          (result[StorageKeys.DISABLED_CATEGORIES] as string[]) || []
        );
        setLanguageFormat(
          (result[StorageKeys.LANGUAGE_FORMAT] as Record<string, string>) || {}
        );
      })
      .catch(sendErrorToSentry);
  }, []);

  // Fetched rather than read from storage: /v2.0/categories is unauthenticated
  // and cacheable, and unlike /v2.0/auth it answers the same for a deployment
  // running on API keys alone.
  useEffect(() => {
    if (!endpointReady) {
      return;
    }

    const request = getCategories(browser.i18n?.getUILanguage?.() || 'en-US');
    if (!request.url || !request.config) {
      return;
    }

    fetch(request.url, request.config)
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(String(response.status));
        }
        const body: ICategoriesResponse = await response.json();
        setCategories(body.categories || []);
        setCategoryGroups(body.groups || []);
        setCategoriesError(false);
      })
      .catch(() => {
        // A deployment that does not serve the endpoint simply gets no section.
        setCategoriesError(true);
        setCategories([]);
      });

    const optionsRequest = getConfigOptions();
    if (optionsRequest.url && optionsRequest.config) {
      fetch(optionsRequest.url, optionsRequest.config)
        .then(async (response) => {
          if (!response.ok) {
            throw new Error(String(response.status));
          }
          const body: IConfigOptionsResponse = await response.json();
          setConfigOptions(body.options || {});
        })
        .catch(() => setConfigOptions({}));
    }
  }, [endpointReady, current]);

  const setFormatField = (field: string, value: string) => {
    // An empty choice removes the field entirely rather than storing a blank,
    // so the API falls back to its own default instead of being sent ''.
    const next = {...languageFormat};
    if (value) {
      next[field] = value;
    } else {
      delete next[field];
    }

    setLanguageFormat(next);
    storeInLocalStorage(StorageKeys.LANGUAGE_FORMAT, next);
  };

  const withTrailingSlash = (value: string) =>
    value.endsWith('/') ? value : `${value}/`;

  const saveConnection = async () => {
    setError('');
    setNotice('');

    if (!isAcceptableEndpointUrl(api)) {
      setError(t('invalidUrl'));
      return;
    }

    if (mode === 'account') {
      if (!isAcceptableEndpointUrl(dashboard)) {
        setError(t('invalidUrl'));
        return;
      }
      if (!clientId.trim()) {
        setError(t('clientIdRequired'));
        return;
      }
    } else if (!apiKeyValue.trim()) {
      setError(t('apiKeyRequired'));
      return;
    }

    // PostHog settings come from the build default: a self-hoster has no reason
    // to supply them, and leaving them undefined breaks analytics init.
    const template = BaseUrls[DefaultBaseUrlKey];
    const endpoint: BaseUrl = {
      // No dashboard in API-key mode — the dashboard-backed UI is hidden, so an
      // empty value here is what makes `isDashboardAvailable` false.
      dashboard: mode === 'account' ? withTrailingSlash(dashboard.trim()) : '',
      api: withTrailingSlash(api.trim()),
      oauth_client_id: mode === 'account' ? clientId.trim() : '',
      posthog_url: template?.posthog_url || '',
      posthog_key: template?.posthog_key || '',
    };

    try {
      // Before the switch, so the old endpoint's token is never stored beside
      // the new key, where another context could read the two together, and
      // is revoked on the dashboard that issued it.
      await signOutThroughBackground();
      registerCustomEndpoint(endpoint);
      await browser.storage.local.set({
        [StorageKeys.CUSTOM_ENDPOINT]: endpoint,
        [StorageKeys.API_ENDPOINT_KEY]: CUSTOM_BASE_URL_KEY,
        [StorageKeys.AUTH_MODE]: mode,
        // Stored together with the endpoint it belongs to, so it can never be
        // presented to a different deployment.
        [StorageKeys.API_KEY]:
          mode === 'apiKey'
            ? {endpoint: CUSTOM_BASE_URL_KEY, value: apiKeyValue.trim()}
            : {endpoint: '', value: ''},
      });

      // Invariant 2: credentials never survive a connection change.
      await logOut();
      setApiKey(mode === 'apiKey' ? apiKeyValue.trim() : '');
      setCurrent(CUSTOM_BASE_URL_KEY);
      setNotice(t('saved'));
    } catch (caught) {
      sendErrorToSentry(caught);
      setError(String(caught));
    }
  };

  const reset = async () => {
    setError('');
    setNotice('');

    try {
      // Credentials first, then the key, then the custom endpoint. Clearing
      // the credentials after switching the key would leave a moment in which
      // the custom endpoint's token sits beside the default key; removing the
      // custom endpoint before switching would leave 'Custom' naming nothing,
      // for good if the page closes in between.
      await signOutThroughBackground();
      await logOut();
      await browser.storage.local.set({
        [StorageKeys.API_ENDPOINT_KEY]: DefaultBaseUrlKey,
      });
      registerCustomEndpoint(null);
      await browser.storage.local.remove([
        StorageKeys.CUSTOM_ENDPOINT,
        StorageKeys.API_KEY,
        StorageKeys.AUTH_MODE,
      ]);
      setApiKey('');
      setMode('account');
      setDashboard('');
      setApi('');
      setClientId('');
      setApiKeyValue('');
      setCurrent(DefaultBaseUrlKey);
      setNotice(t('resetDone'));
    } catch (caught) {
      sendErrorToSentry(caught);
      setError(String(caught));
    }
  };

  const setCategoryLevel = (category: ICategory, level: ProficiencyLevel) => {
    const next = applyLevelToDisabled(
      category.key,
      category.advanced_key,
      level,
      disabledCategories
    );

    setDisabledCategories(next);
    storeInLocalStorage(StorageKeys.DISABLED_CATEGORIES, next);
  };

  return (
    <div className='witty-options'>
      <h1>{t('settingsHeadline')}</h1>

      <section>
        <h2>{t('connectionHeadline')}</h2>
        <p>{t('endpointIntro')}</p>
        <p className='witty-options-warning'>{t('endpointWarning')}</p>
        <p className='witty-options-muted'>{t('signOutNotice')}</p>
        <p className='witty-options-muted'>
          <a
            href={HelpLinks.ownServer}
            target='_blank'
            rel='noopener noreferrer'
          >
            {t('helpOwnServer')}
          </a>
          {' · '}
          <a
            href={HelpLinks.withoutDashboard}
            target='_blank'
            rel='noopener noreferrer'
          >
            {t('helpWithoutDashboard')}
          </a>
        </p>
        <p className='witty-options-muted'>
          {t('currentEndpoint')}: <code>{current}</code>
        </p>

        <label>
          <input
            type='radio'
            name='auth-mode'
            id='mode-account'
            checked={mode === 'account'}
            onChange={() => setMode('account')}
          />
          &nbsp;{t('modeAccount')}
        </label>
        <label>
          <input
            type='radio'
            name='auth-mode'
            id='mode-api-key'
            checked={mode === 'apiKey'}
            onChange={() => setMode('apiKey')}
          />
          &nbsp;{t('modeApiKey')}
        </label>

        <label htmlFor='api-url'>{t('apiUrl')}</label>
        <input
          id='api-url'
          type='url'
          inputMode='url'
          placeholder='https://api.example.com/'
          value={api}
          onChange={(event) => setApi(event.target.value)}
        />

        {mode === 'account' && (
          <>
            <label htmlFor='dashboard-url'>{t('dashboardUrl')}</label>
            <input
              id='dashboard-url'
              type='url'
              inputMode='url'
              placeholder='https://dashboard.example.com/'
              value={dashboard}
              onChange={(event) => setDashboard(event.target.value)}
            />

            <label htmlFor='client-id'>{t('oauthClientId')}</label>
            <input
              id='client-id'
              type='text'
              value={clientId}
              onChange={(event) => setClientId(event.target.value)}
            />

            {redirectUri && (
              <p className='witty-options-muted'>
                {t('redirectUriHint')} <code>{redirectUri}</code>
              </p>
            )}
          </>
        )}

        {mode === 'apiKey' && (
          <>
            <label htmlFor='api-key'>{t('apiKey')}</label>
            <input
              id='api-key'
              type='password'
              autoComplete='off'
              value={apiKeyValue}
              onChange={(event) => setApiKeyValue(event.target.value)}
            />
            <p className='witty-options-muted'>{t('apiKeyHint')}</p>
          </>
        )}

        {error && <p className='witty-options-error'>{error}</p>}
        {notice && <p className='witty-options-notice'>{notice}</p>}

        <div className='witty-options-actions'>
          <button type='button' id='save-connection' onClick={saveConnection}>
            {t('save')}
          </button>
          <button
            type='button'
            id='reset-connection'
            className='secondary'
            onClick={reset}
          >
            {t('reset')}
          </button>
        </div>
      </section>

      <section id='confirm-before-checking-section'>
        <label>
          <input
            type='checkbox'
            id='opt-confirm-before-checking'
            checked={confirmChecking.enabled}
            disabled={confirmChecking.forced}
            aria-describedby='opt-confirm-before-checking-hint'
            onChange={(event) => {
              const enabled = event.target.checked;
              setConfirmChecking({enabled, forced: false, pending: false});
              storeInLocalStorage(StorageKeys.CONFIRM_BEFORE_CHECKING, enabled);
            }}
          />
          &nbsp;{t('confirmBeforeChecking')}
        </label>
        <p
          id='opt-confirm-before-checking-hint'
          className='witty-options-muted'
        >
          {t('confirmBeforeCheckingHint')}
          {confirmChecking.forced && (
            <> {t('lockedInfo', {ns: namespaces.pages.popup})}</>
          )}
        </p>
      </section>

      <CheckPreferences
        orthography={orthography}
        onOrthographyChange={(enabled) => {
          setOrthography(enabled);
          storeInLocalStorage(StorageKeys.ORTHOGRAPHY, enabled);
        }}
        llmAlternatives={llmAlternatives}
        onLlmAlternativesChange={(enabled) => {
          setLlmAlternatives(enabled);
          storeInLocalStorage(StorageKeys.LLM_ALTERNATIVES, enabled);
        }}
        configOptions={configOptions}
        languageFormat={languageFormat}
        onFormatFieldChange={setFormatField}
        categories={categories}
        categoryGroups={categoryGroups}
        disabledCategories={disabledCategories}
        onCategoryLevelChange={setCategoryLevel}
        categoriesError={categoriesError}
      />
    </div>
  );
};

export default Options;
