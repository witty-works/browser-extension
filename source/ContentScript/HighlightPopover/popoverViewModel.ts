import React, {useEffect, useRef, useState} from 'react';

import {
  CustomInputElement,
  IAlert,
  IAlternatives,
  IGetLLMSuggestionsRequest,
} from '../../shared/types';
import {useStateRef} from '../../shared/customHooks/useStateRef';
import type {LLMAlternativesCacheValue} from '../../shared/ApiServices/llmAlternativesService';
import type {PopoverData} from './HighlightPopover';
import {isTrustedEvent} from '../../shared/trustedEvent';
import {
  type LLMRephraseMode,
  llmRequestOnHover,
  llmRequestOnOpen,
} from '../../shared/alerts';

/**
 * Data and behavior of the highlight popover, separated from its rendering
 * (EDITOR_COMPONENT_PLAN.md, Phase 1 item 8): the state machine for
 * alternatives, ignore actions, navigation, and the learning-bite toggle. The
 * React view consumes this hook; positioning and DOM event wiring stay with
 * the view. Phase 2 exports this as the framework-facing surface of the
 * popover, with the remaining DOM touch points (container cleanup in
 * hidePopover) pushed out to the host.
 */
/**
 * The events the popover reports. Injected by the host, so the popover does not
 * pull in the extension's analytics pipeline (PostHog, storage, the dashboard
 * log endpoint); the extension passes `useAnalytics()`.
 */
export interface PopoverAnalytics {
  popoverLogs(alert: IAlert, logType: string): unknown;
  alternativeLog(alert: IAlert, alternative: string): unknown;
  ignoreLog(alert: IAlert): unknown;
}

export interface PopoverViewModelDeps {
  analytics: PopoverAnalytics;
  element: CustomInputElement;
  data: PopoverData;
  prevData: PopoverData | null;
  hide: () => void;
  updateTextWithAlternative: (alternative: string) => void;
  addIgnoredTerm: (term: string) => void;
  movePopoverNextOrPrev: (direction: string) => void;
  setLLMSuggestionsRequest: (req: IGetLLMSuggestionsRequest) => void;
  getLLMSuggestions: (
    req: IGetLLMSuggestionsRequest
  ) => LLMAlternativesCacheValue | undefined;
  llmAlternativesEnabled: boolean;
  /** When to ask the LLM for rewrites (see llmRequestOnOpen). */
  llmRephraseMode: LLMRephraseMode;
  ignoreTermPermanently: (term: string) => Promise<void>;
  onAlternativeAccepted: () => void;
  /** Whether focus is inside the popover, wherever it is rendered. */
  popoverHasFocus: () => boolean;
}

export const usePopoverViewModel = ({
  analytics,
  element,
  data,
  prevData,
  hide,
  updateTextWithAlternative,
  addIgnoredTerm,
  movePopoverNextOrPrev,
  setLLMSuggestionsRequest,
  getLLMSuggestions,
  llmAlternativesEnabled,
  llmRephraseMode,
  ignoreTermPermanently,
  onAlternativeAccepted,
  popoverHasFocus,
}: PopoverViewModelDeps) => {
  const [alternativeHovered, setHoveredAlternative] =
    useState<IAlternatives | null>(null);
  // The alert whose rewrites were asked for: one request per popover.
  const rewritesRequestedForRef = useRef<IAlert['id'] | null>(null);

  const requestRewrites = () => {
    if (rewritesRequestedForRef.current === data.alert.id) return;
    rewritesRequestedForRef.current = data.alert.id;
    setLLMSuggestionsRequest({alert: data.alert});
  };

  /**
   * Hovering or focusing an alternative previews it; one that needs the LLM
   * asks for the rewrites then, where they were not asked for on opening.
   */
  const setAlternativeHovered = (alternative: IAlternatives | null) => {
    setHoveredAlternative(alternative);
    if (
      alternative &&
      llmAlternativesEnabled &&
      llmRequestOnHover(llmRephraseMode, alternative)
    ) {
      requestRewrites();
    }
  };
  const [showLearningBite, setShowLearningBite, showLearningBiteRef] =
    useStateRef<boolean>(false);
  const [isLoading, setIsLoading] = useState<string>('');
  const [isSuccess, setIsSuccess] = useState<string>('');
  const [isFailure, setIsFailure] = useState<string>('');
  // Delayed auto-close after a successful permanent ignore.
  const hideTimeoutRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (hideTimeoutRef.current !== null) {
        clearTimeout(hideTimeoutRef.current);
      }
    },
    []
  );

  const llmAlternativesResponse = getLLMSuggestions({
    alert: data.alert,
  });

  // Logging and the LLM request are deliberately separate effects:
  // llmAlternativesEnabled arrives asynchronously from the host's storage
  // read, and a combined effect re-ran on that flip and logged a second
  // popover_open for the same popover. The ref guards the log across any
  // other re-run cause; the LLM request is *meant* to fire on a late flag.
  const lastLoggedAlertIdRef = useRef<IAlert['id'] | null>(null);

  useEffect(() => {
    if (prevData && prevData.alert.id === data.alert.id) {
      return;
    }
    if (lastLoggedAlertIdRef.current === data.alert.id) {
      return;
    }
    lastLoggedAlertIdRef.current = data.alert.id;
    analytics.popoverLogs(data.alert, 'popover_open');
  }, [data.alert.id]);

  // Only for alternatives that need a rewrite, and on opening only where the
  // mode says so: those that fit, or carry the rules' edit, cost nothing.
  useEffect(() => {
    if (
      llmAlternativesEnabled &&
      llmRequestOnOpen(llmRephraseMode, data.alert.data.alternatives)
    ) {
      requestRewrites();
    }
  }, [data.alert.id, llmAlternativesEnabled, llmRephraseMode]);

  const hidePopover = (logClose = false) => {
    logClose && analytics.popoverLogs(data.alert, 'popover_close');
    setShowLearningBite(false);

    // The host unmounts the popover and removes its container.
    hide();
  };

  const clickAlternative = (
    e: MouseEvent | KeyboardEvent,
    alternative: string
  ) => {
    // Only the user changes their text: not a page script (isTrustedEvent).
    if (!isTrustedEvent(e)) return;
    //Log the clicked alternative
    e.preventDefault();
    e.stopImmediatePropagation();
    analytics.alternativeLog(data.alert, alternative);
    // Accept counters and invite nags are host concerns, not popover UI.
    onAlternativeAccepted();
    updateTextWithAlternative(alternative);
  };

  /**
   * Keyboard counterpart of the pointer handlers on the alternative buttons.
   * Applying an alternative targets the focused element (`execCommand` and the
   * selection APIs), so focus is returned to the input before replacing.
   */
  const alternativeKeyDown =
    (alternative: string) => (e: React.KeyboardEvent) => {
      if (e.key !== 'Enter' && e.key !== ' ') {
        return;
      }
      if (!isTrustedEvent(e.nativeEvent)) return;
      (element as HTMLElement).focus?.();
      clickAlternative(e.nativeEvent, alternative);
    };

  const handleIgnoreClick = (ignoreType: string) => () => {
    analytics.ignoreLog(data.alert);
    if (ignoreType === 'ignore_once') {
      addIgnoredTerm(data.alert.data?.text);
      hidePopover();
    } else if (ignoreType === 'ignore_permanently') {
      setIsLoading(ignoreType);
      setIsSuccess('');
      setIsFailure('');

      ignoreTermPermanently(data.alert.data?.text)
        .then(() => {
          setIsLoading('');
          addIgnoredTerm(data.alert.data?.text);
          setIsSuccess(ignoreType);

          // Show the success check briefly, then close. This was previously a
          // browser.alarms call — an API that content scripts cannot use at
          // all, so the popover never auto-closed and the throw vanished into
          // the error reporter. A timeout is what was always meant.
          hideTimeoutRef.current = window.setTimeout(() => {
            // Closing removes the button a keyboard user just activated; put
            // focus back on the input, matching the Escape path — but only
            // when the popover actually held it (a mouse user's focus never
            // left the input and must not be disturbed).
            const focusWasInside = popoverHasFocus();
            hidePopover();
            if (focusWasInside) {
              (element as HTMLElement).focus?.();
            }
          }, 1000);
        })
        .catch(() => {
          setIsLoading('');
          setIsFailure(ignoreType);
        });
    }
  };

  /** Writing to the user's dashboard takes the user's own click. */
  const ignorePermanentlyClick = (e: React.MouseEvent): void => {
    if (!isTrustedEvent(e.nativeEvent)) return;
    handleIgnoreClick('ignore_permanently')();
  };

  /** Arrow-button navigation collapses the learning bite before moving. */
  const goToAdjacentAlert = (direction: 'previous' | 'next') => {
    movePopoverNextOrPrev(direction);
    setShowLearningBite(false);
  };

  return {
    analytics,
    alternativeHovered,
    setAlternativeHovered,
    showLearningBite,
    setShowLearningBite,
    showLearningBiteRef,
    isLoading,
    isSuccess,
    isFailure,
    llmAlternativesResponse,
    hidePopover,
    clickAlternative,
    alternativeKeyDown,
    handleIgnoreClick,
    ignorePermanentlyClick,
    goToAdjacentAlert,
  };
};
