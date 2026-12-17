import {CONFIG} from "./config.js";
export function short(address){return address?`${address.slice(0,6)}…${address.slice(-4)}`:"—"}
export function txLink(hash,label="View transaction ↗"){
 const link=document.createElement("a");link.href=`${CONFIG.explorer}/tx/${encodeURIComponent(hash)}`;link.target="_blank";link.rel="noopener noreferrer";link.textContent=label;return link;
}
export function renderActivity(target,items,empty="No activity found."){
 const host=document.getElementById(target);if(!host)return;host.replaceChildren();
 if(!items.length){const state=document.createElement("div");state.className="empty-state";state.textContent=empty;host.append(state);return}
 for(const item of items){
  const row=document.createElement("div"),body=document.createElement("div"),title=document.createElement("b"),detail=document.createElement("span"),action=document.createElement("div");
  row.className="activity-item";title.textContent=item.title||"Contract activity";detail.textContent=item.detail||short(item.tx);body.append(title,document.createElement("br"),detail);action.append(txLink(item.tx));row.append(body,action);host.append(row);
 }
}
