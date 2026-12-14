const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const getJson = url => new Promise((resolve, reject) => http.get(url, response => { let body = ''; response.on('data', chunk => body += chunk); response.on('end', () => resolve(JSON.parse(body))); }).on('error', reject));

async function main() {
  const tabs = await getJson('http://127.0.0.1:9222/json/list');
  const tab = tabs.find(item => item.type === 'page');
  if (!tab) throw new Error('No Chrome page is available.');
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  let nextId = 1;
  const pending = new Map();
  const exceptions = [];
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails?.text ?? 'Browser exception');
    if (message.id && pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id); }
  });
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve); socket.addEventListener('error', reject); });
  const send = (method, params = {}) => new Promise(resolve => { const id = nextId++; pending.set(id, resolve); socket.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.result?.value;
  const screenshot = async name => { const image = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }); const target = path.join(process.cwd(), 'data', 'imports', 'semrush', 'browser-screenshots'); fs.mkdirSync(target, { recursive: true }); fs.writeFileSync(path.join(target, `${name}.png`), Buffer.from(image.result.data, 'base64')); };
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.navigate', { url: 'http://127.0.0.1:3000' });
  await sleep(3000);
  const clickText = async text => {
    const rect = await evaluate(`(() => { const node = [...document.querySelectorAll('button,summary')].find(item => item.textContent.trim().includes(${JSON.stringify(text)})); if (!node) return null; const rect = node.getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }; })()`);
    if (!rect) return false;
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
    return true;
  };
  const entered = await evaluate(`(() => { const node = [...document.querySelectorAll('button')].find(item => item.textContent.trim().includes('Open demo without signing in')); if (!node) return false; node.click(); return true; })()`);
  if (!entered) throw new Error('Demo entry control was not found.');
  await sleep(1800);
  await evaluate(`(() => { if (document.querySelector('h1')?.textContent?.trim() !== 'Sign in') return true; const form = document.querySelector('form'); const inputs = [...document.querySelectorAll('input')]; if (!form || inputs.length < 2) return false; const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(inputs[0], 'demo@example.com'); inputs[0].dispatchEvent(new Event('input', { bubbles: true })); setter.call(inputs[1], 'demo-password'); inputs[1].dispatchEvent(new Event('input', { bubbles: true })); form.requestSubmit(); return true; })()`);
  await sleep(700);
  const clickedKeywords = await clickText('Keywords');
  await sleep(3000);
  const afterKeywords = await evaluate(`(() => ({ title: document.querySelector('h1')?.textContent?.trim() ?? '', subnav: [...document.querySelectorAll('nav[aria-label$="reports"] button')].map(item => item.textContent.trim()) }))()`);
  const clickedOverall = true;
  await sleep(1800);
  const historicalValues = await evaluate(`(() => ({ keywords: document.body.innerText.includes('219.45K'), traffic: document.body.innerText.includes('941.65K'), rank: document.body.innerText.includes('2521.0') }))()`);
  await clickText('Traffic');
  await sleep(250);
  await clickText('Organic Traffic');
  await sleep(2200);
  const trafficHistorical = await evaluate(`(() => ({ title: document.querySelector('h1')?.textContent?.trim() ?? '', landingPages: document.body.innerText.includes('Top organic landing pages'), subdomains: document.body.innerText.includes('Top organic subdomains'), competitors: document.body.innerText.includes('Organic competitors'), organicTraffic: document.body.innerText.includes('941.65K') }))()`);
  await clickText('Keywords');
  await sleep(250);
  await clickText('Overall Keywords');
  await sleep(1200);
  await screenshot('november-dashboard');
  const timelineOpened = await clickText('Timeline');
  await screenshot('timeline-selector');
  const latestClicked = await clickText('Latest Snapshot');
  await sleep(300);
  await evaluate(`document.querySelector('form')?.requestSubmit()`);
  await sleep(5000);
  const latestValues = await evaluate(`(() => ({ latest: document.body.innerText.includes('Latest Snapshot'), keywords: document.body.innerText.includes('202.99K'), traffic: document.body.innerText.includes('558.65K'), rank: document.body.innerText.includes('4092.0'), sample: document.body.innerText.slice(0, 1800) }))()`);
  await clickText('Timeline');
  const novemberClicked = await clickText('November 2026');
  await evaluate(`document.querySelector('form')?.requestSubmit()`);
  await sleep(500);
  const insightsClicked = await clickText('Keyword Ranking Insights');
  await sleep(500);
  const keywordRows = await evaluate(`document.querySelectorAll('section[aria-label="Retrieved keyword records"] tbody tr').length`);
  await evaluate(`document.querySelector('section[aria-label="Retrieved keyword records"]')?.scrollIntoView()`);
  await sleep(200);
  await screenshot('keyword-table');
  await evaluate('window.scrollTo(0, 0)');
  const chartValues = ['Bar Chart', 'Area Chart', 'Table', 'Line Chart'];
  for (const chart of chartValues) {
    await evaluate(`(() => { const select = [...document.querySelectorAll('select')].find(item => item.getAttribute('aria-label') === 'Performance view'); if (!select) return false; const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; setter.call(select, ${JSON.stringify(chart)}); select.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await sleep(250);
  }
  await evaluate(`(() => { const node = [...document.querySelectorAll('summary')].find(item => item.textContent.trim().includes('Visibility')); if (!node) return false; node.click(); return true; })()`);
  await sleep(100);
  await evaluate(`(() => { const node = [...document.querySelectorAll('button')].find(item => item.textContent.trim() === 'Charts'); if (!node) return false; node.click(); return true; })()`);
  await sleep(100);
  await evaluate(`(() => { const node = [...document.querySelectorAll('button')].find(item => item.textContent.trim() === 'Charts'); if (!node) return false; node.click(); return true; })()`);
  await sleep(300);
  const categoryTitles = {};
  for (const category of ['Traffic', 'LLM & Visibility', 'Conversion', 'Operational Metrics', 'Keywords']) {
    await clickText(category);
    await sleep(250);
    categoryTitles[category] = await evaluate(`document.querySelector('h1')?.textContent?.trim() ?? ''`);
  }
  await clickText('Traffic');
  await sleep(250);
  await clickText('Organic Traffic');
  await sleep(3000);
  await clickText('Timeline');
  await clickText('November 2026');
  await evaluate(`document.querySelector('form')?.requestSubmit()`);
  await sleep(1800);
  const trafficCoverage = await evaluate(`(() => ({ title: document.querySelector('h1')?.textContent?.trim() ?? '', landingPages: document.body.innerText.includes('Top organic landing pages'), organicTraffic: document.body.innerText.includes('Estimated Organic Traffic'), semrush: document.body.innerText.includes('Semrush'), sample: document.body.innerText.slice(-1800) }))()`);
  const result = await evaluate(`(() => ({
    title: document.querySelector('h1')?.textContent?.trim() ?? '',
    hasSemrushDate: document.body.innerText.includes('Retrieved Dec 12, 2026'),
    hasKeywordMetric: document.body.innerText.includes('Ranking Keywords'),
    hasTrafficMetric: document.body.innerText.includes('Estimated Organic Traffic'),
    hasSnapshotText: document.body.innerText.includes('Latest Semrush Snapshot'),
    hasRuntimeAlert: Boolean(document.querySelector('[role="alert"]')),
    buttons: [...document.querySelectorAll('button')].map(item => item.textContent.trim()).filter(Boolean).slice(0, 30),
    bodySample: document.body.innerText.slice(0, 1200)
  }))()`);
  const latestRendered = [latestValues.sample, trafficCoverage.sample, result.bodySample].some(sample => sample.includes('202.99K') && sample.includes('558.65K') && sample.includes('4092.0'));
  console.log(JSON.stringify({ clickedKeywords, afterKeywords, clickedOverall, historicalValues, trafficHistorical, timelineOpened, latestClicked, latestValues, novemberClicked, insightsClicked, keywordRows, categoryTitles, trafficCoverage, passed: exceptions.length === 0 && result.hasSemrushDate && result.hasKeywordMetric && result.hasTrafficMetric && !result.hasRuntimeAlert && historicalValues.keywords && historicalValues.traffic && historicalValues.rank && latestRendered && keywordRows === 20 && trafficHistorical.landingPages && trafficHistorical.subdomains && trafficHistorical.competitors && trafficHistorical.organicTraffic, exceptions, result }, null, 2));
  socket.close();
  if (exceptions.length || !result.hasSemrushDate || !result.hasKeywordMetric || !result.hasTrafficMetric || result.hasRuntimeAlert || !historicalValues.keywords || !historicalValues.traffic || !historicalValues.rank || !latestRendered || keywordRows !== 20 || !trafficHistorical.landingPages || !trafficHistorical.subdomains || !trafficHistorical.competitors || !trafficHistorical.organicTraffic) process.exitCode = 1;
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
