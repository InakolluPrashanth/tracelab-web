const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const init = html.match(/<head>[\s\S]*?<script>([\s\S]*?)<\/script>/)[1];

function openTheme({dark=false, saved=null, blocked=false}={}) {
  const listeners = {};
  const root = {dataset:{}};
  const controls = {light:{},system:{},dark:{}};
  const picker = {
    querySelector: sel => controls[sel.match(/value="(\w+)"/)[1]],
    addEventListener: (name, fn) => {listeners[name]=fn;}
  };
  const system = {matches:dark,addEventListener:(name,fn)=>{listeners.appearance=fn;}};
  const document = {
    documentElement:root,
    getElementById:id=>id==='themePicker'?picker:null,
    addEventListener:(name,fn)=>{listeners[name]=fn;}
  };
  const storage = {
    getItem(){if(blocked)throw Error('blocked');return saved;},
    setItem(key,value){if(blocked)throw Error('blocked');saved=value;},
    removeItem(){if(blocked)throw Error('blocked');saved=null;}
  };
  vm.runInNewContext(init,{document,localStorage:storage,window:{matchMedia:()=>system}});
  const beforePaint=root.dataset.theme;
  listeners.DOMContentLoaded();
  return {
    beforePaint,controls,
    theme:()=>root.dataset.theme,
    stored:()=>saved,
    select:value=>listeners.change({target:{value}}),
    appearance:dark=>{system.matches=dark;listeners.appearance();}
  };
}

test('system mode follows the device until a manual theme is chosen',()=>{
  const ui=openTheme({dark:true});
  assert.equal(ui.beforePaint,'dark');
  assert.ok(ui.controls.system.checked);
  ui.appearance(false);
  assert.equal(ui.theme(),'light');
  ui.select('light');
  ui.appearance(true);
  assert.equal(ui.theme(),'light');
  assert.equal(ui.stored(),'light');
  const reopened=openTheme({dark:true,saved:ui.stored()});
  assert.equal(reopened.beforePaint,'light');
  assert.ok(reopened.controls.light.checked);
  reopened.select('system');
  assert.equal(reopened.theme(),'dark');
  assert.equal(reopened.stored(),null);
});

test('an invalid saved preference or blocked storage leaves the switch usable',()=>{
  const ui=openTheme({saved:'unknown'});
  assert.ok(ui.controls.system.checked);
  const privateTab=openTheme({blocked:true});
  privateTab.select('dark');
  assert.equal(privateTab.theme(),'dark');
  privateTab.select('system');
  assert.equal(privateTab.theme(),'light');
});

function luminance(hex){
  return hex.match(/../g).map(part=>parseInt(part,16)/255)
    .map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4)
    .reduce((sum,n,i)=>sum+n*[.2126,.7152,.0722][i],0);
}

for (const theme of ['light','dark']) {
  test(theme+' mode keeps the editor, inputs, playback and selected steps legible',()=>{
    const palette=html.slice(html.indexOf('html[data-theme='+theme+']{')).split('}')[0];
    const color=prop=>palette.match(new RegExp('--'+prop+':#([a-f0-9]{6})[;\\s]'))[1];
    const pairs=[
      ['ink','bg'],['ink','paper'],['secondary','soft'],['muted','head'],['placeholder','paper'],
      ['on-blue','blue'],['on-blue','blue-hover'],['tint','pale'],['ink','selection'],
      ['mint','mint-bg'],['mint','current'],['ink','current'],['tint','current'],
      ['warn','warn-bg'],['danger','danger-bg'],['danger','paper']
    ];
    for (const [ink,bg] of pairs){
      const [dark,light]=[luminance(color(ink)),luminance(color(bg))].sort((a,b)=>a-b);
      assert.ok((light+.05)/(dark+.05)>=4.5,ink+' over '+bg);
    }
  });
}
