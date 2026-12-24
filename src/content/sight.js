'use strict';

// A pick counts only once the list has been on screen this long, so a list slipped under a click already on its way fills nothing.
const LIST_SETTLE_MS = 500;

// The attribute a list's or bar's host carries once a person's act on it counts, which the page can read as it can the host itself.
const READY_ATTRIBUTE = 'data-keypaste-ready';

/**
 * Whether a list or bar has been on screen LIST_SETTLE_MS, so a person's act on it counts. Its host then carries READY_ATTRIBUTE,
 * naming when that showing began in milliseconds since the epoch, so whatever drives the page can wait until a pick counts on a
 * showing later than one it already answered, across pages too, rather than guess how long that takes.
 */
class Settling {
    constructor(attribute = READY_ATTRIBUTE) {
        this.attribute = attribute;
        this.settled = false;
        this.timer = undefined;
    }

    start(host) {
        this.stop(host);
        const showing = String(performance.timeOrigin + performance.now());
        this.timer = setTimeout(() => {
            this.settled = true;
            host.setAttribute(this.attribute, showing);
        }, LIST_SETTLE_MS);
    }

    stop(host) {
        clearTimeout(this.timer);
        this.settled = false;
        host?.removeAttribute(this.attribute);
    }
}

// Whether the page has made an element or one of its ancestors see-through, hidden or filtered, as an overlay attack does.
const isTampered = function(element) {
    for (let node = element; node && node.nodeType === Node.ELEMENT_NODE; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (Number(style.opacity) < 1
            || style.visibility !== 'visible' && node === element
            || style.filter !== 'none'
            || style.mixBlendMode !== 'normal'
            || style.clipPath !== 'none'
            || style.mask && style.mask !== 'none') {
            return true;
        }
    }

    return false;
};

// Whether the browser can say that nothing is drawn over an element (IntersectionObserver v2, in Chromium); Firefox cannot.
const OCCLUSION_SUPPORTED = typeof IntersectionObserverEntry !== 'undefined' && 'isVisible' in IntersectionObserverEntry.prototype;

// A sight looks at every frame until its element has settled, then after a random pause up to this long: a page that covers or fades
// the element between looks on a fixed beat could slip each one by.
const SIGHT_PAUSE_MS = 100;

// How long what was painted stays known: looks come more often than this unless the page holds them up.
const PAINT_KNOWN_MS = 250;

// Whether an element's whole box is inside the window, so no part of it a person needs to read is cut off.
const isWhollyInWindow = (rect) => rect.left >= -1 && rect.top >= -1 && rect.right <= window.innerWidth + 1 && rect.bottom <= window.innerHeight + 1;

// A view transition draws a picture of the page over all of it, the top layer too, and lets hit tests through; Firefox says nothing else of it.
const VIEW_TRANSITION = ':active-view-transition';
const VIEW_TRANSITION_SUPPORTED = CSS.supports(`selector(${VIEW_TRANSITION})`);
const isInViewTransition = () => VIEW_TRANSITION_SUPPORTED && document.querySelector(VIEW_TRANSITION) !== null;

// Whether an element is in the browser's top layer, where no box of the page's can clip it, in a host the page has not moved from its home.
const isOnTopLayer = (element, host, home) => host.isConnected && host.parentElement === home && (!kpxcFields.popoverSupported || element.matches(':popover-open'));

// How much the page's zoom on an element and its ancestors enlarges what is drawn in it, which reaches into the top layer too.
const zoomOf = function(element) {
    let zoom = 1;
    for (let node = element; node; node = node.parentElement ?? node.getRootNode().host) {
        zoom *= Number(getComputedStyle(node).zoom) || 1;
    }

    return zoom;
};

// Undoes the page's zoom on keypaste's element. An unchanged value is not written again, since writing one is a change a Sight hears.
const keepOwnSize = function(element, zoom) {
    const own = zoom === 1 ? '' : String(1 / zoom);
    if (element.dataset.zoom !== own) {
        element.dataset.zoom = own;
        element.style.zoom = own;
    }
};

/**
 * Whether one of keypaste's elements has been seen, whole and unchanged, for LIST_SETTLE_MS: its settling starts again whenever the
 * element is shown, moved, uncovered or drawn again after the page changed it, and stops while the element is hidden, faded or,
 * where the browser can tell, covered. A page that hides it while showing a decoy and reveals it just before the person acts gets
 * nothing, since the act comes before the element has been seen long enough. With ownSize the element is also kept at its own size
 * whatever zoom the page gives its host or the page itself, and place puts it back where it belongs before each look. home gives where
 * its host must be: the body, or the modal dialog keypaste drew it in (kpxcUI.homeOf). scrolled says how far what it shows is
 * scrolled, since what came into view must be seen too.
 */
class Sight {
    constructor(element, host, {
        attribute = READY_ATTRIBUTE, ownSize = true, place = () => {}, home = () => document.body, scrolled = () => 0, fits = isWhollyInWindow } = {}) {
        this.element = element;
        this.host = host;
        this.ownSize = ownSize;
        this.place = place;
        this.home = home;
        this.scrolled = scrolled;
        this.fits = fits;
        this.settling = new Settling(attribute);
        this.watch = undefined;
    }

    start() {
        this.stop();
        this.watch = new AbortController();
        const signal = this.watch.signal;
        this.painted = false;
        this.paintedAt = -Infinity;
        this.look = undefined;

        // Any change to the page, an ancestor's class or a new style rule among them, may change how the element is drawn.
        let scheduled = false;
        const soon = () => {
            if (!scheduled) {
                scheduled = true;
                requestAnimationFrame(() => {
                    scheduled = false;
                    this.check();
                });
            }
        };
        const changes = new MutationObserver(soon);
        changes.observe(document.documentElement, { attributes: true, childList: true, subtree: true, characterData: true });
        changes.observe(this.element, { attributes: true });
        signal.addEventListener('abort', () => changes.disconnect());
        for (const event of [ 'scroll', 'resize' ]) {
            window.addEventListener(event, soon, { capture: true, passive: true, signal });
        }

        this.check({ restart: true });
        this.keepLooking(signal);
    }

    keepLooking(signal) {
        const look = () => {
            if (signal.aborted) {
                return;
            }

            try {
                this.check();
                this.lookAtPaint(signal);
            } finally {
                if (this.settling.settled) {
                    setTimeout(() => requestAnimationFrame(look), Math.random() * SIGHT_PAUSE_MS);
                } else {
                    requestAnimationFrame(look);
                }
            }
        };
        requestAnimationFrame(look);
    }

    // Asks how this frame paints the element: whole, in every window it is framed in, in the place and size just measured, which a page
    // could change between the look and the paint, and, where the browser can tell, with nothing over it. An observer answers at once
    // only the first time, and then at most every 100 ms, so each look has its own.
    lookAtPaint(signal) {
        const measured = this.element.getBoundingClientRect();
        const paint = new IntersectionObserver(entries => {
            paint.disconnect();
            if (signal.aborted) {
                return;
            }

            const entry = entries.at(-1);
            const inPlace = [ 'left', 'top', 'width', 'height' ].every(side => Math.abs(entry.boundingClientRect[side] - measured[side]) <= 1);
            const painted = inPlace && entry.intersectionRatio >= 0.99 && (!OCCLUSION_SUPPORTED || entry.isVisible);
            // A page that stops everything while it paints a cover leaves a gap, and what it painted in it is not known.
            const missed = performance.now() - this.paintedAt > PAINT_KNOWN_MS;
            if (painted) {
                this.paintedAt = performance.now();
            }
            if (painted !== this.painted || missed) {
                this.painted = painted;
                this.check({ restart: true });
            }
        }, OCCLUSION_SUPPORTED ? { trackVisibility: true, delay: 100 } : {});
        paint.observe(this.element);
    }

    get watching() {
        return this.watch !== undefined;
    }

    stop() {
        this.watch?.abort();
        this.watch = undefined;
        this.look = undefined;
        this.settling.stop(this.host);
    }

    // Looks at the element now: starts its settling again when it has changed since the last look, and stops it while it is unseen.
    check({ restart = false } = {}) {
        if (!this.watch) {
            return;
        }

        const zoom = zoomOf(this.host);
        if (this.ownSize) {
            keepOwnSize(this.element, zoom);
        }
        // Putting back what the page moved has it seen again.
        restart = this.place() === true || restart;

        const rect = this.element.getBoundingClientRect();
        const seen = rect.width > 0 && rect.height > 0 && this.painted && isOnTopLayer(this.element, this.host, this.home()) && !isTampered(this.host) && !isInViewTransition() && this.fits(rect)
            && !(this.ownSize && Math.abs((this.element.currentCSSZoom ?? 1) - 1) > 0.01)
            && (this.element.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) ?? true);
        if (!seen) {
            this.look = undefined;
            this.settling.stop(this.host);
            return;
        }

        const look = [ zoom, rect.left, rect.top, rect.width, rect.height, this.scrolled() ].join();
        if (restart || look !== this.look) {
            this.look = look;
            this.settling.start(this.host);
        }
    }

    // Whether the element has been seen, whole and unchanged, for LIST_SETTLE_MS up to now.
    get settled() {
        this.check();
        return this.settling.settled;
    }

    /**
     * Whether a person's act on the element may count: a trusted event, once the element has been seen for LIST_SETTLE_MS, opaque and
     * unfiltered, and the topmost thing where the pointer is or, for a key, which has no pointer, where what it answers is drawn: a
     * page that covers the element with its own and asks for Enter is hit there instead. What it answers must not be cut off.
     */
    counts(e, answered = this.element) {
        if (!e.isTrusted || !this.settled || isTampered(this.element)) {
            return false;
        }

        if (performance.now() - this.paintedAt > PAINT_KNOWN_MS) {
            this.check({ restart: true });
            return false;
        }

        const rect = answered.getBoundingClientRect();
        for (let box = answered.parentElement; box && box !== this.element.parentElement; box = box.parentElement) {
            const { top, bottom } = box.getBoundingClientRect();
            if (getComputedStyle(box).overflowY !== 'visible' && (rect.top < top - 1 || rect.bottom > bottom + 1)) {
                return false;
            }
        }

        // A closed shadow root shows its host to the page's hit test: anything else on top is the page's.
        const [ x, y ] = e instanceof MouseEvent && e.detail > 0 ? [ e.clientX, e.clientY ] : [ rect.left + rect.width / 2, rect.top + rect.height / 2 ];
        return document.elementFromPoint(x, y) === this.host;
    }
}
