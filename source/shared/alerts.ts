/**
 * Alert helpers shared by the extension and the editor component. Free of
 * extension APIs and of the DOM.
 */

// Extract TxtSentenceNode from a generic node
export function extractSentenceNode(node: any): any {
  if (node.type === 'Sentence') return node;
  if ('children' in node && Array.isArray(node.children)) {
    return node.children.find(
      (child: {type?: string}) => child.type === 'Sentence'
    );
  }
  return undefined;
}

export const generateAlertId = (
  text: string,
  category: string,
  startOffset: number,
  endOffset: number
) => `${text}-${category}-${startOffset}-${endOffset}`;

/** The alternative the popover offers for "remove the flagged text". */
export const REMOVE_ALTERNATIVE = ' ';

/**
 * Whether an alternative fits its sentence, from /v2.4/check: as it is
 * (`fits`), once `edit` is applied (`edit`), or only after a rewrite by the
 * LLM (`rewrite`). Absent where the API did not check it.
 */
export type SentenceFit = 'fits' | 'edit' | 'rewrite';

/** The change to the checked text for an alternative (UTF-16 offsets). */
export interface AlternativeEdit {
  start: number;
  end: number;
  text: string;
}

interface FittingAlternative {
  text: string;
  remove?: boolean;
  inspiration?: boolean;
  sentence_fit?: SentenceFit;
  edit?: AlternativeEdit;
}

/**
 * What `resolveAlternative` needs of the alert an alternative belongs to.
 * `absOffset`, the sentence's `range` and every `edit` count from the same
 * text, the one that was checked; where an alert moves, all of them move
 * together (`shiftEdits`, `relocateAlert`).
 */
interface EditableAlert {
  absOffset: number;
  data: {
    /** The flagged text. */
    text: string;
    fullSentence: {raw: string; range: readonly [number, number]};
    alternatives: FittingAlternative[];
  };
}

/** `alternatives` with every `edit` moved by `delta` characters. */
export const shiftEdits = <L extends {edit?: AlternativeEdit}[] | undefined>(
  alternatives: L,
  delta: number
): L =>
  delta === 0 || !alternatives
    ? alternatives
    : (alternatives.map((alternative) =>
        alternative.edit
          ? {
              ...alternative,
              edit: {
                ...alternative.edit,
                start: alternative.edit.start + delta,
                end: alternative.edit.end + delta,
              },
            }
          : alternative
      ) as L);

/**
 * A cached `alert` for a sentence that is now `sentence`, the same text at
 * another place: its sentence, `absOffset` and edits move by the same amount.
 */
export const relocateAlert = <
  A extends {
    absOffset: number;
    data: {
      fullSentence: {range: readonly [number, number]};
      alternatives?: {edit?: AlternativeEdit}[];
    };
  },
>(
  alert: A,
  sentence: A['data']['fullSentence']
): A => {
  const delta = sentence.range[0] - alert.data.fullSentence.range[0];
  return {
    ...alert,
    absOffset: alert.absOffset + delta,
    data: {
      ...alert.data,
      fullSentence: sentence,
      alternatives: shiftEdits(alert.data.alternatives, delta),
    },
  };
};

export type ResolvedAlternative =
  | {
      /** Replacement text. */
      text: string;
      /**
       * What it replaces: the flagged text, or — for an LLM rewrite — the
       * whole sentence around it.
       */
      scope: 'alert' | 'sentence';
    }
  | {
      text: string;
      /** The edit's range, which reaches past the flagged text. */
      scope: 'edit';
      /** Start and end, relative to the start of the flagged text. */
      from: number;
      to: number;
      /** The checked text in that range, to make sure it is still there. */
      original: string;
    };

/**
 * What applying `alternative` means: the removal marker deletes the flagged
 * text, `((…))` placeholders become `[…]`; an alternative the API repaired
 * the sentence for replaces the range of its `edit`, and when the LLM
 * rewrote the sentence for this alternative the rewrite replaces the whole
 * sentence.
 */
export const resolveAlternative = (
  alternative: string,
  llmResults?: Map<string, string> | null,
  alert?: EditableAlert
): ResolvedAlternative => {
  if (alternative === REMOVE_ALTERNATIVE) {
    return {text: '', scope: 'alert'};
  }

  const edited = alert && editFor(alternative, alert);
  if (edited) return edited;

  const text = alternative.replace(/\(\(/g, '[').replace(/\)\)/g, ']');
  const rewrite = llmResults?.get(text);

  return rewrite ? {text: rewrite, scope: 'sentence'} : {text, scope: 'alert'};
};

/** The `edit` scope for `alternative`, when its edit lies in its sentence. */
const editFor = (
  alternative: string,
  alert: EditableAlert
): ResolvedAlternative | null => {
  const found = alert.data.alternatives.find(
    (candidate) => candidate.text === alternative
  );
  const edit = found?.sentence_fit === 'edit' ? found.edit : undefined;
  if (!edit) return null;

  const sentence = alert.data.fullSentence;
  const sentenceStart = sentence.range[0];
  // It has to lie in the sentence and cover the flagged text; offsets from
  // another text than the alert's would fail this, rather than change
  // whatever words happen to sit there.
  if (
    edit.start < sentenceStart ||
    edit.end > sentenceStart + sentence.raw.length ||
    edit.start > alert.absOffset ||
    edit.end < alert.absOffset + alert.data.text.length
  ) {
    return null;
  }

  return {
    text: edit.text,
    scope: 'edit',
    from: edit.start - alert.absOffset,
    to: edit.end - alert.absOffset,
    original: sentence.raw.slice(
      edit.start - sentenceStart,
      edit.end - sentenceStart
    ),
  };
};

/**
 * Whether picking `alternative` needs an LLM rewrite of the sentence: the
 * API says so, or it did not check it. A removal never does, and neither
 * does an inspiration: the API makes a rewrite one when it will not rewrite
 * the sentence for this request (see `rephraseByHand`).
 */
export const needsRewrite = (alternative: FittingAlternative): boolean =>
  !alternative.remove &&
  !alternative.inspiration &&
  alternative.sentence_fit !== 'fits' &&
  alternative.sentence_fit !== 'edit';

/**
 * Whether `alternative` fits only once the user rephrases the sentence: the
 * API judged it a rewrite, and no AI rewrites it here. That is so where
 * `aiRewrites` is false (AI suggestions off, or `llm.mode` "never"), and for
 * an inspiration whatever the client believes: the API sends a rewrite as
 * one when it will not rewrite the sentence for this request
 * (UNFIXED_ALTERNATIVES_AS_INSPIRATION). An alternative the API did not judge
 * may fit, so it is not marked.
 */
export const rephraseByHand = (
  alternative: FittingAlternative,
  aiRewrites: boolean
): boolean =>
  (!aiRewrites || !!alternative.inspiration) &&
  !alternative.remove &&
  alternative.sentence_fit === 'rewrite';

/** When a client asks /v1.0/rephrase, from /v2.0/features (`llm.mode`). */
export type LLMRephraseMode = 'on_demand' | 'on_open' | 'never';

/**
 * A rephrase mode read from a response or from storage. A missing or unknown
 * value keeps the behaviour from before the mode existed: ask when the
 * popover opens.
 */
export const asRephraseMode = (mode: unknown): LLMRephraseMode =>
  mode === 'on_demand' || mode === 'never' ? mode : 'on_open';

/**
 * The mode in a /v2.0/features response. An API without the field, an
 * unknown value or no answer keeps the behaviour from before the field:
 * ask when the popover opens.
 */
export const rephraseModeOf = (features: unknown): LLMRephraseMode =>
  asRephraseMode(
    (features as {features?: {llm?: {mode?: unknown}}} | null)?.features?.llm
      ?.mode
  );

/**
 * Whether to ask the LLM when the user turns to `alternative` (hover,
 * focus): in `on_demand` mode, for one that needs a rewrite. `on_open` asked
 * already when the popover opened.
 */
export const llmRequestOnHover = (
  mode: LLMRephraseMode | string,
  alternative: FittingAlternative
): boolean => mode === 'on_demand' && needsRewrite(alternative);

/**
 * Whether to ask the LLM as soon as a popover opens. `on_open` does so for
 * any alternative that needs a rewrite; `on_demand` only when no alternative
 * fits, since otherwise the user most likely takes one that does, and asks
 * when the user turns to one that needs a rewrite (llmRequestOnHover).
 */
export const llmRequestOnOpen = (
  mode: LLMRephraseMode | string,
  alternatives: FittingAlternative[]
): boolean => {
  const offered = alternatives.filter((alternative) => !alternative.remove);
  if (!offered.some(needsRewrite)) return false;
  if (mode === 'on_open') return true;
  if (mode === 'on_demand') return offered.every(needsRewrite);
  return false;
};
