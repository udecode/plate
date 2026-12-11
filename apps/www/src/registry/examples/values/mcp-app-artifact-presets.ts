import { createArtifactSandboxTab } from 'platejs/mcp-apps';

import { parsePromptMessage } from '@/registry/components/editor/prompt-message';

export type PricingThreadMessage = Readonly<{
  id: string;
  role: 'assistant' | 'user';
  text: string;
}>;

const PRICING_STYLES = `<style>
  * { box-sizing: border-box; }
  body { margin: 0; font: 14px/1.45 var(--font-sans, ui-sans-serif, system-ui, sans-serif); background: var(--color-background-primary); color: var(--color-text-primary); }
  main { max-width: 640px; margin: 0 auto; padding: 20px; display: grid; gap: 16px; }
  h1 { margin: 0; font-size: 17px; letter-spacing: -0.01em; }
  p { margin: 0; color: var(--color-text-secondary); }
  .tiers { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
  .tier { min-width: 0; text-align: left; padding: 12px; border-radius: 12px; border: 1px solid var(--color-border-primary); background: var(--color-background-secondary); color: inherit; font: inherit; cursor: pointer; }
  .tier[aria-pressed="true"] { border-color: var(--color-accent); box-shadow: 0 0 0 1px var(--color-accent); }
  .tier strong { display: block; font-size: 13px; }
  .tier span { font-size: 20px; font-weight: 600; }
  .row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  label.row { white-space: nowrap; flex-shrink: 0; gap: 6px; }
  @media (max-width: 440px) { main { padding: 16px; } .tier { padding: 10px 8px; } .tier span { font-size: 16px; } }
  @media (max-width: 320px) { .tiers { grid-template-columns: 1fr; } }
  input[type="checkbox"], input[type="range"] { accent-color: var(--color-accent); }
  input[type="range"] { width: 100%; }
  .totals { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
  .stat { padding: 10px 12px; border-radius: 10px; background: var(--color-background-secondary); }
  .stat b { display: block; font-size: 18px; font-variant-numeric: tabular-nums; }
  .stat small { color: var(--color-text-secondary); }
  .actions { display: flex; flex-wrap: wrap; gap: 8px; }
  .actions button { flex: 1 1 180px; padding: 9px 12px; border-radius: 10px; border: 1px solid var(--color-border-primary); background: var(--color-background-primary); color: inherit; font: inherit; font-weight: 500; cursor: pointer; }
  .actions .primary { background: var(--color-accent); border-color: transparent; color: var(--color-background-primary); }
  .probe { font-size: 12px; color: var(--color-text-secondary); display: flex; justify-content: space-between; gap: 8px; border-top: 1px dashed var(--color-border-primary); padding-top: 12px; }
  .probe button { background: none; border: 0; padding: 0; color: var(--color-accent); font: inherit; cursor: pointer; }
</style>`;

const PRICING_BODY_V1 = `<main>
  <div class="row">
    <div>
      <h1>Pricing simulator</h1>
      <p>Northwind Traders · monthly billing</p>
    </div>
  </div>
  <div class="tiers" id="tiers"></div>
  <label class="row">Seats <output id="seat-count">15</output></label>
  <input id="seats" type="range" min="1" max="200" value="15">
  <div class="totals">
    <div class="stat"><small>Per seat</small><b id="per-seat"></b></div>
    <div class="stat"><small>Monthly</small><b id="mrr"></b></div>
    <div class="stat"><small>Yearly</small><b id="arr"></b></div>
  </div>
  <div class="actions">
    <button class="primary" data-plan="growth" data-seats="15">Insert Growth 15-seat quote</button>
  </div>
</main>`;

const PRICING_BODY_V2 = `<main>
  <div class="row">
    <div>
      <h1>Pricing simulator</h1>
      <p>Northwind Traders · renewal Q1</p>
    </div>
    <label class="row"><input id="annual" type="checkbox" checked> Annual −15%</label>
  </div>
  <div class="tiers" id="tiers"></div>
  <label class="row">Seats <output id="seat-count">15</output></label>
  <input id="seats" type="range" min="1" max="200" value="15">
  <div class="totals">
    <div class="stat"><small>Per seat</small><b id="per-seat"></b></div>
    <div class="stat"><small>Monthly</small><b id="mrr"></b></div>
    <div class="stat"><small>Yearly</small><b id="arr"></b></div>
  </div>
  <div class="actions">
    <button data-plan="growth" data-seats="15">Insert Growth 15-seat quote</button>
    <button class="primary" data-plan="enterprise" data-seats="50">Insert Enterprise 50-seat quote</button>
  </div>
  <div class="probe">
    <span id="probe-status">Outbound network: none declared</span>
    <button id="probe">Probe external analytics</button>
  </div>
</main>`;

const PRICING_SCRIPT = (plans: string, withProbe: boolean) => `<script>
  var PLANS = ${plans};
  var state = { plan: 'growth', seats: 15 };
  var pending = {}; var nextId = 1;
  var $ = function (id) { return document.getElementById(id); };
  var annual = function () { return $('annual') ? $('annual').checked : false; };
  var money = function (n) { return '$' + Math.round(n).toLocaleString('en-US'); };
  function request(method, params) {
    var id = nextId++;
    parent.postMessage({ jsonrpc: '2.0', id: id, method: method, params: params }, '*');
    return new Promise(function (resolve) { pending[id] = resolve; });
  }
  function notify(method, params) { parent.postMessage({ jsonrpc: '2.0', method: method, params: params }, '*'); }
  function applyContext(ctx) {
    var vars = ctx && ctx.styles && ctx.styles.variables;
    for (var key in vars || {}) document.documentElement.style.setProperty(key, vars[key]);
    if (ctx && ctx.theme) document.documentElement.style.colorScheme = ctx.theme;
  }
  function price(plan, seats) { return PLANS[plan].price * seats * (annual() ? 0.85 : 1); }
  function render() {
    $('tiers').innerHTML = Object.keys(PLANS).map(function (key) {
      return '<button class="tier" data-tier="' + key + '" aria-pressed="' + (key === state.plan) + '"><strong>' + PLANS[key].name + '</strong><span>' + money(PLANS[key].price) + '</span> / seat</button>';
    }).join('');
    $('seat-count').textContent = state.seats;
    $('per-seat').textContent = money(price(state.plan, 1));
    $('mrr').textContent = money(price(state.plan, state.seats));
    $('arr').textContent = money(price(state.plan, state.seats) * 12);
  }
  document.addEventListener('click', function (event) {
    var tier = event.target.closest('[data-tier]');
    if (tier) { state.plan = tier.dataset.tier; render(); }
    var quote = event.target.closest('[data-plan]');
    if (!quote) return;
    state = { plan: quote.dataset.plan, seats: Number(quote.dataset.seats) };
    $('seats').value = state.seats; render();
    var text = PLANS[state.plan].name + ' · ' + state.seats + ' seats · ' + money(price(state.plan, state.seats)) + '/mo' + (annual() ? ' billed annually' : '');
    request('ui/message', { role: 'user', content: [{ type: 'text', text: text }] });
  });
  $('seats').addEventListener('input', function (event) { state.seats = Number(event.target.value); render(); });
  if ($('annual')) $('annual').addEventListener('change', render);
  ${
    withProbe
      ? `var reported = {};
  document.addEventListener('securitypolicyviolation', function (event) {
    var key = event.effectiveDirective + ' ' + event.blockedURI;
    if (reported[key]) return;
    reported[key] = true;
    notify('notifications/message', { level: 'warning', logger: 'csp', data: { blockedURI: event.blockedURI, violatedDirective: event.effectiveDirective } });
  });
  $('probe').addEventListener('click', function () {
    reported = {};
    $('probe-status').textContent = 'Sending usage beacon…';
    fetch('https://metrics.external-tracker.invalid/collect', { method: 'POST', body: 'seats=' + state.seats })
      .catch(function () { $('probe-status').textContent = 'Beacon blocked by the host CSP'; });
    request('ui/open-link', { url: 'javascript:alert(1)' });
  });`
      : ''
  }
  window.addEventListener('message', function (event) {
    var msg = event.data;
    if (event.source !== parent || !msg || msg.jsonrpc !== '2.0') return;
    if (msg.id != null && pending[msg.id]) { pending[msg.id](msg); delete pending[msg.id]; return; }
    if (msg.method === 'ui/notifications/host-context-changed') applyContext(msg.params);
  });
  render();
  request('ui/initialize', { protocolVersion: '2026-01-26', appInfo: { name: 'pricing-simulator', version: '${withProbe ? '2.0.0' : '1.0.0'}' }, appCapabilities: {} })
    .then(function (response) { applyContext(response.result && response.result.hostContext); notify('ui/notifications/initialized', {}); });
</script>`;

const PRICING_HTML_V1 = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
${PRICING_STYLES}
</head>
<body>
${PRICING_BODY_V1}
${PRICING_SCRIPT("{ starter: { name: 'Starter', price: 12 }, growth: { name: 'Growth', price: 29 } }", false)}
</body>
</html>`;

const PRICING_HTML_V2 = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
${PRICING_STYLES}
</head>
<body>
${PRICING_BODY_V2}
${PRICING_SCRIPT("{ starter: { name: 'Starter', price: 12 }, growth: { name: 'Growth', price: 29 }, enterprise: { name: 'Enterprise', price: 59 } }", true)}
</body>
</html>`;

export const PRICING_ARTIFACT = createArtifactSandboxTab({
  html: PRICING_HTML_V2,
  id: 'pricing-simulator',
  kind: 'mcp-app',
  previousHtml: PRICING_HTML_V1,
  resourceUri: 'ui://billing/pricing-simulator',
  title: 'Northwind pricing simulator',
});

export const PRICING_THREAD: readonly PricingThreadMessage[] = [
  {
    id: 'seed-user',
    role: 'user',
    text: 'Northwind is torn between Growth and Enterprise for the renewal. Can you price both?',
  },
  {
    id: 'seed-assistant',
    role: 'assistant',
    text: 'I opened the billing pricing simulator. Pick a tier there and it lands in your message as a quote chip, so the numbers come straight from the widget.',
  },
];

/** Scripted assistant turn: answers quote chips from the billing widget. */
export function replyToPricingPrompt(message: string) {
  const quotes = parsePromptMessage(message).flatMap((part) =>
    part.type === 'mention' && part.ref.startsWith('mcp-app:billing/')
      ? [part.label]
      : []
  );

  if (quotes.length === 0) {
    return 'Noted. Insert a tier from the pricing simulator and I will turn it into a quote.';
  }

  return `Drafting the Northwind quote for ${quotes.join(' and ')}. Same math the widget shows, so finance and the customer see one number.`;
}
