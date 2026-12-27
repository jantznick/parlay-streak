class ParlayStreakAnalytics extends HTMLElement {
  connectedCallback() {
    // Load SimpleAnalytics script, only where the build asks for it
    const url = '%VITE_ANALYTICS_URL%';
    if (!url) return;
    const script = document.createElement('script');
    script.async = true;
    script.src = url;
    document.head.appendChild(script);

    // Add noscript fallback
    const noscript = document.createElement('noscript');
    const img = document.createElement('img');
    img.src = 'https://queue.simpleanalyticscdn.com/noscript.gif';
    img.alt = '';
    img.referrerPolicy = 'no-referrer-when-downgrade';
    noscript.appendChild(img);
    this.appendChild(noscript);
  }
}

customElements.define('parlay-streak-analytics', ParlayStreakAnalytics);

