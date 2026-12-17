import {CONFIG} from "./config.js";
export function short(a){return a?`${a.slice(0,6)}…${a.slice(-4)}`:"—"}
export function txLink(hash,label="View transaction ↗"){return `<a href="${CONFIG.explorer}/tx/${hash}" target="_blank" rel="noopener">${label}</a>`}
export function renderActivity(target,items,empty="No activity found."){
 const el=document.getElementById(target);if(!el)return;
 if(!items.length){el.innerHTML=`<div class="empty-state">${empty}</div>`;return}
 el.innerHTML=items.map(x=>`<div class="activity-item"><div><b>${x.title||"Contract event"}</b><br><span>${x.detail||short(x.tx)}</span></div><div>${txLink(x.tx)}</div></div>`).join("");
}