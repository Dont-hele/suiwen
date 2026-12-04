const host = window;
const doc = host.document;
const selector = '#chat .mes .mes_text';
let panel, panelStyle, status, undoButton, copyButton, toggle, pressed;
let position, frame = 0, expanded = false;
const actions = new WeakMap();
let marks = [null, null], history = [], dismissed;
const lifetime = new host.AbortController();
const panelCSS = `
#th-range-picker {
  box-sizing: border-box;
  position: fixed;
  top: 0;
  left: 0;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  z-index: 2147483647;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  width: max-content;
  max-width: calc(100vw - 24px);
  gap: 2px;
  padding: 3px;
  background: rgb(255 255 255 / 80%);
  color: #151515;
  border: 1px solid #d2d2d2;
  border-radius: 24px;
  box-shadow: 0 2px 7px rgb(0 0 0 / 12%);
  font: normal 13px/1.4 system-ui, sans-serif;
  text-shadow: none;
  color-scheme: light;
}
#th-range-picker [hidden] { display: none !important; }
#th-range-picker:not(.expanded) {
  width: 44px; height: 44px; border-radius: 50%; flex-wrap: nowrap;
}
#th-range-picker:not(.expanded) > :not(.flower) { display: none; }
#th-range-picker [role="status"] {
  order: 2; flex-basis: 100%; text-align: center; font-size: 11px;
}
#th-range-picker button.flower {
  display: grid; place-items: center; width: 36px; height: 36px; min-height: 36px;
  padding: 0; line-height: 1; font-size: 20px; border-radius: 50%;
}
@keyframes th-range-appear { from { opacity: .35; } to { opacity: 1; } }
@media (prefers-reduced-motion: no-preference) {
  #th-range-picker, #th-range-picker.expanded button:not(.flower) {
    animation: th-range-appear 120ms ease-out;
  }
}
#th-range-picker button {
  appearance: none;
  box-sizing: border-box;
  width: auto;
  min-height: 36px;
  margin: 0;
  padding: 2px 5px;
  font: inherit;
  font-size: 12px;
  color: inherit;
  background: transparent;
  border: 0;
  border-radius: 18px;
  text-shadow: none;
  box-shadow: none;
  cursor: pointer;
}
#th-range-picker button.copy { border-color: #c9c9c9; }
#th-range-picker button:focus-visible { outline: 2px solid #222; outline-offset: 1px; }
#th-range-picker button:active { background: rgb(0 0 0 / 7%); }
@media (prefers-reduced-motion: no-preference) {
  #th-range-picker button { transition: transform 90ms ease-out; }
  #th-range-picker button:active { transform: scale(.91); }
  #th-range-picker .flower { transition: rotate 140ms ease-out, transform 90ms ease-out; }
  #th-range-picker.expanded .flower { rotate: 30deg; }
}
@media (hover: hover) {
  #th-range-picker button:hover { border-color: #bdbdbd; }
}
@media (pointer: coarse) {
  #th-range-picker button { min-height: 40px; }
}
#th-range-picker.sw-night {
  color-scheme:dark; background:rgb(32 32 35 / 80%);color:#f2eadb;border-color:#535357;
}
#th-range-picker.sw-night button:active {background:rgb(255 255 255 / 12%)}
`;

const storagePrefix = 'th-range-picker.';
function readSetting(key, fallback) {
  try { return JSON.parse(host.localStorage.getItem(storagePrefix + key)) ?? fallback; }
  catch { return fallback; }
}
function saveSetting(key, value) {
  try { host.localStorage.setItem(storagePrefix + key, JSON.stringify(value)); } catch {}
}
let night = readSetting('night', false) === true;
let batch = null;
function themeButton(btn, surface) {
  surface.classList.toggle('sw-night',night);
  btn.textContent = night ? '☀️' : '🌙';
  btn.setAttribute('aria-label',night ? '切换日间模式' : '切换夜间模式');
}
function switchTheme(btn,surface) {
  night = !night;
  saveSetting('night',night);
  themeButton(btn,surface);
  if(batch?.light)themeButton(batch.light,batch.root);
  if(panel?.querySelector('button.sw-light'))themeButton(panel.querySelector('button.sw-light'),panel);
}

// 此函数同时用于 worker 与逻辑测试，所有正则只针对单条消息执行。
function processFloors({messages,rules}) {
  const compiled = rules.filter(r=>r.pattern.trim()).map(r=>{
    const pattern = r.pattern.trim();
    let source = pattern, flags = '';
    if (pattern.startsWith('/')) {
      const end = pattern.lastIndexOf('/');
      if (!end) throw Error('正则缺少结尾的 /');
      source = pattern.slice(1,end);
      flags = pattern.slice(end+1);
    }
    try { return {...r,re:new RegExp(source,flags.includes('g') ? flags : flags+'g')}; }
    catch (e) { throw Error('正则无效：'+pattern+'（'+e.message+'）'); }
  });
  const output = [];
  for (const m of messages) {
    const scoped = compiled.filter(r=>r.scope==='both' || r.scope===m.role);
    const extract = scoped.filter(r=>r.kind==='extract');
    let text = m.text;
    if (extract.length) {
      const matches = [];
      for (const {re} of extract) {
        for (const hit of text.matchAll(re)) {
          const value = hit.length>1 ? hit[1] : hit[0];
          if (value) matches.push({at:hit.index,value});
        }
      }
      matches.sort((a,b)=>a.at-b.at);
      text = matches.map(h=>h.value).join('\n');
    }
    for (const {kind,re} of scoped) if (kind==='exclude') text = text.replace(re,'');
    if (text.trim()) output.push({id:m.id,text});
  }
  return output;
}

function closeBatch() {
  if (!batch) return;
  const b=batch;
  batch=null;
  if(panel)close();
  b.stopWork?.();
  try { b.reader?.detach?.(); } finally {
    host.removeEventListener('book-excerpt:ready',b.wireReader);
    b.root.remove();b.style.remove();
  }
}

function openBatch() {
  if (batch) return;
  const style=doc.createElement('style');
  style.textContent=`
#sw-batch-panel.sw-night {color-scheme:dark;background:rgb(32 32 35 / 80%);color:#f2eadb;border-color:#535357}
#sw-batch-panel .sw-controls {display:flex;flex-flow:row nowrap;align-items:center;gap:10px}
#sw-batch-panel .sw-controls label {display:inline-flex;align-items:center;gap:5px;white-space:nowrap;margin:0}
#sw-batch-panel .sw-controls button {white-space:nowrap;width:auto;margin:0}
#sw-batch-panel {
  box-sizing:border-box;position:fixed;inset:5dvh 0 auto;margin:auto;z-index:2147483500;
  display:flex;flex-direction:column;width:min(94vw,36rem);max-height:88dvh;overflow:hidden;
  border:1px solid #ccc;border-radius:12px;background:#fff;color:#222;color-scheme:light;
  font:normal 14px/1.45 system-ui,sans-serif;text-shadow:none;box-shadow:0 5px 28px #0003;
}
#sw-batch-panel :is(header,footer,.sw-pager,.sw-middle,.sw-rule) {display:flex;align-items:center;gap:7px}
#sw-batch-panel :is(header,footer) {padding:8px 12px;flex-wrap:wrap}
#sw-batch-panel header {border-bottom:1px solid #8886}
#sw-batch-panel header strong,#sw-batch-panel footer span,#sw-batch-panel .sw-middle span:first-child {margin-right:auto}
#sw-batch-panel footer {border-top:1px solid #8886;justify-content:flex-end}
#sw-batch-panel .sw-scroll>div>small {display:block;margin:6px 0}
#sw-batch-panel .sw-scroll section>input,#sw-batch-panel .sw-scroll section>select {max-width:100%;margin:3px}
#sw-batch-panel .sw-scroll {padding:12px;overflow:auto;overscroll-behavior:contain;min-height:0}
#sw-batch-panel :is(button,input,select) {font:inherit;color:inherit}
#sw-batch-panel button,#sw-batch-panel select,#sw-batch-panel input[type=text] {
  border:1px solid #8888;border-radius:6px;background:transparent;padding:4px 7px;min-height:32px
}
#sw-batch-panel option {color:CanvasText;background:Canvas}
#sw-batch-panel input[type=checkbox] {appearance:auto;width:16px;height:16px;margin:0 5px;vertical-align:middle}
#sw-batch-panel .sw-floor {display:grid;gap:1px;border-bottom:1px solid #8884;padding:7px 2px;cursor:pointer}
#sw-batch-panel .sw-floor>span:not(.sw-middle) {white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sw-batch-panel .sw-middle {font-size:12px}
#sw-batch-panel .sw-pager {justify-content:center;margin:10px 0}
#sw-batch-panel section>strong {display:block;margin:10px 0 4px}
#sw-batch-panel .sw-rule {margin-bottom:4px}
#sw-batch-panel .sw-rule input {min-width:0;width:0;flex:1}
#sw-batch-panel [role=status]:not(:empty) {padding:6px 12px;font-size:12px}
#sw-batch-panel .sw-entry+.sw-entry {margin-top:16px}
#sw-batch-panel .sw-body {white-space:pre-wrap;overflow-wrap:anywhere;user-select:text}
`;
  doc.head.append(style);
  const container=panel?.parentElement || doc.body;
  close();
  function readFloors() {
    const chat=host.SillyTavern?.getContext?.()?.chat;
    if (!Array.isArray(chat)) throw Error('无法读取当前聊天，请打开聊天后刷新');
    const rows=[];
    for (let id=0;id<chat.length;id++) {
      const m=chat[id];
      if (typeof m?.mes!=='string') continue;
      rows.push({id,role:m.is_user?'user':m.extra?.type==='narrator'?'system':'ai',hidden:!!m.is_system,text:m.mes});
    }
    return rows;
  }
  let messages=[];
  function el(tag,text,cls) {
    const node=doc.createElement(tag);
    if (text!==undefined) node.textContent=text;
    if (cls) node.className=cls;
    return node;
  }
  function action(label,fn) {
    const node=el('button',label);
    node.type='button';
    node.addEventListener('click',fn);
    return node;
  }
  const root=el('section');
  root.id='sw-batch-panel';
  root.setAttribute('role','dialog');
  root.setAttribute('aria-label','随文批量摘录');
  container.append(root);
  const b=batch={root,style};
  const selected=new Set();
  let page=0, includeUser=false, output=[], showingPreview=false;
  const saved=readSetting('rules',[]);
  let rules=(Array.isArray(saved)?saved:[]).filter(r=>r && ['extract','exclude'].includes(r.kind) &&
    ['ai','user','both'].includes(r.scope) && typeof r.pattern==='string');
  const head=el('header'), title=el('strong','批量摘录');
  const light=action('',()=>switchTheme(light,root));
  b.light=light;themeButton(light,root);
  head.append(title,light,action('关闭',closeBatch));
  const content=el('div',undefined,'sw-scroll'), bar=el('footer'), notice=el('div');
  notice.setAttribute('role','status');
  root.append(head,content,notice,bar);
  const editor=el('div'), preview=el('article',undefined,'sw-preview');
  content.append(editor);
  const userToggle=el('input'); userToggle.type='checkbox';
  const userLabel=el('label','包括用户楼层');userLabel.prepend(userToggle);
  const floors=el('div'), pager=el('div',undefined,'sw-pager');
  const controls=el('div',undefined,'sw-controls'),summary=el('small');
  controls.append(userLabel,action('刷新楼层',()=>refreshFloors(true)));
  editor.append(controls,summary,floors,pager);
  const pageSize=30;
  let visible=[];
  function refilter(){visible=messages.filter(m=>m.role==='ai' || (includeUser && m.role==='user'));}
  function refreshFloors(manual) {
    let next;
    try {next=readFloors();} catch(e){notice.textContent=e.message;return;}
    const old=new Map();
    if(selected.size)for(const m of messages)if(selected.has(m.id))old.set(m.id,m);
    const size=selected.size;
    messages=next;
    selected.clear();
    if(size)for(const m of next)if(old.get(m.id)?.role===m.role && old.get(m.id)?.text===m.text)selected.add(m.id);
    refilter();
    renderFloors();
    if(manual) notice.textContent='已重新读取 '+next.length+' 楼'+(size!==selected.size?'，有变动的已选楼层请重新勾选':'');
  }
  const jump=el('select');
  jump.setAttribute('aria-label','跳到页码');
  jump.onchange=()=>{page=Number(jump.value);renderFloors();floors.scrollIntoView({block:'start'});};
  const prev=action('上一页',()=>{page--;renderFloors()}),nextPage=action('下一页',()=>{page++;renderFloors()});
  pager.append(prev,jump,nextPage);
  function renderFloors() {
    const list=visible, pages=Math.max(1,Math.ceil(list.length/pageSize));
    page=Math.max(0,Math.min(page,pages-1));
    summary.textContent='共读取 '+messages.length+' 楼 · 筛选后 '+list.length+' 楼 · 每页 '+pageSize+' 楼';
    const fragment=doc.createDocumentFragment();
    const slice=list.slice(page*pageSize,(page+1)*pageSize);
    for (const m of slice) {
      const row=el('label',undefined,'sw-floor'), middle=el('span',undefined,'sw-middle');
      const check=el('input');check.type='checkbox';check.checked=selected.has(m.id);
      check.onchange=()=>{if(check.checked) selected.add(m.id);else selected.delete(m.id);count.textContent='已选 '+selected.size+' 楼';};
      const raw=m.text.trim();
      middle.append(el('span','…'),el('span',(m.hidden?'隐藏 · ':'')+'#'+m.id),check);
      row.append(el('span',raw.slice(0,80)),middle,el('span',raw.slice(-80)));
      fragment.append(row);
    }
    if (!slice.length) fragment.append(el('p','当前没有可选楼层'));
    floors.replaceChildren(fragment);
    prev.disabled=page===0;nextPage.disabled=page+1>=pages;
    if(jump.options.length!==pages){
      const options=doc.createDocumentFragment();
      for(let i=0;i<pages;i++){const opt=el('option','第 '+(i+1)+' / '+pages+' 页');opt.value=String(i);options.append(opt);}
      jump.replaceChildren(options);
    }
    jump.value=String(page);
    count.textContent='已选 '+selected.size+' 楼';
  }
  const count=el('span');
  userToggle.onchange=()=>{
    includeUser=userToggle.checked;page=0;refilter();
    if (!includeUser) for (const m of messages) if(m.role==='user') selected.delete(m.id);
    renderFloors();
  };
  const tips=el('small','支持 /表达式/标志 或裸表达式。提取优先取第一个捕获组，无捕获组时取整个匹配；排除会删除完整匹配。');
  editor.append(tips);
  const presetsStored=readSetting('ruleSets',[]);
  const presets=(Array.isArray(presetsStored)?presetsStored:[]).filter(item=>
    typeof item?.name==='string' && Array.isArray(item.rules) && item.rules.every(r=>r && typeof r.pattern==='string' && ['extract','exclude'].includes(r.kind) && ['ai','user','both'].includes(r.scope)));
  const sets=el('section'), pick=el('select'), label=el('input');
  label.type='text';label.placeholder='套组名称';label.setAttribute('aria-label','套组名称');
  pick.setAttribute('aria-label','选择正则套组');
  const modules=el('div');
  function listSets(name=''){
    const empty=el('option','选择已保存的套组');empty.value='';
    pick.replaceChildren(empty);
    for(const item of presets){const opt=el('option',item.name);opt.value=item.name;pick.append(opt);}
    pick.value=name;
  }
  listSets();
  pick.onchange=()=>{
    const item=presets.find(p=>p.name===pick.value);
    if(!item)return;
    rules=item.rules.map(r=>({...r}));label.value=item.name;saveSetting('rules',rules);
    drawRules();notice.textContent='已载入「'+item.name+'」';
  };
  sets.append(el('strong','正则预设套组'),pick,label,action('保存套组',()=>{
    const name=label.value.trim();if(!name){notice.textContent='请先填写套组名称';return;}
    const existing=presets.find(p=>p.name===name);
    if(existing && !host.confirm('覆盖已保存的「'+name+'」？'))return;
    const snapshot=rules.map(r=>({...r}));
    if(existing)existing.rules=snapshot;else presets.push({name,rules:snapshot});
    saveSetting('ruleSets',presets);saveSetting('rules',rules);listSets(name);notice.textContent='已保存「'+name+'」';
  }));
  editor.append(sets,modules);
  function drawRules(){
    modules.replaceChildren();
  for (const [kind,name] of [['extract','提取'],['exclude','排除']]) {
    const group=el('section'), rows=el('div');
    function addRow(r) {
      const line=el('div',undefined,'sw-rule'), input=el('input'), scope=el('select');
      input.type='text';input.placeholder='正则表达式';input.value=r.pattern;
      input.setAttribute('aria-label',name+'表达式');scope.setAttribute('aria-label',name+'作用范围');
      for(const [v,l] of [['ai','AI 消息'],['user','用户消息'],['both','两者']]){
        const option=el('option',l);option.value=v;scope.append(option);
      }
      scope.value=r.scope;
      input.oninput=()=>{r.pattern=input.value;};
      input.onchange=()=>saveSetting('rules',rules);
      scope.onchange=()=>{r.scope=scope.value;saveSetting('rules',rules)};
      line.append(input,scope,action('删除',()=>{rules.splice(rules.indexOf(r),1);line.remove();saveSetting('rules',rules)}));
      rows.append(line);
    }
    group.append(el('strong',name+'正则'),rows,action('添加'+name+'规则',()=>{
      const rule={kind,scope:'ai',pattern:''};rules.push(rule);addRow(rule);saveSetting('rules',rules);
    }));
    rules.filter(r=>r.kind===kind).forEach(addRow);
    modules.append(group);
  }
  }
  drawRules();

  b.preview=preview;
  function edit() {
    if(panel)close();
    b.previewing=showingPreview=false;
    b.reader?.detach?.();b.reader=null;
    title.textContent='批量摘录';content.replaceChildren(editor);notice.textContent='';
    bar.replaceChildren(count,action('预览',generate));content.scrollTop=0;
  }
  function wireReader() {
    const api=host.BookExcerpt;
    if (!showingPreview || batch!==b || b.reader || !api?.attachReader) return;
    try {
      b.reader=api.attachReader({id:'suiwen-preview',root:preview,message:'.sw-entry',text:'.sw-body',
        mesId:node=>node.dataset.floor,context:()=>host.BookExcerpt?.getContext?.() || null,
        jump:note=>{const entry=Array.from(preview.children).find(n=>n.dataset.floor===String(note.msgId));entry?.scrollIntoView({block:'center'});}});
    } catch { notice.textContent='书摘连接失败，仍可复制或导出。'; }
  }
  b.wireReader=wireReader;host.addEventListener('book-excerpt:ready',wireReader);
  function present() {
    b.previewing=showingPreview=true;
    title.textContent='摘录预览';preview.replaceChildren();
    for (const m of output) {
      const entry=el('section',undefined,'sw-entry');entry.dataset.floor=String(m.id);
      entry.append(el('small','#'+m.id),el('div',m.text,'sw-body'));preview.append(entry);
    }
    content.replaceChildren(preview);content.scrollTop=0;
    const result=output.map(m=>m.text).join('\n\n');
    const copyResult=action('复制',async()=>{
      try {await host.navigator.clipboard.writeText(result);}
      catch {
        const field=el('textarea');field.value=result;root.append(field);field.select();
        let ok=false;try{ok=doc.execCommand('copy');}catch{}finally{field.remove();}
        if(!ok){notice.textContent='复制未获授权，可以导出 TXT。';return;}
      }
      notice.textContent='已复制';
    });
    const all=action('全选',()=>{
      const bodies=preview.querySelectorAll('.sw-body');
      if(!bodies.length)return;
      const range=doc.createRange();range.selectNodeContents(bodies[0]);
      range.setEnd(bodies[bodies.length-1],bodies[bodies.length-1].childNodes.length);
      reset();select(range);observe();
    });
    bar.replaceChildren(action('返回修改',edit),all,copyResult,action('导出 TXT',()=>{
      const url=host.URL.createObjectURL(new Blob([result],{type:'text/plain;charset=utf-8'}));
      const a=el('a');a.href=url;a.download='随文摘录.txt';root.append(a);a.click();a.remove();
      host.setTimeout(()=>host.URL.revokeObjectURL(url),30000);
    }));
    notice.textContent=output.length+' 楼 · '+result.length+' 字符';
    wireReader();
  }
  function generate() {
    const chosen=visible.filter(m=>selected.has(m.id));
    if(!chosen.length){notice.textContent='请先勾选楼层';return;}
    saveSetting('rules',rules);
    if (!rules.some(r=>r.pattern.trim())) {output=processFloors({messages:chosen,rules:[]});return finish();}
    // 自定义正则放在独立线程；异常慢的表达式不会锁住酒馆界面。
    const code='const run='+processFloors.toString()+';onmessage=e=>{try{postMessage({out:run(e.data)})}catch(err){postMessage({error:err.message})}}';
    const url=host.URL.createObjectURL(new Blob([code],{type:'text/javascript'}));
    let worker;
    try {worker=new host.Worker(url);}catch{host.URL.revokeObjectURL(url);notice.textContent='浏览器阻止了正则处理线程';return;}
    const timer=host.setTimeout(()=>fail('正则处理超时，请缩小范围或修改表达式'),5000);
    function stop(){host.clearTimeout(timer);worker.terminate();host.URL.revokeObjectURL(url);b.stopWork=null;editor.inert=false;}
    function fail(msg){if(batch!==b || b.stopWork!==stop)return;stop();edit();notice.textContent=msg;}
    b.stopWork=stop;editor.inert=true;notice.textContent='正在生成预览…';bar.replaceChildren();
    worker.onerror=()=>fail('正则处理失败，请检查表达式');
    worker.onmessage=e=>{if(batch!==b || b.stopWork!==stop)return;stop();if(e.data.error){edit();notice.textContent=e.data.error;return;}output=e.data.out;finish();};
    try { worker.postMessage({messages:chosen,rules}); } catch { fail('无法启动正则处理，请重试'); }
  }
  function finish(){if(!output.length){edit();notice.textContent='处理后没有内容，请调整规则或楼层';return;}present();}
  edit();refreshFloors(false);
}

function select(range) {
  const selection = host.getSelection();
  if (selection.rangeCount) {
    const active = selection.getRangeAt(0);
    if (!active.compareBoundaryPoints(0, range) && !active.compareBoundaryPoints(2, range)) return;
  }
  selection.removeAllRanges();
  selection.addRange(range);
}

// 从首段向后走，只访问消息外壳。已读取的正文整棵跳过。
function* messageBodies(first,last) {
  const chat = first.closest('#chat');
  let el = first;
  while (el && el !== chat) {
    const isBody = el === first || el.matches(selector);
    if (isBody) yield el;
    if (el === last) return;
    if ((!isBody || el.contains(last)) && el.firstElementChild) {
      el = el.firstElementChild;
      continue;
    }
    while (el !== chat && !el.nextElementSibling) el = el.parentElement;
    if (el === chat) return;
    el = el.nextElementSibling;
  }
}

function getText(range) {
  const first = elementOf(range.startContainer).closest(selector);
  const last = elementOf(range.endContainer).closest(selector);
  const selection = host.getSelection();
  select(range);
  if (!first || !last || first === last) return selection.toString();

  // 仅遍历首尾楼之间的正文。完整楼层直接读可见文本，边界楼保留浏览器选区的换行。
  const chunks = [];
  try {
    for (const body of messageBodies(first,last)) {
      let text;
      if (body === first || body === last) {
        const slice = doc.createRange();
        slice.selectNodeContents(body);
        if (body === first) slice.setStart(range.startContainer, range.startOffset);
        if (body === last) slice.setEnd(range.endContainer, range.endOffset);
        select(slice);
        text = selection.toString();
      } else if (body.getClientRects().length) {
        text = body.innerText;
      }
      if (text) chunks.push(text);
      if (body === last) break;
    }
  } finally {
    select(range);
  }
  return chunks.join('\n\n');
}

function elementOf(node) {
  return node.nodeType === 1 ? node : node.parentElement;
}

function editableRoot(el) {
  if (!el?.isContentEditable) return null;
  while (el.parentElement?.isContentEditable) el = el.parentElement;
  return el;
}

function contextAt(el) {
  return editableRoot(el) || el.closest('.sw-preview,#chat,dialog,[role="dialog"]') || doc.body;
}

function nativeSelection(snapshot = true) {
  const field = doc.activeElement;
  if (field?.matches('input,textarea')) {
    if (!field.matches('textarea,input[type="search"],input[type="url"],input[type="tel"],input[type="text"],input:not([type])')) return null;
    const {selectionStart: start, selectionEnd: end} = field;
    return start != null && end > start ? {root:field, start, end, value:field.value} : null;
  }
  const sel = host.getSelection();
  if (!sel?.rangeCount || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  const a = elementOf(range.startContainer), b = elementOf(range.endContainer);
  if (!a || !b || panel?.contains(a) || panel?.contains(b)) return null;
  const root = contextAt(a);
  if (contextAt(b) !== root) return null;
  return {root, range:snapshot ? range.cloneRange() : range};
}

function same(a, b) {
  if (!a || !b || a.root !== b.root) return false;
  if (!a.range) return a.start === b.start && a.end === b.end && a.value === b.value;
  return !!b.range && !a.range.compareBoundaryPoints(0,b.range) && !a.range.compareBoundaryPoints(2,b.range);
}

function valid(mark) {
  if (!mark) return true;
  if (!mark.root.isConnected) return false;
  return mark.range ? !mark.range.collapsed && mark.root.contains(mark.range.commonAncestorContainer) : mark.root.value === mark.value;
}

function combined() {
  const [a,b] = marks;
  if (!a || !b || !valid(a) || !valid(b)) return null;
  if (!a.range) return {...a,end:b.end};
  const range = a.range.cloneRange();
  range.setEnd(b.range.endContainer,b.range.endOffset);
  return {root:a.root,range};
}

function canShow(s) {
  const active = doc.activeElement;
  if (s.root.isContentEditable || !s.range) return active === s.root || s.root.contains(active);
  return !active?.matches('input,textarea') && !active?.isContentEditable;
}

function showSelection(s) {
  if (!canShow(s)) return;
  if (s.range) select(s.range);
  else if (s.root.selectionStart !== s.start || s.root.selectionEnd !== s.end) s.root.setSelectionRange(s.start,s.end);
}

function update(message) {
  status.textContent = message || (marks[0] && !marks[1] ? '开头已记下' : marks[1] && !marks[0] ? '结尾已记下' : '');
  status.hidden = !status.textContent;
  copyButton.hidden = false;
  undoButton.hidden = !history.length;
  layout();
}

function mark(index, s) {
  if (!s || !valid(s)) return update('请先长按或拖选一段文字');
  if (marks.some(m => !valid(m))) reset();
  if (same(s,marks[index])) {
    const full = combined();
    if (full) showSelection(full);
    return update();
  }
  const other = marks[1-index];
  if (other && other.root !== s.root) return update('请在同一文本区域标记两端，或撤销后重选');
  const a = index === 0 ? s : other, b = index === 1 ? s : other;
  if (a && b) {
    const ordered = a.range ? a.range.comparePoint(b.range.endContainer,b.range.endOffset) >= 0 &&
      !(a.range.startContainer === b.range.endContainer && a.range.startOffset === b.range.endOffset) : a.start < b.end;
    if (!ordered) return update('结尾需要位于开头之后，请重新选字');
  }
  history.push(marks);
  marks = [...marks];
  marks[index] = s;
  const full = combined();
  if (full) showSelection(full);
  update();
}

function undo() {
  marks = history.pop() || [null,null];
  const s = combined() || marks.find(Boolean);
  if (s && valid(s)) showSelection(s);
  update();
}

function reset() {
  marks = [null,null];
  history = [];
}

// 仅在用户关闭或复制成功时折叠选区，不改变编辑器焦点。
let hadSelection = false;
function finishSelection() {
  const s = nativeSelection(false);
  if (s?.range) host.getSelection().removeAllRanges();
  else if (s) {
    const caret = s.root.selectionDirection === 'backward' ? s.start : s.end;
    s.root.setSelectionRange(caret,caret);
  }
  close();
}

function close() {
  hadSelection = false;
  if (refreshFrame) host.cancelAnimationFrame(refreshFrame);
  refreshFrame = 0;
  checkSelection = checkLayout = false;
  if (frame) host.cancelAnimationFrame(frame);
  frame = 0;
  expanded = false;
  dismissed = nativeSelection();
  panel?.remove();
  panel = pressed = status = toggle = undoButton = copyButton = null;
  reset();
}

function textOf(s) {
  if (batch?.preview===s.root && s.range) {
    const parts=[];
    for(const body of batch.preview.querySelectorAll('.sw-body')){
      if(!s.range.intersectsNode(body))continue;
      const part=doc.createRange();part.selectNodeContents(body);
      if(body.contains(s.range.startContainer))part.setStart(s.range.startContainer,s.range.startOffset);
      if(body.contains(s.range.endContainer))part.setEnd(s.range.endContainer,s.range.endOffset);
      if(!part.collapsed)parts.push(part.toString());
    }
    return parts.join('\n\n');
  }
  return s.range ? getText(s.range) : s.root.value.slice(s.start,s.end);
}

let pendingText = null;
function onCopy(event) {
  if (!event.clipboardData) return;
  if(batch?.previewing && pendingText==null){
    const selection=nativeSelection(false);
    if(selection?.root===batch.preview){
      event.clipboardData.setData('text/plain',textOf(selection));event.preventDefault();return;
    }
  }
  if(!panel)return;
  const full = combined();
  if (pendingText == null && (!full || !same(nativeSelection(false),full))) return;
  event.clipboardData.setData('text/plain',pendingText ?? textOf(full));
  event.preventDefault();
}

async function copy(selected = nativeSelection()) {
  const full = selected;
  if (!full || !valid(full)) return update('请先选中要复制的文字');
  if (!canShow(full)) return update('请先回到原来的文本区域');
  const state = marks, session = panel;
  const stillCurrent = () => session === panel && state === marks && valid(full) && same(full,nativeSelection(false));
  showSelection(full);
  const text = textOf(full);
  if (host.navigator.clipboard?.writeText) {
    try {
      await host.navigator.clipboard.writeText(text);
      if (stillCurrent()) finishSelection();
      return;
    } catch {
      if (!stillCurrent()) return;
    }
  }
  try {
    pendingText = text;
    if (doc.execCommand('copy')) {
      if (stillCurrent()) finishSelection();
      return;
    }
  } catch {} finally { pendingText = null; }
  update('请使用系统复制菜单或 Ctrl+C');
}

const positionKey = 'th-range-picker.position.v1';
function loadAnchor() {
  try {
    const a = JSON.parse(host.localStorage.getItem(positionKey));
    if (a && [a.x,a.y].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) return a;
  } catch {}
}
let anchor = loadAnchor();
function remember(v,w,h) {
  anchor = {x:(position.x-v.x)/Math.max(1,v.w-w), y:(position.y-v.y)/Math.max(1,v.h-h)};
  try { host.localStorage.setItem(positionKey,JSON.stringify(anchor)); } catch {}
}

function viewport() {
  const v = host.visualViewport;
  return {x:v?.offsetLeft || 0, y:v?.offsetTop || 0,
    w:v?.width || doc.documentElement.clientWidth, h:v?.height || doc.documentElement.clientHeight};
}

function place(x,y,v,w,h) {
  position = {
    x:Math.max(v.x, Math.min(x, v.x + v.w - w)),
    y:Math.max(v.y, Math.min(y, v.y + v.h - h))
  };
  panel.style.transform = `translate3d(${position.x}px,${position.y}px,0)`;
}

function layout() {
  if (!panel) return;
  const v = viewport();
  panel.style.maxWidth = Math.max(44,v.w - 8) + 'px';
  const box = panel.getBoundingClientRect();
  place(anchor ? v.x + anchor.x * (v.w-box.width) : v.x+v.w-box.width-12,
        anchor ? v.y + anchor.y * (v.h-box.height) : v.y+72,v,box.width,box.height);
}

function move(e) {
  const g = pressed;
  if (!g || e.pointerId !== g.id) return;
  const dx = e.clientX - g.x, dy = e.clientY - g.y;
  if (!g.moved && Math.hypot(dx,dy) < 5) return;
  g.moved = true;
  g.nextX = g.left + dx;
  g.nextY = g.top + dy;
  if (!frame) frame = host.requestAnimationFrame(() => {
    frame = 0;
    if (pressed === g) place(g.nextX,g.nextY,g.viewport,g.w,g.h);
  });
}

function bindGestures() {
  panel.addEventListener('pointerdown', e => {
    e.preventDefault();
    e.stopPropagation();
    if (pressed || e.button !== 0 || !e.isPrimary) return;
    const box = panel.getBoundingClientRect();
    pressed = {id:e.pointerId, button:e.target.closest('button'), selection:nativeSelection(),
      x:e.clientX, y:e.clientY, left:position.x, top:position.y,
      viewport:viewport(), w:box.width, h:box.height, moved:false};
    try { panel.setPointerCapture(e.pointerId); } catch { pressed = null; }
  });
  // 原生抽屉在 html 的 touchstart 冒泡阶段处理外部触摸。
  panel.addEventListener('touchstart', e => e.stopPropagation(), {passive:true});
  panel.addEventListener('pointermove',move);
  panel.addEventListener('pointerup', e => {
    const g = pressed;
    if (!g || g.id !== e.pointerId) return;
    e.preventDefault();
    e.stopPropagation();
    move(e);
    pressed = null;
    if (frame) host.cancelAnimationFrame(frame);
    frame = 0;
    if (g.moved) {
      place(g.nextX,g.nextY,g.viewport,g.w,g.h);
      remember(g.viewport,g.w,g.h);
    }
    else actions.get(g.button)?.(g.selection);
  });
  const cancel = e => { if (pressed?.id === e.pointerId) pressed = null; };
  panel.addEventListener('pointercancel',cancel);
  panel.addEventListener('lostpointercapture',cancel);
  for (const name of ['mousedown','contextmenu','dragstart','click']) {
    panel.addEventListener(name,e => {
      e.preventDefault();
      e.stopPropagation();
      if (name === 'click' && e.detail === 0 && !e.pointerType)
        actions.get(e.target.closest('button'))?.(nativeSelection());
    });
  }
}

function mount(target, measure = true) {
  // ST-Mate 在 document 捕获阶段判断外部按下；悬浮窗需位于当前编辑面板内。
  const container = target?.closest('#sw-batch-panel,dialog[open],[popover],.drawer-content,.popup,#shadow_popup,#export_format_popup,#stm-preset-dock,#stm-api-dock,#stm-char-world-dock,#stm-reader-dock,.stm-fs-editor-overlay,.stm-portrait-lightbox,.stm-crop-dialog') || doc.body;
  if (panel.parentNode !== container) { container.append(panel); if (measure) layout(); }
}

function open(target = doc.activeElement) {
  if (batch && (!batch.previewing || !batch.preview.contains(target))) return;
  if (panel) return mount(target);
  if (!panelStyle?.isConnected) {
    panelStyle = doc.createElement('style');
    panelStyle.textContent = panelCSS;
    doc.head.append(panelStyle);
  }
  panel = doc.createElement('div');
  panel.id = 'th-range-picker';
  panel.setAttribute('role','group');
  panel.setAttribute('aria-label','区间复制');
  status = doc.createElement('span');
  status.setAttribute('role','status');
  panel.append(status);
  function add(label, action) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.textContent = label;
    actions.set(btn,action);
    panel.append(btn);
    return btn;
  }
  toggle = add('✻', () => {
    expanded = !expanded;
    panel.classList.toggle('expanded',expanded);
    toggle.setAttribute('aria-expanded',String(expanded));
    layout();
    if (!host.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      panel.animate?.(expanded
        ? [{clipPath:'inset(0 12% round 24px)'},{clipPath:'inset(0 round 24px)'}]
        : [{scale:'1.09'},{scale:'1'}],{duration:130,easing:'ease-out'});
    }
  });
  toggle.className = 'flower';
  toggle.setAttribute('aria-label','展开或收起区间选择工具');
  toggle.setAttribute('aria-expanded','false');
  add('设为开头', s => mark(0,s));
  add('设为结尾', s => mark(1,s));
  undoButton = add('撤销',undo);
  copyButton = add('复制',copy);
  copyButton.className = 'copy';
  const light=add('',()=>switchTheme(light,panel));
  light.className='sw-light';themeButton(light,panel);
  if(!batch)add('更多',openBatch);
  add('关闭',finishSelection);
  bindGestures();
  mount(target,false);
  update();
}

function observe(e) {
  if (pressed || panel?.contains(e?.target)) return;
  const s = nativeSelection(false);
  if (!s) {
    dismissed = null;
    if (panel && hadSelection && !marks.some(validMark => validMark && valid(validMark))) close();
    return;
  }
  if(batch && s.root!==batch.preview) return;
  if (same(s,dismissed)) return;
  hadSelection = true;
  const target = s.range ? elementOf(s.range.startContainer) : s.root;
  open(target);
}

let refreshFrame = 0, checkSelection = false, checkLayout = false;
function queueRefresh(event) {
  if (batch && !batch.previewing) return;
  if (event.type === 'resize' || event.type === 'scroll') {
    if (!panel) return;
    checkLayout = true;
  } else {
    if (pressed || panel?.contains(event.target)) return;
    checkSelection = true;
  }
  if (refreshFrame) return;
  refreshFrame = host.requestAnimationFrame(() => {
    refreshFrame = 0;
    const inspect = checkSelection, measure = checkLayout;
    checkSelection = checkLayout = false;
    if (inspect) observe();
    if (measure && !pressed) layout();
  });
}

const opts = {capture:true,signal:lifetime.signal};
for (const name of ['selectionchange','select','pointerup','keyup']) doc.addEventListener(name,queueRefresh,opts);
doc.addEventListener('copy',onCopy,opts);
doc.addEventListener('input', e => {
  if (panel && marks.some(m => m && (m.root === e.target || m.root.contains(e.target)))) {
    reset();
    update('内容已编辑，请重新标记首尾');
  }
},opts);
doc.addEventListener('keydown', e => { if (panel && e.key === 'Escape') close(); },opts);
host.addEventListener('resize',queueRefresh,{signal:lifetime.signal});
for (const name of ['resize','scroll'])
  host.visualViewport?.addEventListener(name,queueRefresh,{signal:lifetime.signal});
const {eventSource,eventTypes}=host.SillyTavern.getContext();
function onChatChanged(){closeBatch();close();}
eventSource.on(eventTypes.CHAT_CHANGED,onChatChanged);

window.addEventListener('pagehide', event => {
  if(event.persisted)return;
  eventSource.removeListener(eventTypes.CHAT_CHANGED,onChatChanged);
  close();
  closeBatch();
  lifetime.abort();
  panelStyle?.remove();
});
