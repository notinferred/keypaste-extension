#!/usr/bin/env node
'use strict';

// Writes src/css/ from styles/: colors.css, the palette as variables for the extension's own pages, and each stylesheet keypaste
// draws with on a website, with the palette's values in place of its variables: a page that registers a variable's name with
// @property would otherwise empty it and leave keypaste's words and buttons transparent. With --check it writes nothing and fails
// when a file differs.

const fs = require('node:fs');
const path = require('node:path');
const palette = require('./styles/palette.js');

const STYLES = path.join(__dirname, 'styles');
const CSS = path.join(__dirname, 'src', 'css');
const NOTE = '/* Written by render-styles.js from styles/. */\n';
// Generic families only: a page's @font-face can take any other name, and redraw keypaste's words as its own.
const ON_PAGE_FONTS = { sans: 'system-ui, sans-serif', mono: 'monospace' };
const OWN_FONTS = { sans: 'Gantari, system-ui, sans-serif', mono: '"JetBrains Mono", ui-monospace, monospace' };

const VARIABLE = /var\(--kp-([a-z0-9-]+)\)/g;

const indent = (text) => text.replace(/^(?=.)/gm, '    ');

const rule = (selector, declarations) => `${selector} {\n${declarations.map(declaration => `    ${declaration};\n`).join('')}}\n`;

const readSource = (...file) => fs.readFileSync(path.join(STYLES, ...file), 'utf8');

const literal = (declaration, values, name) => declaration.replace(VARIABLE, (_, variable) => {
    if (!(variable in values)) {
        throw new Error(`${name} uses --kp-${variable}, which the palette does not define`);
    }

    return values[variable];
});

// The same rule for what stands on a dark page. :where adds no weight, so the rules keep the order they are written in.
const onDark = (selector) => selector.split(',').map(part => {
    const [ , element, pseudo ] = /^\s*(.*?)(::[a-z-]+)?$/s.exec(part);
    return `${element}:where(.kp-on-dark, .kp-on-dark *)${pseudo ?? ''}`;
}).join(',\n');

// Follows each rule that names colours with what a dark page and more contrast change in it.
const withValues = function(source, name) {
    const light = { ...palette.light, ...ON_PAGE_FONTS };
    const dark = { ...light, ...palette.dark };
    const variants = [ [ light, palette.lightContrast, selector => selector ], [ dark, palette.darkContrast, onDark ] ];

    return source.replace(/([^{};/]+)\{([^{}]*)\}\n/g, (whole, before, body) => {
        const colored = body.split(';').map(declaration => declaration.trim())
            .filter(declaration => [ ...declaration.matchAll(VARIABLE) ].some(([ , variable ]) => !(variable in ON_PAGE_FONTS)));
        const written = literal(whole, light, name);
        if (colored.length === 0) {
            return written;
        }

        const selector = before.trim();
        const contrast = variants.flatMap(([ values, more, select ]) => {
            const changed = colored.filter(declaration => [ ...declaration.matchAll(VARIABLE) ].some(([ , variable ]) => variable in more));
            return changed.length ? [ rule(select(selector), changed.map(declaration => literal(declaration, { ...values, ...more }, name))) ] : [];
        });
        return `${written}\n${rule(onDark(selector), colored.map(declaration => literal(declaration, dark, name)))}`
            + (contrast.length ? `\n@media (prefers-contrast: more) {\n${indent(contrast.join('\n'))}}\n` : '');
    });
};

const variables = (values) => Object.entries(values).map(([ name, value ]) => `--kp-${name}: ${value}`);

const files = {
    'colors.css': `${rule(':root', [ 'color-scheme: dark', ...variables({ ...palette.dark, ...OWN_FONTS }) ])}
@media (prefers-contrast: more) {
${indent(rule(':root', variables(palette.darkContrast)))}}

${readSource('icons.css')}`,
};
for (const file of fs.readdirSync(path.join(STYLES, 'on-page')).sort()) {
    const source = (file === 'on-page.css' ? `${readSource('icons.css')}\n` : '') + readSource('on-page', file);
    files[file] = withValues(source, file);
    if (files[file].includes('var(')) {
        throw new Error(`${file} still depends on a variable`);
    }
}

for (const [ file, text ] of Object.entries(files)) {
    const target = path.join(CSS, file);
    if (!process.argv.includes('--check')) {
        fs.writeFileSync(target, NOTE + text);
    } else if (!fs.existsSync(target) || fs.readFileSync(target, 'utf8') !== NOTE + text) {
        console.error(`src/css/${file} is not what styles/ makes: run node render-styles.js`);
        process.exitCode = 1;
    }
}
