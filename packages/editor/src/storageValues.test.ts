import {describe, expect, it} from 'vitest';

import {
  asBoolean,
  asDomains,
  asFeatureFlag,
  asInviteFlag,
  asNumber,
  asStoredDelay,
  asString,
  asStringList,
  asStringRecord,
  isOrgLocked,
  isRecord,
} from '@witty/core/storageValues';

// Values read from browser.storage are whatever an earlier version of the
// extension, or a failed write, left there. These helpers turn them into the
// shape the code expects, or into the caller's default.

describe('a stored string', () => {
  it('stays a string', () => {
    expect(asString('dev')).toBe('dev');
    expect(asString('')).toBe('');
  });

  it('becomes the default when missing or of another type', () => {
    expect(asString(undefined)).toBe('');
    expect(asString(42, 'fallback')).toBe('fallback');
    expect(asString({value: 'x'}, 'fallback')).toBe('fallback');
  });
});

describe('a stored number', () => {
  it('stays a number, zero included', () => {
    expect(asNumber(1500, 0)).toBe(1500);
    expect(asNumber(0, 7)).toBe(0);
  });

  it('becomes the default when missing, not finite or of another type', () => {
    expect(asNumber('1500', 7)).toBe(7);
    expect(asNumber(Number.NaN, 7)).toBe(7);
    expect(asNumber(Number.POSITIVE_INFINITY, 7)).toBe(7);
    expect(asNumber(undefined, 7)).toBe(7);
  });
});

describe('a stored delay', () => {
  it('reads a number', () => {
    expect(asStoredDelay(500, 2000)).toBe(500);
    expect(asStoredDelay(0, 2000)).toBe(0);
  });

  it('reads the numeric text earlier versions stored', () => {
    expect(asStoredDelay('500', 2000)).toBe(500);
    expect(asStoredDelay('0', 2000)).toBe(0);
  });

  it('becomes the default for other text, a negative number or nothing', () => {
    expect(asStoredDelay('', 2000)).toBe(2000);
    expect(asStoredDelay('soon', 2000)).toBe(2000);
    expect(asStoredDelay(-1, 2000)).toBe(2000);
    expect(asStoredDelay(undefined, 2000)).toBe(2000);
  });
});

describe('a stored boolean', () => {
  it('stays a boolean', () => {
    expect(asBoolean(true, false)).toBe(true);
    expect(asBoolean(false, true)).toBe(false);
  });

  it('becomes the default when missing or of another type', () => {
    expect(asBoolean('true', false)).toBe(false);
    expect(asBoolean(undefined, true)).toBe(true);
  });
});

describe('a stored list of strings', () => {
  it('keeps only its strings', () => {
    expect(asStringList(['a.com', 'b.com'])).toEqual(['a.com', 'b.com']);
    expect(asStringList(['a.com', 3, null, 'b.com'])).toEqual([
      'a.com',
      'b.com',
    ]);
  });

  it('becomes empty when it is no list', () => {
    expect(asStringList('a.com')).toEqual([]);
    expect(asStringList({list: ['a.com']})).toEqual([]);
    expect(asStringList(undefined)).toEqual([]);
  });
});

describe('a stored domain list', () => {
  it('needs a type and a list, and keeps the list strings', () => {
    expect(asDomains({type: 'deny', list: ['a.com', 1]})).toEqual({
      type: 'deny',
      list: ['a.com'],
    });
  });

  it('has an empty list when its type has no list', () => {
    expect(asDomains({type: 'allow'})).toEqual({type: 'allow', list: []});
    expect(asDomains({type: 'deny', list: 'a.com'})).toEqual({
      type: 'deny',
      list: [],
    });
  });

  it('is undefined without its type', () => {
    expect(asDomains({list: ['a.com']})).toBeUndefined();
    expect(asDomains(['a.com'])).toBeUndefined();
    expect(asDomains(null)).toBeUndefined();
  });
});

describe('whether the organisation locks a domain', () => {
  it('locks a domain missing from an allow list', () => {
    expect(isOrgLocked({type: 'allow', list: ['a.com']}, 'b.com')).toBe(true);
  });

  it('leaves a domain on an allow list open', () => {
    expect(isOrgLocked({type: 'allow', list: ['a.com']}, 'a.com')).toBe(false);
  });

  it('locks every domain when an allow list has no list', () => {
    expect(isOrgLocked(asDomains({type: 'allow'}), 'a.com')).toBe(true);
  });

  it('locks a domain on a deny list', () => {
    expect(isOrgLocked({type: 'deny', list: ['a.com']}, 'a.com')).toBe(true);
  });

  it('leaves a domain missing from a deny list open', () => {
    expect(isOrgLocked({type: 'deny', list: ['a.com']}, 'b.com')).toBe(false);
  });

  it('locks nothing when a deny list has no list', () => {
    expect(isOrgLocked(asDomains({type: 'deny'}), 'a.com')).toBe(false);
  });

  it('locks nothing without a domain list', () => {
    expect(isOrgLocked(undefined, 'a.com')).toBe(false);
  });
});

describe('a record', () => {
  it('is a plain object, not an array or null', () => {
    expect(isRecord({a: 1})).toBe(true);
    expect(isRecord([])).toBe(false);
    expect(isRecord(null)).toBe(false);
    expect(isRecord('a')).toBe(false);
  });
});

describe('a stored invite flag', () => {
  it('reads whether it is on and its trigger number', () => {
    expect(asInviteFlag({active: true, triggerNumber: 5})).toEqual({
      active: true,
      triggerNumber: 5,
    });
  });

  it('is off without a truthy active, and has no trigger number that is not a number', () => {
    expect(asInviteFlag({triggerNumber: '5'})).toEqual({
      active: false,
      triggerNumber: undefined,
    });
  });

  it('is undefined when it is no object', () => {
    expect(asInviteFlag(undefined)).toBeUndefined();
    expect(asInviteFlag(true)).toBeUndefined();
  });
});

describe('a stored notification flag', () => {
  it('keeps its texts', () => {
    const flag = {
      notificationHeadline_en: 'Invite',
      notificationHeadline_de: 'Einladen',
      notificationText_en: 'text',
      notificationText_de: 'Text',
      notificationButton_en: 'Go',
      notificationButton_de: 'Los',
    };
    expect(asFeatureFlag(flag)).toEqual(flag);
  });

  it('gives a missing or non-text field as empty text', () => {
    expect(asFeatureFlag({notificationHeadline_en: 3})).toEqual({
      notificationHeadline_en: '',
      notificationHeadline_de: '',
      notificationText_en: '',
      notificationText_de: '',
      notificationButton_en: '',
      notificationButton_de: '',
    });
  });

  it('is null when it is no object', () => {
    expect(asFeatureFlag(undefined)).toBeNull();
    expect(asFeatureFlag('on')).toBeNull();
  });
});

describe('a stored map of texts', () => {
  it('keeps the entries whose value is text', () => {
    expect(
      asStringRecord({gender: 'colon', role: 3, pair: null, plural: 'x'})
    ).toEqual({gender: 'colon', plural: 'x'});
  });

  it('is empty when it is no object', () => {
    expect(asStringRecord(['colon'])).toEqual({});
    expect(asStringRecord('colon')).toEqual({});
    expect(asStringRecord(undefined)).toEqual({});
  });
});
