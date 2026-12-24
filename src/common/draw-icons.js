'use strict';

// Draws each icon a page names in data-icon.
for (const place of document.querySelectorAll('[data-icon]')) {
    const icon = createIcon(place.dataset.icon);
    icon.classList.add(...place.classList);
    place.replaceWith(icon);
}
