import defaultConfig from '../witty.config.json';
import browser, {type Storage} from 'webextension-polyfill';
import {
  getDomainWithoutSubdomain,
  makeAuthRequest,
  isSignedInResult,
} from '../shared/utils';
import {StorageKeys} from '../shared/constants';
import {sendErrorToSentry} from '../shared/errorUtils';
import {
  renderMainPopup,
  renderPopupChrome,
  renderUserNotLoggedIn,
} from './PopupUtils';
import {initI18n} from '../i18n/i18n';
import {takeSignOutStartedHere} from './signOutFocus';
import {registerStorage} from '../shared/platform/storage';
import {webextensionStorage} from '../shared/platform/webextensionStorage';
import {asDomains, asString, isOrgLocked} from '../shared/storageValues';

registerStorage(webextensionStorage);
initI18n();

const renderPopup = async () => {
  browser.storage.local
    .get(null)
    .then((result) => {
      if (!isSignedInResult(result)) {
        renderUserNotLoggedIn();
        return;
      }

      const appId = asString(result[StorageKeys.APP_ID]);
      let isLocked = false;
      let domain = getDomainWithoutSubdomain(window.location.hostname);
      if (
        (!window.location.protocol.includes('http') &&
          !window.location.protocol.includes('https')) ||
        !domain
      ) {
        domain = '';
      }

      if (
        isOrgLocked(asDomains(result[StorageKeys.ORGANIZATION_DOMAINS]), domain)
      ) {
        isLocked = true;
      }

      browser.tabs
        .query({active: true, currentWindow: true})
        .then((tabs) => {
          const [tab] = tabs;
          if (tab?.url) {
            domain = getDomainWithoutSubdomain(new URL(tab.url).hostname);
            if (!domain) return;
            renderPopupChrome(appId, domain, new URL(tab.url).href, isLocked);
          } else if (
            defaultConfig.CHROME_AND_FIREFOX_SITES.includes(
              window.location.protocol
            )
          ) {
            renderMainPopup(appId, domain, isLocked);
          }
        })
        .catch((error: unknown) => {
          sendErrorToSentry(error);
        });
    })
    .catch((error: unknown) => {
      sendErrorToSentry(error);
    });
};

const storageChange = (changes: Record<string, Storage.StorageChange>) => {
  for (const [item, change] of Object.entries(changes)) {
    switch (item) {
      case StorageKeys.SIGNED_IN:
        // Signed out from the popup: focus goes to sign-in.
        !change.newValue && renderUserNotLoggedIn(takeSignOutStartedHere());
        break;
      case StorageKeys.CHECK_ENDPOINT_SUCCESS:
        // If check endpoint becomes false, show login. If it becomes true, re-render popup.
        // renderPopup reports its own errors, so its promise is not awaited.
        if (change.newValue) {
          void renderPopup();
        } else {
          renderUserNotLoggedIn();
        }
        break;
      case StorageKeys.ORGANIZATION_DOMAINS:
        void renderPopup();
        break;
    }
  }
};

renderPopup();
browser.storage.onChanged.addListener(storageChange);
//TODO call removeListener

makeAuthRequest();
