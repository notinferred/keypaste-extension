'use strict';

const MIN_ICON_SIZE = 14;
const MAX_ICON_SIZE = 22;

// How finely a field partly out of view is followed: each hundredth of it that comes or goes is told.
const SHOWN_SHARES = Array.from({ length: 101 }, (_, share) => share / 100);

/**
 * Calls place whenever a field's place or size in the window changes, whatever moved it: the page put something above it, a style rule or a
 * font arrived, or it was scrolled. The browser watches the field against a window cut to the field's own box, and says so in the frame
 * after it leaves that box, so nothing runs while the field stays, however much else on the page changes.
 */
class FieldFollower {
    constructor(field, place) {
        this.field = field;
        this.place = place;
        this.watch = new AbortController();
        for (const event of [ 'resize', 'scroll' ]) {
            window.addEventListener(event, () => this.look(), { capture: true, passive: true, signal: this.watch.signal });
        }

        // A field that only shrinks stays whole inside the box it was watched in.
        this.size = new ResizeObserver(() => this.look());
        this.size.observe(field);
        this.look();
    }

    look() {
        const rect = this.field.getBoundingClientRect();
        // In a page without a doctype the body, not the root, is as high as the window.
        const { clientWidth, clientHeight } = document.compatMode === 'BackCompat' ? document.body : document.documentElement;
        const where = [ rect.left, rect.top, rect.width, rect.height, clientWidth, clientHeight, kpxcUI.getScrollLeft(), kpxcUI.getScrollTop(), kpxcUI.bodyStyle.zoom ].join();
        // A field taken out of the page has no place to follow.
        if (where === this.where || rect.width === 0 || rect.height === 0) {
            return;
        }

        this.where = where;
        this.place();
        this.box?.disconnect();
        const margins = [ rect.top, clientWidth - rect.right, clientHeight - rect.bottom, rect.left ].map(side => Pixels(-Math.floor(side)));
        this.box = new IntersectionObserver(() => this.look(), { root: document, rootMargin: margins.join(' '), threshold: SHOWN_SHARES });
        this.box.observe(this.field);
    }

    stop() {
        this.watch.abort();
        this.size.disconnect();
        this.box?.disconnect();
    }
}

// Basic icon class
class Icon {
    constructor(field, databaseState = DatabaseState.DISCONNECTED) {
        this.databaseState = databaseState;
        this.icon = null;
        this.inputField = null;
        this.rtl = kpxcUI.isRTL(field);

        try {
            this.observer = new IntersectionObserver((entries) => {
                kpxcIcons.updateFromIntersectionObserver(this, entries);
            });
        } catch (err) {
            logError(err);
        }
    }

    // Size the icon dynamically, but not greater than 22 or smaller than 14
    calculateIconSize(field) {
        return Math.max(Math.min(MAX_ICON_SIZE, field.offsetHeight - 4), MIN_ICON_SIZE);
    }

    // Creates a wrapper div that has the icon in Shadow DOM
    createWrapper(styleSheetFilename, field) {
        const styleSheet = createStylesheet(styleSheetFilename);
        const wrapper = document.createElement('div');
        wrapper.style.all = 'unset';
        wrapper.style.display = 'none';

        // Make sure the wrapper is positioned correctly without CSS styles affecting to it
        wrapper.style.position = 'absolute';
        wrapper.style.top = Pixels(0);
        wrapper.style.left = Pixels(0);

        // Waits for stylesheet to load before displaying the element
        styleSheet.addEventListener('load', () => wrapper.style.display = 'block');

        this.shadowRoot = wrapper.attachShadow({ mode: 'closed' });
        this.shadowRoot.append(styleSheet);
        this.shadowRoot.append(this.icon);
        kpxcUI.homeOf(field).append(wrapper);
        kpxcUI.observeWrapper(wrapper);
    }

    removeIcon() {
        this.shadowRoot.removeChild(this.icon);
        this.shadowRoot.host.remove();
    }
}
