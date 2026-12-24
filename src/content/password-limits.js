'use strict';

// A clear limit said in English, which is all this reads. Lengths come right before the word for characters, or say they are lengths.
const COUNT = '(\\d{1,3})';
const CHARACTERS = '\\s*(?:-\\s*)?(?:alphanumeric )?(?:characters?|chars?)\\b(?! (?:from|of) )';
const LEAST = '(?:at least|a minimum of|minimum of|minimum|min|no (?:fewer|less) than|(?:not|can\'t|mustn\'t|cannot) be (?:shorter|less|fewer) than)';
const MOST = '(?:at most|a maximum of|maximum of|maximum|max|no (?:more|longer) than|(?:not|can\'t|mustn\'t|cannot) (?:exceed|be (?:longer|more) than)|up to)';
const LENGTH_SAID = {
    range: [ `\\b${COUNT}\\s*(?:-|–|—|to|and)\\s*${COUNT}(?:${CHARACTERS}| in length| long)` ],
    exact: [ `\\bexactly ${COUNT}${CHARACTERS}` ],
    least: [ `\\b${LEAST} ${COUNT}${CHARACTERS}`, `\\b${COUNT}(?:\\s*\\+| or more)${CHARACTERS}`, `\\b${COUNT}${CHARACTERS},? (?:or more|or longer|minimum|min\\b|at least)`, `\\bminimum (?:password )?length(?: is|:)? ${COUNT}\\b` ],
    most: [ `\\b${MOST} ${COUNT}${CHARACTERS}`, `\\b${COUNT} or (?:less|fewer)${CHARACTERS}`, `\\b${COUNT}${CHARACTERS},? (?:or (?:less|fewer|shorter)|maximum|max\\b|at most)`, `\\bmaximum (?:password )?length(?: is|:)? ${COUNT}\\b` ],
};
const PLAIN_KINDS = [ /\bonly (?:use |contain |include )?(?:letters and (?:numbers|digits)|numbers and letters|alphanumeric)\b/, /\b(?:letters and (?:numbers|digits)|numbers and letters|alphanumeric(?: characters)?) only\b/,
    /\bno (?:special characters|symbols|punctuation)\b/, /\b(?:special characters|symbols) (?:are not|aren't) (?:allowed|permitted|accepted)\b/,
    /\b(?:cannot|can't|can not|must not|may not) (?:contain|include|have|use) (?:any )?(?:special characters|symbols)\b/ ];
const SYMBOL_ASKED = /\b(?:at least|must|one|1|an?)\b[^,]*\b(?:special characters?|symbols?|punctuation)\b/;

// What makes a sentence say something else than what this field takes: another field's, advice, a condition, or part of the password.
const OF_ANOTHER = /\b(?:user ?names?|names?|e-?mail|phone|codes?|cards?|answers?|pin)\b/;
const NOT_A_LIMIT = /\b(?:recommend\w*|suggest\w*|ideally|prefer\w*|better|stronger|if|unless|when|until|either|example|e\.g|previous|last|first|same|differ\w*|similar|consecutive\w*|in a row|repeat\w*|sequen\w*|common|not only|not just|(?:don't|do not|avoid|never|not|cannot|can't)\b.*\bonly)\b|\bor (?:at least|a |an |\d)/;

// The least and most a sentence can ask of a length, and the lowest most: keypaste makes none shorter, so a page that takes less gets no limits.
const SAID = { min: 4, max: 256, shortestMost: 8 };

/**
 * @Object kpxcPasswordLimits
 * Reads the limits a page says beside a new-password field, as one a site shows only in words or once it refused a password. Only what is
 * clear counts, and only as numbers and kinds: the page's words go nowhere.
 */
const kpxcPasswordLimits = {};

// What a field's own description, its label and the words that stand with it say, in sentences.
const sentencesAbout = function(field) {
    const root = field.getRootNode();
    const described = [ 'aria-describedby', 'aria-errormessage' ].flatMap(name => (field.getAttribute(name) ?? '').split(/\s+/)).filter(Boolean)
        .map(id => root.getElementById(id)?.textContent ?? '');
    const { around, elsewhere } = wordsNear(field);
    const split = (texts) => texts.flatMap(text => text.slice(0, 2000).toLowerCase().replace(/’/g, '\'').replace(/\b(min|max)\./g, '$1').split(/[\n•;!?]|\.(?=\s|$)/))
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

/**
 * The limits a page says for a new password, in the words of the field's own attributes: minlength, maxlength and passwordrules, each only
 * where every clear sentence agrees.
 */
kpxcPasswordLimits.saidOf = function(field) {
    const sentences = sentencesAbout(field).filter(sentence => !OF_ANOTHER.test(sentence) && !NOT_A_LIMIT.test(sentence));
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
    const limits = {};
    if (!(min > max || max < SAID.shortestMost)) {
        if (min >= SAID.min && min <= SAID.max) {
            limits.minlength = String(min);
        }
        if (max <= SAID.max) {
            limits.maxlength = String(max);
        }
    }

    if (sentences.some(sentence => PLAIN_KINDS.some(words => words.test(sentence))) && !sentences.some(sentence => SYMBOL_ASKED.test(sentence) && !PLAIN_KINDS.some(words => words.test(sentence)))) {
        limits.passwordrules = 'allowed: upper, lower, digit;';
    }
    return limits;
};
