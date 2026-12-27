import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './styles/index.css';

// Visitor counts, only where the build asks for them (see env.example)
if (import.meta.env.VITE_ANALYTICS_URL) {
  const script = document.createElement('script');
  script.async = true;
  script.src = import.meta.env.VITE_ANALYTICS_URL;
  document.head.appendChild(script);
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

