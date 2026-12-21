import * as Sentry from '@sentry/react';
import {
  SENTRY_PRIVACY_OPTIONS,
  sentryIntegrations,
} from '../shared/sentryOptions';
import browser, {type Storage} from 'webextension-polyfill';
import {
  resolveBaseUrl,
  StorageKeys,
  wittyVersion,
  exposeWittyIdAllowList,
  DefaultBaseUrlKey,
  isDashboardAvailable,
  registerCustomEndpointFromStorage,
} from '../shared/constants';
import defaultConfig from '../witty.config.json';
import {
  getDomainWithoutSubdomain,
  makeAuthRequest,
  shouldInjectIntoWindow,
  isSignedInResult,
} from '../shared/utils';
import {sendErrorToSentry} from '../shared/errorUtils';
import {registerErrorReporter} from '../shared/errorReporting';
import {customRender, getAppElement} from './utils';
import {initI18n} from '../i18n/i18n';
import {setBaseUrls} from '../shared/ApiServices/requests';
import {v4 as uuidv4} from 'uuid';
import {isMicrosoftOnline} from '../shared/DOMutils';
import {registerStorage} from '../shared/platform/storage';
import {webextensionStorage} from '../shared/platform/webextensionStorage';
import {asDomains, asString, asStringList} from '../shared/storageValues';

registerStorage(webextensionStorage);
initI18n();

const handleDomainsFromDashboard = (newValue: unknown, scriptId: string) => {
  const currentDomain = getDomainWithoutSubdomain(window.location.hostname);
  const currentDomainOnList = asStringList(newValue).includes(currentDomain);
  customRender(!currentDomainOnList, scriptId);
};

const storageChange = (
  changes: Record<string, Storage.StorageChange>,
  scriptId: string
) => {
  const currentDomain = getDomainWithoutSubdomain(window.location.hostname);
  for (const [item, change] of Object.entries(changes)) {
    if (item === StorageKeys.DOMAINS) {
      handleDomainsFromDashboard(change.newValue, scriptId);
    }

    if (item === StorageKeys.ORGANIZATION_DOMAINS) {
      const orgDomains = asDomains(change.newValue);
      const isOnOrgDomainList =
        (orgDomains?.type === 'deny' &&
          orgDomains.list.includes(currentDomain)) ||
        (orgDomains?.type === 'allow' &&
          !orgDomains.list.includes(currentDomain));
      customRender(!isOnOrgDomainList, scriptId);
    }
  }
};

const initialize = () => {
  const sentryDSN = defaultConfig.SENTRY_DSN;
  const {SENTRY_SAMPLE_RATE: sentrySampleRate} = defaultConfig;
  const domain = getDomainWithoutSubdomain(window.location.hostname);
  const scriptId = uuidv4();

  const wittyIsInstalledElement = document.createElement('witty-is-installed');
  document.body.appendChild(wittyIsInstalledElement);

  if (
    Array.isArray(exposeWittyIdAllowList) &&
    exposeWittyIdAllowList.includes(domain)
  ) {
    wittyIsInstalledElement.setAttribute('extension-id', browser.runtime.id);
    wittyIsInstalledElement.setAttribute('extension-version', wittyVersion);

    browser.storage.local
      .get(null)
      .then((result) => {
        const wittyTeam = asString(result[StorageKeys.TEAM_NAME]);
        wittyIsInstalledElement.setAttribute('extension-team', wittyTeam);

        const apiEndpoint =
          asString(result[StorageKeys.API_ENDPOINT_KEY]) || DefaultBaseUrlKey;
        registerCustomEndpointFromStorage(result);
        setBaseUrls(apiEndpoint);

        if (!isSignedInResult(result) && isDashboardAvailable(result)) {
          // Points at the dashboard's own login page. It deliberately no longer
          // carries a `redirect_uri` back into the extension: the extension can
          // only be signed in from its own UI now, via the OAuth flow the
          // background worker runs. A page-supplied URL that hands credentials
          // to the extension is exactly the pattern that was removed.
          const loginUrl = `${resolveBaseUrl(apiEndpoint).dashboard}login`;
          wittyIsInstalledElement.setAttribute('login-url', loginUrl);
        }
      })
      .catch(sendErrorToSentry);
  }

  browser.storage.local
    .get(null)
    .then((result) => {
      const orgDomains = asDomains(result[StorageKeys.ORGANIZATION_DOMAINS]);
      const isOnOrgDomainList =
        (orgDomains?.type === 'deny' && orgDomains.list.includes(domain)) ||
        (orgDomains?.type === 'allow' && !orgDomains.list.includes(domain));

      const isOnPersonalDomainList = asStringList(
        result[StorageKeys.DOMAINS]
      ).includes(domain);
      const shouldDisable =
        isOnOrgDomainList ||
        isOnPersonalDomainList ||
        defaultConfig.DISABLED_SITES.includes(domain) ||
        isMicrosoftOnline(window.location.href);
      customRender(!shouldDisable, scriptId);
    })
    .catch(sendErrorToSentry);

  browser.storage.onChanged.addListener((changes) =>
    storageChange(changes, scriptId)
  );
  makeAuthRequest();

  const orphanMessageId = `${browser.runtime.id}orphanCheck`;
  window.dispatchEvent(new Event(orphanMessageId));
  window?.addEventListener(orphanMessageId, unregisterOrphan);

  async function unregisterOrphan() {
    if (!browser.runtime.id) {
      const el = getAppElement();
      if (el) {
        try {
          const {safeUnmountAndRemove} = await import('./utils');
          safeUnmountAndRemove(el as HTMLElement);
        } catch (err) {
          try {
            el.remove();
          } catch (err2) {
            // ignore
          }
        }
      }
      browser.storage.onChanged.removeListener((changes) =>
        storageChange(changes, scriptId)
      );
      window.removeEventListener(orphanMessageId, unregisterOrphan);
    }
  }

  if (sentryDSN) {
    Sentry.init({
      dsn: sentryDSN,
      // The release the source maps were uploaded to (webpack.config.js).
      release: process.env.SENTRY_RELEASE,
      // No browserTracingIntegration: it names its spans, and the transaction
      // of every error event, after the path of the page this runs in.
      integrations: sentryIntegrations(),
      sampleRate: sentrySampleRate,
      // Nothing about the user, their pages or requests: see sentryOptions.ts.
      ...SENTRY_PRIVACY_OPTIONS,
    });
    registerErrorReporter((error) => Sentry.captureException(error));
  }
};

if (shouldInjectIntoWindow(window.self)) {
  initialize();
}
