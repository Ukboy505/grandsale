import {CONFIG} from "./config.js";
import {initRead,contract,saleToken,saleTokenAddress,saleDecimals,saleSymbol,getKnownPaymentAssets,inventory,toUnits,fromUnits,readWeb3,tokenContract,writeContract} from "./contract.js";
import {wallet,connectWallet,changeWallet,switchToSaleNetwork,verifyOwner,bindWalletEvents,resetWallet,paymentBalance,allowance,chainLabel} from "./wallet.js";
import {quote,paymentForSaleAmount,purchase,approvePayment} from "./purchases.js";
import {loadAnalytics} from "./analytics.js";
import {renderSalesChart} from "./charts.js";
import {renderActivity,short} from "./activity.js";
import {populateAdmin,bindAdmin} from "./admin.js";
import {sendWalletTransaction,estimateWalletTransaction} from "./transactions.js";
let tokens=[],knownAssets=[],selected=null,analytics=null,refreshTimer=null,ownerCheckSeq=0,readReady=false,refreshing=false,refreshQueued=false,salePaused=true,saleInventoryRaw=0n,minRewardRaw=0n,balanceRefreshSeq=0,lastAdminRefresh=0,walletEventVersion=0,chartLoadPromise=null,web3LoadPromise=null,estimateSeq=0;
const balances=new Map();
const $=id=>document.getElementById(id);
const fmt=(value)=>{
 const input=String(value??"0").replace(/,/g,"").trim();if(!/^-?\d+(?:\.\d+)?$/.test(input))return "—";
 const negative=input.startsWith("-"),plain=negative?input.slice(1):input,[whole,frac=""]=plain.split("."),digits=whole+frac;
 let first=0;while(first<digits.length&&digits[first]==="0")first++;
 if(first===digits.length)return "0";
 const keep=first+3;let kept=digits.slice(first,keep),round=digits[keep]>="5";
 let rounded=BigInt(kept||"0")+(round?1n:0n),out=rounded.toString();
 const decimalPos=whole.length,shift=out.length-kept.length;const point=decimalPos-first+shift;
 if(point<=0)out="0."+"0".repeat(-point)+out;else if(point>=out.length)out=out+"0".repeat(point-out.length);else out=out.slice(0,point)+"."+out.slice(point);
 if(out.includes("."))out=out.replace(/0+$/ ,"").replace(/\.$/,"");
 const [intPart,decPart=""]=out.split("."),grouped=intPart.replace(/\B(?=(\d{3})+(?!\d))/g,",");
 return (negative?"-":"")+grouped+(decPart?"."+decPart:"");
};
async function settledInBatches(items,batchSize,worker){const results=[];for(let i=0;i<items.length;i+=batchSize)results.push(...await Promise.allSettled(items.slice(i,i+batchSize).map(worker)));return results;}
function toast(msg,error=false){const n=document.createElement("div");n.className="toast"+(error?" error":"");n.textContent=msg;$("toast-region").append(n);setTimeout(()=>n.remove(),5000)}
function userActivityKey(account=wallet.account){return account?`grandsale.activity.${CONFIG.contract.toLowerCase()}.${account.toLowerCase()}`:null}
function renderUserActivity(){const key=userActivityKey();if(!key){renderActivity("user-activity",[],"Connect your wallet to view recent activity.");return}try{const items=JSON.parse(localStorage.getItem(key)||"[]");renderActivity("user-activity",Array.isArray(items)?items:[],"Your purchases, approvals and transfers will appear here.")}catch{renderActivity("user-activity",[],"Your purchases, approvals and transfers will appear here.")}}
function recordUserActivity(item,account=wallet.account){const key=userActivityKey(account);if(!key||!item?.tx)return;try{const existing=JSON.parse(localStorage.getItem(key)||"[]"),items=Array.isArray(existing)?existing:[];items.push({...item,at:Date.now()});localStorage.setItem(key,JSON.stringify(items.slice(-25)))}catch{}renderUserActivity()}
function showNotice(msg){$("notice").textContent=msg;$("notice").classList.remove("hidden")}
function clearNotice(){$("notice").classList.add("hidden")}
function previewModal({title,message,details=[],confirmLabel="Continue"}){
 return new Promise(resolve=>{
  const modal=$("preview-modal"),heading=$("preview-title"),copy=$("preview-message"),rows=$("preview-details"),confirm=$("preview-confirm"),cancel=$("preview-cancel");
  heading.textContent=title;copy.textContent=message;rows.replaceChildren();
  details.forEach(([label,value])=>{const row=document.createElement("div"),key=document.createElement("span"),val=document.createElement("b");row.className="preview-detail";key.textContent=label;val.textContent=String(value);row.append(key,val);rows.append(row)});
  confirm.textContent=confirmLabel;modal.classList.remove("hidden");modal.setAttribute("aria-hidden","false");
  const finish=value=>{modal.classList.add("hidden");modal.setAttribute("aria-hidden","true");confirm.removeEventListener("click",yes);cancel.removeEventListener("click",no);modal.removeEventListener("click",outside);document.removeEventListener("keydown",escape);resolve(value)};
  const yes=()=>finish(true),no=()=>finish(false),outside=e=>{if(e.target===modal)no()},escape=e=>{if(e.key==="Escape")no()};
  confirm.addEventListener("click",yes);cancel.addEventListener("click",no);modal.addEventListener("click",outside);document.addEventListener("keydown",escape);
 });
}
function showTxResult(title,message,receipt){
 const hash=typeof receipt==="string"?receipt:receipt?.transactionHash;
 if(!hash)return Promise.resolve();
 const url=`${CONFIG.explorer}/tx/${hash}`;
 return new Promise(resolve=>{
  const modal=$("preview-modal"),heading=$("preview-title"),copy=$("preview-message"),rows=$("preview-details"),confirm=$("preview-confirm"),cancel=$("preview-cancel");
  heading.textContent=title;copy.textContent=message;rows.replaceChildren();
  const rowsData=[["Transaction hash",hash],["Status","Confirmed on-chain"]];if(receipt&&typeof receipt==="object"&&receipt.blockNumber!==undefined)rowsData.push(["Block",String(receipt.blockNumber)]);if(receipt&&typeof receipt==="object"&&receipt.gasUsed!==undefined)rowsData.push(["Gas used",String(receipt.gasUsed)]);
  for(const [label,value] of rowsData){const row=document.createElement("div"),key=document.createElement("span"),val=document.createElement("b");row.className="preview-detail";key.textContent=label;val.textContent=value;row.append(key,val);rows.append(row)}
  const link=document.createElement("a");link.className="preview-explorer-link";link.href=url;link.target="_blank";link.rel="noopener noreferrer";link.textContent="View transaction on PolygonScan ↗";rows.append(link);
  confirm.textContent="Close";cancel.classList.add("hidden");modal.classList.remove("hidden");modal.setAttribute("aria-hidden","false");
  const finish=()=>{modal.classList.add("hidden");modal.setAttribute("aria-hidden","true");cancel.classList.remove("hidden");confirm.removeEventListener("click",finish);modal.removeEventListener("click",outside);document.removeEventListener("keydown",escape);resolve()};
  const outside=e=>{if(e.target===modal)finish()},escape=e=>{if(e.key==="Escape")finish()};confirm.addEventListener("click",finish);modal.addEventListener("click",outside);document.addEventListener("keydown",escape);
 });
}
window.grandSalePreview=previewModal;
window.grandSaleShowResult=showTxResult;
function networkUI(){const label=chainLabel(wallet.chainId);$("connected-chain").textContent=wallet.account?label:"Polygon Amoy";$("connected-chain-id").textContent=`Chain ID ${wallet.account?wallet.chainId:CONFIG.chainId}`;$("connected-chain").title=wallet.account?`Connected network · Chain ID ${wallet.chainId}`:"Sale network · Polygon Amoy · Chain ID 80002";$("sidebar-network").textContent=wallet.account?label:"Polygon Amoy";$("chain-chip").classList.toggle("unsupported",!!wallet.account&&wallet.chainId!==CONFIG.chainId);$("switch-chain").classList.toggle("hidden",!wallet.account||wallet.chainId===CONFIG.chainId);$("change-wallet").classList.toggle("hidden",!wallet.account);$("wallet-button").textContent=wallet.account?short(wallet.account):"Connect wallet"}
function showView(name){if(name==="admin"&&!wallet.isOwner)name="user";document.querySelectorAll(".view").forEach(v=>v.classList.add("hidden"));$("view-"+name).classList.remove("hidden");document.querySelectorAll(".nav-link").forEach(b=>b.classList.toggle("active",b.dataset.view===name));$("page-title").textContent=({user:"Buy tokens",overview:"Sale overview",admin:"Admin workspace"})[name]}
function setOwnerNav(){document.querySelector(".admin-nav").classList.toggle("hidden",!wallet.isOwner);networkUI();if(!wallet.isOwner&&document.querySelector(".nav-link.active")?.dataset.view==="admin")showView("user")}
async function checkOwnerRace(){const seq=++ownerCheckSeq,account=wallet.account,chain=wallet.chainId;const result=await verifyOwner();if(seq!==ownerCheckSeq||account!==wallet.account||chain!==wallet.chainId)return false;setOwnerNav();return result}
async function refreshSale(){
 const [paused,bal,min]=await Promise.all([contract.methods.paused().call(),inventory(),contract.methods.minBuyToReward().call()]);
 salePaused=!!paused;saleInventoryRaw=BigInt(bal);minRewardRaw=BigInt(min||0);
 $("sale-status").textContent=salePaused?"Sale paused":"Sale active";
 $("sale-status").classList.toggle("paused",salePaused);
 $("sale-state").textContent=salePaused?"Paused":"Active";
 $("inventory").textContent=`${fmt(toUnits(bal,saleDecimals))} ${saleSymbol}`;
 $("overview-inventory").textContent=`${fmt(toUnits(bal,saleDecimals))} ${saleSymbol}`;
 $("contract-short").textContent=short(CONFIG.contract);
 $("token-short").textContent=short(saleTokenAddress);
 $("sale-symbol-label").textContent=saleSymbol;
 $("receive-symbol").textContent=saleSymbol;
 await updateEstimate(false);
}

async function refreshSaleWalletBalance(){
 if(!wallet.account||wallet.chainId!==CONFIG.chainId){if(!wallet.account||!$("sale-wallet-balance").dataset.verified)$("sale-wallet-balance").textContent="Connect on Polygon Amoy";return}
 const account=wallet.account.toLowerCase();
 if($("sale-wallet-balance").dataset.account!==account){$("sale-wallet-balance").textContent="—";$("sale-wallet-balance").dataset.verified=""}
 try{const raw=await saleToken.methods.balanceOf(account).call();if(wallet.account?.toLowerCase()!==account||wallet.chainId!==CONFIG.chainId)return;$("sale-wallet-balance").textContent=`${fmt(toUnits(raw,saleDecimals))} ${saleSymbol}`;$("sale-wallet-balance").dataset.verified="true";$("sale-wallet-balance").dataset.account=account}
 catch(error){if($("sale-wallet-balance").dataset.account!==account)$("sale-wallet-balance").textContent="Balance unavailable";console.warn("Sale-token balance refresh failed; retaining the last verified value.",error?.message||error)}
}
async function addSaleTokenToWallet(){if(!wallet.account||!window.ethereum)throw new Error("Connect your wallet first.");const symbol=saleSymbol,decimals=saleDecimals;await window.ethereum.request({method:"wallet_watchAsset",params:{type:"ERC20",options:{address:saleTokenAddress,symbol,decimals}}});toast(`${symbol} token added to wallet.`)}
async function sendSaleTokens(){
 const button=$("send-tokens");if(button.disabled)return;const original=button.textContent;button.disabled=true;button.textContent="Confirm in wallet…";
 try{
  if(!wallet.account||wallet.chainId!==CONFIG.chainId)throw new Error("Connect your wallet to Polygon Amoy first.");
  const account=wallet.account,to=$("send-recipient").value.trim(),amount=$("send-amount").value;
  if(!Web3.utils.isAddress(to)||to.toLowerCase()==="0x0000000000000000000000000000000000000000")throw new Error("Enter a valid recipient wallet address.");
  const raw=fromUnits(amount,saleDecimals);if(raw<=0n)throw new Error("Enter an amount greater than zero.");
  const bal=BigInt(await saleToken.methods.balanceOf(wallet.account).call());if(raw>bal)throw new Error("Insufficient sale-token balance.");
  const transferMethod=saleToken.methods.transfer(to,raw.toString());
  const feeEstimate=await estimateWalletTransaction(transferMethod,{from:account,web3:wallet.web3});
  const feeLabel=feeEstimate.feeWei?`Up to ${fmt(toUnits(feeEstimate.feeWei,18))} POL (estimate)`:"Wallet will calculate the network fee";
  const accepted=await previewModal({title:"Review token transfer",message:"Verify the recipient and amount. Blockchain transfers are generally irreversible.",details:[["Token",saleSymbol],["Amount",`${fmt(amount)} ${saleSymbol}`],["Recipient",to],["Estimated network fee",feeLabel],["Network",`${CONFIG.chainName} · ${CONFIG.chainId}`]],confirmLabel:"Continue to wallet"});if(!accepted)return;
  const txToken=tokenContract(saleTokenAddress,wallet.web3),receipt=await sendWalletTransaction(txToken.methods.transfer(to,raw.toString()),{from:wallet.account,web3:wallet.web3});
  recordUserActivity({tx:receipt.transactionHash,title:"Sale tokens transferred",detail:`${fmt(amount)} ${saleSymbol} to ${short(to)}`},account);
  await showTxResult("Transfer confirmed",`${fmt(amount)} ${saleSymbol} was sent to ${short(to)}.`,receipt);
  $("send-amount").value="";await refreshSaleWalletBalance();await updatePaymentState(true);
 }catch(error){toast(error.message||"Token transfer failed.",true)}
 finally{button.disabled=false;button.textContent=original}
}
async function refreshPaymentTokens(force=false,includeHistory=false){
 const previous=$("payment-token").value||selected?.address;
 const fetched=await getKnownPaymentAssets(force,includeHistory);
 const merged=new Map(fetched.map(token=>[token.address.toLowerCase(),token]));
 for(const priorToken of knownAssets){const fresh=merged.get(priorToken.address.toLowerCase());if(!fresh||(fresh.metadataError&&(!fresh.acceptedKnown||fresh.accepted)))merged.set(priorToken.address.toLowerCase(),priorToken)}
 knownAssets=[...merged.values()].filter(token=>!token.metadataError);tokens=knownAssets.filter(t=>t.accepted);
 const sel=$("payment-token");sel.replaceChildren();
 for(const t of tokens)sel.add(new Option(`${t.symbol} · ${t.name}`,t.address));
 selected=tokens.find(t=>t.address.toLowerCase()===String(previous||"").toLowerCase())||tokens[0]||null;
 if(selected)sel.value=selected.address;
 if(!selected){sel.add(new Option("No payment methods currently available", ""));$("pay-amount").value="";$("receive-amount").value="";$("allowance-row").classList.add("hidden");$("buy-button").disabled=true;$("buy-button").textContent="No payment methods available";await updateEstimate(false);return}
 if(previous&&previous.toLowerCase()!==selected.address.toLowerCase()){$("pay-amount").value="";$("receive-amount").value="";$("amount-slider").value="0"}
 $("pay-symbol").textContent=selected.symbol;$("receive-symbol").textContent=saleSymbol;await updateEstimate(false);
}
function selectedToken(){const address=$("payment-token").value;return tokens.find(t=>t.address.toLowerCase()===address.toLowerCase())||selected}
function balanceEntry(token){return balances.get(token.address.toLowerCase())||null}
function maxSpendableRaw(token){const entry=balanceEntry(token);if(!entry||entry.raw===null)return 0n;const raw=entry.raw;if(token.address.toLowerCase()===CONFIG.native.toLowerCase()){const reserve=10n**16n;return raw>reserve?raw-reserve:0n}return raw}
function balanceTokens(){
 const assets=[...knownAssets,...tokens],native=CONFIG.candidates.find(token=>token.address.toLowerCase()===CONFIG.native.toLowerCase());
 if(native&&!assets.some(token=>token.address.toLowerCase()===CONFIG.native.toLowerCase()))assets.unshift(native);
 return [...new Map(assets.map(token=>[token.address.toLowerCase(),token])).values()];
}
async function refreshAllPaymentBalances(){
 if(!wallet.account||wallet.chainId!==CONFIG.chainId)return;
 const account=wallet.account.toLowerCase(),seq=++balanceRefreshSeq,assets=balanceTokens();
 const results=await settledInBatches(assets,4,async t=>({raw:BigInt(await paymentBalance(t))}));
 if(seq!==balanceRefreshSeq||wallet.account?.toLowerCase()!==account||wallet.chainId!==CONFIG.chainId)return;
 let changed=false;
 results.forEach((result,index)=>{
  const key=assets[index].address.toLowerCase(),prior=balances.get(key);
  if(result.status==="fulfilled"){
   balances.set(key,{raw:result.value.raw,error:null,updatedAt:Date.now()});changed=true;
  }else if(prior&&prior.raw!==null){
   // Keep the last verified balance visible until a newer read succeeds.
   balances.set(key,{...prior,error:result.reason?.message||"Refresh temporarily unavailable",stale:true});
  }else{
   balances.set(key,{raw:null,error:result.reason?.message||"Balance request failed",updatedAt:prior?.updatedAt||null});
  }
 });
 renderPaymentBalanceList();
}
function renderPaymentBalanceList(){
 const host=$("payment-balance-list");if(!host)return;
 if(!wallet.account||wallet.chainId!==CONFIG.chainId){host.textContent="Connect on Polygon Amoy to view your wallet balances.";return}
 host.replaceChildren();
 const table=document.createElement("table");table.className="wallet-balance-table";
 const head=document.createElement("thead"),headRow=document.createElement("tr");
 ["Asset","Wallet balance","Sale status"].forEach(label=>{const th=document.createElement("th");th.textContent=label;headRow.append(th)});head.append(headRow);table.append(head);
 const body=document.createElement("tbody");
 balanceTokens().forEach(token=>{const entry=balanceEntry(token),tr=document.createElement("tr"),asset=document.createElement("td"),amount=document.createElement("td"),status=document.createElement("td"),symbol=document.createElement("b"),name=document.createElement("small"),pill=document.createElement("span");
 symbol.textContent=token.symbol;name.textContent=token.name;asset.append(symbol,name);
 amount.textContent=!entry||entry.raw===null?"Unavailable":fmt(toUnits(entry.raw,token.decimals),3);
 pill.className=token.accepted===false?"asset-status inactive":"asset-status";pill.textContent=token.accepted===false?"Not accepted":"Accepted";status.append(pill);
 if(entry?.error)tr.title=entry.error;tr.append(asset,amount,status);body.append(tr)});
 table.append(body);host.append(table);
}
async function updatePaymentState(refreshBalance=true){
 selected=selectedToken();if(!selected)return;
 $("pay-symbol").textContent=selected.symbol;$("receive-symbol").textContent=saleSymbol;
 const balanceButton=$("payment-balance"),maxButton=$("max-button"),slider=$("amount-slider");
 const supported=!!wallet.account&&wallet.chainId===CONFIG.chainId;
 if(supported){
  // Do not replace a valid displayed balance with a loading placeholder.
  if(refreshBalance||!balanceEntry(selected))await refreshAllPaymentBalances();
  const entry=balanceEntry(selected);
  if(!entry||entry.raw===null){
   balanceButton.textContent="Balance unavailable · Retry";balanceButton.dataset.balanceError=entry?.error||"Balance could not be loaded.";
   balanceButton.dataset.max="";maxButton.disabled=true;slider.disabled=true;document.querySelectorAll("[data-percent]").forEach(button=>button.disabled=true);
   $("slider-max-label").textContent="Balance could not be loaded";
  }else{
   const raw=entry.raw,display=toUnits(raw,selected.decimals),spendable=maxSpendableRaw(selected);
   balanceButton.textContent=`Balance: ${fmt(display)} ${selected.symbol}`;
   balanceButton.dataset.max=toUnits(spendable,selected.decimals);balanceButton.dataset.balanceError="";
   maxButton.disabled=spendable<=0n;slider.disabled=spendable<=0n;document.querySelectorAll("[data-percent]").forEach(button=>button.disabled=spendable<=0n);
   $("slider-max-label").textContent=`100% · ${fmt(toUnits(spendable,selected.decimals))} ${selected.symbol}`;
  }
 }else{
  balanceButton.textContent=wallet.account?"Switch to Polygon Amoy":"Connect wallet";
  balanceButton.dataset.max="";balanceButton.dataset.balanceError="";maxButton.disabled=true;slider.disabled=true;document.querySelectorAll("[data-percent]").forEach(button=>button.disabled=true);
  $("slider-max-label").textContent="Connect on Polygon Amoy to view your balance";
  $("allowance-row").classList.add("hidden");renderPaymentBalanceList();
 }
 await updateEstimate(false);await updateAllowanceUI();
}
function syncSlider(){
 if(!selected||!wallet.account||wallet.chainId!==CONFIG.chainId)return;
 try{const max=maxSpendableRaw(selected),amount=fromUnits($("pay-amount").value||"0",selected.decimals);let step=max>0n?(amount*1000n+max/2n)/max:0n;if(step<0n)step=0n;if(step>1000n)step=1000n;$("amount-slider").value=step.toString()}
 catch{$("amount-slider").value="0"}
}
async function updateEstimate(updateReverse=true){
 const seq=++estimateSeq,token=selected,amount=$("pay-amount").value;
 if(!token){$("estimated-output").textContent=`— ${saleSymbol}`;$("buy-button").disabled=true;return}
 if(!amount||Number(amount)<=0){if(updateReverse)$("receive-amount").value="";$("estimated-output").textContent=`— ${saleSymbol}`;$("reward-estimate").textContent="Enter a payment amount to calculate any eligible reward.";$("buy-button").disabled=true;$("buy-button").textContent="Enter an amount";syncSlider();return}
 try{
  const q=await quote(amount,token),base=BigInt(q.outputRaw),rewardPercent=BigInt(token.reward||0);
  const eligible=minRewardRaw>0n&&base>=minRewardRaw&&rewardPercent>0n;
  const rewardRaw=eligible?(base*rewardPercent)/100n:0n,totalRaw=base+rewardRaw,total=toUnits(totalRaw,saleDecimals),reward=toUnits(rewardRaw,saleDecimals);
  if(seq!==estimateSeq||selected?.address.toLowerCase()!==token.address.toLowerCase()||$("pay-amount").value!==amount)return;
  if(updateReverse)$("receive-amount").value=total;
  $("estimated-output").textContent=eligible?`${fmt(q.output)} + ${fmt(reward)} ${saleSymbol} reward`:`${fmt(q.output)} ${saleSymbol}`;
  $("reward-estimate").textContent=eligible?`Eligible reward: +${fmt(reward)} ${saleSymbol} (${rewardPercent}% of the ${saleSymbol} purchase). Total estimated: ${fmt(total)} ${saleSymbol}.`:(rewardPercent>0n&&minRewardRaw>0n?`Reward starts at ${fmt(toUnits(minRewardRaw,saleDecimals))} ${saleSymbol} purchased. Current purchase is below the threshold.`:"No reward is currently configured for this payment method.");
  const supported=wallet.account&&wallet.chainId===CONFIG.chainId,entry=balanceEntry(token),balanceReady=!!entry&&entry.raw!==null,withinBalance=balanceReady&&BigInt(q.paymentRaw)<=maxSpendableRaw(token),enoughInventory=totalRaw>0n&&totalRaw<=saleInventoryRaw;
  $("buy-button").disabled=!supported||!balanceReady||!withinBalance||!enoughInventory||salePaused;
  $("buy-button").textContent=!supported?"Switch network to buy":salePaused?"Sale is paused":!balanceReady?"Balance unavailable":!withinBalance?"Insufficient balance":!enoughInventory?"Insufficient sale inventory":`Buy ${saleSymbol}`;
  syncSlider();
 }catch(e){if(seq!==estimateSeq||selected?.address.toLowerCase()!==token.address.toLowerCase()||$("pay-amount").value!==amount)return;$("estimated-output").textContent=e.message;$("reward-estimate").textContent="The estimate is unavailable.";$("buy-button").disabled=true;$("buy-button").textContent="Rate unavailable"}
}
async function updateAllowanceUI(){
 const row=$("allowance-row"),button=$("approve-button"),amount=$("pay-amount").value,token=selected,account=wallet.account;
 if(!token||!account||wallet.chainId!==CONFIG.chainId||token.address.toLowerCase()===CONFIG.native.toLowerCase()||!amount){row.classList.add("hidden");return}
 try{
  const [approved,estimate]=await Promise.all([allowance(token),quote(amount,token)]);
  if(selected?.address.toLowerCase()!==token.address.toLowerCase()||wallet.account?.toLowerCase()!==account.toLowerCase()||$("pay-amount").value!==amount)return;
  const needed=approved===null||BigInt(approved)<BigInt(estimate.paymentRaw);
  row.classList.toggle("hidden",!needed);button.disabled=false;
  if(needed){$("buy-button").disabled=true;$("buy-button").textContent="Approve payment token first"}
 }catch(error){if(selected?.address.toLowerCase()!==token.address.toLowerCase()||wallet.account?.toLowerCase()!==account.toLowerCase()||$("pay-amount").value!==amount)return;row.classList.remove("hidden");button.disabled=false;$("buy-button").disabled=true;$("buy-button").textContent="Check token approval";console.warn("Token approval status is unavailable.",error)}
}
async function paymentInputChanged(){if(!selected)return;await updateEstimate(true);syncSlider();await updateAllowanceUI()}
async function receiveInputChanged(){
 if(!selected)return;const value=$("receive-amount").value;
 if(!value||Number(value)<=0){$("pay-amount").value="";$("amount-slider").value="0";await updateEstimate(false);await updateAllowanceUI();return}
 try{
  const target=fromUnits(value,saleDecimals),pct=BigInt(selected.reward||0);let baseTarget=target;
  if(pct>0n&&minRewardRaw>0n){const candidate=(target*100n)/(100n+pct);if(candidate>=minRewardRaw)baseTarget=candidate}
  const baseAmount=toUnits(baseTarget,saleDecimals);$("pay-amount").value=paymentForSaleAmount(baseAmount,selected);
  await updateEstimate(false);syncSlider();await updateAllowanceUI();
 }catch(e){$("estimated-output").textContent=e.message;$("buy-button").disabled=true}
}
async function connect(){try{await ensureWeb3Library();bindWalletEvents(walletChanged);await connectWallet();clearNotice();await onWalletReady();toast("Wallet connected.")}catch(e){toast(e.message||"Wallet connection failed.",true)}}
async function onWalletReady(){
 networkUI();if(!readReady)return;
 if(wallet.chainId!==CONFIG.chainId){showNotice(`Your wallet is connected to ${chainLabel(wallet.chainId)}. Switch to Polygon Amoy to purchase tokens or manage the sale.`);$("wallet-prompt").classList.remove("hidden");$("purchase-form").classList.add("hidden");await checkOwnerRace();renderPaymentBalanceList();return}
 clearNotice();$("wallet-prompt").classList.add("hidden");$("purchase-form").classList.remove("hidden");renderUserActivity();
 await checkOwnerRace();if(selected)await updatePaymentState(true);else{await refreshAllPaymentBalances();renderPaymentBalanceList()}await refreshSaleWalletBalance();if(wallet.isOwner)await refreshAdmin();
}
async function walletChanged(){
 walletEventVersion++;ownerCheckSeq++;balanceRefreshSeq++;balances.clear();networkUI();
 if(!wallet.account){resetWallet();setOwnerNav();$("wallet-prompt").classList.remove("hidden");$("purchase-form").classList.add("hidden");$("payment-balance").textContent="Connect wallet";$("sale-wallet-balance").textContent="Connect wallet";$("sale-wallet-balance").dataset.account="";$("sale-wallet-balance").dataset.verified="";renderPaymentBalanceList();renderUserActivity();clearNotice();return}
 if(!readReady){networkUI();return}
 await onWalletReady();
}
async function switchChain(){try{await switchToSaleNetwork();await onWalletReady();toast("Connected to Polygon Amoy.")}catch(e){toast(e.message||"Unable to switch network.",true)}}
async function changeAccount(){
 try{
  await ensureWeb3Library();
  const exposed=await window.ethereum.request({method:"eth_accounts"}).catch(()=>[]);
  const accounts=Array.isArray(exposed)&&exposed.length?exposed:[wallet.account].filter(Boolean);
  const accepted=await previewModal({title:"Switch connected account",message:"Choose an account in your wallet. MetaMask will open its account selector; confirm the account change there.",details:accounts.map((address,index)=>[`Wallet account ${index+1}`,address]),confirmLabel:"Open wallet selector"});
  if(!accepted)return;
  await changeWallet();await onWalletReady();toast("Wallet account changed.");
 }catch(e){toast(e.message||"Unable to change wallet.",true)}
}
async function ensureWeb3Library(){
 if(window.Web3)return true;
 if(!web3LoadPromise){
  web3LoadPromise=(async()=>{
   const sources=["https://cdn.jsdelivr.net/npm/web3@1.10.4/dist/web3.min.js","https://unpkg.com/web3@1.10.4/dist/web3.min.js"];
   for(const src of sources){
    try{await new Promise((resolve,reject)=>{const script=document.createElement("script");script.src=src;script.async=true;script.onload=resolve;script.onerror=()=>reject(new Error("Web3 library source unavailable"));document.head.append(script)});if(window.Web3)return true}
    catch(error){console.warn("Trying the alternate wallet library source.",error.message)}
   }
   throw new Error("The wallet connection service could not be loaded. Check your internet connection and reload the page.");
  })().catch(error=>{web3LoadPromise=null;throw error});
 }
 return web3LoadPromise;
}
async function ensureChartLibrary(){
 if(window.Chart)return true;
 if(!chartLoadPromise){
  chartLoadPromise=new Promise((resolve,reject)=>{
   const script=document.createElement("script");script.src="https://cdn.jsdelivr.net/npm/chart.js@4.4.7/dist/chart.umd.min.js";script.async=true;
   script.onload=()=>resolve(true);script.onerror=()=>reject(new Error("The chart could not be loaded."));document.head.append(script);
  }).catch(error=>{chartLoadPromise=null;throw error});
 }
 return chartLoadPromise;
}
async function refreshAnalytics(){
 try{
  analytics=await loadAnalytics();
  $("total-purchases").textContent=analytics.purchaseCount.toLocaleString();
  $("total-distributed").textContent=`${fmt(toUnits(analytics.sold,saleDecimals),3)} ${saleSymbol}`;
  $("unique-buyers").textContent=analytics.buyers.length?new Set(analytics.parsed.map(x=>x.buyer)).size.toLocaleString():"0";
  try{await ensureChartLibrary();renderSalesChart(analytics.daily,saleDecimals,saleSymbol)}catch(error){console.warn("The sales chart is unavailable; summary data is still shown.",error)}
  $("payment-usage").textContent="Payment method breakdown is not currently available.";
  const top=$("top-buyers");top.replaceChildren();
  analytics.buyers.forEach(([address,value],index)=>{const row=document.createElement("div"),label=document.createElement("span"),amount=document.createElement("b");row.className="table-row";label.textContent=`${index+1}. ${short(address)}`;amount.textContent=`${fmt(toUnits(value,saleDecimals),3)} ${saleSymbol}`;row.append(label,amount);top.append(row)});
  if(!analytics.buyers.length)top.textContent="No purchases indexed yet.";
  renderActivity("public-activity",analytics.parsed.slice(-15).reverse().map(x=>({tx:x.tx,title:x.kind==="reward"?"Purchase reward received":"Token purchased",detail:`${short(x.buyer)} · ${fmt(toUnits(x.amount,saleDecimals),3)} ${saleSymbol}`})),"No confirmed purchases found.");
 }catch(e){console.warn("Analytics are temporarily unavailable.",e);$("public-activity").textContent="Sale analytics are temporarily unavailable. Please try again."}
}
async function refreshAdmin(){
 if(!wallet.isOwner||wallet.chainId!==CONFIG.chainId)return;
 if(!await verifyOwner()){setOwnerNav();return}
 try{await populateAdmin(tokens,knownAssets)}catch(error){$("admin-paused").textContent="Some owner settings are unavailable";console.warn("Admin settings could not be fully loaded.",error)}
 try{
  const latest=Number(await readWeb3.eth.getBlockNumber()),from=Math.max(0,latest-1500),logs=[];
  for(let cursor=from;cursor<=latest;cursor+=500){const end=Math.min(latest,cursor+499);logs.push(...await readWeb3.eth.getPastLogs({fromBlock:cursor,toBlock:end,address:CONFIG.contract}))}
  renderActivity("admin-events",logs.slice(-20).reverse().map(x=>({tx:x.transactionHash,title:"Contract activity",detail:`Block ${x.blockNumber}`})),"No recent sale activity found.");
 }catch(e){$("admin-events").textContent="Recent sale activity is temporarily unavailable.";console.warn("Admin activity could not be loaded.",e)}
}
async function buy(){
 try{
  if(!wallet.account||wallet.chainId!==CONFIG.chainId)throw new Error("Connect your wallet to Polygon Amoy first.");
  const token=selected,account=wallet.account;if(!token)throw new Error("Choose a payment method first.");
  const amount=$("pay-amount").value,q=await quote(amount,token),baseRaw=BigInt(q.outputRaw),pct=BigInt(token.reward||0),rewardRaw=minRewardRaw>0n&&baseRaw>=minRewardRaw&&pct>0n?baseRaw*pct/100n:0n,totalRaw=baseRaw+rewardRaw,totalOut=toUnits(totalRaw,saleDecimals);
  if(salePaused)throw new Error("The sale is currently paused.");
  if(totalRaw>saleInventoryRaw)throw new Error("The sale does not have enough tokens available for this purchase and its estimated reward.");
  if(BigInt(q.paymentRaw)>maxSpendableRaw(token))throw new Error("Insufficient balance after reserving native POL for gas.");
  const approved=token.address.toLowerCase()===CONFIG.native.toLowerCase()?null:BigInt(await allowance(token));
  if(approved!==null&&approved<BigInt(q.paymentRaw))throw new Error("Approve this payment token before purchasing.");
  const write=writeContract(wallet.web3),native=token.address.toLowerCase()===CONFIG.native.toLowerCase();
  const purchaseMethod=native?write.methods.buyWithNative():write.methods.buyWithToken(token.address,q.paymentRaw);
  const feeEstimate=await estimateWalletTransaction(purchaseMethod,{from:account,web3:wallet.web3,...(native?{value:q.paymentRaw}:{})});
  const feeLabel=feeEstimate.feeWei?`Up to ${fmt(toUnits(feeEstimate.feeWei,18))} POL (estimate)`:"Wallet will calculate the network fee";
  const accepted=await previewModal({title:"Review purchase",message:"Check the purchase details before continuing to your wallet.",details:[["You pay",`${fmt(amount)} ${token.symbol}`],["Purchase amount",`${fmt(q.output)} ${saleSymbol}`],["Estimated reward",rewardRaw>0n?`+${fmt(toUnits(rewardRaw,saleDecimals))} ${saleSymbol}`:"Not eligible"],["Total estimated",`${fmt(totalOut)} ${saleSymbol}`],["Estimated network fee",feeLabel],["Payment token",token.address],["Sale contract",CONFIG.contract],["Network",`${CONFIG.chainName} · ${CONFIG.chainId}`]],confirmLabel:"Continue to wallet"});
  if(!accepted)return;
  $("buy-button").disabled=true;$("buy-button").textContent="Confirm in wallet…";
  const receipt=await purchase(amount,token);
  recordUserActivity({tx:receipt.transactionHash,title:"Purchase confirmed",detail:`${fmt(amount)} ${token.symbol} → ${fmt(totalOut)} ${saleSymbol} (includes estimated reward)`},account);
  await showTxResult("Purchase confirmed",`You paid ${fmt(amount)} ${token.symbol}. Estimated purchase plus reward: ${fmt(totalOut)} ${saleSymbol}. The on-chain receipt is authoritative.`,receipt);
  $("pay-amount").value="";$("receive-amount").value="";$("amount-slider").value=0;await refreshSale();await refreshSaleWalletBalance();await refreshPaymentTokens();await updatePaymentState(true);
  if(analytics||document.querySelector(".nav-link.active")?.dataset.view==="overview")refreshAnalytics().catch(error=>console.warn("Analytics refresh failed after purchase.",error));
 }catch(e){toast(e.message||"Purchase failed.",true)}finally{await updateEstimate(false);await updateAllowanceUI()}
}
async function approveCurrent(){
 const button=$("approve-button");try{
  const token=selected,account=wallet.account,amount=$("pay-amount").value;
  if(!token)throw new Error("Choose a payment method first.");if(!amount)throw new Error("Enter the amount you want to spend first.");
  const q=await quote(amount,token);
  const approvalMethod=tokenContract(token.address,wallet.web3).methods.approve(CONFIG.contract,q.paymentRaw);
  const feeEstimate=await estimateWalletTransaction(approvalMethod,{from:account,web3:wallet.web3});
  const feeLabel=feeEstimate.feeWei?`Up to ${fmt(toUnits(feeEstimate.feeWei,18))} POL (estimate)`:"Wallet will calculate the network fee";
  const accepted=await previewModal({title:"Review token approval",message:"This approval allows the sale contract to spend the selected payment-token amount from your wallet.",details:[["Token",`${token.symbol} · ${token.address}`],["Approval amount",`${fmt(amount)} ${token.symbol}`],["Spender",CONFIG.contract],["Estimated network fee",feeLabel],["Network",`${CONFIG.chainName} · ${CONFIG.chainId}`]],confirmLabel:"Continue to wallet"});
  if(!accepted)return;button.disabled=true;button.textContent="Confirm in wallet…";
  const receipt=await approvePayment(token,amount);
  recordUserActivity({tx:receipt.transactionHash,title:"Payment token approved",detail:`${fmt(amount)} ${token.symbol} approved for the sale`},account);
  await showTxResult("Approval confirmed",`${fmt(amount)} ${token.symbol} is approved for the sale contract.`,receipt);
  await refreshPaymentTokens();await updatePaymentState(true);
 }catch(e){toast(e.message||"Approval failed.",true)}finally{button.disabled=false;button.textContent="Approve"}
}
function bindUI(){document.querySelectorAll(".nav-link").forEach(b=>b.addEventListener("click",()=>{showView(b.dataset.view);if(b.dataset.view==="overview")refreshAnalytics()}));$("wallet-button").addEventListener("click",()=>wallet.account?changeAccount():connect());$("connect-inline").addEventListener("click",connect);$("switch-chain").addEventListener("click",switchChain);$("change-wallet").addEventListener("click",changeAccount);$("payment-token").addEventListener("change",async()=>{selected=selectedToken();$("pay-amount").value="";$("receive-amount").value="";$("amount-slider").value=0;await updatePaymentState(true)});$("pay-amount").addEventListener("input",paymentInputChanged);$("receive-amount").addEventListener("input",receiveInputChanged);$("amount-slider").addEventListener("input",async()=>{if(!selected||!balanceEntry(selected)||balanceEntry(selected).raw===null)return;const max=maxSpendableRaw(selected);const raw=max*BigInt($("amount-slider").value)/1000n;$("pay-amount").value=raw?toUnits(raw,selected.decimals):"";await paymentInputChanged()});$("payment-balance").addEventListener("click",async()=>{if($("payment-balance").dataset.balanceError){await updatePaymentState(true);return}if(!selected||!balanceEntry(selected)||balanceEntry(selected).raw===null)return;$("pay-amount").value=toUnits(maxSpendableRaw(selected),selected.decimals);paymentInputChanged()});$("max-button").addEventListener("click",()=>{if(!selected||!balanceEntry(selected)||balanceEntry(selected).raw===null)return;$("pay-amount").value=toUnits(maxSpendableRaw(selected),selected.decimals);paymentInputChanged()});document.querySelectorAll("[data-percent]").forEach(b=>b.addEventListener("click",()=>{if(!selected||!balanceEntry(selected)||balanceEntry(selected).raw===null)return;const max=maxSpendableRaw(selected);const raw=max*BigInt(b.dataset.percent)/100n;$("pay-amount").value=raw?toUnits(raw,selected.decimals):"";$("amount-slider").value=String(Number(b.dataset.percent)*10);paymentInputChanged()}));$("buy-button").addEventListener("click",buy);$("approve-button").addEventListener("click",approveCurrent);$("add-sale-token").addEventListener("click",()=>addSaleTokenToWallet().catch(e=>toast(e.message,true)));$("send-tokens").addEventListener("click",sendSaleTokens);$("refresh-analytics").addEventListener("click",refreshAnalytics);$("refresh-activity").addEventListener("click",async()=>{renderUserActivity();if(wallet.account)await updatePaymentState(true)});$("refresh-admin-events").addEventListener("click",refreshAdmin);bindAdmin(refreshAdmin,()=>tokens,()=>knownAssets)}
async function boot(){
 bindUI();
 window.addEventListener("grand-sale-toast",event=>{const detail=event.detail||{};toast(detail.message||"",!!detail.error)});
 window.addEventListener("grand-sale-owner-invalidated",()=>setOwnerNav());
 window.addEventListener("grand-sale-refresh",async()=>{
  if(!readReady)return;
  if(refreshing){refreshQueued=true;return}
  refreshing=true;
  try{await Promise.all([refreshSale(),refreshPaymentTokens(true)]);if(wallet.account&&wallet.chainId===CONFIG.chainId){await updatePaymentState(true);if(wallet.isOwner){await refreshAdmin();lastAdminRefresh=Date.now()}}}
  catch(error){console.warn("Post-transaction refresh failed.",error)}finally{refreshing=false;if(refreshQueued){refreshQueued=false;window.dispatchEvent(new Event("grand-sale-refresh"))}}
 });
 $("contract-link").href=`${CONFIG.explorer}/address/${CONFIG.contract}`;
 $("contract-link").textContent="View contract on Polygonscan ↗";
 networkUI();
 try{await ensureWeb3Library()}catch(error){showNotice(error.message);const retry=document.createElement("button");retry.type="button";retry.className="button button-outline button-small";retry.textContent="Retry";retry.addEventListener("click",()=>location.reload());$("notice").append(" ",retry);return}
 // Attach wallet listeners immediately so account/network changes are never missed
 // while the public RPC and contract metadata are initializing.
 bindWalletEvents(walletChanged);
 let walletBootstrap=Promise.resolve();
 if(window.ethereum){
  walletBootstrap=(async()=>{
   const version=walletEventVersion;
   try{
    const [accounts,chain]=await Promise.all([window.ethereum.request({method:"eth_accounts"}),window.ethereum.request({method:"eth_chainId"})]);
    if(version!==walletEventVersion)return;
    wallet.chainId=Number(chain);
    if(accounts?.length){wallet.account=accounts[0];wallet.web3=new Web3(window.ethereum)}
    networkUI();
   }catch(error){console.warn("Wallet state could not be restored automatically.",error)}
  })();
 }
 try{
  await Promise.all([initRead(),walletBootstrap]);
  readReady=true;
  await Promise.all([refreshSale(),refreshPaymentTokens()]);
  if(wallet.account)await onWalletReady();else{networkUI();renderPaymentBalanceList()}
  // Analytics is deliberately non-blocking: it can scan years of events and must
  // never hold the purchase interface behind a full-history query.
  setTimeout(async()=>{try{await refreshPaymentTokens(false,true);if(wallet.account&&wallet.chainId===CONFIG.chainId)await updatePaymentState(true)}catch(error){console.warn("Additional payment methods could not be discovered yet.",error)}},350);
 }catch(error){
  console.error("GrandSale initialization failed.",error);
  showNotice(`GrandSale could not finish connecting to Polygon Amoy: ${error.message}`);
  $("sale-status").textContent="Connection unavailable";
  $("inventory").textContent="Temporarily unavailable";
  $("sale-state").textContent="Unavailable";
  const retry=document.createElement("button");retry.type="button";retry.className="button button-outline button-small";retry.textContent="Retry";retry.addEventListener("click",()=>location.reload());$("notice").append(" ",retry);
 }
 let lastPoll=0;
 refreshTimer=setInterval(async()=>{
  if(document.hidden||refreshing||!readReady)return;
  refreshing=true;
  try{
   await refreshSale();
   if(Date.now()-lastPoll>90000){await refreshPaymentTokens(false,true);lastPoll=Date.now()}
   if(wallet.account&&wallet.chainId===CONFIG.chainId){await updatePaymentState(true);await refreshSaleWalletBalance();if(wallet.isOwner&&Date.now()-lastAdminRefresh>90000){await refreshAdmin();lastAdminRefresh=Date.now()}}
  }catch(error){console.warn("Background refresh failed.",error)}
  finally{refreshing=false;if(refreshQueued){refreshQueued=false;window.dispatchEvent(new Event("grand-sale-refresh"))}}
 },CONFIG.pollMs);
 document.addEventListener("visibilitychange",()=>{if(!document.hidden&&readReady){refreshSale().catch(e=>console.warn(e));if(wallet.account&&wallet.chainId===CONFIG.chainId){updatePaymentState(true).catch(e=>console.warn(e));refreshSaleWalletBalance().catch(e=>console.warn(e))}if(analytics&&document.querySelector(".nav-link.active")?.dataset.view==="overview")refreshAnalytics().catch(e=>console.warn(e))}});
}
boot();
