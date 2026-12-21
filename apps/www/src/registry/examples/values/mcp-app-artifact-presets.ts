import { createArtifactSandboxTab } from 'platejs/mcp-apps';

import {
  formatPromptMention,
  parsePromptMessage,
} from '@/registry/components/editor/prompt-message';

export type PricingThreadMessage = Readonly<{
  id: string;
  role: 'assistant' | 'user';
  text: string;
}>;

const PRICING_STYLES = `<style>
  * { box-sizing: border-box; }
  body { margin: 0; font: 14px/1.45 var(--font-sans, ui-sans-serif, system-ui, sans-serif); background: var(--color-background-primary); color: var(--color-text-primary); }
  main { max-width: 760px; margin: 0 auto; padding: 24px 28px; display: grid; gap: 16px; }
  h1 { margin: 0; font-size: 17px; letter-spacing: -0.01em; }
  h2 { margin: 0; font-size: 13px; font-weight: 600; }
  p { margin: 0; color: var(--color-text-secondary); }
  .tiers { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
  .tier { min-width: 0; text-align: left; padding: 12px; border-radius: 12px; border: 1px solid var(--color-border-primary); background: var(--color-background-secondary); color: inherit; font: inherit; cursor: pointer; }
  .tier[aria-pressed="true"] { border-color: var(--color-accent); box-shadow: 0 0 0 1px var(--color-accent); }
  .tier strong { display: block; font-size: 13px; }
  .tier span { font-size: 20px; font-weight: 600; }
  .tier .list-price { font-size: 12px; color: var(--color-text-secondary); margin-left: 3px; }
  .row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  label.row { white-space: nowrap; flex-shrink: 0; gap: 6px; }
  input[type="checkbox"], input[type="range"] { accent-color: var(--color-accent); }
  input[type="range"] { width: 100%; margin: 0; }
  .totals { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
  .stat { padding: 10px 12px; border-radius: 10px; background: var(--color-background-secondary); }
  .stat b { display: block; font-size: 18px; font-variant-numeric: tabular-nums; }
  .stat small { color: var(--color-text-secondary); }
  .actions { display: flex; flex-wrap: wrap; gap: 8px; }
  .actions button { flex: 1 1 180px; padding: 9px 12px; border-radius: 10px; border: 1px solid var(--color-border-primary); background: var(--color-background-primary); color: inherit; font: inherit; font-weight: 500; cursor: pointer; }
  .actions .primary { background: var(--color-accent); border-color: transparent; color: var(--color-background-primary); }
  .compare { border: 1px solid var(--color-border-primary); border-radius: 12px; overflow: hidden; }
  .compare .row { padding: 10px 14px; border-bottom: 1px solid var(--color-border-primary); }
  .compare .row p { font-size: 12px; font-variant-numeric: tabular-nums; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; font-variant-numeric: tabular-nums; }
  th, td { padding: 7px 14px; text-align: left; font-weight: 400; }
  thead th { font-size: 12px; font-weight: 600; color: var(--color-text-secondary); border-bottom: 1px solid var(--color-border-primary); }
  tbody th { color: var(--color-text-secondary); }
  tbody tr + tr :is(th, td) { border-top: 1px solid var(--color-border-primary); }
  .compare[data-active="starter"] :is(th, td):nth-child(2),
  .compare[data-active="growth"] :is(th, td):nth-child(3),
  .compare[data-active="enterprise"] :is(th, td):nth-child(4) { background: var(--color-background-secondary); color: var(--color-text-primary); font-weight: 600; }
  .probe { font-size: 12px; color: var(--color-text-secondary); display: flex; align-items: center; justify-content: space-between; gap: 10px; border-top: 1px dashed var(--color-border-primary); padding-top: 12px; }
  .probe button { flex-shrink: 0; display: inline-flex; align-items: center; gap: 6px; padding: 6px 11px; border-radius: 8px; border: 1px solid var(--color-border-primary); background: var(--color-background-primary); color: var(--color-text-primary); font: inherit; font-weight: 500; white-space: nowrap; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04); cursor: pointer; }
  .probe button:hover { background: var(--color-background-secondary); border-color: var(--color-accent); }
  @media (max-width: 480px) {
    main { padding: 12px 14px; gap: 10px; }
    h1 { display: none; }
    .tier { padding: 9px 8px; }
    .tier span { font-size: 16px; }
    .tier .list-price { display: none; }
    .stat { padding: 8px 10px; }
    .stat b { font-size: 16px; }
    .actions button { flex-basis: 100%; padding: 8px 12px; }
    .compare { display: none; }
    .probe { padding-top: 8px; }
  }
  @media (max-width: 320px) { .tiers { grid-template-columns: 1fr; } }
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
    <label class="row"><input id="annual" type="checkbox" checked> Annual −20%</label>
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
    <button class="primary" id="insert-current" data-insert-current="true">Insert Growth · 15 seats · $360/mo</button>
    <button id="insert-enterprise" data-plan="enterprise" data-seats="50">Insert Enterprise · 50 seats · $2,400/mo</button>
  </div>
  <section class="compare" id="compare" aria-label="Plan comparison">
    <div class="row"><h2>Included in renewal</h2><p id="savings"></p></div>
    <table>
      <thead><tr><th scope="col">Plan</th><th scope="col">Starter</th><th scope="col">Growth</th><th scope="col">Enterprise</th></tr></thead>
      <tbody>
        <tr><th scope="row">Single sign-on</th><td>Google</td><td>Google</td><td>SAML + SCIM</td></tr>
        <tr><th scope="row">Audit log</th><td>7 days</td><td>90 days</td><td>1 year + export</td></tr>
        <tr><th scope="row">Uptime SLA</th><td>Best effort</td><td>99.9%</td><td>Custom, 99.99%</td></tr>
        <tr><th scope="row">Support</th><td>Email</td><td>Priority chat</td><td>Dedicated CSM</td></tr>
      </tbody>
    </table>
  </section>
  <div class="probe">
    <span id="probe-status">No outbound network</span>
    <button id="probe"><svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="M12 8v4"/><path d="M12 16h.01"/></svg>Test blocked request</button>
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
  function price(plan, seats) { return PLANS[plan].price * seats * (annual() ? 0.8 : 1); }
  function render() {
    $('tiers').innerHTML = Object.keys(PLANS).map(function (key) {
      var effective = price(key, 1);
      var strike = annual() ? ' <s class="list-price">' + money(PLANS[key].price) + '</s>' : '';
      return '<button class="tier" data-tier="' + key + '" aria-pressed="' + (key === state.plan) + '"><strong>' + PLANS[key].name + '</strong><span>' + money(effective) + '</span> / seat' + strike + '</button>';
    }).join('');
    $('seat-count').textContent = state.seats;
    $('per-seat').textContent = money(price(state.plan, 1));
    $('mrr').textContent = money(price(state.plan, state.seats));
    $('arr').textContent = money(price(state.plan, state.seats) * 12);
    if ($('insert-current')) {
      $('insert-current').textContent = 'Insert ' + PLANS[state.plan].name + ' · ' + state.seats + ' seats · ' + money(price(state.plan, state.seats)) + '/mo';
    }
    if ($('insert-enterprise')) {
      $('insert-enterprise').textContent = 'Insert Enterprise · 50 seats · ' + money(price('enterprise', 50)) + '/mo';
    }
    if (!$('compare')) return;
    $('compare').dataset.active = state.plan;
    $('savings').textContent = (annual() ? 'Annual billing saves ' : 'Annual billing would save ') + money(PLANS[state.plan].price * state.seats * 12 * 0.2) + '/yr';
  }
  document.addEventListener('click', function (event) {
    var tier = event.target.closest('[data-tier]');
    if (tier) { state.plan = tier.dataset.tier; render(); }
    var currentBtn = event.target.closest('[data-insert-current]');
    var quote = event.target.closest('[data-plan]');
    if (!currentBtn && !quote) return;
    if (quote) {
      state = { plan: quote.dataset.plan, seats: Number(quote.dataset.seats) };
      $('seats').value = state.seats; render();
    }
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
${PRICING_SCRIPT("{ starter: { name: 'Starter', price: 15 }, growth: { name: 'Growth', price: 30 } }", false)}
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
${PRICING_SCRIPT("{ starter: { name: 'Starter', price: 15 }, growth: { name: 'Growth', price: 30 }, enterprise: { name: 'Enterprise', price: 60 } }", true)}
</body>
</html>`;

export const PRICING_ARTIFACT = createArtifactSandboxTab({
  html: PRICING_HTML_V2,
  id: 'pricing-simulator',
  kind: 'mcp-app',
  previousHtml: PRICING_HTML_V1,
  resourceUri: 'ui://billing/pricing-simulator',
  title: 'Pricing simulator',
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
  {
    id: 'seed-user-quote',
    role: 'user',
    text: `${formatPromptMention({
      label: 'Growth · 15 seats · $360/mo billed annually',
      ref: 'mcp-app:billing/pricing-simulator/growth-15-seats-360-mo-billed-annually',
    })} is their current setup. How does Enterprise compare?`,
  },
  {
    id: 'seed-assistant-quote',
    role: 'assistant',
    text: 'Growth at 15 seats is $360/mo ($4,320/yr). Enterprise at 50 seats is $2,400/mo ($28,800/yr) and adds SAML SSO, a 1-year audit log, and a custom SLA.',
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
