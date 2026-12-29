// Junta todo en un solo archivo: node build.mjs  →  index.html
import { readFileSync as r, writeFileSync } from 'node:fs';
const s = f => r(new URL('src/' + f, import.meta.url), 'utf8');
const font = r(new URL('src/vendor/overpass-latin-wght-normal.woff2', import.meta.url)).toString('base64');
let h = s('index.html');
const pon = (marca, texto) => { if (!h.includes(marca)) throw new Error('Falta ' + marca); h = h.replace(marca, () => texto); };
pon('/*LEAFLET_CSS*/', s('vendor/leaflet.css').replace(/url\(images\/(layers[^)]*)\)/g, (_, f) => `url(data:image/png;base64,${r(new URL('src/vendor/' + f, import.meta.url)).toString('base64')})`).replace(/url\(images\/[^)]+\)/g, 'none'));
pon('/*APP_CSS*/', s('app.css').replace('/*FONT*/', () => font));
pon('/*LEAFLET_JS*/', s('vendor/leaflet.js').replace(/\/\/# sourceMappingURL=.*/, ''));
pon('/*APP_JS*/', s('app.js'));
writeFileSync(new URL('index.html', import.meta.url), h);
console.log('index.html', Math.round(h.length / 1024) + ' KB');
