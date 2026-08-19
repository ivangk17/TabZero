import React from 'react';
import ReactDOM from 'react-dom/client';
import App from '../popup/App';
import '../styles/globals.css';

/**
 * El panel renderiza el mismo App que el popup.
 *
 * Comparte el componente a propósito: mientras el layout de dos paneles no
 * exista (paso 5), tener dos árboles que hacen lo mismo garantiza que se vayan
 * separando. El ancho lo resuelve el CSS, no una copia del componente.
 */
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
