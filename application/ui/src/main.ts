import { enableProdMode } from '@angular/core';
import { platformBrowserDynamic } from '@angular/platform-browser-dynamic';

import { AppModule } from './app/app.module';
import { config, server } from './config/config';
import { environment } from './environments/environment';

if (environment.production) {
  enableProdMode();
}

// Debug aid for tablets (no developer console on iPad): open the app with ?debug=1 in the address and every
// error is also shown in a red box at the bottom of the screen. Without ?debug=1 nothing changes.
if (/[?&]debug=1\b/.test(window.location.search) || /[?&]debug=1\b/.test(window.location.hash)) {
  const show = (label: string, args: any[]) => {
    try {
      let box = document.getElementById('__debug_errors');
      if (!box) {
        box = document.createElement('div');
        box.id = '__debug_errors';
        box.style.cssText = 'position:fixed;left:0;right:0;bottom:0;max-height:40vh;overflow:auto;z-index:2147483647;' +
          'background:rgba(120,0,0,.92);color:#fff;font:12px/1.4 monospace;padding:6px 8px;white-space:pre-wrap;';
        box.title = 'Tap to clear';
        box.addEventListener('click', () => { box.innerHTML = ''; });
        document.body.appendChild(box);
      }
      const text = args.map((a) => (a && a.stack) ? (a.message + '\n' + String(a.stack).split('\n').slice(0, 4).join('\n'))
        : (typeof a === 'object' ? (() => { try { return JSON.stringify(a); } catch (e) { return String(a); } })() : String(a))).join(' ');
      const line = document.createElement('div');
      line.textContent = new Date().toTimeString().slice(0, 8) + ' ' + label + ': ' + text.slice(0, 1500);
      line.style.borderBottom = '1px solid rgba(255,255,255,.3)';
      box.appendChild(line);
    } catch (e) { /* never break the app */ }
  };
  const origError = console.error.bind(console);
  console.error = (...a: any[]) => { origError(...a); show('ERROR', a); };   // Angular reports template errors here
  window.addEventListener('error', (e: any) => show('JS', [e.error || e.message]));
  window.addEventListener('unhandledrejection', (e: any) => show('PROMISE', [e.reason]));
}

fetch(`${server.LANGUAGE_URL}/language.json`).then(res => res.json()).then((resp) =>{
  config.translation.push(resp);
  platformBrowserDynamic().bootstrapModule(AppModule);
}).catch(err => {
  config.translation = [];
  platformBrowserDynamic().bootstrapModule(AppModule);
  console.error(err)
});
