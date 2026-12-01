import React, {useEffect, useId} from 'react';
import {useFloating, flip, offset, shift} from '@floating-ui/react-dom';

import {
  CustomInputElement,
  IAlert,
  IAlternatives,
  IGetLLMSuggestionsRequest,
  ResponseConfig,
} from '../../shared/types';
import {useTranslation} from 'react-i18next';
import {namespaces} from '../../i18n/i18n.constants';
import {PopoverAnalytics, usePopoverViewModel} from './popoverViewModel';

import CloseIcon from '../../assets/icons/popover/close.svg';
import WittyLogo from '../../assets/icons/popover/logo.svg';
import NextIcon from '../../assets/icons/popover/next.svg';
import PreviousIcon from '../../assets/icons/popover/previous.svg';
import VideoIcon from '../../assets/icons/popover/video.svg';
import ExternalLinkWhite from '../../assets/icons/popover/external-link-white.svg';
import ExternalLinkGrey from '../../assets/icons/popover/external-link-grey.svg';
import ArrowUpIcon from '../../assets/icons/popover/arrow-up.svg';
import ArrowDownIcon from '../../assets/icons/popover/arrow-down.svg';
import LoadingIcon from '../../shared/StateIndicatorIcons/LoadingIcon';
import CheckIcon from '../../assets/icons/popover/success.svg';
import ErrorIcon from '../../assets/icons/popover/failure.svg';
import IgnoreIcon from '../../assets/icons/popover/ignore.svg';

import './HighlightPopover.scss';
import {getColor} from '../../shared/constants';
import {getActiveDocument} from '../../shared/activeDocument';
import {
  containsFocus,
  eventIsInside,
  getScrollableParentClosestToElement,
  iframePositionRecquired,
} from '../../shared/DOMutils';

import {renderCuratedHtml} from './curatedHtml';
import {computeDiff} from '../../shared/diff';
import {
  type LLMRephraseMode,
  needsRewrite,
  rephraseByHand,
  resolveAlternative,
} from '../../shared/alerts';
import type {LLMAlternativesCacheValue} from '../../shared/ApiServices/llmAlternativesService';

export interface PopoverData {
  index: number;
  totalAlerts: number;
  alert: IAlert;
  position: DOMRect;
  node: Node;
  organizationConfig?: ResponseConfig;
}

interface PopoverProps {
  /** Where the popover reports its events; the extension passes useAnalytics(). */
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
  /**
   * True when the popover was opened via the keyboard shortcut: the popover
   * then takes focus so it can be operated without a mouse. Mouse-opened
   * popovers must never steal focus from the input the user is typing in.
   */
  focusOnOpen: boolean;
  /** Whether AI suggestions are enabled (host-provided configuration). */
  llmAlternativesEnabled: boolean;
  /**
   * When to ask the LLM for rewrites, from /v2.0/features. Hosts that do
   * not pass it keep asking when the popover opens.
   */
  llmRephraseMode?: LLMRephraseMode;
  /**
   * Whether a dashboard exists to persist ignores to; without one the
   * 'ignore permanently' control is hidden (API-key mode has no dashboard).
   */
  dashboardAvailable: boolean;
  /**
   * Persist a term on the user's dashboard ignore list. Resolves on success,
   * rejects on failure — the popover only renders the outcome.
   */
  ignoreTermPermanently: (term: string) => Promise<void>;
  /** Host bookkeeping (accept counters, invite nags) when an alternative is applied. */
  onAlternativeAccepted: () => void;
}

const HighlightPopover: React.FC<PopoverProps> = ({
  analytics: popoverAnalytics,
  element,
  data,
  prevData,
  hide,
  updateTextWithAlternative,
  addIgnoredTerm,
  movePopoverNextOrPrev: updatePopover,
  setLLMSuggestionsRequest,
  getLLMSuggestions,
  focusOnOpen,
  llmAlternativesEnabled,
  llmRephraseMode = 'on_open',
  dashboardAvailable,
  ignoreTermPermanently,
  onAlternativeAccepted,
}: PopoverProps) => {
  const doc = document.documentElement || document.body;
  const {t, i18n} = useTranslation(namespaces.popover);
  // Ties each alternative button to its rewrite preview (aria-describedby).
  const previewIdPrefix = useId();
  const {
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
  } = usePopoverViewModel({
    analytics: popoverAnalytics,
    element,
    data,
    prevData,
    hide,
    updateTextWithAlternative,
    addIgnoredTerm,
    movePopoverNextOrPrev: updatePopover,
    setLLMSuggestionsRequest,
    getLLMSuggestions,
    llmAlternativesEnabled,
    llmRephraseMode,
    ignoreTermPermanently,
    onAlternativeAccepted,
    popoverHasFocus: () => containsFocus(refs.floating.current),
  });

  useEffect(() => {
    //Dynamically sets the language depending on the text language
    i18n.changeLanguage(data.alert.data?.language);
  }, [data.alert.data?.language]);

  const elementCords = (dat: PopoverData) => {
    return {
      name: 'elementCords',
      options: dat,
      fn: ({placement, rects}: any) => {
        let iframeRects = {top: 0, left: 0, bottom: 0, right: 0};
        if (iframePositionRecquired(element)) {
          const iframes = document.getElementsByTagName('iframe');
          const iframe = Array.from(iframes).find((iframe) => {
            try {
              const iframeDoc =
                iframe.contentDocument || iframe.contentWindow?.document;
              return iframeDoc?.contains(dat.node);
            } catch (error) {
              console.error('Failed to access iframe content: ', error);
              return false;
            }
          });
          try {
            if (iframe?.getBoundingClientRect()) {
              iframeRects = iframe?.getBoundingClientRect();
            }
          } catch (error) {
            console.error('Failed to get iframe bounding rect: ', error);
          }
        }

        const calcNewX: number =
          dat.position.x + iframeRects.left + doc.scrollLeft;
        const calcNewY: number = placement.includes('bottom')
          ? dat.position.y +
            dat.position.height +
            iframeRects.top +
            doc.scrollTop
          : //scrollTop
            dat.position.y -
            rects.floating.height +
            iframeRects.top +
            doc.scrollTop;
        //scrollTop;
        return {
          x: showLearningBiteRef.current ? calcNewX / 2 : calcNewX,
          y: calcNewY,
        };
      },
    };
  };

  // floating-ui v1 replaced the `reference`/`floating` callback refs with
  // refs.setReference/refs.setFloating; refs.floating still holds the element.
  const {x, y, strategy, refs} = useFloating({
    placement: 'bottom-start',
    middleware: [elementCords(data), flip(), offset(4), shift()],
  });

  useEffect(() => {
    refs.setReference(element);
    showLearningBiteRef.current = showLearningBite;
  }, [refs.setReference, showLearningBite]);

  useEffect(() => {
    getScrollableParentClosestToElement(element)?.addEventListener(
      'scroll',
      handleElementScroll
    );
    element?.addEventListener('scroll', handleElementScroll);
    document?.addEventListener('click', handleClickOutside);
    document?.addEventListener('input', handleClickOutside as EventListener);
    getActiveDocument()?.addEventListener('click', handleClickOutside);
    getActiveDocument()?.addEventListener(
      'input',
      handleClickOutside as EventListener
    );
    return () => {
      document.removeEventListener('click', handleClickOutside);
      document.removeEventListener(
        'input',
        handleClickOutside as EventListener
      );
      getScrollableParentClosestToElement(element)?.removeEventListener(
        'scroll',
        handleElementScroll
      );
      element.removeEventListener('scroll', handleElementScroll);
      getActiveDocument().removeEventListener('click', handleClickOutside);
      getActiveDocument().removeEventListener(
        'input',
        handleClickOutside as EventListener
      );
    };
  }, [refs.floating.current]);

  // Keyboard-opened popovers take focus so their controls are reachable with
  // Tab; re-focus on every alert change so shortcut navigation keeps working.
  useEffect(() => {
    if (!focusOnOpen) {
      return;
    }
    refs.floating.current?.focus();
  }, [data.alert.id, focusOnOpen, refs.floating.current]);

  useEffect(() => {
    const activeDoc = getActiveDocument();
    const handleKeydown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      const focusWasInside = containsFocus(refs.floating.current);
      hidePopover(true);
      // Only pull focus back to the input when the popover held it; otherwise
      // the user is somewhere else (e.g. still typing) and focus must stay.
      if (focusWasInside) {
        (element as HTMLElement).focus?.();
      }
    };

    document.addEventListener('keydown', handleKeydown, true);
    if (activeDoc !== document) {
      activeDoc?.addEventListener('keydown', handleKeydown, true);
    }
    return () => {
      document.removeEventListener('keydown', handleKeydown, true);
      if (activeDoc !== document) {
        activeDoc?.removeEventListener('keydown', handleKeydown, true);
      }
    };
  }, [refs.floating.current]);

  const handleElementScroll = () => {
    hidePopover();
  };

  const handleClickOutside = (event: MouseEvent) => {
    const hasClickedOutsidePopOver = !eventIsInside(
      refs.floating.current,
      event
    );

    const doc = getActiveDocument().documentElement || getActiveDocument().body;
    const posX = event.pageX + doc.scrollLeft;
    const posY = event.pageY - doc.scrollTop;

    const hasClickedThisHighlight: boolean =
      posX >= data.position.x &&
      posX <= data.position.x + data.position.width &&
      posY >= data.position.y &&
      posY <= data.position.y + data.position.height;

    if (hasClickedOutsidePopOver && !hasClickedThisHighlight) hidePopover();
  };

  /**
   * All explanation variants are stacked in the same grid cell and toggled with
   * `visibility`, never `display`.
   *
   * `display: none` removes the hidden variants from layout, so the grid row
   * collapsed to whichever variant happened to be showing. Because this block
   * sits *above* the alternatives list, every hover resized it and shoved the
   * alternatives up or down — out from under the pointer, which fired
   * mouseleave, which restored the old height, which moved them back. The
   * result was an oscillation that made the alternatives impossible to click.
   *
   * With `visibility` the hidden variants still occupy the cell, so the row is
   * always as tall as the tallest variant and the geometry never changes.
   */
  const renderExplanations = (alternativeHovered: IAlternatives | null) => {
    const explanationText = (
      <>
        {data.alert.data?.explanation?.text}
        {data.alert.data?.explanation?.context &&
          ' (' + data.alert.data?.explanation?.context + ')'}
      </>
    );
    const defaultExplanation = (visible = true) => (
      <div
        key={`default-expl-${visible ? 'visible' : 'hidden'}`}
        style={{
          visibility: visible ? 'visible' : 'hidden',
          gridArea: '1 / 1',
        }}
      >
        {explanationText}
      </div>
    );

    const allAlternatives = data.alert.data.alternatives.map(
      (alternative, index) => {
        // Until there is a preview, hovering an alternative keeps the
        // default explanation in view, so the text isn't hidden; one that
        // will rewrite the sentence says so, which its marker alone does
        // not tell keyboard and touch users (they get no tooltip).
        let explanation;
        if (hasPreview(alternative)) {
          explanation = renderExplanation(alternative);
        } else if (marksRewrite(alternative)) {
          explanation = (
            <>
              <div>
                <span aria-hidden='true'>{'✨ '}</span>
                {t('rewritesSentence')}
              </div>
              <div>{explanationText}</div>
            </>
          );
        } else if (marksRephraseByHand(alternative)) {
          explanation = (
            <>
              <div>
                <span aria-hidden='true'>{'✎ '}</span>
                {t('rephraseByHand')}
              </div>
              <div>{explanationText}</div>
            </>
          );
        }
        return (
          <div
            key={`explanation-${index}-${alternative.text || 'alt'}`}
            id={previewId(index)}
            style={{
              position: 'relative',
              top: 0,
              gridArea: '1 / 1',
              visibility:
                alternativeHovered &&
                alternativeHovered.text === alternative.text
                  ? 'visible'
                  : 'hidden',
            }}
          >
            {/* No visibility of its own: an explicit `visible` would show
                through the hidden wrapper, which owns the toggling. */}
            {explanation ?? <div>{explanationText}</div>}
          </div>
        );
      }
    );

    allAlternatives.push(defaultExplanation(alternativeHovered === null));

    // Keeps room for the rewrite notice, which is taller than a preview, so
    // the alternatives below don't move when a request starts under the
    // pointer (on demand) or ends.
    if (
      data.alert.data.alternatives.some(
        (alternative) =>
          marksRewrite(alternative) || marksRephraseByHand(alternative)
      )
    ) {
      const rewriteNote = `✨ ${t('rewritesSentence')}`;
      const rephraseNote = `✎ ${t('rephraseByHand')}`;
      const longerNote =
        rewriteNote.length >= rephraseNote.length ? rewriteNote : rephraseNote;
      allAlternatives.push(
        <div
          key='rewrite-notice-space'
          style={{visibility: 'hidden', gridArea: '1 / 1'}}
        >
          {/* The longer of the two notes, which differ by language. */}
          <div>{longerNote}</div>
          <div>{explanationText}</div>
        </div>
      );
    }

    return allAlternatives;
  };

  const previewId = (index: number): string =>
    `${previewIdPrefix}-preview-${index}`;

  /**
   * Whether `alternative` has a preview of the sentence with it applied:
   * once the LLM answered (or AI suggestions are off), and right away where
   * the API says it fits or carries the rules' edit, which need no LLM.
   */
  const hasPreview = (alternative: IAlternatives): boolean =>
    // The sentence with the word swapped in would be wrong; the note says
    // what to do instead.
    !marksRephraseByHand(alternative) &&
    ((!!llmAlternativesResponse && !llmAlternativesResponse.loading) ||
      (!!alternative.sentence_fit && !needsRewrite(alternative)));

  /**
   * The id of the preview for the alternative at `index`, once there is one:
   * a screen reader then reads the changed sentence as the button's
   * description, as a sighted user sees it on hover or focus.
   */
  const previewIdFor = (
    index: number,
    alternative: IAlternatives
  ): string | undefined =>
    hasPreview(alternative) ? previewId(index) : undefined;

  /**
   * Whether picking `alternative` rewrites the sentence with the LLM, which
   * the button then says: it costs a round trip, unlike the others.
   */
  const marksRewrite = (alternative: IAlternatives): boolean =>
    llmAlternativesEnabled &&
    llmRephraseMode !== 'never' &&
    !!alternative.sentence_fit &&
    needsRewrite(alternative);

  /**
   * Whether `alternative` fits only once the user rephrases the sentence,
   * which the button then says: no AI rewrites it here, and its text alone
   * would leave the sentence wrong.
   */
  const marksRephraseByHand = (alternative: IAlternatives): boolean =>
    rephraseByHand(
      alternative,
      llmAlternativesEnabled && llmRephraseMode !== 'never'
    );

  /** The note on a button, after its text, if it has one. */
  const buttonNote = (alternative: IAlternatives): string | null => {
    if (marksRewrite(alternative)) return t('rewritesSentence');
    if (marksRephraseByHand(alternative)) return t('rephraseByHand');
    return null;
  };

  const renderExplanation = (alternative: IAlternatives) => {
    let rephrasing = llmAlternativesResponse?.data?.results?.get(
      alternative.text
    );

    // The rules' edit of the sentence, where the API made one.
    const resolved = resolveAlternative(alternative.text, null, data.alert);
    if (resolved.scope === 'edit') {
      const sentence = data.alert.data.fullSentence;
      const from = data.alert.absOffset + resolved.from - sentence.range[0];
      const to = data.alert.absOffset + resolved.to - sentence.range[0];
      rephrasing =
        sentence.raw.substring(0, from) +
        resolved.text +
        sentence.raw.substring(to);
    }

    if (!rephrasing) {
      const offset =
        data.alert.startOffset - data.alert.data.fullSentence.range[0];
      const endOffset =
        data.alert.endOffset - data.alert.data.fullSentence.range[0];
      rephrasing =
        data.alert.data.fullSentence.raw.substring(0, offset) +
        alternative.text +
        data.alert.data.fullSentence.raw.substring(endOffset);
    }

    return (
      <div
        dangerouslySetInnerHTML={{
          __html: computeDiff(
            data.alert.data.language,
            data.alert.data.fullSentence.raw,
            rephrasing
          ),
        }}
      />
    );
  };

  /**
   * Truncation is deliberately hover-invariant.
   *
   * This used to expand to the full text while hovered, which grew the button
   * and could rewrap its flex row — moving the button out from under the
   * pointer and making it impossible to click. The full text remains available
   * without any layout change: the button carries it as a `title`, and the
   * explanation panel above shows the whole sentence with the alternative
   * applied.
   */
  const renderAlternative = (alternative: IAlternatives) => {
    if (alternative && alternative.text === '') {
      return <i>{t('removeSpaces')}</i>;
    } else {
      const regex = /\(\((.*?)\)\)/;
      const matches = RegExp(regex).exec(alternative.text);
      if (matches) {
        const splitText = alternative.text.split(regex);
        return (
          <span>
            {splitText[0]}&nbsp;
            {'['}
            <i>{splitText[1]}</i>
            {']'}&nbsp;
            {splitText[2]}
          </span>
        );
      } else if (alternative.text.length > 25 && alternative.context) {
        return alternative.text.substring(0, 25) + '...';
      } else if (alternative.text.length > 35) {
        return alternative.text.substring(0, 35) + '...';
      } else {
        return alternative.text;
      }
    }
  };

  return (
    <div
      id='witty-works-ext-popover'
      ref={refs.setFloating}
      role='dialog'
      aria-label={t('suggestionsDialog')}
      tabIndex={-1}
      style={{
        position: strategy,
        top: `${y}px`,
        left: `${x}px`,
        // Capped at the viewport so it reflows on narrow screens (WCAG 1.4.10).
        maxWidth: `min(${showLearningBite ? 850 : 350}px, calc(100vw - 16px))`,
      }}
      onMouseDown={(e) => e.preventDefault()}
    >
      <div
        id='witty-works-ext-popover-content'
        className='witty-works-ext-lato-popover-text'
      >
        {/* HEADER */}
        <div className='witty-works-ext-section witty-works-ext-wittyworks-container witty-works-ext-container-row witty-works-ext-justify-space-between'>
          <a
            className='witty-works-ext-margin-right witty-works-ext-cursor-pointer'
            href='https://www.witty.works/'
            target='_blank'
            rel='noreferrer'
            // An inline SVG ignores `alt`; the link carries the name instead.
            aria-label={t('wittyLogo')}
          >
            <WittyLogo aria-hidden='true' />
          </a>
          <div className='witty-works-ext-container-row'>
            <button
              className='witty-works-ext-margin-right witty-works-ext-lato-popover-text-gray witty-works-ext-cursor-pointer witty-works-ext-margin-auto witty-works-button'
              style={data.index === 1 ? {display: 'none'} : {}}
              onClick={() => {
                data.index !== 1 && goToAdjacentAlert('previous');
              }}
              aria-label={t('previous')}
              title={t('previous')}
            >
              <PreviousIcon alt={t('previous')} />
            </button>
            <div
              className='witty-works-ext-margin-right witty-works-ext-lato-popover-text-gray witty-works-ext-margin-right'
              role='status'
              aria-live='polite'
              aria-label={`${data.index} ${t('alertOftotal')} ${
                data.totalAlerts
              }`}
            >
              {`${data.index} ${t('alertOftotal')} ${data.totalAlerts}`}
            </div>
            <button
              className={
                'witty-works-ext-margin-right witty-works-ext-lato-popover-text-gray witty-works-ext-cursor-pointer witty-works-ext-margin-auto witty-works-button'
              }
              style={data.index === data.totalAlerts ? {display: 'none'} : {}}
              onClick={() => {
                data.index !== data.totalAlerts && goToAdjacentAlert('next');
              }}
              aria-label={t('next')}
              title={t('next')}
            >
              <NextIcon alt={t('next')} />
            </button>
          </div>

          <button
            className='witty-works-ext-lato-popover-text-gray witty-works-ext-cursor-pointer witty-works-button'
            onClick={() => {
              hidePopover(true);
            }}
            aria-label={t('close')}
            title={t('close')}
          >
            <CloseIcon alt={t('close')} />
          </button>
        </div>

        {/* LEARNIGN BITES */}
        {data.alert.data?.explanation?.text && (
          <>
            <div className='witty-works-ext-separator' />

            <div
              className='witty-works-ext-wittyworks-container witty-works-ext-container-rounded witty-works-ext-container-column witty-works-ext-full-padding witty-works-ext-justify-start witty-works-ext-margin-top'
              style={{
                backgroundColor: getColor(
                  data.alert.data?.gravity,
                  data.alert.data?.subcategory
                ).default,
              }}
            >
              <div
                className='witty-works-ext-lato-popover-text witty-works-ext-justify-space-between'
                style={{
                  display: 'flex',
                  flexDirection: showLearningBite ? 'row' : 'column',
                  alignItems: showLearningBite ? 'center' : 'flex-start',
                }}
              >
                <div
                  className='witty-works-ext-container-row witty-works-ext-justify-start'
                  style={{
                    flex: 1,
                  }}
                >
                  <div
                    style={{
                      fontSize: '2em',
                      marginRight: '0.5em',
                      flexShrink: 0,
                      height: '100%',
                    }}
                  >
                    {data.alert.data?.explanation?.icon_image ? (
                      <img
                        src={data.alert.data?.explanation?.icon_image}
                        alt=''
                        style={{width: '50px'}}
                      />
                    ) : (
                      <span>{data.alert.data?.explanation?.icon}</span>
                    )}
                  </div>
                  <div
                    className='witty-works-ext-rephrasing'
                    // Shrinks below 252px so the popover fits a 320px
                    // viewport without horizontal scrolling (WCAG 1.4.10).
                    style={{flex: '0 1 252px', minWidth: 0, height: '100%'}}
                  >
                    <b>{data.alert.data?.label.split(':').pop()}</b>
                    <br />
                    <div style={{position: 'relative', display: 'grid'}}>
                      {renderExplanations(alternativeHovered)}
                    </div>
                  </div>
                </div>
                {data.alert.data?.explanation?.url && (
                  <div
                    className='witty-works-ext-container-row witty-works-ext-justify-end witty-works-ext-lato-popover-text-gray witty-works-ext-cursor-pointer'
                    style={{marginTop: showLearningBite ? '0em' : '1em'}}
                  >
                    <button
                      type='button'
                      className='witty-works-ext-dropdown-select witty-works-ext-container-row'
                      onClick={() => {
                        analytics.popoverLogs(data.alert, 'learning_bites');
                        setShowLearningBite(!showLearningBite);
                      }}
                      style={{
                        cursor: data.alert.data?.explanation?.url
                          ? 'pointer'
                          : 'default',
                      }}
                      aria-expanded={showLearningBite}
                      aria-label={t('leanrMoreExtendedText')}
                      title={t('leanrMoreExtendedText')}
                    >
                      {t('learnMore')}
                      {data.alert.data?.explanation?.content === 'video' && (
                        <VideoIcon
                          className='witty-works-ext-margin-left'
                          style={{marginTop: '0.2em'}}
                          alt={t('video')}
                        />
                      )}
                      <div
                        className='witty-works-ext-margin-left'
                        style={{pointerEvents: 'none'}}
                      >
                        {showLearningBite ? <ArrowUpIcon /> : <ArrowDownIcon />}
                      </div>
                    </button>
                    {data.alert.data?.source?.url && (
                      <a
                        className='witty-works-ext-dropdown-select witty-works-ext-container-row'
                        href={data.alert.data.source.url}
                        target='_blank'
                        rel='noopener noreferrer'
                        aria-label={t('visitSource')}
                        title={t('visitSource')}
                      >
                        {t('visitSource')}

                        <ExternalLinkGrey
                          className='witty-works-ext-margin-left'
                          alt={t('openNewWindow')}
                        />
                      </a>
                    )}
                  </div>
                )}
              </div>
            </div>
          </>
        )}
        <div
          style={{
            display: showLearningBite ? 'flex' : 'none',
          }}
        >
          <div className='witty-works-ext-learning-bite-dig-deeper'>
            <div>
              <div>
                {renderCuratedHtml(
                  data.alert.data?.explanation?.long_text ?? ''
                )}
              </div>
              <div>
                {data.alert.data?.explanation?.url && (
                  <a
                    className='witty-works-dig-deeper witty-works-ext-container-row'
                    href={data.alert.data.explanation.url}
                    target='_blank'
                    rel='noopener noreferrer'
                    aria-label={t('leanrMoreExtendedText')}
                    title={t('leanrMoreExtendedText')}
                  >
                    {t('leanrMoreExtendedText')}

                    <ExternalLinkWhite
                      className='witty-works-ext-margin-left'
                      alt={t('openNewWindow')}
                    />
                  </a>
                )}
              </div>
            </div>
            {data.alert.data?.explanation?.video_url && (
              <video width='500' style={{maxWidth: '100%'}} controls>
                <source
                  src={data.alert.data?.explanation?.video_url}
                  type='video/mp4'
                />
                Your browser does not support the video tag.
              </video>
            )}
            {!data.alert.data?.explanation?.video_url &&
              data.alert.data?.explanation?.image_url && (
                <img
                  style={{width: '500px', maxWidth: '100%'}}
                  src={data.alert.data?.explanation?.image_url?.src}
                  alt={data.alert.data?.explanation?.image_url?.alt}
                />
              )}
          </div>
        </div>
        <div
          className='witty-works-ext-separator'
          style={{marginBottom: '1em', marginTop: '1em'}}
        />

        {/* TRY INSTEAD */}
        {data.alert.data?.alternatives?.length > 0 && !showLearningBite && (
          <div className='witty-works-ext-wittyworks-popover-row'>
            <div className='witty-works-ext-wittyworks-popover-alternative-btn-container'>
              {t('insteadTry')}
            </div>
            <div>
              {data.alert.data?.alternatives.map((alternative, index) =>
                alternative.remove ? (
                  <div
                    className='witty-works-ext-wittyworks-popover-alternative-btn-container'
                    onMouseEnter={() => {
                      setAlternativeHovered(alternative);
                    }}
                    onMouseLeave={() => {
                      setAlternativeHovered(null);
                    }}
                    // Keyboard users see the same preview of what Enter or
                    // Space will insert.
                    onFocus={() => {
                      setAlternativeHovered(alternative);
                    }}
                    onBlur={() => {
                      setAlternativeHovered(null);
                    }}
                    key={`${index}-${alternative.text || 'alt'}-container`}
                  >
                    <button
                      type='button'
                      className='witty-works-ext-wittyworks-popover-alternative-btn witty-works-ext-lato-popover-text-green witty-works-ext-remove-text witty-works-ext-margin-right'
                      key={`${index}-${alternative.text || 'alt'}-remove-it`} //string can not be empty because of replacement issue on firefox
                      onPointerDown={(e) =>
                        clickAlternative(e.nativeEvent, ' ')
                      }
                      onKeyDown={alternativeKeyDown(' ')}
                      aria-describedby={previewIdFor(index, alternative)}
                      aria-label={`${t('removeText')} ${data.alert.data?.text}`}
                      title={t('removeText')}
                    >
                      {data.alert.data?.text}
                    </button>
                    {alternative.context && (
                      <div className='witty-works-ext-wittyworks-popover-alternative-context'>
                        {alternative.context}
                      </div>
                    )}
                  </div>
                ) : (
                  <div
                    className='witty-works-ext-wittyworks-popover-alternative-btn-container'
                    key={`${index}-${alternative.text || 'alt'}-container`}
                    onMouseEnter={() => {
                      setAlternativeHovered(alternative);
                    }}
                    onMouseLeave={() => {
                      setAlternativeHovered(null);
                    }}
                    // Keyboard users see the same preview of what Enter or
                    // Space will insert.
                    onFocus={() => {
                      setAlternativeHovered(alternative);
                    }}
                    onBlur={() => {
                      setAlternativeHovered(null);
                    }}
                  >
                    <button
                      type='button'
                      className='witty-works-ext-wittyworks-popover-alternative-btn witty-works-ext-lato-popover-text-green witty-works-ext-margin-right'
                      onPointerDown={(e) =>
                        clickAlternative(e.nativeEvent, alternative.text)
                      }
                      onKeyDown={alternativeKeyDown(alternative.text)}
                      aria-describedby={previewIdFor(index, alternative)}
                      aria-label={
                        buttonNote(alternative)
                          ? `${alternative.text}, ${buttonNote(alternative)}`
                          : alternative.text
                      }
                      title={
                        buttonNote(alternative)
                          ? `${alternative.text} (${buttonNote(alternative)})`
                          : alternative.text
                      }
                    >
                      {renderAlternative(alternative)}
                      {marksRewrite(alternative) && (
                        <span
                          className='witty-works-ext-rewrite-marker'
                          aria-hidden='true'
                        >
                          {' ✨'}
                        </span>
                      )}
                      {marksRephraseByHand(alternative) && (
                        <span
                          className='witty-works-ext-rewrite-marker'
                          aria-hidden='true'
                        >
                          {' ✎'}
                        </span>
                      )}
                    </button>
                    {alternative && alternative.context && (
                      <div
                        className='witty-works-ext-wittyworks-popover-alternative-context'
                        style={{color: 'black'}}
                      >
                        {alternative.url ? (
                          <>
                            {alternative.context.startsWith('💡') ? (
                              <>
                                <span style={{whiteSpace: 'nowrap'}}>
                                  <span>
                                    {alternative.context.substring(0, 3)}
                                  </span>
                                  <a
                                    href={alternative.url}
                                    target='_blank'
                                    style={{
                                      textDecoration: 'underline',
                                      color: 'black',
                                    }}
                                    rel='noopener noreferrer'
                                    aria-label={alternative.context}
                                    title={alternative.context}
                                  >
                                    {alternative.context.substring(3)}
                                  </a>
                                </span>
                              </>
                            ) : (
                              <a
                                href={alternative.url}
                                target='_blank'
                                style={{
                                  textDecoration: 'underline',
                                  color: 'black',
                                  whiteSpace: 'nowrap',
                                }}
                                rel='noopener noreferrer'
                                aria-label={alternative.context}
                                title={alternative.context}
                              >
                                {alternative.context}
                              </a>
                            )}
                          </>
                        ) : (
                          <span style={{color: 'black', whiteSpace: 'nowrap'}}>
                            {alternative.context}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                )
              )}
            </div>
          </div>
        )}
      </div>
      {!showLearningBite && (
        <div className='witty-works-ext-container-row'>
          <button
            onClick={handleIgnoreClick('ignore_once')}
            className='witty-works-ext-ignore-section witty-works-ext-ignore-color-transformer witty-works-ext-margin-top witty-works-button'
            aria-label={t('ignoreOnce')}
            title={t('ignoreOnce')}
          >
            <span className='witty-works-ext-margin-right witty-works-ext-cursor-pointer'>
              <IgnoreIcon alt={t('ignoreOnce')} />
            </span>
            <span className='witty-works-ext-lato-popover-text-gray'>
              {t('ignoreOnce')}
            </span>
          </button>
          {dashboardAvailable && data?.alert?.data?.text.length <= 50 && (
            <button
              onClick={ignorePermanentlyClick}
              className='witty-works-ext-ignore-section witty-works-ext-ignore-color-transformer witty-works-ext-margin-top witty-works-button'
              aria-label={t('ignorePermanently')}
              title={t('ignorePermanently')}
            >
              <span className='witty-works-ext-margin-right witty-works-ext-cursor-pointer'>
                <IgnoreIcon alt={t('ignorePermanently')} />
              </span>
              <span className='witty-works-ext-lato-popover-text-gray witty-works-ext-margin-right'>
                {t('ignorePermanently')}
              </span>
              {isLoading === 'ignore_permanently' && <LoadingIcon />}
              {isSuccess === 'ignore_permanently' && <CheckIcon />}
              {isFailure === 'ignore_permanently' && (
                <>
                  <ErrorIcon />{' '}
                  <span className='witty-works-ext-margin-left'>
                    {t('failedRequestText')}
                  </span>
                </>
              )}
            </button>
          )}
        </div>
      )}
    </div>
  );
};

export default HighlightPopover;
