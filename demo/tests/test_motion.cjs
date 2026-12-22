// Isolated presentation-layer smoke check. Browser layout and real media are
// intentionally outside this harness; those are covered by the runtime check.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const observations = [], queue = [], animations = [];
const reduce = {matches:false, addEventListener(){}};
let clock = 1000;
class FakeElement {
  constructor(name, rect = {left:0,width:100}) {
    this.name = name; this.rect = rect; this.hidden = false; this.isConnected = true;
    this.attributes = new Map(); this.classes = new Set(); this.rules = new Map();
    this.style = {setProperty:(key,value)=>this.rules.set(key,value)};
    this.classList = {add:(key)=>this.classes.add(key), remove:(key)=>this.classes.delete(key), contains:(key)=>this.classes.has(key)};
    this.dataset = {}; this.textContent = ''; this.children = [];
    this.scrollLeft = this.clientLeft = 0;
  }
  append(...nodes) { this.children.push(...nodes); for (const node of nodes) node.parentElement = this; }
  setAttribute(name,value) { this.attributes.set(name,String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  closest(selector) {
    if (selector === '[hidden]') return this.hidden ? this : this.parentElement?.closest(selector) ?? null;
    return null;
  }
  getBoundingClientRect() { return this.rect; }
  getClientRects() { return this.closest('[hidden]') ? [] : [this.rect]; }
  querySelectorAll(selector) { return this.queryMap?.[selector] || []; }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  addEventListener() {}
  animate(frames,options) {
    const event = {node:this,frames,options,cancelled:false,cancel(){this.cancelled=true;},finished:new Promise(()=>{})};
    animations.push(event); return event;
  }
}
class FakeObserver {
  constructor(callback) { this.callback = callback; this.targets = new Map(); observations.push(this); }
  observe(node, options) { this.targets.set(node, options); }
}
function trigger(node, name, oldValue = null) {
  for (const observer of observations) {
    const options = observer.targets.get(node);
    if (!options) continue;
    if (name === 'children' && options.childList || options.attributeFilter?.includes(name)) observer.callback([{target:node,attributeName:name,oldValue}]);
  }
}
function flush() { for (let i = 0; queue.length && i < 50; i++) queue.shift()(); }

const root = new FakeElement('html');
const main = new FakeElement('main'); main.dataset.dashboardCurrent = 'analysis';
const analysis = new FakeElement('analysis'); analysis.dataset.dashboardSection = 'analysis';
const yieldView = new FakeElement('yield'); yieldView.dataset.dashboardSection = 'yield'; yieldView.hidden = true;
main.queryMap = {'[data-dashboard-section]':[analysis,yieldView]};
main.append(analysis, yieldView);
const nav = new FakeElement('nav',{left:50,width:400});
const one = new FakeElement('analysis-button',{left:70,width:110}); one.setAttribute('aria-pressed','true');
const two = new FakeElement('yield-button',{left:210,width:120}); two.setAttribute('aria-pressed','false');
nav.append(one,two); nav.queryMap = {'button[data-dashboard-view]':[one,two]};
const number = new FakeElement('stats-total'); number.textContent = '2'; analysis.append(number);
const canvas = new FakeElement('result-canvas'); canvas.setAttribute('aria-busy','true'); analysis.append(canvas);
const exportButton = new FakeElement('export-image'); exportButton.disabled = false;
const chartHost = new FakeElement('reference-chart'); yieldView.append(chartHost);
const chart = new FakeElement('chart'); chartHost.append(chart); chartHost.queryMap = {'svg.dashboard-chart':[chart]};
const chartPath = new FakeElement('chart-path'); chartPath.getTotalLength = () => 127; chart.append(chartPath);
chart.queryMap={'.chart-path':[chartPath],'.chart-point,.chart-dot,.maturity-ring':[]};
const ids = {'stats-total':number,'result-canvas':canvas,'export-image':exportButton,'reference-chart':chartHost};
const document = {documentElement:root,hidden:false,querySelector:s=>s==='main'?main:s==='.nav-inner'?nav:null,
  createElement:n=>new FakeElement(n),getElementById:id=>ids[id]??null,addEventListener(){}};
const context = vm.createContext({document,window:{MutationObserver:FakeObserver,matchMedia:()=>reduce,addEventListener(){}},
  MutationObserver:FakeObserver,Element:FakeElement,Node:{TEXT_NODE:3},performance:{now:()=>clock},
  requestAnimationFrame:fn=>queue.push(fn),getComputedStyle:()=>({visibility:'visible'})});
vm.runInContext(fs.readFileSync(path.join(__dirname,'../web/motion.js'),'utf-8'),context);
flush();
const indicator = nav.children.at(-1);
assert.equal(indicator.rules.get('--nav-indicator-x'),'20px');
assert.equal(indicator.rules.get('--nav-indicator-width'),'110px');
assert.ok(indicator.classes.has('is-visible'));
assert.equal(animations.length,0,'hidden chart has no draw animation');
console.log('PASS active navigation indicator and no hidden rendering');

one.setAttribute('aria-pressed','false'); two.setAttribute('aria-pressed','true');
trigger(one,'aria-pressed','true'); trigger(two,'aria-pressed','false');
main.dataset.dashboardCurrent = 'yield'; analysis.hidden = true; yieldView.hidden = false;
trigger(main,'data-dashboard-current','analysis'); flush();
assert.equal(indicator.rules.get('--nav-indicator-x'),'160px');
assert.equal(indicator.rules.get('--nav-indicator-width'),'120px');
assert.equal(animations.find(item=>item.node===chartPath)?.frames[1].strokeDashoffset,'0');
assert.ok(animations.some(item=>item.node===yieldView),'visible section gets a single transition');
assert.ok(!animations.some(item=>item.node===analysis),'off-page media section never animates');
console.log('PASS navigation follows selected state and actual chart geometry');

analysis.hidden=false; yieldView.hidden=true;
number.textContent='3'; trigger(number,'children');
assert.equal(number.textContent,'3');
assert.deepEqual(Object.keys(animations.find(item=>item.node===number).frames[0]),['opacity']);
canvas.setAttribute('aria-busy','true'); trigger(canvas,'aria-busy','false');
assert.ok(!animations.some(item=>item.node===canvas));
canvas.setAttribute('aria-busy','false'); trigger(canvas,'aria-busy','true');
assert.ok(animations.some(item=>item.node===canvas));
console.log('PASS numeric text remains actual and canvas reveal waits for drawn frame');

reduce.matches=true; clock+=1000;
const count=animations.length;
number.textContent='7'; trigger(number,'children');
assert.equal(number.textContent,'7'); assert.equal(animations.length,count);
console.log('PASS prefers-reduced-motion suppresses presentation animation');
