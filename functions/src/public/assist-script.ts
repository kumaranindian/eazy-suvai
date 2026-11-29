/**
 * "Help me choose" on the public menu (M14, Feature 2): the chat sheet.
 *
 * Loaded only when a customer taps the button (`BODY_SCRIPT` adds the
 * script tag), from `/_es/assist-{hash}.js`, so the menu's first load does
 * not grow. No libraries. Everything shown is set with `textContent`, never
 * HTML. The conversation lives in memory only and is sent with each turn;
 * a reload starts afresh.
 *
 * App Check (when `<body data-ac="siteKey|project|appId|apiKey">` is set):
 * reCAPTCHA Enterprise is loaded on first use, and each message gets a
 * fresh limited-use App Check token through the App Check REST exchange
 * (`exchangeRecaptchaEnterpriseToken`, `limitedUse: true`). The server
 * consumes it, so a token can't be replayed.
 *
 * Words come from `<script type="application/json" id="es-assist-text">`
 * (`text.ts`, in the page language).
 */
import { createHash } from "node:crypto";

export const ASSIST_SCRIPT = `(function(){
var d=document,b=d.body,ds=b.dataset,w=window;
var T=JSON.parse((d.getElementById("es-assist-text")||{}).textContent||"{}");
var ep=ds.assist,ac=(ds.ac||"").split("|"),lang=ds.lang||"en";
var msgs=[],dlg,log,chips,form,input,send,busy=0,rc=null,sid=rid();
function rid(){var a=new Uint8Array(18);crypto.getRandomValues(a);var s="";for(var i=0;i<a.length;i++)s+=String.fromCharCode(a[i]);
return btoa(s).replace(/\\+/g,"-").replace(/\\//g,"_").replace(/=+$/,"")}
function el(t,c,x){var e=d.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e}
var css=".as{border:0;padding:0;margin:auto auto 0;width:100%;max-width:560px;max-height:85vh;border-radius:18px 18px 0 0;background:var(--es-surface);color:var(--es-surface-text);display:flex;flex-direction:column;box-shadow:0 -8px 30px rgba(0,0,0,.3)}"+
".as:not([open]){display:none}.as::backdrop{background:rgba(0,0,0,.45)}"+
".as-h{display:flex;align-items:center;gap:8px;padding:12px 12px 4px 16px}.as-h h2{flex:1;margin:0;font-size:1.1rem;color:var(--es-surface-text)}"+
".as-x{width:44px;height:44px;border:0;border-radius:50%;background:none;color:inherit;font-size:26px;cursor:pointer}"+
".as-n{margin:0 16px 8px;font-size:.75rem;color:var(--es-muted-text)}"+
".as-log{flex:1;overflow-y:auto;padding:4px 16px;display:flex;flex-direction:column;gap:8px;min-height:120px}"+
".as-m{max-width:85%;padding:8px 12px;border-radius:14px;line-height:1.4;white-space:pre-wrap;overflow-wrap:anywhere}"+
".as-user{align-self:flex-end;background:var(--es-primary);color:var(--es-on-primary)}"+
".as-bot{align-self:flex-start;background:var(--es-background);color:var(--es-text);border:1px solid var(--es-border)}"+
".as-wait{opacity:.7}.as-err{border-color:#B3261E}"+
".as-card{align-self:stretch;border:1px solid var(--es-border);border-radius:12px;padding:10px 12px;background:var(--es-surface)}"+
".as-card b{display:block}.as-card .as-p{font-weight:700;color:var(--es-accent)}.as-card p{margin:4px 0;font-size:.875rem;color:var(--es-muted-text)}"+
".as-go{background:none;border:0;padding:4px 0;min-height:32px;color:var(--es-accent);font:inherit;font-weight:600;text-decoration:underline;cursor:pointer}"+
".as-c{display:flex;gap:6px;overflow-x:auto;padding:8px 16px 0;scrollbar-width:none}"+
".as-chip{flex:none;min-height:40px;padding:0 12px;border-radius:999px;border:1px solid var(--es-border);background:var(--es-surface);color:var(--es-surface-text);font:inherit;font-size:.875rem;cursor:pointer}"+
".as-f{display:flex;gap:8px;padding:10px 16px 14px}.as-f input{flex:1;min-height:48px;padding:0 14px;border-radius:999px;border:1px solid var(--es-border);font:inherit;background:var(--es-background);color:var(--es-text)}"+
".as-f button{min-height:48px;padding:0 18px;border-radius:999px;border:0;background:var(--es-primary);color:var(--es-on-primary);font:inherit;font-weight:600;cursor:pointer}"+
".as-hl{outline:3px solid var(--es-accent);outline-offset:-3px}";
function build(){var st=el("style");st.textContent=css;d.head.appendChild(st);
dlg=el("dialog","as");dlg.setAttribute("aria-labelledby","as-t");
var h=el("div","as-h"),t=el("h2",null,T.title);t.id="as-t";var x=el("button","as-x","\\u00d7");x.type="button";x.setAttribute("aria-label",T.close);
x.addEventListener("click",function(){dlg.close()});h.appendChild(t);h.appendChild(x);
log=el("div","as-log");log.setAttribute("role","log");log.setAttribute("aria-live","polite");
chips=el("div","as-c");form=el("form","as-f");input=el("input");input.type="text";input.maxLength=500;input.setAttribute("aria-label",T.placeholder);input.placeholder=T.placeholder;input.autocomplete="off";
send=el("button",null,T.send);send.type="submit";form.appendChild(input);form.appendChild(send);
form.addEventListener("submit",function(e){e.preventDefault();ask(input.value)});
dlg.addEventListener("click",function(e){if(e.target===dlg)dlg.close()});
dlg.appendChild(h);dlg.appendChild(el("p","as-n",T.note));dlg.appendChild(log);dlg.appendChild(chips);dlg.appendChild(form)}
function add(c,x){var m=el("div","as-m as-"+c,x);log.appendChild(m);log.scrollTop=log.scrollHeight;return m}
function cards(list){list.forEach(function(it){var c=el("div","as-card");c.appendChild(el("b",null,it.name));
var p=el("span","as-p",it.price);c.appendChild(p);if(it.label){c.appendChild(d.createTextNode(" \\u00b7 "+it.label))}
if(it.reason)c.appendChild(el("p",null,it.reason));
var go=el("button","as-go",T.show);go.type="button";go.addEventListener("click",function(){var li=d.querySelector("main li[data-id=\\""+String(it.id).replace(/[^A-Za-z0-9_-]/g,"")+"\\"]");
dlg.close();if(li){li.scrollIntoView({block:"center"});li.classList.add("as-hl");setTimeout(function(){li.classList.remove("as-hl")},2500)}});
c.appendChild(go);log.appendChild(c)});log.scrollTop=log.scrollHeight}
function chipsOf(list){chips.textContent="";(list||[]).forEach(function(q){var c=el("button","as-chip",q);c.type="button";c.addEventListener("click",function(){ask(q)});chips.appendChild(c)})}
function loadRc(){if(!rc)rc=new Promise(function(ok,no){var s=d.createElement("script");s.src="https://www.google.com/recaptcha/enterprise.js?render="+encodeURIComponent(ac[0]);s.onload=ok;s.onerror=no;d.head.appendChild(s)});return rc}
function token(){if(!ac[0])return Promise.resolve(null);
return loadRc().then(function(){return new Promise(function(ok){w.grecaptcha.enterprise.ready(ok)})}).then(function(){return w.grecaptcha.enterprise.execute(ac[0],{action:"assist"})})
.then(function(t){return fetch("https://firebaseappcheck.googleapis.com/v1/projects/"+ac[1]+"/apps/"+ac[2]+":exchangeRecaptchaEnterpriseToken?key="+ac[3],{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({recaptchaEnterpriseToken:t,limitedUse:true})})})
.then(function(r){return r.json()}).then(function(j){return j.token||null})}
function ask(q){q=String(q||"").trim().slice(0,500);if(!q||busy)return;busy=1;input.value="";send.disabled=true;add("user",q);msgs.push({role:"user",text:q});
var wait=add("bot as-wait",T.thinking);chipsOf([]);
token().then(function(tk){var h={"Content-Type":"application/json"};if(tk)h["X-Firebase-AppCheck"]=tk;
return fetch(ep,{method:"POST",headers:h,credentials:"omit",body:JSON.stringify({sessionId:sid,lang:lang,messages:msgs.slice(-39)})})})
.then(function(r){return r.json().catch(function(){return{}}).then(function(j){return{ok:r.ok,j:j}})})
.then(function(x){wait.remove();var j=x.j||{};
if(!x.ok){msgs.pop();var e=(T.errors||{})[j.error]||(T.errors||{}).default;add("bot as-err",e);if(j.error==="session-limit"||j.error==="ai-disabled"){input.disabled=true;send.disabled=true;busy=2}return}
msgs.push({role:"assistant",text:String(j.reply||"")});add("bot",String(j.reply||""));cards(j.dishes||[]);chipsOf(j.followUps);
if(j.remaining===0){add("bot as-err",T.errors["session-limit"]);input.disabled=true;busy=2}})
.catch(function(){wait.remove();msgs.pop();add("bot as-err",(T.errors||{}).default)})
.then(function(){if(busy===1){busy=0;send.disabled=false;input.focus()}})}
w.esAssist={open:function(){if(!dlg){build();add("bot",T.hello);chipsOf(T.chips)}if(!dlg.isConnected)b.appendChild(dlg);if(!dlg.open)dlg.showModal();if(!input.disabled)input.focus()},
isOpen:function(){return !!(dlg&&dlg.open)}};
})();`;

/** Short content hash: the script's URL changes with its content, so it can be cached for a year. */
export const ASSIST_SCRIPT_HASH = createHash("sha256").update(ASSIST_SCRIPT, "utf8").digest("hex").slice(0, 10);

/** Where the page loads the chat script from. */
export const ASSIST_SCRIPT_PATH = `/_es/assist-${ASSIST_SCRIPT_HASH}.js`;
