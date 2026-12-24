'use strict';

// A clear limit said in English, which is all this reads. Lengths come right before the word for characters, or say they are lengths.
const COUNT = '(\\d{1,3})';
const CHARACTERS = '\\s*(?:-\\s*)?(?:(?:alphanumeric )?(?:characters?|chars?)|letters and (?:numbers|digits))\\b';
const LEAST = '(?:at least|(?:a )?minimum(?: is)?(?: of)?|min|no (?:fewer|less) than|(?:not|can\'t|mustn\'t|cannot) be (?:shorter|less|fewer) than)';
const MOST = '(?:at most|(?:a )?maximum(?: is)?(?: of)?|max|no (?:more|longer) than|(?:not|can\'t|mustn\'t|cannot) (?:exceed|be (?:longer|more) than)|up to)';
const LENGTH_SAID = {
    range: [ `\\b${COUNT}\\s*(?:-|–|—|to|and)\\s*${COUNT}(?:${CHARACTERS}| in length| long)` ],
    exact: [ `\\bexactly ${COUNT}${CHARACTERS}` ],
    least: [ `\\b${LEAST} ${COUNT}${CHARACTERS}`, `\\b${COUNT}\\s*\\+${CHARACTERS}`, `\\b${COUNT}${CHARACTERS},? (?:minimum|min\\b|at least)`, `\\bminimum (?:password )?length(?: is|:)? ${COUNT}\\b` ],
    most: [ `\\b${MOST} ${COUNT}${CHARACTERS}`, `\\b${COUNT} or (?:less|fewer)${CHARACTERS}`, `\\b${COUNT}${CHARACTERS},? (?:or (?:less|fewer|shorter)|maximum|max\\b|at most)`, `\\bmaximum (?:password )?length(?: is|:)? ${COUNT}\\b` ],
};
const LENGTH_WORDS = Object.values(LENGTH_SAID).flat().map(words => new RegExp(words, 'g'));
const PLAIN_KINDS = [ /\bonly (?:use |contain |include )?(?:letters and (?:numbers|digits)|numbers and letters|alphanumeric)\b/g, /\b(?:letters and (?:numbers|digits)|numbers and letters|alphanumeric(?: characters)?) only\b/g,
    /\bno (?:special characters|symbols|punctuation)\b/g, /\b(?:special characters|symbols) (?:are not|aren't) (?:allowed|permitted|accepted)\b/g,
    /\b(?:cannot|can't|can not|must not|may not) (?:contain|include|have|use) (?:any )?(?:special characters|symbols)\b/g ];
// One of a kind asked for, which what keypaste makes has anyway.
const ONE_ASKED = /\b(?:at least )?(?:one|1|an?) (?:(?:upper ?case|lower ?case|capital|small) (?:letter|character)|letter|number|digit|(symbol|special character))\b/g;
const TOO_LONG = /^(?:your |the )?password (?:is |was )?too (?:long|short)\b/;
// What may stand around a limit without changing it; any other word may, so a sentence with one is not clear.
const PLAIN_WORDS = /\b(?:your|the|this|a|an|new|passwords?|passcode|field|must|should|have|be|can|use|choose|enter|create|please|contain|include|with|between|and|long|in|length|of|only)\b/g;
// A sentence about something else than the password, and one that only judges the words beside it.
const OF_ANOTHER = /\b(?:user ?names?|names?|e-?mail|phone|codes?|cards?|answers?|pin)\b/;
const VERDICT = /^\W*(?:(?:is|are|very|too|not) )*(?:weak|poor|bad|fair|ok|okay|medium|good|strong|secure|insecure|unsafe|rejected|refused|accepted|allowed|permitted|easy to guess)\W*$/;

// The least and most a sentence can ask of a length, and the lowest most: keypaste makes none shorter, so a page that takes less gets no limits.
const SAID = { min: 4, max: 256, shortestMost: 8 };

/**
 * @Object kpxcPasswordLimits
 * Reads the limits a page says beside a new-password field, for a password after one the site refused. Only what is clear counts, and only
 * as numbers and kinds: the page's words go nowhere.
 */
const kpxcPasswordLimits = {};

// What a field's own description, its label and the words that stand with it say, in sentences.
const sentencesAbout = function(field) {
    const root = field.getRootNode();
    const described = [ 'aria-describedby', 'aria-errormessage' ].flatMap(name => (field.getAttribute(name) ?? '').split(/\s+/)).filter(Boolean)
        .map(id => root.getElementById(id)?.textContent ?? '');
    const { around, elsewhere } = wordsNear(field);
    const split = (texts) => texts.flatMap(text => text.slice(0, 2000).toLowerCase().replace(/’/g, '\'').replace(/\b(min|max)\./g, '$1').split(/[\n•;]|[.!](?=\s|$)/))
        .map(sentence => sentence.replace(/\s+/g, ' ').trim()).filter(Boolean);
    return [ ...split([ ...described, ...kpxcCodeFields.labelsOf(field), ...around ]), ...split(elsewhere).filter(sentence => /\bpass(?:word|code)/.test(sentence)) ];
};

// The words on screen between a field and the ones before and after it, its repeat aside, and those elsewhere in its form.
const wordsNear = function(field) {
    let scope = field.form ?? field.parentElement;
    for (let up = 0; !field.form && up < 3 && scope?.parentElement && scope.parentElement !== document.body; up++) {
        scope = scope.parentElement;
    }

    const isSeen = (element) => element.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) !== false;
    const parts = [];
    const read = (node) => {
        if (node instanceof Text) {
            parts.push(isSeen(node.parentElement) ? node.data : '');
        } else if (node instanceof Element && node.matches('input, select, textarea')) {
            parts.push(node);
        } else if (node instanceof Element && !node.matches('button, a, script, style, svg')) {
            node.querySelector('input, select, textarea') ? node.childNodes.forEach(read) : parts.push(isSeen(node) ? node.innerText ?? '' : '');
        }
    };
    scope?.childNodes.forEach(read);

    const isOther = (part) => part instanceof Element && part !== field && !kpxcForm.isPasswordField(part) && part.type !== 'hidden' && part.type !== 'checkbox';
    const at = parts.indexOf(field);
    const end = parts.findIndex((part, i) => i > at && isOther(part));
    const after = parts.slice(at + 1, end < 0 ? undefined : end);
    const isText = (part) => typeof part === 'string';
    return { around: after.filter(isText), elsewhere: parts.filter(part => isText(part) && !after.includes(part)) };
};

// The one number every sentence that gives a limit gives; two of them can't both be the field's, so neither is taken.
const agreed = (numbers) => new Set(numbers).size === 1 ? numbers[0] : undefined;

// Whether a sentence says a limit and nothing that may change it, as "up to 10 characters is weak" does.
const isClear = function(sentence) {
    const rest = [ TOO_LONG, ...LENGTH_WORDS, ...PLAIN_KINDS, ONE_ASKED, PLAIN_WORDS ].reduce((left, words) => left.replace(words, ' '), sentence);
    return /^[\s.,:()'"-]*$/.test(rest);
};

/**
 * The limits a page says for a new password, in the words of the field's own attributes: minlength, maxlength and passwordrules, each only
 * where every sentence that speaks of it is clear and they agree. When unsure, none.
 */
kpxcPasswordLimits.saidOf = function(field) {
    const sentences = sentencesAbout(field).filter(sentence => !OF_ANOTHER.test(sentence));
    if (sentences.some(sentence => VERDICT.test(sentence))) {
        return {};
    }

    const speaksOf = (patterns) => sentences.filter(sentence => patterns.some(words => sentence.search(words) >= 0));
    const [ ofLength, ofKinds ] = [ speaksOf(LENGTH_WORDS), speaksOf(PLAIN_KINDS) ];
    const limits = {};
    if (ofLength.every(isClear)) {
        Object.assign(limits, lengthsIn(ofLength));
    }

    const asksSymbol = sentences.some(sentence => [ ...sentence.matchAll(ONE_ASKED) ].some(([ , symbol ]) => symbol));
    if (ofKinds.length > 0 && ofKinds.every(isClear) && !asksSymbol) {
        limits.passwordrules = 'allowed: upper, lower, digit;';
    }
    return limits;
};

const lengthsIn = function(sentences) {
    const least = [];
    const most = [];
    for (const sentence of sentences) {
        const said = (kind) => LENGTH_SAID[kind].map(words => new RegExp(words).exec(sentence)).find(Boolean)?.slice(1).map(Number);
        const both = said('range') ?? said('exact');
        if (both) {
            least.push(both[0]);
            most.push(both.at(-1));
            continue;
        }

        least.push(...said('least') ?? []);
        most.push(...said('most') ?? []);
    }

    const [ min, max ] = [ agreed(least), agreed(most) ];
    const agree = (least.length === 0 || min !== undefined) && (most.length === 0 || max !== undefined);
    if (!agree || min > max || max < SAID.shortestMost) {
        return {};
    }

    return { ...(min >= SAID.min && min <= SAID.max ? { minlength: String(min) } : {}), ...(max <= SAID.max ? { maxlength: String(max) } : {}) };
};
