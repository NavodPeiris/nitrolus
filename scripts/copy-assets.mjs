// tsc only emits JS and types; copy the stylesheet next to the built UI.
import { copyFileSync, mkdirSync } from 'node:fs';

mkdirSync('dist/ui', { recursive: true });
copyFileSync('src/ui/styles.css', 'dist/ui/styles.css');
mkdirSync('dist/openui/explainer', { recursive: true });
copyFileSync('src/openui/explainer/explainer.css', 'dist/openui/explainer/explainer.css');
// The scene kit's prebuilt browser bundles, read at run time next to bundles.js.
mkdirSync('dist/artifacts/kit', { recursive: true });
for (const file of ['kit.generated.json', 'three.generated.json']) copyFileSync(`src/artifacts/kit/${file}`, `dist/artifacts/kit/${file}`);
