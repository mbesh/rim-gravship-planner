import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {browserSession,projectRoot} from './browser-session.mjs';
import {APP_VERSION} from '../version.js';

// These are product contracts, checked from rendered browser styles rather than
// CSS text: peer controls must look consistent even after cascade changes.
const typography=['fontFamily','fontSize','fontWeight','fontStyle','lineHeight','letterSpacing','textTransform','textAlign'];
const dropdownAppearance=[...typography,'color','backgroundColor','borderTopWidth','borderTopStyle','borderTopColor','borderRadius','paddingTop','paddingBottom','paddingLeft','paddingRight','appearance'];
const viewports=[[320,568],[360,640],[390,844],[430,932],[568,320],[844,390],[768,1024],[1100,1000],[1101,1000],[1440,900]];
const artifacts=resolve(projectRoot,'artifacts/ui',new Date().toISOString().replace(/[:.]/g,'-'));
await mkdir(artifacts,{recursive:true});
const results=[],browser=await browserSession({artifacts,baseUrl:process.env.UI_BASE_URL});
let current='startup';
const snapshot=selectors=>browser.evaluate(`(()=>{
  const properties=${JSON.stringify([...new Set(dropdownAppearance)])};
  return ${JSON.stringify(selectors)}.map(selector=>{
    const e=document.querySelector(selector),s=getComputedStyle(e),r=e.getBoundingClientRect(),canvas=document.createElement('canvas'),context=canvas.getContext('2d');context.font=s.font;
    return {selector,text:e.options?e.selectedOptions[0].text:e.textContent.trim(),visible:r.width>0&&r.height>0,style:Object.fromEntries(properties.map(p=>[p,s[p]])),rect:{x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom},
      textWidth:e.options?context.measureText(e.selectedOptions[0].text).width:0,textRoom:e.clientWidth-parseFloat(s.paddingLeft)-parseFloat(s.paddingRight)-24};
  });
})()`);
function sameStyles(controls,properties,context){
  const [first,...rest]=controls;
  for(const other of rest)for(const property of properties)assert.equal(other.style[property],first.style[property],`${context}: ${first.selector} / ${other.selector} differ in ${property} (${first.style[property]} vs ${other.style[property]})`);
}
async function capture(name,controls){
  results.push({name,controls});await writeFile(resolve(artifacts,'measurements.json'),JSON.stringify(results,null,2));
  await browser.screenshot(resolve(artifacts,name+'.png'));
}
function inViewport(control,w,h){const r=control.rect;assert.ok(control.visible,`${current}: ${control.selector} must be visible`);assert.ok(r.x>=-.5&&r.y>=-.5&&r.right<=w+.5&&r.bottom<=h+.5,`${current}: ${control.selector} is outside the viewport: ${JSON.stringify(r)}`);}
async function captureDownloads(selectors){
  return browser.evaluate(`(async()=>{
    const create=URL.createObjectURL,click=HTMLAnchorElement.prototype.click,files=new Map(),downloads=[];
    URL.createObjectURL=blob=>{const url=create.call(URL,blob);files.set(url,blob);return url;};
    HTMLAnchorElement.prototype.click=function(){downloads.push({name:this.download,file:files.get(this.href)});};
    try{
      for(const selector of ${JSON.stringify(selectors)})await document.querySelector(selector).onclick();
      return await Promise.all(downloads.map(async ({name,file})=>({name,type:file.type,bytes:Array.from(new Uint8Array(await file.arrayBuffer()))})));
    }finally{URL.createObjectURL=create;HTMLAnchorElement.prototype.click=click;}
  })()`);
}
function parseGzip(download){
  assert.match(download.name,/\.json\.gz$/);
  assert.equal(download.type,'application/gzip');
  assert.deepEqual(download.bytes.slice(0,2),[0x1f,0x8b]);
  return JSON.parse(gunzipSync(Buffer.from(download.bytes)).toString('utf8'));
}
try{
  for(const [w,h] of viewports){
    current=`${w}x${h}`;await browser.open(w,h);
    assert.equal(await browser.evaluate("document.getElementById('app-version').textContent"),`v${APP_VERSION}`,current+' rendered release version must match the validated source');
    assert.equal(await browser.evaluate("document.getElementById('erase-target-control').hidden"),true,'erase targets start hidden');
    await browser.click('#erase');
    const pair=await snapshot(['#shape-picker','#erase-target']);await capture(current+'-erase',pair);
    sameStyles(pair,dropdownAppearance,current+' peer dropdowns');
    for(const control of pair){inViewport(control,w,h);assert.ok(control.rect.height>=44,'dropdown touch target must be at least 44px');if(w<=1100)assert.ok(parseFloat(control.style.fontSize)>=16,`${current}: native mobile controls need at least 16px text`);}
    assert.ok(Math.abs(pair[0].rect.y-pair[1].rect.y)<1,`${current}: dropdowns must share a row`);
    assert.ok(pair[1].rect.x>=pair[0].rect.right&&pair[1].rect.x-pair[0].rect.right<=12,`${current}: dropdowns must be directly adjacent`);
    const buttons=(await snapshot(['#add','#erase','#select-mode','#pan-mode'])).filter(c=>c.visible);sameStyles(buttons,typography,current+' toolbar button typography');
    for(const b of buttons){inViewport(b,w,h);if(w<=1100)assert.ok(b.rect.height>=44,`${current}: ${b.selector} has a small touch target`);}
    for(const [id,mode] of [['#shape-picker','shapes'],['#erase-target','targets']]){
      const values=await browser.evaluate(`Array.from(document.querySelector(${JSON.stringify(id)}).options,o=>o.value)`);
      for(const value of values){
        await browser.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(id)});e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('change'));})()`);await browser.settle();
        const [control]=await snapshot([id]);
        assert.ok(control.textWidth<=control.textRoom+.5,`${current} ${id}: '${control.text}' is clipped (${control.textWidth.toFixed(1)}px text, ${control.textRoom.toFixed(1)}px room)`);
      }
      await capture(current+'-'+mode,await snapshot(['#shape-picker','#erase-target']));
    }
    await browser.evaluate("document.getElementById('shape-picker').focus()");await browser.settle();sameStyles(await snapshot(['#shape-picker','#erase-target']),dropdownAppearance,current+' focused dropdown typography');
    await browser.click('#erase');assert.equal(await browser.evaluate("document.getElementById('erase-target-control').hidden"),true,'erase options hide when toggled off');
    await browser.click('#select-mode');assert.equal(await browser.evaluate("getComputedStyle(document.querySelector('.draw-options')).display"),'none','selection hides drawing options');
    if(!await browser.evaluate("document.getElementById('palette-panel').open"))await browser.click('#palette-panel>summary');
    await browser.click('[data-layer="floor"]');await browser.settle();
    sameStyles((await snapshot(['#add','#erase','#select-mode','#pan-mode'])).filter(c=>c.visible),typography,current+' build-mode button typography');
    if(w<=1100){const [shape]=await snapshot(['#shape-picker']);inViewport(shape,w,h);assert.ok(parseFloat(shape.style.fontSize)>=16,'build-mode draw dropdown also retains mobile-readable text');}
    else assert.equal(await browser.evaluate("getComputedStyle(document.getElementById('shapes')).display"),'grid','desktop build mode keeps shape buttons');
    await browser.click('#pan-mode');assert.equal(await browser.evaluate("getComputedStyle(document.querySelector('.draw-options')).display"),'none','Pan hides drawing options');
    assert.equal(await browser.evaluate('document.documentElement.scrollWidth>innerWidth'),false,current+' must not overflow horizontally');
    await browser.evaluate("localStorage.removeItem('gravship-designs-v1');window.dispatchEvent(new StorageEvent('storage',{key:'gravship-designs-v1'}))");
    await browser.click('#load');
    assert.equal(await browser.evaluate("document.getElementById('export-designs').disabled"),true,'empty library disables export all');
    assert.equal(await browser.evaluate("document.getElementById('compress-exports').checked"),true,'gzip is the default export format');
    const emptyLibrary=await snapshot(['#import-designs','#export-designs','.export-format']);
    sameStyles(emptyLibrary,typography,current+' empty library actions');
    for(const control of emptyLibrary)inViewport(control,w,h);
    await capture(current+'-library-empty',emptyLibrary);
    const design={id:'original',name:'Test gravship',updated:1,state:{engine:{x:0,y:0},extenders:[],floor:['0,0'],hull:[],components:[]}};
    await browser.evaluate(`(async()=>{
      const input=document.getElementById('import-files'),transfer=new DataTransfer();
      transfer.items.add(new File([JSON.stringify({format:'gravship-planner',version:1,designs:[${JSON.stringify(design)}]})],'ship.json',{type:'application/json'}));
      input.files=transfer.files;await input.onchange({target:input});
    })()`);
    await browser.settle();
    const libraryControls=await snapshot(['#import-designs','#export-designs','.export-format','.saved-row button:nth-of-type(1)','.saved-row button:nth-of-type(2)','.saved-row button:nth-of-type(3)']);
    sameStyles(libraryControls,typography,current+' library button typography');
    for(const control of libraryControls){
      inViewport(control,w,h);
      if(w<=1100)assert.ok(control.rect.height>=44,'library controls have a 44px touch target');
    }
    assert.equal(await browser.evaluate("document.getElementById('export-designs').disabled"),false,'populated library enables export all');
    await capture(current+'-library',libraryControls);
    const gzipDownloads=await captureDownloads(['.saved-row button:nth-of-type(2)','#export-designs']);
    assert.equal(gzipDownloads.length,2);
    assert.equal(gzipDownloads[0].name,'gravship-Test-gravship.json.gz');
    assert.equal(gzipDownloads[1].name,'gravship-library.json.gz');
    const exported=gzipDownloads.map(parseGzip);
    assert.equal(exported.length,2);
    for(const file of exported){
      assert.equal(file.format,'gravship-planner');assert.equal(file.version,1);
      assert.equal(file.designs.length,1);assert.equal(file.designs[0].name,design.name);
      assert.notEqual(file.designs[0].id,design.id);assert.deepEqual(file.designs[0].state,design.state);
    }
    await browser.click('.export-format');
    assert.equal(await browser.evaluate("document.getElementById('compress-exports').checked"),false,'plain JSON can be selected');
    const plainControls=await snapshot(['#import-designs','#export-designs','.export-format']);
    sameStyles(plainControls,typography,current+' plain export option');
    for(const control of plainControls)inViewport(control,w,h);
    await capture(current+'-library-plain',plainControls);
    const [plainDownload]=await captureDownloads(['#export-designs']);
    assert.equal(plainDownload.name,'gravship-library.json');
    assert.equal(plainDownload.type,'application/json');
    assert.deepEqual(JSON.parse(Buffer.from(plainDownload.bytes).toString('utf8')),exported[1]);
    await browser.click('.export-format');
    assert.equal(await browser.evaluate("document.getElementById('compress-exports').checked"),true);
    await browser.evaluate(`(async()=>{
      const input=document.getElementById('import-files'),transfer=new DataTransfer();
      transfer.items.add(new File(['invalid JSON'],'bad.json'));
      input.files=transfer.files;await input.onchange({target:input});
    })()`);
    assert.match(await browser.evaluate("document.getElementById('library-status').textContent"),/Could not import/);
    assert.equal(await browser.evaluate("JSON.parse(localStorage.getItem('gravship-designs-v1')).length"),1);
    await browser.evaluate(`(async()=>{
      const input=document.getElementById('import-files'),transfer=new DataTransfer();
      for(const data of ${JSON.stringify([gzipDownloads[0],plainDownload])})transfer.items.add(new File([Uint8Array.from(data.bytes)],data.name,{type:data.type}));
      input.files=transfer.files;await input.onchange({target:input});
    })()`);
    const copies=await browser.evaluate("JSON.parse(localStorage.getItem('gravship-designs-v1'))");
    assert.equal(copies.length,3,'multiple file import adds copies');
    assert.equal(new Set(copies.map(item=>item.id)).size,3,'copy IDs are distinct');
    assert.ok(copies.every(item=>item.name===design.name),'copy names are preserved');
    assert.ok(copies.every(item=>JSON.stringify(item.state)===JSON.stringify(design.state)),'mixed-format imports preserve layout');
    await browser.evaluate(`(async()=>{
      const input=document.getElementById('import-files'),transfer=new DataTransfer();
      transfer.items.add(new File([JSON.stringify(${JSON.stringify(exported[0])})],'valid.json'));
      transfer.items.add(new File([Uint8Array.from([0x1f,0x8b,0x08])],'corrupt.json.gz'));
      input.files=transfer.files;await input.onchange({target:input});
    })()`);
    assert.match(await browser.evaluate("document.getElementById('library-status').textContent"),/Could not import/);
    assert.equal(await browser.evaluate("JSON.parse(localStorage.getItem('gravship-designs-v1')).length"),3,'corrupt gzip aborts the whole import batch');
    await browser.evaluate("document.querySelector('.saved-row button').click()");
    await browser.settle();
    assert.equal(await browser.evaluate("document.getElementById('name').value"),design.name,'imported ship can be loaded');
    assert.equal(await browser.evaluate("document.getElementById('library').open"),false);
    await browser.evaluate("new Promise(resolve=>setTimeout(resolve,3600))");
    const initialPhase=await snapshot(['#phase-picker','#add-phase','#manage-phases']);
    sameStyles(initialPhase,typography,current+' phase controls');
    for(const control of initialPhase){
      inViewport(control,w,h);
      if(w<=1100)assert.ok(control.rect.height>=44,'phase controls have a 44px touch target');
    }
    assert.equal(await browser.evaluate("document.getElementById('phase-picker').options.length"),1,'legacy design has one phase');
    await capture(current+'-phase-initial',initialPhase);
    await browser.click('#manage-phases');
    const singleRow=await snapshot(['.phase-row input','.phase-row button:nth-of-type(1)','.phase-row button:nth-of-type(2)','.phase-row button:nth-of-type(3)']);
    sameStyles(singleRow.slice(1),typography,current+' phase management buttons');
    for(const control of singleRow){
      inViewport(control,w,h);
      if(w<=1100)assert.ok(control.rect.height>=44,'phase manager touch target');
    }
    assert.equal(await browser.evaluate("Array.from(document.querySelectorAll('.phase-row button')).every(button=>button.disabled)"),true,'single phase cannot be moved or deleted');
    assert.equal(await browser.evaluate("document.getElementById('compare-phases').disabled"),true,'comparison requires two phases');
    const [compareButton]=await snapshot(['#compare-phases']);
    inViewport(compareButton,w,h);
    sameStyles([singleRow[1],compareButton],typography,current+' compare action typography');
    await capture(current+'-phase-manager-single',singleRow);
    await browser.click('#close-phases');
    await browser.click('#add-phase');
    assert.equal(await browser.evaluate("document.getElementById('phase-picker').value"),'1');
    assert.equal(await browser.evaluate("document.getElementById('phase-picker').options.length"),2);
    const phases=await snapshot(['#phase-picker','#add-phase','#manage-phases']);
    sameStyles(phases,typography,current+' multiple phase controls');
    for(const control of phases)inViewport(control,w,h);
    assert.ok(phases[0].textWidth<=phases[0].textRoom+.5,'selected phase label fits');
    await capture(current+'-phases',phases);
    await browser.click('#manage-phases');
    await browser.evaluate(`(()=>{
      const inputs=document.querySelectorAll('.phase-row input');
      ['Launch','Refit'].forEach((name,index)=>{inputs[index].value=name;inputs[index].dispatchEvent(new Event('input'));});
    })()`);
    const manager=await snapshot(['.phase-row:nth-child(1) input','.phase-row:nth-child(1) button:nth-of-type(1)','.phase-row:nth-child(1) button:nth-of-type(2)','.phase-row:nth-child(1) button:nth-of-type(3)','.phase-row:nth-child(2) input','.phase-row:nth-child(2) button:nth-of-type(1)','.phase-row:nth-child(2) button:nth-of-type(2)','.phase-row:nth-child(2) button:nth-of-type(3)']);
    sameStyles(manager.filter(c=>c.selector.includes('button')),typography,current+' phase manager peer controls');
    for(const control of manager){
      inViewport(control,w,h);
      if(w<=1100)assert.ok(control.rect.height>=44,'phase manager touch target');
    }
    assert.equal(await browser.evaluate("document.querySelector('.phase-row:nth-child(1) button:nth-of-type(1)').disabled"),true);
    assert.equal(await browser.evaluate("document.querySelector('.phase-row:nth-child(2) button:nth-of-type(2)').disabled"),true);
    assert.equal(await browser.evaluate("document.querySelector('.phase-row:nth-child(2)').getAttribute('aria-current')"),'true');
    await capture(current+'-phase-manager',manager);
    await browser.click('.phase-row:nth-child(2) button:nth-of-type(1)');
    assert.equal(await browser.evaluate("document.getElementById('phase-picker').value"),'0','active phase follows reorder');
    assert.deepEqual(await browser.evaluate("Array.from(document.querySelectorAll('.phase-row input'),input=>input.value)"),['Refit','Launch']);
    await browser.click('.phase-row:nth-child(1) button:nth-of-type(2)');
    assert.equal(await browser.evaluate("document.getElementById('phase-picker').value"),'1');
    await browser.click('.phase-row:nth-child(2) button:nth-of-type(3)');
    assert.equal(await browser.evaluate("document.getElementById('confirm-dialog').open"),true);
    await browser.click('#cancel-confirm');
    assert.equal(await browser.evaluate("document.querySelectorAll('.phase-row').length"),2);
    await browser.click('#close-phases');
    await browser.click('#add-phase');
    await browser.click('#manage-phases');
    await browser.evaluate("document.querySelector('.phase-row:last-child button:nth-of-type(3)').scrollIntoView({block:'nearest'})");
    await browser.click('.phase-row:last-child button:nth-of-type(3)');
    await browser.click('#accept-confirm');
    assert.equal(await browser.evaluate("document.querySelectorAll('.phase-row').length"),2,'confirmed deletion removes the selected phase');
    assert.equal(await browser.evaluate("document.getElementById('phase-picker').value"),'1','deleting last active phase selects previous phase');
    await browser.evaluate("document.getElementById('close-phases').scrollIntoView({block:'nearest'})");
    await browser.click('#close-phases');
    await browser.click('#manage-phases');
    const longName='Extended voyage after installing new field extenders';
    await browser.evaluate(`(()=>{const input=document.querySelector('.phase-row:nth-child(2) input');input.value=${JSON.stringify(longName)};input.dispatchEvent(new Event('input'));})()`);
    await browser.click('#close-phases');
    assert.equal(await browser.evaluate("document.getElementById('phase-picker').title"),longName,'full phase name remains accessible');
    assert.equal(await browser.evaluate("getComputedStyle(document.getElementById('phase-picker')).textOverflow"),'ellipsis');
    const [longPhase]=await snapshot(['#phase-picker']);
    inViewport(longPhase,w,h);
    await capture(current+'-phase-long-name', [longPhase]);
    await browser.click('#manage-phases');
    await browser.evaluate("(()=>{const input=document.querySelector('.phase-row:nth-child(2) input');input.value='Refit';input.dispatchEvent(new Event('input'));})()");
    await browser.click('#close-phases');
    const namedPhases=await snapshot(['#phase-picker','#add-phase','#manage-phases']);
    assert.equal(namedPhases[0].text,'Refit');
    assert.ok(namedPhases[0].textWidth<=namedPhases[0].textRoom+.5,'named phase fits the picker');
    await capture(current+'-phase-renamed',namedPhases);
    await browser.evaluate("new Promise(resolve=>setTimeout(resolve,300))");
    const draft=await browser.evaluate("JSON.parse(localStorage.getItem('gravship-draft-v1'))");
    assert.equal(draft.activePhase,1);
    assert.equal(draft.dirty,true);
    assert.deepEqual(draft.phases,[design.state,design.state]);
    assert.deepEqual(draft.phaseNames,['Launch','Refit']);
    await browser.open(w,h);
    assert.equal(await browser.evaluate("document.getElementById('phase-picker').value"),'1','active draft phase restores after refresh');
    assert.equal(await browser.evaluate("document.getElementById('phase-picker').options.length"),2,'all draft phases restore');
    assert.deepEqual(await browser.evaluate("Array.from(document.getElementById('phase-picker').options,option=>option.textContent)"),['Launch','Refit']);
    await browser.click('#save');
    const phased=await browser.evaluate("JSON.parse(localStorage.getItem('gravship-designs-v1')).find(item=>item.phases?.length===2)");
    assert.deepEqual(phased.phases,[design.state,design.state]);
    assert.equal(phased.activePhase,1);
    assert.deepEqual(phased.phaseNames,['Launch','Refit']);
    await browser.evaluate("(()=>{const picker=document.getElementById('phase-picker');picker.value='0';picker.dispatchEvent(new Event('change'));})()");
    await browser.settle();
    assert.equal(await browser.evaluate("document.getElementById('phase-picker').value"),'0');
    await browser.click('#save');
    const savedPhase=await browser.evaluate("JSON.parse(localStorage.getItem('gravship-designs-v1')).find(item=>item.phases?.length===2)");
    assert.equal(savedPhase.activePhase,0);
    await browser.click('#load');
    const [phaseDownload]=await captureDownloads(['#export-designs']);
    const phaseExport=parseGzip(phaseDownload);
    assert.deepEqual(phaseExport.designs.find(item=>item.phases?.length===2),savedPhase);
    await browser.evaluate(`(async()=>{
      const input=document.getElementById('import-files'),transfer=new DataTransfer();
      const data={format:'gravship-planner',version:1,designs:[${JSON.stringify(savedPhase)}]};
      const compressed=await new Response(new Blob([JSON.stringify(data)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
      transfer.items.add(new File([compressed],'phased-ship.json.gz',{type:'application/gzip'}));
      input.files=transfer.files;await input.onchange({target:input});
    })()`);
    const reimported=await browser.evaluate("JSON.parse(localStorage.getItem('gravship-designs-v1')).filter(item=>item.phases?.length===2)");
    assert.equal(reimported.length,2);
    assert.deepEqual(reimported[1].phases,savedPhase.phases);
    assert.deepEqual(reimported[1].phaseNames,savedPhase.phaseNames);
    assert.notEqual(reimported[1].id,savedPhase.id);
    const firstTransition={engine:{x:0,y:0},extenders:[],floor:['-1,-1','0,-1','1,-1','-1,0','0,0','1,0','-1,1','0,1','1,1','2,0','3,0','3,1'],hull:['2,0'],components:[{type:'heater',x:3,y:0,rotation:0},{type:'bed',x:4,y:3,rotation:0}]};
    const secondTransition={...firstTransition,floor:firstTransition.floor.filter(tile=>tile!=='3,1').concat(['4,0','4,1']),hull:['4,0'],extenders:[{x:5,y:0}],components:[{type:'heater',x:4,y:0,rotation:0},{type:'bed',x:4,y:3,rotation:1}]};
    const transition={id:'transition',name:'Transition test',updated:Date.now()+1000,state:firstTransition,phases:[firstTransition,secondTransition],activePhase:0,phaseNames:['Launch','Refit']};
    await browser.evaluate(`(async()=>{
      const input=document.getElementById('import-files'),transfer=new DataTransfer();
      transfer.items.add(new File([JSON.stringify({format:'gravship-planner',version:1,designs:[${JSON.stringify(transition)}]})],'transition.json'));
      input.files=transfer.files;await input.onchange({target:input});
    })()`);
    await browser.evaluate("Array.from(document.querySelectorAll('.saved-row')).find(row=>row.querySelector('strong').textContent==='Transition test').querySelector('button').click()");
    await browser.settle();
    assert.equal(await browser.evaluate("document.getElementById('name').value"),transition.name);
    const beforeCompare=await browser.evaluate("localStorage.getItem('gravship-designs-v1')");
    await browser.click('#manage-phases');
    assert.equal(await browser.evaluate("document.getElementById('compare-phases').disabled"),false);
    await browser.click('#compare-phases');
    assert.equal(await browser.evaluate("document.getElementById('compare-dialog').open"),true);
    const selects=await snapshot(['#compare-from','#compare-to']);
    sameStyles(selects,dropdownAppearance,current+' compare selectors');
    for(const control of selects){
      inViewport(control,w,h);assert.ok(control.rect.height>=44);
      assert.ok(control.textWidth<=control.textRoom+.5,'compare phase label fits');
    }
    assert.deepEqual(selects.map(control=>control.text),['Launch','Refit']);
    assert.deepEqual(await browser.evaluate("['compare-add-count','compare-remove-count','compare-move-count'].map(id=>Number(document.getElementById(id).textContent))"),[4,2,2]);
    assert.equal(await browser.evaluate("document.querySelectorAll('#compare-grid [data-move-arrow]').length"),1);
    assert.ok(await browser.evaluate("document.querySelectorAll('#compare-grid [data-axis]').length")>0,'comparison grid shows coordinate ticks');
    assert.equal(await browser.evaluate("document.querySelectorAll('#compare-grid [data-change=added]').length"),4);
    assert.equal(await browser.evaluate("document.querySelectorAll('#compare-grid [data-change=removed]').length"),2);
    assert.match(await browser.evaluate("document.getElementById('compare-report').textContent"),/Heater/);
    assert.match(await browser.evaluate("document.getElementById('compare-report').textContent"),/\(3, 0\) → \(4, 0\)/);
    await capture(current+'-compare',selects);
    await browser.evaluate("document.querySelector('.compare-map-toolbar').scrollIntoView({block:'start'})");
    await browser.settle();
    const zoomControls=await snapshot(['#compare-zoom-out','#compare-fit','#compare-zoom-in']);
    sameStyles(zoomControls,typography,current+' comparison zoom buttons');
    for(const control of zoomControls){
      inViewport(control,w,h);
      if(w<=1100)assert.ok(control.rect.height>=44);
    }
    await capture(current+'-compare-map',zoomControls);
    await browser.click('#compare-zoom-in');
    assert.equal(await browser.evaluate("document.getElementById('compare-grid').style.width"),'200%');
    await browser.click('#compare-fit');
    assert.equal(await browser.evaluate("document.getElementById('compare-grid').style.width"),'100%');
    await browser.evaluate(`(()=>{
      const from=document.getElementById('compare-from'),to=document.getElementById('compare-to');
      from.value='1';to.value='0';to.dispatchEvent(new Event('change'));
    })()`);
    assert.deepEqual(await browser.evaluate("['compare-add-count','compare-remove-count','compare-move-count'].map(id=>Number(document.getElementById(id).textContent))"),[2,4,2]);
    await browser.evaluate("(()=>{const to=document.getElementById('compare-to');to.value='1';to.dispatchEvent(new Event('change'));})()");
    assert.deepEqual(await browser.evaluate("['compare-add-count','compare-remove-count','compare-move-count'].map(id=>Number(document.getElementById(id).textContent))"),[0,0,0]);
    await browser.evaluate("document.getElementById('close-compare').scrollIntoView({block:'nearest'})");
    await browser.click('#close-compare');
    assert.equal(await browser.evaluate("document.getElementById('phase-picker').value"),'0','comparison preserves active phase');
    assert.equal(await browser.evaluate("document.getElementById('save-state').textContent"),'Saved in this browser');
    assert.equal(await browser.evaluate("localStorage.getItem('gravship-designs-v1')"),beforeCompare,'comparison is read-only');
    await browser.evaluate("localStorage.removeItem('gravship-draft-v1')");
    console.log(`UI passed: ${current}`);
  }
  assert.deepEqual(browser.errors,[],'uncaught browser exceptions');
  await writeFile(resolve(artifacts,'result.json'),JSON.stringify({passed:true,version:APP_VERSION,viewports,checks:['release version','peer typography','peer appearance','mobile text size','control geometry','selected-label fit','mode visibility','saved ship import and export','library controls','construction phase controls and persistence','gzip and plain JSON export/import','phase rename, reorder and deletion','phase comparison map, checklist and controls'],errors:browser.errors},null,2));
  console.log(`UI validation passed at ${viewports.length} viewport sizes. Artifacts: ${artifacts}`);
}catch(error){
  try{await browser.screenshot(resolve(artifacts,current+'-failure.png'));await writeFile(resolve(artifacts,'failure.json'),JSON.stringify({viewport:current,message:error.message,errors:browser.errors},null,2));}catch{}
  throw error;
}finally{await browser.close();}
