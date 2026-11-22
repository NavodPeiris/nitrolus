// tsc only emits JS and types; copy the stylesheet next to the built UI.
import { copyFileSync, mkdirSync } from 'node:fs';

mkdirSync('dist/ui', { recursive: true });
copyFileSync('src/ui/styles.css', 'dist/ui/styles.css');
mkdirSync('dist/openui/explainer', { recursive: true });
copyFileSync('src/openui/explainer/explainer.css', 'dist/openui/explainer/explainer.css');
