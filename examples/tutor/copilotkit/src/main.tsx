import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// CopilotKit's v2 entry imports its own stylesheet (with a CSS reset); load
// it first so the panel's stylesheet comes after it and wins.
import '@copilotkit/react-core/v2/styles.css';
import './styles.css';
import './app.css';
import { App } from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
