#!/usr/bin/env node
'use strict';

// Writes src/common/icons.js, every icon the extension draws, from third_party/, and src/icons/: keypaste's symbol for the toolbar in
// light and dark ink, on its own and with each state's badge, and on its dark tile where the surroundings are unknown. Needs only Node.

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const SOURCES = path.join(__dirname, 'third_party');
const LIBRARY = path.join(SOURCES, 'notinferred-icons');
const ICONS = path.join(__dirname, 'src', 'icons');
const SUPERSAMPLE = 16;

const INKS = { light: '#F2F2F0', dark: '#03060C' };
const TOOLBAR_SIZES = [ 16, 32 ];
// The tile the desktop app's icon has: the browser's extensions page and the stores show it on any colour.
const TILE = { fill: '#03060C', radius: 15 };
const TILE_SIZES = [ 16, 32, 48, 96, 128 ];
// The Web Store's 128 px icon is 96 px of artwork in 16 px of transparent padding.
const STORE_SIZE = 128;
const STORE_ARTWORK = 96 / 128;
// An icon takes its space from where it sits, so the symbol's clear space is left out: it fills the toolbar's canvas, and
// is this much of a tile's width.
const SYMBOL_ON_TILE = 0.9;

const BADGE = { cx: 47, cy: 47, r: 15, gap: 18.5, ink: '#03060C' };

const rect = (x1, y1, x2, y2) => [ [ x1, y1 ], [ x2, y1 ], [ x2, y2 ], [ x1, y2 ] ];

const bar = function(angle, length, width) {
    const [ c, s ] = [ Math.cos(angle), Math.sin(angle) ];
    return [ [ -length, -width ], [ length, -width ], [ length, width ], [ -length, width ] ]
        .map(([ x, y ]) => [ BADGE.cx + x * c - y * s, BADGE.cy + x * s + y * c ]);
};

const arc = function(cx, cy, r, from, to, steps = 16) {
    return Array.from({ length: steps + 1 }, (_, i) => {
        const angle = from + (to - from) * i / steps;
        return [ cx + r * Math.cos(angle), cy - r * Math.sin(angle) ];
    });
};

const shackle = [ ...arc(47, 43, 5.5, Math.PI, 0), [ 52.5, 46 ], [ 49.5, 46 ], ...arc(47, 43, 2.5, 0, Math.PI), [ 44.5, 46 ], [ 41.5, 46 ] ];

// Each state's badge and glyph, its shape saying the state as well as its colour.
const STATES = {
    locked: { fill: '#E8C37A', glyph: [ shackle, rect(39, 45.5, 55, 56) ] },
    disconnected: { fill: '#FF9B9B', glyph: [ bar(Math.PI / 4, 8, 2), bar(-Math.PI / 4, 8, 2) ] },
    unpaired: { fill: '#E8C37A', glyph: [ rect(45, 36.5, 49, 49), rect(45, 52.5, 49, 57) ] },
};

const QUADRATIC_STEPS = 12;

// A path's outlines as points, for the absolute commands keypaste's symbol uses.
const contours = function(d) {
    const tokens = d.match(/[A-Za-z]|-?[0-9.]+/g);
    const shapes = [];
    let points = [];
    let command = '';
    for (let i = 0; i < tokens.length;) {
        if (/[A-Za-z]/.test(tokens[i])) {
            command = tokens[i++];
        }
        const next = () => +tokens[i++];
        const here = points.at(-1);
        if (command === 'M') {
            points = [ [ next(), next() ] ];
            command = 'L';
        } else if (command === 'L') {
            points.push([ next(), next() ]);
        } else if (command === 'Q') {
            const [ cx, cy, x, y ] = [ next(), next(), next(), next() ];
            for (let step = 1; step <= QUADRATIC_STEPS; step++) {
                const t = step / QUADRATIC_STEPS;
                points.push([ here[0], here[1] ].map((from, axis) => (1 - t) ** 2 * from + 2 * t * (1 - t) * [ cx, cy ][axis] + t ** 2 * [ x, y ][axis]));
            }
        } else if (command === 'Z') {
            shapes.push(points);
        } else {
            throw new Error(`The symbol uses ${command}, which this script does not draw`);
        }
    }
    return shapes;
};

const insideTile = function(x, y, r) {
    const dx = Math.max(r - x, x - (64 - r), 0);
    const dy = Math.max(r - y, y - (64 - r), 0);
    return x >= 0 && x <= 64 && y >= 0 && y <= 64 && dx * dx + dy * dy <= r * r;
};

const insideContours = function(x, y, shapes) {
    let inside = false;
    for (const shape of shapes) {
        for (let i = 0, j = shape.length - 1; i < shape.length; j = i++) {
            const [ xi, yi ] = shape[i];
            const [ xj, yj ] = shape[j];
            if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) {
                inside = !inside;
            }
        }
    }
    return inside;
};

const insideCircle = (x, y, r) => (x - BADGE.cx) ** 2 + (y - BADGE.cy) ** 2 <= r * r;

const rgb = (hex) => [ 1, 3, 5 ].map((i) => parseInt(hex.slice(i, i + 2), 16));

// The colour at a point of the 64-unit drawing, or null where nothing is drawn: a badge stands clear of the symbol by its gap.
const colorAt = function(x, y, { ink, tile, state }) {
    if (state && insideCircle(x, y, BADGE.gap)) {
        return !insideCircle(x, y, BADGE.r) ? null : state.glyph.some(shape => insideContours(x, y, [ shape ])) ? BADGE.ink : state.fill;
    }

    const scale = (tile ? SYMBOL_ON_TILE : 1) * 64 / mark.width;
    if (insideContours(mark.cx + (x - 32) / scale, mark.cy + (y - 32) / scale, symbol)) {
        return ink;
    }

    return tile && insideTile(x, y, tile.radius) ? tile.fill : null;
};

// share is the drawing's width as a fraction of the canvas, centred.
const render = function(drawing, size, share = 1) {
    const pixels = Buffer.alloc(size * size * 4);
    const step = 64 / size / SUPERSAMPLE / share;
    const origin = 32 - 32 / share;
    for (let py = 0; py < size; py++) {
        for (let px = 0; px < size; px++) {
            const sum = [ 0, 0, 0 ];
            let covered = 0;
            for (let sample = 0; sample < SUPERSAMPLE ** 2; sample++) {
                const x = origin + (px * SUPERSAMPLE + sample % SUPERSAMPLE + 0.5) * step;
                const y = origin + (py * SUPERSAMPLE + Math.floor(sample / SUPERSAMPLE) + 0.5) * step;
                const color = colorAt(x, y, drawing);
                if (color) {
                    rgb(color).forEach((value, channel) => (sum[channel] += value));
                    covered += 1;
                }
            }
            if (covered > 0) {
                pixels.set([ ...sum.map(value => Math.round(value / covered)), Math.round(255 * covered / SUPERSAMPLE ** 2) ], (py * size + px) * 4);
            }
        }
    }
    return pixels;
};

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) {
        c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    return c >>> 0;
});

const crc32 = function(data) {
    let crc = 0xFFFFFFFF;
    for (const byte of data) {
        crc = CRC_TABLE[(crc ^ byte) & 0xFF] ^ (crc >>> 8);
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
};

const chunk = function(type, data) {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([ Buffer.from(type, 'ascii'), data ]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([ length, body, crc ]);
};

const png = function(pixels, size) {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(size, 0);
    header.writeUInt32BE(size, 4);
    header.set([ 8, 6, 0, 0, 0 ], 8);
    const rows = Buffer.alloc(size * (size * 4 + 1));
    for (let y = 0; y < size; y++) {
        pixels.copy(rows, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
    }
    return Buffer.concat([
        Buffer.from([ 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A ]),
        chunk('IHDR', header),
        chunk('IDAT', zlib.deflateSync(rows, { level: 9 })),
        chunk('IEND', Buffer.alloc(0)),
    ]);
};

const write = function(name, data) {
    fs.writeFileSync(path.join(ICONS, name), data);
};

const pathsOf = (file) => [ ...fs.readFileSync(file, 'utf8').matchAll(/<path [^>]*?\bd="([^"]+)"/g) ].map(([ , d ]) => d);

const iris = pathsOf(path.join(SOURCES, 'keypaste-brand', 'iris.svg'));
const symbol = iris.flatMap(contours);

// The symbol's own box, and the square around it that its in-page drawings show.
const [ xs, ys ] = [ 0, 1 ].map((axis) => symbol.flat().map((point) => point[axis]));
const mark = { width: Math.max(...xs) - Math.min(...xs), cx: (Math.min(...xs) + Math.max(...xs)) / 2, cy: (Math.min(...ys) + Math.max(...ys)) / 2 };
const markViewBox = [ mark.cx - mark.width / 2, mark.cy - mark.width / 2, mark.width, mark.width ].map((value) => +value.toFixed(2)).join(' ');

fs.rmSync(ICONS, { recursive: true, force: true });
fs.mkdirSync(ICONS, { recursive: true });
for (const size of TILE_SIZES) {
    write(`keypaste-${size}.png`, png(render({ ink: INKS.light, tile: TILE }, size, size === STORE_SIZE ? STORE_ARTWORK : 1), size));
}
for (const [ name, ink ] of Object.entries(INKS)) {
    for (const size of TOOLBAR_SIZES) {
        write(`toolbar-${name}-${size}.png`, png(render({ ink }, size), size));
        for (const [ state, badge ] of Object.entries(STATES)) {
            write(`toolbar-${name}-${state}-${size}.png`, png(render({ ink, state: badge }, size), size));
        }
    }
}

const icons = fs.readdirSync(path.join(LIBRARY, 'interface')).sort().map(file => {
    const small = path.join(LIBRARY, 'small', file);
    return [ path.basename(file, '.svg'), pathsOf(fs.existsSync(small) ? small : path.join(LIBRARY, 'interface', file)) ];
});
const list = icons.map(([ name, paths ]) => `    '${name}': [ ${paths.map(d => `'${d}'`).join(', ')} ],`).join('\n');
fs.writeFileSync(path.join(__dirname, 'src', 'common', 'icons.js'), `'use strict';

// Written by render-icons.js. The notinferred icons library's interface icons and keypaste's symbol, both AGPL-3.0-only, as SVG paths.
const ICON_PATHS = {
${list}
};

const SYMBOL_PATHS = [ ${iris.map(d => `'${d}'`).join(', ')} ];

const drawSvg = function(className, viewBox, paths) {
    const namespace = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(namespace, 'svg');
    svg.setAttribute('class', className);
    svg.setAttribute('viewBox', viewBox);
    svg.setAttribute('aria-hidden', 'true');
    for (const d of paths) {
        const path = document.createElementNS(namespace, 'path');
        path.setAttribute('d', d);
        svg.append(path);
    }
    return svg;
};

// An interface icon, stroked in the text's colour by the stylesheet's .kp-icon.
const createIcon = (name) => drawSvg('kp-icon', '0 0 24 24', ICON_PATHS[name]);

// keypaste's symbol, filled in the text's colour by the stylesheet's .kp-symbol.
const createSymbol = () => drawSvg('kp-symbol', '${markViewBox}', SYMBOL_PATHS);
`);
