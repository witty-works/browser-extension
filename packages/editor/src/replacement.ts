import type {Node as PMNode} from '@tiptap/pm/model';

import {REMOVE_ALTERNATIVE, resolveAlternative} from '@witty/core/alerts';
import type {Alert} from './checkPlugin';

export interface Replacement {
  from: number;
  to: number;
  /** Empty for a removal. */
  text: string;
}

/**
 * Whether `doc` holds `expected` from `from` to `to` in a single text node:
 * no paragraph break, inline node or change of formatting in between, which
 * replacing the range would drop.
 */
const isOneRunOf = (
  doc: PMNode,
  from: number,
  to: number,
  expected: string
): boolean => {
  if (from < 0 || to > doc.content.size || from > to) return false;
  let textNodes = 0;
  let otherInline = false;
  doc.nodesBetween(from, to, (node) => {
    if (node.isText) textNodes += 1;
    else if (node.isInline) otherInline = true;
  });
  return (
    textNodes === 1 && !otherInline && doc.textBetween(from, to) === expected
  );
};

/**
 * What applying `chosen` to `alert` changes in `doc`, with the extension's
 * rules (`resolveAlternative`): the flagged text, the range of the API's
 * edit for an alternative it repaired the sentence for (which changes the
 * words around the flagged text), or — for an LLM rewrite — the whole
 * sentence around it.
 *
 * The sentence is replaced only while the document still holds it exactly as
 * it was checked, as one run of text; after an edit to it, or when it spans
 * something the checker did not see (inline code, a mention), the plain
 * alternative replaces the flagged text instead. An edit's range is replaced
 * only while it holds the checked words in one text node, so it never drops
 * formatting. Removing a word takes the space before it along, as in the
 * extension.
 */
export const resolveReplacement = (
  doc: PMNode,
  alert: Alert,
  chosen: string,
  llmResults?: Map<string, string> | null
): Replacement => {
  let resolved = resolveAlternative(chosen, llmResults, alert.detail);
  let {from, to} = alert;

  if (resolved.scope === 'edit') {
    // The edit's offsets are relative to the flagged text; inside one text
    // node, document positions count characters as the checked text does.
    const editFrom = alert.from + resolved.from;
    const editTo = alert.from + resolved.to;
    if (isOneRunOf(doc, editFrom, editTo, resolved.original)) {
      from = editFrom;
      to = editTo;
    } else {
      resolved = resolveAlternative(chosen, null);
    }
  } else if (resolved.scope === 'sentence') {
    const {detail} = alert;
    const sentence = detail.data.fullSentence;
    const sentenceFrom = alert.from - (detail.absOffset - sentence.range[0]);
    const sentenceTo = sentenceFrom + sentence.raw.length;
    if (
      sentenceFrom >= 0 &&
      sentenceTo <= doc.content.size &&
      doc.textBetween(sentenceFrom, sentenceTo) === sentence.raw
    ) {
      from = sentenceFrom;
      to = sentenceTo;
    } else {
      resolved = resolveAlternative(chosen, null);
    }
  }

  if (
    chosen === REMOVE_ALTERNATIVE &&
    from > 0 &&
    doc.textBetween(from - 1, from) === ' '
  ) {
    from -= 1;
  }

  return {from, to, text: resolved.text};
};
